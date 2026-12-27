import { glob, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { root } from './release-config'

// Check the repository handoff without fetching external pages or accessing user profiles.
const sources = new Map<string, string>()
for await (const path of glob(['*.md', '.github/*.md', '{apps,packages}/*/*.md', 'docs/*.md'], {
  cwd: root,
})) {
  const fullPath = resolve(root, path)
  sources.set(fullPath, await readFile(fullPath, 'utf8'))
}

function source(path: string) {
  const text = sources.get(resolve(root, path))
  if (!text) throw new Error('Missing or empty handoff file ' + path)
  return text
}

function anchor(heading: string) {
  return heading
    .toLowerCase()
    .replace(/^#+ /, '')
    .replace(/[^\p{L}\p{N} _-]/gu, '')
    .replaceAll(' ', '-')
}

for (const [path, text] of sources) {
  for (const [, href] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (!href || /^https?:\/\//.test(href)) continue
    const [file, fragment] = href.split('#')
    const target = file ? resolve(dirname(path), decodeURIComponent(file)) : path
    if (!(await stat(target).catch(() => undefined)))
      throw new Error('Broken link in ' + path + ' → ' + href)
    if (fragment && target.endsWith('.md')) {
      const headings = source(target)
        .split('\n')
        .filter((line) => /^#+ /.test(line))
      const anchors = headings.map(anchor)
      if (!anchors.includes(decodeURIComponent(fragment)))
        throw new Error('Missing section in ' + path + ' → ' + href)
    }
  }
}

const output = resolve(root, 'artifacts')
const sections = ['packages/sync-core', 'apps/worker', 'apps/playground'].map((path) =>
  source(path + '/decisions.md')
    .trim()
    .replace(/^(#+) /gm, '#$1 '),
)
const index = source('docs/decisions.md').split('## Component decisions')[0]!.trim()
const combined = [index, ...sections].join('\n\n')
const contents = combined
  .split('\n')
  .filter((line) => line.startsWith('## '))
  .map((line) => '- [' + line.slice(3) + '](#' + anchor(line) + ')')
  .join('\n')
const report = combined.replace('\n## ', '\n' + contents + '\n\n## ')
await mkdir(output, { recursive: true })
await writeFile(resolve(output, 'SameCouch-decisions.md'), report + '\n')
console.log(
  'Checked relative links in ' +
    sources.size +
    ' documents. Combined decisions in artifacts/SameCouch-decisions.md.',
)
