import { createServer } from 'vite'
import { ensureMedia } from './media'

await ensureMedia()
const servers = []
try {
  for (const port of [4100, 4101]) {
    const server = await createServer({ server: { port }, cacheDir: 'node_modules/.vite-' + port })
    servers.push(server)
    await server.listen()
    console.log('Playback lab ready at http://localhost:' + port + '/basic')
  }
} catch (error) {
  await Promise.all(servers.map((server) => server.close()))
  throw error
}
