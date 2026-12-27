import { spawn } from 'node:child_process'
import { root } from './release-config'

export function pnpm(args: string[], env: NodeJS.ProcessEnv = process.env) {
  const cli = process.env.npm_execpath
  if (!cli) throw new Error('Use the corresponding pnpm run command from the workspace root.')
  return new Promise<void>((success, failure) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd: root, env, stdio: 'inherit' })
    child.on('error', failure)
    child.on('exit', (code) =>
      code === 0 ? success() : failure(new Error('pnpm ' + args.join(' ') + ' failed.')),
    )
  })
}
