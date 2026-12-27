import { defineConfig } from 'vite'

export default defineConfig({
  publicDir: '.media',
  // Local VOD uses a single audio track and no captions, EME, or alternate renditions.
  resolve: { alias: [{ find: /^hls\.js$/, replacement: 'hls.js/light' }] },
  server: {
    host: '127.0.0.1',
    strictPort: true,
    hmr: false,
    watch: null,
  },
  plugins: [
    {
      name: 'samecouch-fixtures',
      configureServer(server) {
        server.middlewares.use((request, response, next) => {
          if (request.url?.split('?')[0] === '/strict-csp') {
            response.setHeader('Content-Security-Policy', "connect-src 'self'")
          }
          next()
        })
      },
    },
  ],
})
