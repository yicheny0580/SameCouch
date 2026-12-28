import { glob, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, relative, resolve, sep } from 'node:path'
import { root } from './release-config'

function anchor(heading: string) {
  return heading
    .toLowerCase()
    .replace(/^#+ /, '')
    .replace(/[^\p{L}\p{N} _-]/gu, '')
    .replaceAll(' ', '-')
}

function decisionReport(chapters: string[], components: string[]) {
  let next = 1
  for (const chapter of chapters) {
    const rows = chapter.split('\n').filter((line) => /^\| D\d+ /.test(line))
    if (!rows.length) throw new Error('No decisions in ' + chapter.split('\n')[0])
    for (const row of rows) {
      const id = 'D' + String(next++).padStart(2, '0')
      const cells = row
        .split(/(?<!\\)\|/)
        .slice(1, -1)
        .map((cell) => cell.trim())
      if (!cells[0]?.startsWith(id + ' · ') || cells.length !== 3 || cells.some((cell) => !cell))
        throw new Error('Expected ' + id + ' with a choice, alternatives and cost. Found ' + row)
    }
  }
  const sections = [...chapters, ...components].map((text) =>
    text
      .trim()
      .replace(/^\[Decision index\].*\n\n/m, '')
      .replace(/^(#+) /gm, '#$1 '),
  )
  const contents = sections.map((section) => {
    const heading = section.split('\n')[0]!
    return '- [' + heading.slice(3) + '](#' + anchor(heading) + ')'
  })
  return ['# SameCouch decision log', contents.join('\n'), ...sections].join('\n\n') + '\n'
}

// Check local Markdown without fetching external pages or accessing user profiles.
export async function checkDocs(directory: string) {
  const sources = new Map<string, string>()
  const patterns = ['*.md', '.github/*.md', '{apps,packages}/*/*.md', 'docs/**/*.md']
  for await (const path of glob(patterns, { cwd: directory })) {
    const file = resolve(directory, path)
    sources.set(file, await readFile(file, 'utf8'))
  }

  function source(file: string) {
    const text = sources.get(file)
    if (!text) throw new Error('Missing or empty document ' + relative(directory, file))
    return text
  }

  const chapters = [...sources.keys()]
    .filter((file) => dirname(file) === resolve(directory, 'docs/decisions'))
    .sort()
  if (!chapters.length) throw new Error('Missing decision chapters')
  const components = ['packages/sync-core', 'apps/worker', 'apps/playground'].map((path) =>
    source(resolve(directory, path, 'decisions.md')),
  )
  const report = resolve(directory, 'artifacts/SameCouch-decisions.md')
  sources.set(report, decisionReport(chapters.map(source), components))

  const links = new Map<string, string[]>()
  for (const [path, text] of sources) {
    const targets: string[] = []
    links.set(path, targets)
    for (const [, href] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (!href || /^https?:\/\//.test(href)) continue
      const [file, fragment] = href.split('#')
      const target = file ? resolve(dirname(path), decodeURIComponent(file)) : path
      const context = relative(directory, path) + ' → ' + href
      if (!sources.has(target) && !(await stat(target).catch(() => undefined)))
        throw new Error('Broken link in ' + context)
      if (sources.has(target)) targets.push(target)
      if (fragment && target.endsWith('.md')) {
        const headings = source(target)
          .split('\n')
          .filter((line) => /^#+ /.test(line))
        if (!headings.map(anchor).includes(decodeURIComponent(fragment)))
          throw new Error('Missing section in ' + context)
      }
    }
  }

  const reachable = new Set([resolve(directory, 'README.md')])
  for (const path of reachable) {
    for (const target of links.get(path) ?? []) reachable.add(target)
  }
  for (const file of sources.keys()) {
    if (file.startsWith(resolve(directory, 'docs') + sep) && !reachable.has(file))
      throw new Error('No link from the README to ' + relative(directory, file))
  }

  await mkdir(dirname(report), { recursive: true })
  await writeFile(report, source(report))
  return sources.size - 1
}

if (import.meta.main) {
  const count = await checkDocs(root)
  console.log(
    'Checked links in ' +
      count +
      ' documents. Combined decisions in artifacts/SameCouch-decisions.md.',
  )
}
