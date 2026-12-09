import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'

/**
 * Dev-only middleware serving MSW's worker script without copying it into `public/` or `dist/`.
 * `configureServer` never runs during `vite build`, keeping production bundles 100% MSW-free.
 */
function mswDevWorkerPlugin(): Plugin {
  return {
    name: 'stuhelper-msw-dev-worker',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url !== '/__msw__/mockServiceWorker.js') {
          next()
          return
        }
        try {
          const workerPath = resolve(process.cwd(), 'node_modules/msw/lib/mockServiceWorker.js')
          const source = readFileSync(workerPath, 'utf8')
          res.statusCode = 200
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8')
          res.setHeader('Service-Worker-Allowed', '/')
          res.setHeader('Cache-Control', 'no-store')
          res.end(source)
        } catch (error) {
          next(error)
        }
      })
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const target = env.STUHELPER_API_TARGET || 'http://127.0.0.1:8080'
  const proxy = { '/api': { target, changeOrigin: false } }
  return {
    plugins: [vue(), mswDevWorkerPlugin()],
    server: { host: '127.0.0.1', strictPort: true, proxy },
    preview: { host: '127.0.0.1', strictPort: true, proxy },
  }
})
