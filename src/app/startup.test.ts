// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'

const loaded = vi.hoisted(() => ({ queries: false, campus: false }))
vi.mock('../shared/composables/async', async (original) => {
  loaded.queries = true
  return original()
})
vi.mock('../features/home/HomeView.vue', () => {
  loaded.campus = true
  return { default: { name: 'HomeView' } }
})

it('isolates state imports and makes campus available without another route download', async () => {
  const { prepareLocale, localeReady } = await import('./i18n')
  await prepareLocale()
  expect(localeReady.value).toBe(true)
  expect(document.documentElement.lang).toBe('zh-CN')
  await import('../shared/session')
  await import('../shared/query')
  expect(loaded.queries).toBe(false)

  const { createAppRouter } = await import('./router')
  const router = createAppRouter()
  try {
    expect(loaded.campus).toBe(true)
    await router.push('/campus')
    expect(loaded.campus).toBe(true)
  } finally {
    router.options.history.destroy()
  }
})

it('keeps runtime locale metadata aligned with the eight policy languages without exceptions', async () => {
  const { default: runtime } = await import('./locale-runtime.json')
  const { default: policy } = await import('../../locale-policy.json')
  expect(runtime).toEqual({ default: policy.default, default_time_zone: policy.default_time_zone, languages: policy.languages })
  expect(Object.keys(runtime.languages)).toHaveLength(8)
  expect(runtime.languages['ar-EG'].direction).toBe('rtl')
})
