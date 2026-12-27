import { createRequire } from 'node:module'
import { readFileSync, realpathSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { root } from './release-config'

const extension = resolve(root, 'apps/extension/node_modules')
const protocol = resolve(root, 'packages/protocol/node_modules')
function notice(name: string, base: string, file = 'LICENSE') {
  return name + '\n\n' + readFileSync(resolve(base, file), 'utf8').trim() + '\n'
}
export function notices() {
  const lines: string[] = []
  const packages = ['react', 'react-dom', 'lucide-react', 'zod', 'tailwindcss']
  for (const name of packages) lines.push(notice(name, resolve(extension, name)))
  const require = createRequire(realpathSync(resolve(extension, 'react-dom/package.json')))
  const scheduler = dirname(require.resolve('scheduler/package.json'))
  lines.push(
    notice('scheduler', scheduler),
    notice('jose', resolve(protocol, 'jose'), 'LICENSE.md'),
  )
  return lines.join('\n\n')
}
