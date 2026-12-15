// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { createApp, h } from 'vue'
import { Http } from './api/http'
import { capabilitiesKey, createCapabilities, feature, useCapabilities } from './capabilities'

it('shares a pending capabilities request within each app and isolates other apps', async () => {
  function mount(names: string[]) {
    const fetcher = vi.fn(async () => Response.json({ api_version: 1, capabilities: names }))
    const capabilities = createCapabilities(new Http(fetcher))
    const app = createApp({
      setup() {
        const first = useCapabilities()
        const second = useCapabilities()
        return () => h('div', [first.has(feature.catalog), second.has(feature.resources)].join(','))
      },
    }).provide(capabilitiesKey, capabilities)
    const root = document.createElement('div')
    app.mount(root)
    return { app, root, fetcher, capabilities }
  }
  const a = mount([feature.catalog])
  const b = mount([feature.resources])
  try {
    expect(await Promise.all([a.capabilities.hasCatalog(), b.capabilities.hasCatalog()])).toEqual([true, false])
    expect(a.root.textContent).toBe('true,false')
    expect(b.root.textContent).toBe('false,true')
    expect(a.fetcher).toHaveBeenCalledTimes(1)
    expect(b.fetcher).toHaveBeenCalledTimes(1)
  } finally {
    a.app.unmount()
    b.app.unmount()
  }
})
