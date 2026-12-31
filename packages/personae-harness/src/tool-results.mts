import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { TaskContext } from './contracts.mjs'

type Observation = Pick<TaskContext, 'url' | 'text' | 'elements'>
type Preview = Observation & Pick<TaskContext, 'fullResultPath' | 'hasMore' | 'truncated'>
const LIMIT = 3000

// Measure the serialized value, including escaped characters, without cutting a surrogate pair.
function prefix(value: string, budget: number): string {
  let end = 0
  for (const char of value) {
    budget -= JSON.stringify(char).length - 2
    if (budget < 0) break
    end += char.length
  }
  return value.slice(0, end)
}

// Only the host chooses paths. A read decision advances within this observation, never an arbitrary file.
export class ToolResults {
  private previous = ''
  private pages: Preview[] = []
  private index = 0
  private advance = false
  constructor(
    private readonly directory = join(homedir(), '.personae', 'tool-results', randomUUID())
  ) {}

  readNext(): void {
    if (!this.pages[this.index]?.hasMore) throw Error('INVALID_DECISION')
    this.advance = true
  }

  async preview(input: Observation): Promise<Preview> {
    const raw = JSON.stringify(input)
    const next = this.advance
    this.advance = false
    if (raw !== this.previous) {
      this.index = 0
      this.pages = raw.length <= LIMIT ? [input] : await this.spill(input, raw)
      this.previous = raw
    } else if (next) this.index++
    else this.index = 0
    return this.pages[this.index]
  }

  private async spill(input: Observation, raw: string): Promise<Preview[]> {
    const file = resolve(this.directory, randomUUID() + '.json')
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    await writeFile(file, raw, { flag: 'wx', mode: 0o600 })
    const pages: Preview[] = []
    let text = input.text
    const elements = [...input.elements]
    const base = {
      url: prefix(input.url, 400),
      text: '',
      elements: [],
      truncated: true,
      fullResultPath: file,
      hasMore: false
    }
    const capacity = LIMIT - JSON.stringify(base).length
    if (capacity < 512) throw Error('TOOL_RESULT_PATH_TOO_LONG')
    do {
      const page: Preview = { ...base, elements: [] }
      let remaining = capacity
      while (elements.length) {
        const item = elements[0]
        const cost = JSON.stringify(item).length + (page.elements.length ? 1 : 0)
        if (cost > capacity && !page.elements.length) {
          const space = capacity - JSON.stringify({ ...item, name: '' }).length
          const name = prefix(item.name, space)
          if (!name) throw Error('INVALID_TOOL_RESULT')
          page.elements.push({ ...item, name })
          elements[0] = { ...item, name: item.name.slice(name.length) }
          remaining = 0
          break
        }
        if (cost > remaining || (text && page.elements.length && remaining - cost < capacity / 2))
          break
        page.elements.push(item)
        elements.shift()
        remaining -= cost
      }
      page.text = prefix(text, remaining)
      text = text.slice(page.text.length)
      page.hasMore = Boolean(text || elements.length)
      pages.push(page)
    } while (text || elements.length)
    return pages
  }
}
