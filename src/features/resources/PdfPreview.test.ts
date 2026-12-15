// @vitest-environment happy-dom
import { deferred } from '../../../tests/deferred'
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, shallowRef, type App } from 'vue'
import { i18n } from '../../app/i18n'
import PdfPreview from './PdfPreview.vue'

const pdfjs = vi.hoisted(() => ({
  getDocument: vi.fn(),
  AnnotationMode: { DISABLE: 0 },
  GlobalWorkerOptions: { workerSrc: '' },
}))
vi.mock('pdfjs-dist', () => pdfjs)

let app: App | undefined
afterEach(() => {
  app?.unmount()
  app = undefined
  vi.resetAllMocks()
})

function fixture() {
  const file = shallowRef(new Blob(['synthetic']))
  const target = shallowRef<HTMLElement>()
  const root = document.createElement('div')
  const render = vi.fn(() => ({ cancel: vi.fn(), promise: Promise.resolve() }))
  const getPage = vi.fn(async () => ({
    getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 1000 * scale }),
    render,
  }))
  const destroy = vi.fn()
  pdfjs.getDocument.mockImplementation(() => ({ destroy, promise: Promise.resolve({ numPages: 2, getPage }) }))
  app = createApp({ setup: () => () => h(PdfPreview, { file: file.value, filename: 'sample.pdf', fullscreenTarget: target.value }) })
  app.use(i18n).mount(root)
  return { root, file, target, getPage, render, destroy }
}

it('shares one PDF document and page between inline and fullscreen canvases', async () => {
  const { root, target, getPage, render } = fixture()
  await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(1))
  expect(pdfjs.GlobalWorkerOptions.workerSrc).toContain('pdf.worker')
  expect(render).toHaveBeenCalledWith(expect.objectContaining({ annotationMode: 0 }))
  const buttons = root.querySelectorAll('button')
  expect(buttons[0]?.disabled).toBe(true)
  buttons[1]!.click()
  await vi.waitFor(() => expect(getPage).toHaveBeenLastCalledWith(2))
  expect(buttons[1]?.disabled).toBe(true)
  const canvas = root.querySelector('canvas')!
  expect(canvas.height).toBe(1600)
  const dialog = document.createElement('div')
  target.value = dialog
  await nextTick()
  expect(dialog.querySelector('canvas')).toBe(canvas)
  expect(dialog.querySelector('[role="status"]')?.textContent).toContain('2')
  target.value = undefined
  await nextTick()
  expect(root.querySelector('canvas')).toBe(canvas)
  expect(pdfjs.getDocument).toHaveBeenCalledTimes(1)
  expect(render).toHaveBeenCalledTimes(2)
})

it('cancels PDF rendering and destroys old tasks on file change and unmount', async () => {
  const { root, file, render, destroy } = fixture()
  const cancel = vi.fn()
  render.mockImplementation(() => ({ cancel, promise: new Promise<void>(() => {}) }))
  await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(1))
  const canvas = root.querySelector('canvas')!
  file.value = new Blob(['next'])
  await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(2))
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(destroy).toHaveBeenCalledTimes(1)
  app!.unmount()
  app = undefined
  expect(cancel).toHaveBeenCalledTimes(2)
  expect(destroy).toHaveBeenCalledTimes(2)
  expect(canvas.width).toBe(0)
})

it('ignores a superseded PDF load and reports a broken document', async () => {
  const { root, file, render, destroy } = fixture()
  const late = deferred<unknown>()
  pdfjs.getDocument.mockReturnValueOnce({ destroy, promise: late.promise })
    .mockImplementationOnce(() => ({ destroy, promise: Promise.reject(new Error('invalid')) }))
  await vi.waitFor(() => expect(pdfjs.getDocument).toHaveBeenCalledOnce())
  file.value = new Blob(['broken'])
  await vi.waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toContain(i18n.global.t('resources.detail.pdfFailed')))
  late.resolve({ numPages: 1, getPage: vi.fn() })
  await nextTick()
  expect(render).not.toHaveBeenCalled()
  expect(destroy).toHaveBeenCalledOnce()
})
