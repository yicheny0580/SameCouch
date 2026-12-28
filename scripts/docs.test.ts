import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { checkDocs } from './docs'

async function handbook() {
  const root = await mkdtemp(join(tmpdir(), 'samecouch-docs-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  async function put(path: string, text: string) {
    const file = join(root, path)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, text)
  }
  await put('README.md', '[Decisions](docs/decisions.md)')
  await put('docs/decisions.md', '[First](decisions/01.md#scope) [Next](decisions/02.md)')
  await put('docs/decisions/02.md', '# Second\n\n| D02 · B | C | D |')
  await put(
    'docs/decisions/01.md',
    '# First\n\n[Decision index](../decisions.md)\n\n## Scope\n\n| D01 · A | B | C |',
  )
  await put('packages/sync-core/decisions.md', '# Sync')
  await put('apps/worker/decisions.md', '# Relay\n\n[Checks](#checks)\n\n## Checks')
  await put('apps/playground/decisions.md', '# Lab')
  return { root, put }
}

it('builds an ordered standalone report with working section links and component logs', async () => {
  const { root } = await handbook()
  expect(await checkDocs(root)).toBe(7)
  const output = await readFile(join(root, 'artifacts/SameCouch-decisions.md'), 'utf8')
  expect(output).toContain('[First](#first)')
  expect(output).not.toContain('../decisions.md')
  expect(output).toMatch(
    /## First.*### Scope.*D01.*## Second.*D02.*## Sync.*## Relay.*### Checks.*## Lab/s,
  )
})

it('checks links and sections from nested guides and detects unreachable pages', async () => {
  const { root, put } = await handbook()
  await put('docs/history/notes.md', '[Missing](../missing.md)')
  await expect(checkDocs(root)).rejects.toThrow('Broken link')
  await put('docs/history/notes.md', '[Absent](../decisions/01.md#absent)')
  await expect(checkDocs(root)).rejects.toThrow('Missing section')
  await put('docs/history/notes.md', '[Valid](../decisions/01.md#scope)')
  await expect(checkDocs(root)).rejects.toThrow('No link from the README')
})

it.each(['D01 · B | C | D', 'D03 · B | C | D', 'D02 · B |  | D', 'D02 · B | C | '])(
  'rejects a duplicate, gap or incomplete decision row %s',
  async (row) => {
    const { root, put } = await handbook()
    await put('docs/decisions/02.md', '# Second\n\n| ' + row + ' |')
    await expect(checkDocs(root)).rejects.toThrow('Expected D02')
  },
)
