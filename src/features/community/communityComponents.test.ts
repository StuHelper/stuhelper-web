// @vitest-environment happy-dom
import { deferred } from '../../../tests/deferred'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref, type App, type Slots } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { VueQueryPlugin } from '@tanstack/vue-query'
import { HttpClient } from '@stuhelper/sdk/transport'
import { i18n } from '../../app/i18n'
import { createWebQueryClient, queryKeys } from '../../shared/query'
import { ApiError } from '../../shared/api/errors'

const capabilitySet = ref(new Set<string>(['community.posts.read', 'community.posts.write', 'media.files']))
const campusId = ref('school-a')
const queryScope = ref({ principalId: 'user-1', schoolId: 'school-a' })

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  httpBlob: vi.fn<(path: string, limit: number, opts?: { signal?: AbortSignal }) => Promise<Blob>>(),
  uploadImageBytes: vi.fn(),
  processBoyaAttachment: vi.fn(),
  communityApi: {
    getPost: vi.fn(),
    createPost: vi.fn(),
    listComments: vi.fn(),
    createComment: vi.fn(),
    reportPost: vi.fn(),
    reportComment: vi.fn(),
    updatePost: vi.fn(),
    setLike: vi.fn(),
    setCollect: vi.fn(),
    deletePost: vi.fn(),
    deleteComment: vi.fn(),
    getBoyaCourse: vi.fn(),
    listBoyaMaterials: vi.fn(),
    createBoyaMaterial: vi.fn(),
    reportBoyaMaterial: vi.fn(),
    deleteBoyaMaterial: vi.fn(),
    decodeBoyaQrCode: vi.fn(),
  },
}))

const sdkHttp = new HttpClient(async () => ({ status: 200, headers: {}, json: {} }))

vi.mock('../../shared/capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../shared/capabilities')>()
  return {
    ...actual,
    useCapabilities: () => ({
      status: ref('ready'),
      failure: ref(''),
      has: (...required: string[]) => required.every((name) => capabilitySet.value.has(name)),
      load: vi.fn(),
    }),
  }
})

vi.mock('../account/access', () => ({
  useCampusId: () => campusId,
}))

vi.mock('../../shared/session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../shared/session')>()
  return {
    ...actual,
    useSdk: () => ({ http: sdkHttp }),
    useHttp: () => ({ blob: mocks.httpBlob }),
  }
})

vi.mock('../../shared/query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../shared/query')>()
  return {
    ...actual,
    useQueryScope: () => queryScope,
  }
})

vi.mock('../../shared/ui/toast', () => ({
  toast: mocks.toast,
}))

vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>()
  return {
    ...actual,
    useCommunityApi: () => mocks.communityApi,
  }
})

vi.mock('@stuhelper/sdk/domains/media', async (importOriginal) => ({
  ...await importOriginal<typeof import('@stuhelper/sdk/domains/media')>(),
  uploadImageBytes: mocks.uploadImageBytes,
}))

vi.mock('./qrMedia', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./qrMedia')>()
  return {
    ...actual,
    processBoyaAttachment: (...args: unknown[]) => mocks.processBoyaAttachment(...args),
  }
})

vi.mock('../../shared/ui/SheetDialog.vue', () => ({
  default: {
    props: ['open', 'title', 'wide'],
    emits: ['close'],
    setup: (props: { open: boolean; title: string }, { slots }: { slots: Slots }) => () =>
      h('div', { 'data-sheet-dialog': '', 'data-open': String(props.open), 'data-title': props.title }, [
        props.open ? slots.default?.() : null,
      ]),
  },
}))

vi.mock('../../shared/ui/SideDrawer.vue', () => ({
  default: {
    props: ['open', 'title', 'note'],
    emits: ['close'],
    setup: (props: { open: boolean }, { slots }: { slots: Slots }) => () =>
      (props.open ? h('div', { 'data-side-drawer': '' }, [slots.default?.(), slots.footer?.()]) : null),
  },
}))

vi.mock('../../shared/ui/AppSelect.vue', () => ({
  default: {
    props: ['modelValue', 'disabled'],
    emits: ['update:modelValue'],
    setup: (props: { modelValue?: string; disabled?: boolean }, { emit, slots }: { emit: (e: 'update:modelValue', v: string) => void; slots: Slots }) => () =>
      h('select', {
        value: props.modelValue ?? '',
        disabled: props.disabled,
        onChange: (event: Event) => emit('update:modelValue', (event.target as HTMLSelectElement).value),
      }, slots.default?.()),
  },
}))

