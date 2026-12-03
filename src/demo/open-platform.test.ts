// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { PlatformApi } from '../features/open-platform/api'
import { Http } from '../shared/api/http'
import { installDemoFetch } from './server'

it('returns the current grant and application duration in a demo consent', async () => {
  installDemoFetch()
  const api = new PlatformApi(new Http(window.fetch.bind(window)))
  const consent = await api.startConsent({
    client_id: 'app-timetable',
    redirect_uri: 'https://widget.example.invalid/callback',
    state: 'demoAuthorization',
    scope: ['profile'],
    code_challenge: 'a'.repeat(43),
    code_challenge_method: 'S256',
  }, 'demo-consent-review')
  const active = await api.activeGrants('')
  const grant = active.items.find(item => item.app_id === 'app-timetable')
  expect(grant).toBeDefined()
  expect(consent).toMatchObject({
    application: { grant_seconds: 180 * 86400 },
    requested_scopes: ['profile'],
    active_granted_scopes: ['profile', 'schedule'],
    active_grant_expires_at: grant?.expires_at,
  })
})

it('keeps a received demo notice pending until the developer sends a result', async () => {
  installDemoFetch()
  const api = new PlatformApi(new Http(window.fetch.bind(window)))
  const app = 'app-timetable'
  const pending = () => api.hasPendingNotices(app, new AbortController().signal)
  await expect(pending()).resolves.toBe(true)
  const notices = await api.notices(app, '')
  expect(notices.items).toHaveLength(1)
  const id = notices.items[0]!.id
  await api.acknowledge(app, id, { status: 'received', note: '' }, 'demo-notice-received')
  await expect(pending()).resolves.toBe(true)
  await api.acknowledge(app, id, { status: 'deleted', note: '' }, 'demo-notice-deleted')
  await expect(pending()).resolves.toBe(false)
  await expect(api.notices(app, '')).resolves.toMatchObject({ items: [{ acknowledgement: 'deleted' }] })
})
