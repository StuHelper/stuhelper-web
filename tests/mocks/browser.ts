import { setupWorker } from 'msw/browser'
import { createHandlers } from './handlers'

/** Start MSW in the browser for local dev offline mode (`VITE_MSW=1 pnpm dev`). */
export async function startBrowserMocks() {
  const worker = setupWorker(...createHandlers())
  await worker.start({
    serviceWorker: {
      url: '/__msw__/mockServiceWorker.js',
      options: { scope: '/' },
    },
    onUnhandledRequest: 'bypass',
  })
  return worker
}
