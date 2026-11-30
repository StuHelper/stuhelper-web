// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue'
import { useOverflow } from './overflow'

// A ResizeObserver the test delivers by hand, like the browser does after layout.
class FakeObserver {
  static all: FakeObserver[] = []
  targets = new Set<Element>()
  constructor(private callback: () => void) { FakeObserver.all.push(this) }
  observe(target: Element) { this.targets.add(target) }
  unobserve(target: Element) { this.targets.delete(target) }
  disconnect() { this.targets.clear() }
  deliver() { if (this.targets.size) this.callback() }
}
const observed = () => FakeObserver.all.flatMap((observer) => [...observer.targets])
const deliver = () => FakeObserver.all.forEach((observer) => observer.deliver())

// Each new body node gets its own sizes: a long text is cut off (scrollHeight above clientHeight).
function sizes(element: HTMLElement, scroll: number, client: number) {
  Object.defineProperty(element, 'scrollHeight', { configurable: true, get: () => scroll })
  Object.defineProperty(element, 'clientHeight', { configurable: true, get: () => client })
}

let app: App | undefined
let host: HTMLElement
const shielded = ref(false)
const expanded = ref(false)
let overflowing: { value: boolean } = { value: false }
const reads = vi.fn()

beforeEach(() => {
  FakeObserver.all = []
  shielded.value = false
  expanded.value = false
  vi.stubGlobal('ResizeObserver', FakeObserver)
  host = document.createElement('div')
  document.body.append(host)
})
afterEach(() => {
  app?.unmount()
  app = undefined
  host.remove()
  vi.unstubAllGlobals()
  reads.mockReset()
})

// Like ReviewCard: the protection replaces the body with a note and creates a new body afterwards.
function mount(compact = true) {
  app = createApp(defineComponent({
    setup() {
      const body = ref<HTMLElement>()
      overflowing = useOverflow(body, { observe: () => compact, measure: () => !expanded.value })
      // Distinct keys, as the compiled v-if / v-else branches have, so the body is a new node.
      return () => shielded.value
        ? h('p', { key: 'note', class: 'note' }, 'hidden')
        : h('p', { key: 'body', ref: body, class: 'body', onVnodeMounted: (vnode) => { reads(); sizes(vnode.el as HTMLElement, 192, 120) } }, 'long text')
    },
  }))
  app.mount(host)
}

it('reads the size only when the observer reports a layout, not while mounting', async () => {
  mount()
  await nextTick()
  expect(observed()).toHaveLength(1)
  expect(overflowing.value).toBe(false)
  deliver()
  expect(overflowing.value).toBe(true)
})

it('observes and measures the new body after the protection removed the first one before its first measurement', async () => {
  mount()
  await nextTick()
  const first = observed()[0]
  // The protection turns on before the browser reported the first body.
  shielded.value = true
  await nextTick()
  expect(observed()).toEqual([])
  deliver()
  expect(overflowing.value).toBe(false)
  // The protection lifts: a new body node is created, observed and measured.
  shielded.value = false
  await nextTick()
  expect(observed()).toHaveLength(1)
  expect(observed()[0]).not.toBe(first)
  expect(observed()[0]!.isConnected).toBe(true)
  deliver()
  expect(overflowing.value).toBe(true)
})

it('measures a replaced body in an animation frame where ResizeObserver is missing', async () => {
  vi.stubGlobal('ResizeObserver', undefined)
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  vi.stubGlobal('cancelAnimationFrame', () => undefined)
  mount()
  await nextTick()
  shielded.value = true
  await nextTick()
  shielded.value = false
  await nextTick()
  expect(overflowing.value).toBe(false)
  frames.at(-1)!(0)
  expect(overflowing.value).toBe(true)
})

it('keeps the answer while the text is expanded and leaves unfolded text unobserved', async () => {
  mount()
  await nextTick()
  deliver()
  expect(overflowing.value).toBe(true)
  expanded.value = true
  deliver()
  expect(overflowing.value).toBe(true)
  app!.unmount()
  app = undefined
  FakeObserver.all = []
  mount(false)
  await nextTick()
  expect(observed()).toEqual([])
})
