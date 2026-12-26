import { app } from 'electron'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { validateScenario } from '../../packages/personae-mcp/catalog.mjs'
import type { Scenario } from '../shared/scenario'

function path(): string {
  return join(app.getPath('userData'), 'scenarios.json')
}

export function savedScenarios(): Scenario[] {
  if (!existsSync(path())) return []
  const records = JSON.parse(readFileSync(path(), 'utf8'))
  if (!Array.isArray(records)) throw Error('INVALID_SCENARIO_LIBRARY')
  for (const item of records) validateScenario(item, true)
  return records
}

function persist(items: Scenario[]): void {
  const text = JSON.stringify(items)
  if (Buffer.byteLength(text) > 4 * 1024 * 1024) throw Error('SCENARIO_LIBRARY_FULL')
  writeFileSync(path() + '.tmp', text, { mode: 0o600 })
  renameSync(path() + '.tmp', path())
}

export function saveScenario(input: Scenario): void {
  validateScenario(input, true)
  // Never persist runtime inputs, resolved variables, receipts or page results.
  persist([input, ...savedScenarios().filter((item) => item.name !== input.name)])
}

export function removeScenario(name: string): void {
  persist(savedScenarios().filter((item) => item.name !== name))
}