import BoyaAttachmentSlot from './BoyaAttachmentSlot.vue'
import BoyaAttendanceSubmitView from './BoyaAttendanceSubmitView.vue'
import BoyaCourseDetailView from './BoyaCourseDetailView.vue'
import CommunityComposerDrawer from './CommunityComposerDrawer.vue'
import CommunityImage from './CommunityImage.vue'
import CommunityPostView from './CommunityPostView.vue'
import { useBoyaAttachments } from './boyaAttachments'

let app: App | undefined
let host: HTMLElement

function mountWithRouter(component: Parameters<typeof createApp>[0], props: Record<string, unknown> = {}, queryClient = createWebQueryClient()) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { render: () => null } }],
  })
  host = document.createElement('div')
  document.body.append(host)
  app = createApp(component, props).use(i18n).use(router).use(VueQueryPlugin, { queryClient })
  app.mount(host)
  return { host, queryClient, router }
}

async function flush() {
  for (let i = 0; i < 15; i += 1) await nextTick()
}

beforeEach(() => {
  capabilitySet.value = new Set(['community.posts.read', 'community.posts.write', 'media.files'])
  campusId.value = 'school-a'
  queryScope.value = { principalId: 'user-1', schoolId: 'school-a' }
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: vi.fn(() => 'blob:mock-preview'),
    revokeObjectURL: vi.fn(),
  })
})

