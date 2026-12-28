import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it, vi } from 'vitest'
import { withBinding, withDatabase } from './access'
import { root } from './release-config'

// Exercise the pinned CLI against a disposable database. Use literal local
// commands and an isolated home so a developer's credentials are never needed.
it('applies the checked-in D1 schema once and accepts a prebuilt Worker with both bindings', async () => {
  const worker = join(root, 'apps/worker')
  const manifest = createRequire(join(worker, 'package.json')).resolve('wrangler/package.json')
  const cli = join(dirname(manifest), JSON.parse(await readFile(manifest, 'utf8')).bin.wrangler)
  const home = await mkdtemp(join(tmpdir(), 'samecouch-local-'))
  const settings = {
    CLOUDFLARE_ACCOUNT_ID: 'c'.repeat(32),
    CLOUDFLARE_API_TOKEN: randomUUID(),
    SAMECOUCH_D1_ID: randomUUID(),
  }
  vi.stubGlobal('fetch', async () =>
    Response.json({
      success: true,
      result: { name: 'samecouch-members', uuid: settings.SAMECOUCH_D1_ID },
    }),
  )
  try {
    await withDatabase(settings, async (config) => {
      const run = async (...args: string[]) =>
        (
          await promisify(execFile)(process.execPath, [cli, ...args, '--config', config], {
            cwd: home,
            env: {
              HOME: home,
              TMPDIR: home,
              PATH: process.env.PATH,
              CI: 'true',
              WRANGLER_HIDE_BANNER: 'true',
              WRANGLER_SEND_METRICS: 'false',
            },
          })
        ).stdout
      const local = ['--local', '--persist-to', join(home, 'state')]
      const apply = () => run('d1', 'migrations', 'apply', 'MEMBERS', ...local, '--force')
      await apply()
      await apply()
      const rows = await run(
        'd1',
        'execute',
        'MEMBERS',
        ...local,
        '--json',
        '--command',
        'SELECT name FROM d1_migrations ORDER BY name',
      )
      const files = (await readdir(join(worker, 'migrations')))
        .filter((file) => file.endsWith('.sql'))
        .sort()
      expect(files.length).toBeGreaterThan(0)
      expect(JSON.parse(rows)[0].results).toEqual(files.map((name) => ({ name })))

      const script = join(home, 'index.js')
      const source =
        'export default {fetch(){return new Response("fixture")}}; export class Room {}'
      await writeFile(script, source)
      await withBinding({ SAMECOUCH_IDENTITY: 'fixture' }, async (binding) => {
        const output = await run(
          'deploy',
          script,
          '--dry-run',
          '--outdir',
          join(home, 'dist'),
          '--no-bundle',
          '--var',
          'SAMECOUCH_AUTH_MODE:hybrid',
          '--secrets-file',
          binding,
        )
        for (const name of ['ROOMS', 'MEMBERS', 'SAMECOUCH_AUTH_MODE'])
          expect(output).toContain(name)
        expect(await readFile(join(home, 'dist/index.js'), 'utf8')).toBe(source)
      })
    })
  } finally {
    vi.unstubAllGlobals()
    await rm(home, { recursive: true, force: true })
  }
}, 30_000)
