// Emit only the SDK. Its JS dependencies are shared with the desktop and MCP.
// Keep the generated entrypoints usable from a fresh clone, including release jobs.
import ts from 'typescript'
import { readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { format } from 'prettier'
import { catalog } from '../packages/personae-mcp/catalog.mjs'

const dir = fileURLToPath(new URL('../packages/personae-mcp/', import.meta.url))
const entry = join(dir, 'sdk.mts')
const program = ts.createProgram([entry], {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.NodeNext,
  types: ['node'],
  strict: true,
  allowJs: true,
  noUnusedLocals: true,
  noUnusedParameters: true,
  skipLibCheck: true,
  declaration: true,
  outDir: join(dir, 'dist'),
  newLine: ts.NewLineKind.LineFeed
})
const diagnostics = ts.getPreEmitDiagnostics(program)
if (diagnostics.length) {
  console.error(
    ts.formatDiagnostics(diagnostics, {
      getCurrentDirectory: process.cwd,
      getCanonicalFileName: (file) => file,
      getNewLine: () => '\n'
    })
  )
  process.exit(1)
}
const output = new Map()
const result = program.emit(program.getSourceFile(entry), (path, data) => {
  output.set(basename(path).replace(/^sdk\./, 'client.'), data)
})
if (result.emitSkipped || output.size !== 2) throw Error('SDK emit failed')
for (const [name, data] of output) {
  const path = join(dir, name)
  const content =
    '// Generated from sdk.mts by npm run sdk:build.\n' +
    (await format(data, {
      filepath: path,
      semi: false,
      singleQuote: true,
      printWidth: 100,
      trailingComma: 'none'
    }))
  if (process.argv.includes('--check')) {
    if (readFileSync(path, 'utf8').replaceAll('\r\n', '\n') !== content)
      throw Error('Stale ' + name + '. Run npm run sdk:build.')
  } else writeFileSync(path, content)
}
console.log('SDK ready · ' + catalog.length + ' commands')