afterEach(() => {
  app?.unmount()
  app = undefined
  host?.remove()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

describe('Community components & composables H4/R3.4 hardening', () => {
  it('BoyaAttachmentSlot shows community.boya.copyFailed toast when clipboard fails', async () => {
    vi.stubGlobal('navigator', {
      clipboard: {
        writeText: vi.fn().mockRejectedValue(new Error('denied')),
      },
    })
    mountWithRouter(BoyaAttachmentSlot, {
      stage: 'check_in',
      title: 'Check-in',
      attachment: { kind: 'qr', qrPayload: 'https://boya.buaa.edu.cn/check?id=1' },
      busy: false,
    })
    await flush()
    const btn = host.querySelector<HTMLButtonElement>('[data-copy-qr-payload]')
    expect(btn).toBeTruthy()
    btn!.click()
    await flush()
    expect(mocks.toast).toHaveBeenCalledWith(i18n.global.t('community.boya.copyFailed'))
  })

  it('CommunityImage retries a same-origin image without a Blob and closes on target change', async () => {
    const refId = ref('ref/1')
    mountWithRouter({ setup: () => () => h(CommunityImage, { refId: refId.value, alt: 'Attachment' }) })
    const button = host.querySelector<HTMLButtonElement>('.community-thumb')!
    const image = button.querySelector('img')!
    expect(image.getAttribute('src')).toBe('/api/v1/community/media/ref%2F1')
    expect(image.loading).toBe('lazy')
    expect(mocks.httpBlob).not.toHaveBeenCalled()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    image.dispatchEvent(new Event('error'))
    await flush()
    expect(button.textContent).toContain(i18n.global.t('community.imageLoadFailed'))
    button.click()
    await flush()
    const retry = button.querySelector('img')!
    expect(retry).not.toBe(image)
    expect(retry.src).toBe(image.src)
    retry.dispatchEvent(new Event('load'))
    await flush()
    expect(button.hasAttribute('aria-busy')).toBe(false)
    button.click()
    await flush()
    expect(host.querySelector<HTMLImageElement>('.community-lightbox img')?.src).toBe(retry.src)
    refId.value = 'ref-2'
    await flush()
    expect(host.querySelector('.community-lightbox')).toBeNull()
    expect(button.querySelector('img')?.getAttribute('src')).toBe('/api/v1/community/media/ref-2')
  })

  const post = {
    id: 'p1', school_id: 'school-a', title: 'Initial', body: 'Body', zone: 'square', channel: 'campus',
    author: { is_viewer: false, anonymous: false, display_name: 'Owner' },
    state: 'published', revision: 1, like_count: 0, collect_count: 0, comment_count: 0,
    created_at: '2026-12-01T00:00:00Z',
  }
  const api = mocks.communityApi
  async function mountPost() {
    api.getPost.mockImplementation(async (school_id, id) => ({ ...post, id, school_id }))
    api.listComments.mockResolvedValue({ items: [{ ...post, post_id: post.id }], next: '' })
    const id = ref(post.id)
    const { queryClient } = mountWithRouter({ setup: () => () => h(CommunityPostView, { id: id.value }) })
    await vi.waitFor(() => expect(host.querySelectorAll('.community-detail-actions button')).toHaveLength(2))
    const buttons = host.querySelectorAll<HTMLButtonElement>('.community-detail-actions button')
    return { id, queryClient, like: buttons[0]!, collect: buttons[1]! }
  }

  async function verifyReactionOrder(first: 'like' | 'collect') {
    const { queryClient, like, collect } = await mountPost()
    const likes = deferred<unknown>()
    const collects = deferred<unknown>()
    api.setLike.mockReturnValue(likes.promise)
    api.setCollect.mockReturnValue(collects.promise)
    like.click()
    like.click()
    await flush()
    expect(like.disabled).toBe(true)
    expect(collect.disabled).toBe(false)
    collect.click()
    collect.click()
    await flush()
    expect(api.setLike).toHaveBeenCalledTimes(1)
    expect(api.setCollect).toHaveBeenCalledTimes(1)
    const key = queryKeys.community.post(queryScope.value, post.id)
    queryClient.setQueryData(key, { ...post, title: 'Updated', revision: 2 })
    const finishLike = () => likes.resolve({ active: true, count: 3 })
    const finishCollect = () => collects.resolve({ active: true, count: 5 })
    if (first === 'like') finishLike()
    else finishCollect()
    await flush()
    expect(like.disabled).toBe(first !== 'like')
    expect(collect.disabled).toBe(first !== 'collect')
    if (first === 'like') finishCollect()
    else finishLike()
    await flush()
    expect(queryClient.getQueryData(key)).toMatchObject({
      title: 'Updated', revision: 2, liked: true, like_count: 3, collected: true, collect_count: 5,
    })
  }

  it('merges concurrent reactions into the latest post when like returns first', () => verifyReactionOrder('like'))
  it('merges concurrent reactions into the latest post when collect returns first', () => verifyReactionOrder('collect'))

  it('discards old reaction receipts on post and account changes', async () => {
    const { id, queryClient, like } = await mountPost()
    const late = deferred<unknown>()
    api.setLike.mockReturnValue(late.promise)
    like.click()
    id.value = 'p2'
    await flush()
    host.querySelector<HTMLButtonElement>('.community-detail-actions button')!.click()
    await flush()
    expect(api.setLike).toHaveBeenCalledTimes(2)
    queryScope.value = { ...queryScope.value, principalId: 'user-2' }
    await flush()
    late.resolve({ active: true, count: 3 })
    await flush()
    expect(queryClient.getQueryData(queryKeys.community.post(queryScope.value, id.value))).toMatchObject({ like_count: 0 })
  })

  it('does not repeat the current post error when an old reaction settles', async () => {
    const { id, like } = await mountPost()
    const previous = deferred<unknown>()
    api.setLike.mockReturnValueOnce(previous.promise).mockRejectedValueOnce(new ApiError('network', true))
    like.click()
    id.value = 'p2'
    await flush()
    host.querySelector<HTMLButtonElement>('.community-detail-actions button')!.click()
    await flush()
    expect(mocks.toast).toHaveBeenCalledTimes(1)
    previous.reject(new ApiError('unavailable'))
    await flush()
    expect(mocks.toast).toHaveBeenCalledTimes(1)
  })

  it('keeps a new school session locked when an old reaction for the same post settles', async () => {
    const { like } = await mountPost()
    const previous = deferred<unknown>()
    const next = deferred<unknown>()
    api.setLike.mockReturnValueOnce(previous.promise).mockReturnValueOnce(next.promise)
    like.click()
    for (const schoolId of ['school-b', 'school-a']) {
      campusId.value = schoolId
      queryScope.value = { ...queryScope.value, schoolId }
      await flush()
    }
    const current = host.querySelector<HTMLButtonElement>('.community-detail-actions button')!
    current.click()
    await flush()
    expect(api.setLike).toHaveBeenCalledTimes(2)
    previous.resolve({ active: true, count: 5 })
    await flush()
    expect(current.disabled).toBe(true)
    next.resolve({ active: true, count: 8 })
    await flush()
    expect(current.disabled).toBe(false)
    expect(current.textContent).toContain('8')
  })

  it('keeps uncertain comment retries bound to the original post and payload', async () => {
    const { id } = await mountPost()
    api.createComment.mockRejectedValueOnce(new ApiError('network', true))
      .mockResolvedValue({ state: 'published' })
    const send = async (text: string) => {
      const box = host.querySelector<HTMLTextAreaElement>('.community-comment-box')!
      box.value = text
      box.dispatchEvent(new Event('input'))
      box.form!.dispatchEvent(new Event('submit'))
      box.form!.dispatchEvent(new Event('submit'))
      await flush()
    }
    await send('First')
    id.value = 'p2'
    await flush()
    await send('Second')
    expect(api.createComment).toHaveBeenCalledTimes(2)
    expect(api.createComment.mock.calls[1]![1]).toBe('p2')
    id.value = post.id
    await flush()
    const form = host.querySelector<HTMLTextAreaElement>('.community-comment-box')!.form!
    form.querySelector<HTMLButtonElement>('.notice-warning button')!.click()
    await flush()
    expect(api.createComment.mock.calls[2]).toEqual(api.createComment.mock.calls[0])
  })

  it('isolates report retries by kind and ignores a late receipt for a different target', async () => {
    await mountPost()
    const report = i18n.global.t('community.detail.report')
    const postButton = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.trim() === report)!
    const commentButton = host.querySelector<HTMLButtonElement>(`button[aria-label="${report}"]`)!
    const send = async (reason: string) => {
      const input = host.querySelector<HTMLTextAreaElement>('#community-report-form textarea')!
      input.value = reason
      input.dispatchEvent(new Event('input'))
      input.form!.dispatchEvent(new Event('submit'))
      await flush()
    }
    postButton.click()
    await flush()
    api.reportPost.mockRejectedValueOnce(new ApiError('network', true))
    await send('Post')
    commentButton.click()
    await flush()
    expect(host.querySelector('#community-report-form .notice-warning')).toBeNull()
    const comment = deferred<unknown>()
    api.reportComment.mockReturnValue(comment.promise)
    await send('Comment')
    expect(api.reportComment).toHaveBeenCalledTimes(1)
    postButton.click()
    await flush()
    comment.resolve({ id: 'r2' })
    await flush()
    api.reportPost.mockResolvedValueOnce({ id: 'r1' })
    host.querySelector<HTMLButtonElement>('#community-report-form .notice-warning button')!.click()
    await flush()
    expect(api.reportPost.mock.calls[1]).toEqual(api.reportPost.mock.calls[0])
  })

  it('reuses a timed-out reaction key and leaves the other action available', async () => {
    const { like, collect } = await mountPost()
    api.setLike.mockRejectedValueOnce(new ApiError('network', true)).mockResolvedValue({ active: true, count: 1 })
    like.click()
    await flush()
    expect(collect.disabled).toBe(false)
    like.click()
    await flush()
    expect(api.setLike.mock.calls[1]).toEqual(api.setLike.mock.calls[0])
  })

  it('publishes only square posts from the community composer', async () => {
    api.createPost.mockResolvedValue({ state: 'published' })
    mountWithRouter(CommunityComposerDrawer, { open: true, initialChannel: 'boya' })
    const form = host.querySelector<HTMLFormElement>('#community-composer-form')!
    for (const field of form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[required]')) {
      field.value = 'Sample'
      field.dispatchEvent(new Event('input'))
    }
    form.dispatchEvent(new Event('submit'))
    await flush()
    expect(api.createPost).toHaveBeenCalledOnce()
    const payload = api.createPost.mock.calls[0]![1]
    expect(payload).toMatchObject({ zone: 'square', channel: 'course' })
    expect(payload).not.toHaveProperty('mutual_aid')
  })

  it('CommunityComposerDrawer gates uploads on media.files, aborts on close/school-switch, and reuses idempotency keys on retry', async () => {
    capabilitySet.value = new Set(['community.posts.read', 'community.posts.write'])
    const open = ref(true)
    mountWithRouter({
      setup: () => () => h(CommunityComposerDrawer, { open: open.value }),
    })
    await flush()

    // media.files unavailable -> image input/button hidden
    expect(host.querySelector('input[type="file"]')).toBeNull()

    // Enable media.files
    capabilitySet.value = new Set(['community.posts.read', 'community.posts.write', 'media.files'])
    await flush()
    const fileInput = host.querySelector<HTMLInputElement>('input[type="file"]')
    expect(fileInput).toBeTruthy()

    const file = new File([new Uint8Array([1, 2, 3])], 'pic.png', { type: 'image/png', lastModified: 1000 })
    const selectFile = () => {
      Object.defineProperty(fileInput!, 'files', { value: [file], configurable: true })
      fileInput!.dispatchEvent(new Event('change'))
    }

    // Attempt 1 fails with transient error
    const firstKeys: Array<{ createKey?: string; contentKey?: string; signal?: AbortSignal }> = []
    mocks.uploadImageBytes.mockImplementationOnce(async (_http, _f, _p, opts) => {
      firstKeys.push(opts)
      throw new ApiError('upload_paused')
    })
    selectFile()
    await vi.waitFor(() => expect(mocks.uploadImageBytes).toHaveBeenCalledTimes(1))
    await flush()

    // Attempt 2 retries same file -> reuses identical (createKey, contentKey)
    mocks.uploadImageBytes.mockImplementationOnce(async (_http, _f, _p, opts) => {
      firstKeys.push(opts)
      return 'media-ver-1'
    })
    host.querySelector<HTMLButtonElement>('#community-composer-form .notice-error button')!.click()
    await vi.waitFor(() => expect(mocks.uploadImageBytes).toHaveBeenCalledTimes(2))
    await flush()

    expect(firstKeys[0]?.createKey).toBeTruthy()
    expect(firstKeys[1]?.createKey).toBe(firstKeys[0]?.createKey)
    expect(firstKeys[1]?.contentKey).toBe(firstKeys[0]?.contentKey)

    // A distinct file with identical metadata must get its own upload keys.
    const other = new File([new Uint8Array([3, 2, 1])], file.name, { type: file.type, lastModified: file.lastModified })
    mocks.uploadImageBytes.mockRejectedValueOnce(new ApiError('upload_paused'))
    selectFile()
    await flush()
    mocks.uploadImageBytes.mockResolvedValueOnce('media-ver-2')
    Object.defineProperty(fileInput!, 'files', { value: [other], configurable: true })
    fileInput!.dispatchEvent(new Event('change'))
    await flush()
    expect(mocks.uploadImageBytes.mock.calls[3]![3].createKey).not.toBe(mocks.uploadImageBytes.mock.calls[2]![3].createKey)

    // In-flight upload aborts when drawer closes and when school switches
    let capturedSignal!: AbortSignal
    mocks.uploadImageBytes.mockImplementationOnce((_http, _f, _p, opts) => new Promise((_resolve, reject) => {
      capturedSignal = opts.signal
      opts.signal.addEventListener('abort', () => reject(new ApiError('cancelled')), { once: true })
    }))
    selectFile()
    await vi.waitFor(() => expect(capturedSignal).toBeTruthy())
    expect(capturedSignal.aborted).toBe(false)

    open.value = false
    await flush()
    expect(capturedSignal.aborted).toBe(true)

    // Re-open and test school switch abort
    open.value = true
    await flush()
    const reopenedInput = host.querySelector<HTMLInputElement>('input[type="file"]')!
    let schoolSignal!: AbortSignal
    mocks.uploadImageBytes.mockImplementationOnce((_http, _f, _p, opts) => new Promise((_resolve, reject) => {
      schoolSignal = opts.signal
      opts.signal.addEventListener('abort', () => reject(new ApiError('cancelled')), { once: true })
    }))
    Object.defineProperty(reopenedInput, 'files', { value: [file], configurable: true })
    reopenedInput.dispatchEvent(new Event('change'))
    await vi.waitFor(() => expect(schoolSignal).toBeTruthy())
    campusId.value = 'school-b'
    await flush()
    expect(schoolSignal.aborted).toBe(true)
  })

  it('BoyaAttendanceSubmitView keeps QR slot visible without media.files, blocks raw photo upload without media.files, and aborts + reuses keys', async () => {
    capabilitySet.value = new Set(['community.posts.read', 'community.posts.write'])
    mocks.communityApi.getBoyaCourse.mockResolvedValue({
      id: 'b1',
      school_id: 'school-a',
      external_id: 'ext-1',
      course_name: 'Lecture',
      material_image_count: 0,
      post_count: 0,
      report_count: 0,
      attendance_tags: [],
      synced_at: '2026-12-01T00:00:00Z',
    })
    mocks.communityApi.listBoyaMaterials.mockResolvedValue({ items: [], next: '' })

    mountWithRouter(BoyaAttendanceSubmitView, { id: 'b1' })
    await flush()

    host.querySelector<HTMLButtonElement>('[data-method-toggle="qr"]')!.click()
    await flush()
    host.querySelector<HTMLButtonElement>('[data-stage-toggle="qr:check_in"]')!.click()
    await flush()

    // QR slot stays visible without media.files so local/server QR decode still works
    expect(host.querySelector('[data-slot="check_in"]')).toBeTruthy()

    app!.unmount()
    app = undefined
    host.remove()

    // Test useBoyaAttachments without media.files: QR decode succeeds, raw image fallback does not call uploadImageBytes
    let api!: ReturnType<typeof useBoyaAttachments>
    mountWithRouter({
      setup() {
        api = useBoyaAttachments()
        return () => h('div')
      },
    })
    await flush()

    const file = new File([new Uint8Array([4, 5, 6])], 'qr.png', { type: 'image/png', lastModified: 2000 })
    const makeEvent = (f: File) => ({ currentTarget: { files: [f], value: 'x' } }) as unknown as Event

    mocks.processBoyaAttachment.mockRejectedValueOnce(new ApiError('timeout'))
    await api.onSelectSlotFile('check_in', makeEvent(file))
    expect(api.uploadError.value).toBe(i18n.global.t('community.boya.qrTimeout'))
    expect(api.uploadingSlot.value).toBe('')

    mocks.processBoyaAttachment.mockResolvedValueOnce({ kind: 'qr', qrPayload: 'https://boya.example/qr' })
    await api.onSelectSlotFile('check_in', makeEvent(file))
    expect(api.checkInSlot.value).toEqual({ kind: 'qr', qrPayload: 'https://boya.example/qr' })
    expect(mocks.uploadImageBytes).not.toHaveBeenCalled()

    mocks.processBoyaAttachment.mockResolvedValueOnce({ kind: 'image', file, previewUrl: 'blob:p-no-media' })
    await api.onSelectSlotFile('check_out', makeEvent(file))
    expect(api.checkOutSlot.value).toBeNull()
    expect(api.uploadError.value).toBeTruthy()
    expect(mocks.uploadImageBytes).not.toHaveBeenCalled()

    // Enable media.files and test signal propagation, clearSlot abort, school-switch abort, and key reuse
    capabilitySet.value = new Set(['community.posts.read', 'community.posts.write', 'media.files'])
    await flush()

    mocks.processBoyaAttachment.mockImplementation(async (selected: File) => ({
      kind: 'image', file: selected, previewUrl: 'blob:p1',
    }))
    const uploads = mocks.uploadImageBytes.mock.calls
    mocks.uploadImageBytes.mockRejectedValueOnce(new ApiError('upload_paused')).mockResolvedValueOnce('media-boya-1')

    api.clearSlot('check_in')
    await api.onSelectSlotFile('check_in', makeEvent(file))
    expect(api.checkInSlot.value).toBeNull()
    // Re-selecting the same file after the input was cleared creates a new File.
    const reselected = new File([new Uint8Array([4, 5, 6])], 'qr.png', { type: 'image/png', lastModified: 2000 })
    await api.onSelectSlotFile('check_in', makeEvent(reselected))
    expect(api.checkInSlot.value).toMatchObject({ kind: 'image', id: 'media-boya-1' })
    const { createKey, contentKey } = uploads[0]![3]
    expect(createKey).toBeTruthy()
    expect(contentKey).toBeTruthy()
    expect(uploads[1]![3]).toMatchObject({ createKey, contentKey })
    expect(uploads[1]![3].signal).toBe(mocks.processBoyaAttachment.mock.calls.at(-1)![1].signal)

    // A different File can have the same metadata and completely different bytes.
    const other = new File([new Uint8Array([6, 5, 4])], file.name, { type: file.type, lastModified: file.lastModified })
    mocks.uploadImageBytes.mockRejectedValueOnce(new ApiError('upload_paused')).mockResolvedValueOnce('media-boya-2')
    await api.onSelectSlotFile('check_out', makeEvent(file))
    await api.onSelectSlotFile('check_out', makeEvent(other))
    expect(uploads.at(-1)![3].createKey).not.toBe(uploads.at(-2)![3].createKey)
    expect(uploads.at(-1)![3].contentKey).not.toBe(uploads.at(-2)![3].contentKey)

    // The upload binds the processed filename even when the input File is unchanged.
    api.clearSlot('check_out')
    mocks.uploadImageBytes.mockRejectedValueOnce(new ApiError('upload_paused')).mockResolvedValueOnce('media-boya-3')
    await api.onSelectSlotFile('check_out', makeEvent(file))
    const renamed = new File([file], 'renamed.png', { type: file.type })
    mocks.processBoyaAttachment.mockResolvedValueOnce({ kind: 'image', file: renamed, previewUrl: 'blob:p3' })
    await api.onSelectSlotFile('check_out', makeEvent(file))
    expect(uploads.at(-1)![1].sha256).toBe(uploads.at(-2)![1].sha256)
    expect(uploads.at(-1)![3].createKey).not.toBe(uploads.at(-2)![3].createKey)
    expect(uploads.at(-1)![3].contentKey).not.toBe(uploads.at(-2)![3].contentKey)

    // clearSlot aborts in-flight processBoyaAttachment / decodeBoyaQrCode
    let abortSignal!: AbortSignal
    mocks.processBoyaAttachment.mockImplementationOnce((_f, opts) => new Promise((_resolve, reject) => {
      abortSignal = opts.signal
      opts.signal.addEventListener('abort', () => reject(new ApiError('cancelled')), { once: true })
    }))
    const pendingClear = api.onSelectSlotFile('check_out', makeEvent(file))
    await vi.waitFor(() => expect(abortSignal).toBeTruthy())
    api.clearSlot('check_out')
    await pendingClear
    expect(abortSignal.aborted).toBe(true)

    // School switch aborts in-flight slot work
    let schoolAbortSignal!: AbortSignal
    mocks.processBoyaAttachment.mockImplementationOnce((_f, opts) => new Promise((_resolve, reject) => {
      schoolAbortSignal = opts.signal
      opts.signal.addEventListener('abort', () => reject(new ApiError('cancelled')), { once: true })
    }))
    const pendingSchool = api.onSelectSlotFile('check_out', makeEvent(file))
    await vi.waitFor(() => expect(schoolAbortSignal).toBeTruthy())
    campusId.value = 'school-b'
    await flush()
    await pendingSchool
    expect(schoolAbortSignal.aborted).toBe(true)
  })

  it('BoyaCourseDetailView isolates uncertain reports and retries only the selected material', async () => {
    mocks.communityApi.getBoyaCourse.mockResolvedValue({
      id: 'b1',
      school_id: 'school-a',
      external_id: 'ext-1',
      course_name: 'Lecture',
      material_image_count: 0,
      post_count: 0,
      report_count: 0,
      attendance_tags: [],
      synced_at: '2026-12-01T00:00:00Z',
    })
    mocks.communityApi.listBoyaMaterials.mockResolvedValue({
      items: [
        {
          id: 'mat-1',
          boya_course_id: 'b1',
          school_id: 'school-a',
          attendance_tags: [{ method: 'self', stages: ['check_in'] }],
          author: { is_viewer: false, anonymous: false, display_name: 'A' },
          state: 'published',
          revision: 1,
          created_at: '2026-12-01T00:00:00Z',
        },
        {
          id: 'mat-2',
          boya_course_id: 'b1',
          school_id: 'school-a',
          attendance_tags: [{ method: 'self', stages: ['check_out'] }],
          author: { is_viewer: false, anonymous: false, display_name: 'B' },
          state: 'published',
          revision: 1,
          created_at: '2026-12-01T00:00:00Z',
        },
      ],
      next: '',
    })

    mountWithRouter(BoyaCourseDetailView, { id: 'b1' })
    await vi.waitFor(() => {
      expect(host.querySelectorAll('article.card')).toHaveLength(2)
    })

    const reportBtns = host.querySelectorAll<HTMLButtonElement>(`button[aria-label="${i18n.global.t('community.detail.report')}"]`)
    expect(reportBtns).toHaveLength(2)

    // Open report for mat-1 and trigger uncertain failure (network TypeError)
    reportBtns[0]!.click()
    await flush()
    const textarea = host.querySelector<HTMLTextAreaElement>('#boya-report-form textarea')!
    textarea.value = 'Invalid QR'
    textarea.dispatchEvent(new Event('input'))
    await flush()

    mocks.communityApi.reportBoyaMaterial.mockRejectedValueOnce(new ApiError('network', true))
    host.querySelector<HTMLFormElement>('#boya-report-form')!.dispatchEvent(new Event('submit'))
    await vi.waitFor(() => expect(mocks.communityApi.reportBoyaMaterial).toHaveBeenCalledTimes(1))
    await flush()

    // Submit button must be disabled while uncertain
    const submitBtn = host.querySelector<HTMLButtonElement>('#boya-report-form button[type="submit"]')!
    expect(submitBtn.disabled).toBe(true)

    reportBtns[1]!.click()
    await flush()
    expect(submitBtn.disabled).toBe(false)
    expect(host.querySelector('#boya-report-form .notice-warning')).toBeNull()
    textarea.value = 'Another material'
    textarea.dispatchEvent(new Event('input'))
    mocks.communityApi.reportBoyaMaterial.mockResolvedValueOnce({ id: 'rep-2' })
    textarea.form!.dispatchEvent(new Event('submit'))
    await flush()
    expect(mocks.communityApi.reportBoyaMaterial.mock.calls[1]![1]).toBe('mat-2')
    reportBtns[0]!.click()
    await flush()
    mocks.communityApi.reportBoyaMaterial.mockResolvedValueOnce({ id: 'rep-1', revision: 1 })
    const retryBtn = host.querySelector<HTMLButtonElement>('#boya-report-form .notice-warning button')!
    retryBtn.click()
    await vi.waitFor(() => expect(mocks.communityApi.reportBoyaMaterial).toHaveBeenCalledTimes(3))

    expect(mocks.communityApi.reportBoyaMaterial.mock.calls[0]![1]).toBe('mat-1')
    expect(mocks.communityApi.reportBoyaMaterial.mock.calls[2]).toEqual(mocks.communityApi.reportBoyaMaterial.mock.calls[0])
    expect(mocks.communityApi.reportBoyaMaterial.mock.calls[2]![2]).toEqual({ reason: 'Invalid QR', category: 'other' })
  })

  it('CommunityPostView locks submit and status select while mutations are uncertain', async () => {
    mocks.communityApi.getPost.mockResolvedValue({
      id: 'post-1',
      school_id: 'school-a',
      zone: 'mutual_aid',
      channel: 'boya',
      title: 'Help',
      body: 'Details',
      author: { is_viewer: true, anonymous: false, display_name: 'Owner' },
      state: 'published',
      revision: 1,
      mutual_aid: { status: 'open' },
      like_count: 0,
      collect_count: 0,
      comment_count: 0,
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
    })
    mocks.communityApi.listComments.mockResolvedValue({ items: [], next: '' })

    mountWithRouter(CommunityPostView, { id: 'post-1' })
    await vi.waitFor(() => {
      expect(host.querySelector('.community-status-select')).toBeTruthy()
    })

    // 1. statusMutation uncertain disables AppSelect
    mocks.communityApi.updatePost.mockRejectedValueOnce(new ApiError('network', true))
    const select = host.querySelector<HTMLSelectElement>('select.community-status-select')!
    select.value = 'completed'
    select.dispatchEvent(new Event('change'))
    await vi.waitFor(() => expect(mocks.communityApi.updatePost).toHaveBeenCalledTimes(1))
    await flush()
    expect(select.disabled).toBe(true)

    // 2. commentMutation uncertain disables comment submit button
    const commentBox = host.querySelector<HTMLTextAreaElement>('textarea.community-comment-box')!
    commentBox.value = 'First comment'
    commentBox.dispatchEvent(new Event('input'))
    await flush()
    const commentForm = commentBox.closest('form')!
    mocks.communityApi.createComment.mockRejectedValueOnce(new ApiError('network', true))
    commentForm.dispatchEvent(new Event('submit'))
    await vi.waitFor(() => expect(mocks.communityApi.createComment).toHaveBeenCalledTimes(1))
    await flush()
    const commentSubmit = commentForm.querySelector<HTMLButtonElement>('button[type="submit"]')!
    expect(commentSubmit.disabled).toBe(true)

    // 3. reportMutation uncertain disables report submit button
    const reportBtn = host.querySelector<HTMLButtonElement>(`button[aria-label="${i18n.global.t('community.detail.report')}"]`)
      ?? Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.includes(i18n.global.t('community.detail.report')))!
    reportBtn.click()
    await flush()
    const reportReason = host.querySelector<HTMLTextAreaElement>('#community-report-form textarea')!
    reportReason.value = 'Spam'
    reportReason.dispatchEvent(new Event('input'))
    await flush()
    mocks.communityApi.reportPost.mockRejectedValueOnce(new ApiError('network', true))
    host.querySelector<HTMLFormElement>('#community-report-form')!.dispatchEvent(new Event('submit'))
    await vi.waitFor(() => expect(mocks.communityApi.reportPost).toHaveBeenCalledTimes(1))
    await flush()
    const reportSubmit = host.querySelector<HTMLButtonElement>('#community-report-form button[type="submit"]')!
    expect(reportSubmit.disabled).toBe(true)
  })
})
