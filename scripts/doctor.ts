import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chromium } from '@playwright/test'
import pkg from '../package.json'

function check(ok: boolean, explanation: string) {
  console.log((ok ? '✓ ' : '✗ ') + explanation)
  if (!ok) process.exitCode = 1
}

const [major = 0, minor = 0] = process.versions.node.split('.').map(Number)
check(
  major === 26 || (major === 24 && minor >= 15),
  'Node ' + process.versions.node + ' (supported ' + pkg.engines.node + ')',
)
const expected = pkg.packageManager.split('@')[1]
const manager = process.env.npm_config_user_agent?.match(/pnpm\/(\S+)/)?.[1]
check(!!manager && manager === expected, 'Use ' + pkg.packageManager + ' from the workspace root')
const encoders = spawnSync('ffmpeg', ['-hide_banner', '-encoders'], {
  encoding: 'utf8',
  timeout: 10_000,
})
check(
  encoders.status === 0 &&
    ['libx264', 'aac'].every((name) => encoders.stdout.includes(' ' + name + ' ')),
  'ffmpeg with libx264 and AAC for the local playback lab',
)
check(
  existsSync(chromium.executablePath()),
  'Playwright Chromium is installed (pnpm exec playwright install chromium)',
)
if (process.exitCode) console.error('See README.md for prerequisites and recovery steps.')
else console.log('Local development needs no Cloudflare account, tokens or domain.')
