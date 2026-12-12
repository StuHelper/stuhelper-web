import { createApplication } from './application'

async function bootstrap() {
  // Dev-only MSW network mock (excluded from production bundles via import.meta.env.DEV).
  if (import.meta.env.DEV && import.meta.env.VITE_MSW === '1') {
    const { startBrowserMocks } = await import('../tests/mocks/browser')
    await startBrowserMocks()
  }
  createApplication().mount('#app')
}

void bootstrap()
