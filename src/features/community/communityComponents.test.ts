// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref, type App, type Slots } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { VueQueryPlugin } from '@tanstack/vue-query'
import { HttpClient } from '@stuhelper/sdk/transport'
import { i18n } from '../../app/i18n'
import { createWebQueryClient, queryKeys, staleTimes } from '../../shared/query'
import { ApiError } from '../../shared/api/errors'

const capabilitySet = ref(new Set<string>(['community.posts.read', 'community.posts.write', 'media.files']))
const campusId = ref('school-a')
const queryScope = ref({ principalId: 'user-1', schoolId: 'school-a' })

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  httpBlob: vi.fn<(path: string, limit: number, opts?: { signal?: AbortSignal }) => Promise<Blob>>(),
  uploadCommunityImage: vi.fn(),
  processBoyaAttachment: vi.fn(),
  communityApi: {
    getPost: vi.fn(),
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
    uploadCommunityImage: (...args: unknown[]) => mocks.uploadCommunityImage(...args),
  }
})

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

  it('CommunityImage sets bounded gcTime=staleTimes.feed and resets open/decodeFailed when refId changes', async () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    const queryClient = createWebQueryClient()
    mocks.httpBlob.mockResolvedValueOnce(new Blob(['img-1'], { type: 'image/png' }))
    mocks.httpBlob.mockResolvedValueOnce(new Blob(['img-2'], { type: 'image/png' }))

    const refId = ref('ref-1')
    mountWithRouter({
      setup: () => () => h(CommunityImage, { refId: refId.value, alt: 'Attachment' }),
    }, {}, queryClient)

    await vi.waitFor(() => {
      expect(host.querySelector('button.community-thumb img')).toBeTruthy()
    })

    const cachedQuery = queryClient.getQueryCache().find({
      queryKey: queryKeys.community.media(queryScope.value, 'ref-1'),
      exact: true,
    })
    expect(cachedQuery?.options.gcTime).toBe(staleTimes.feed)

    // Open lightbox and simulate an image decode error
    host.querySelector<HTMLButtonElement>('button.community-thumb')!.click()
    await flush()
    expect(host.querySelector('[data-sheet-dialog]')?.getAttribute('data-open')).toBe('true')

    host.querySelector<HTMLImageElement>('button.community-thumb img')!.dispatchEvent(new Event('error'))
    await flush()
    expect(host.querySelector('button.community-thumb')?.classList.contains('failed')).toBe(true)

    // Changing refId resets open=false and decodeFailed=false
    refId.value = 'ref-2'
    await flush()
    expect(host.querySelector('[data-sheet-dialog]')?.getAttribute('data-open')).toBe('false')
    expect(host.querySelector('button.community-thumb')?.classList.contains('failed')).toBe(false)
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
    mocks.uploadCommunityImage.mockImplementationOnce(async (_http, _f, _p, opts) => {
      firstKeys.push(opts)
      throw new ApiError('upload_paused')
    })
    selectFile()
    await vi.waitFor(() => expect(mocks.uploadCommunityImage).toHaveBeenCalledTimes(1))
    await flush()

    // Attempt 2 retries same file -> reuses identical (createKey, contentKey)
    mocks.uploadCommunityImage.mockImplementationOnce(async (_http, _f, _p, opts) => {
      firstKeys.push(opts)
      return 'media-ver-1'
    })
    selectFile()
    await vi.waitFor(() => expect(mocks.uploadCommunityImage).toHaveBeenCalledTimes(2))
    await flush()

    expect(firstKeys[0]?.createKey).toBeTruthy()
    expect(firstKeys[1]?.createKey).toBe(firstKeys[0]?.createKey)
    expect(firstKeys[1]?.contentKey).toBe(firstKeys[0]?.contentKey)

    // In-flight upload aborts when drawer closes and when school switches
    let capturedSignal!: AbortSignal
    mocks.uploadCommunityImage.mockImplementationOnce((_http, _f, _p, opts) => new Promise((_resolve, reject) => {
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
    mocks.uploadCommunityImage.mockImplementationOnce((_http, _f, _p, opts) => new Promise((_resolve, reject) => {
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

    // Test useBoyaAttachments without media.files: QR decode succeeds, raw image fallback does not call uploadCommunityImage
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

    mocks.processBoyaAttachment.mockResolvedValueOnce({ kind: 'qr', qrPayload: 'https://boya.example/qr' })
    await api.onSelectSlotFile('check_in', makeEvent(file))
    expect(api.checkInSlot.value).toEqual({ kind: 'qr', qrPayload: 'https://boya.example/qr' })
    expect(mocks.uploadCommunityImage).not.toHaveBeenCalled()

    mocks.processBoyaAttachment.mockResolvedValueOnce({ kind: 'image', file, previewUrl: 'blob:p-no-media' })
    await api.onSelectSlotFile('check_out', makeEvent(file))
    expect(api.checkOutSlot.value).toBeNull()
    expect(api.uploadError.value).toBeTruthy()
    expect(mocks.uploadCommunityImage).not.toHaveBeenCalled()

    // Enable media.files and test signal propagation, clearSlot abort, school-switch abort, and key reuse
    capabilitySet.value = new Set(['community.posts.read', 'community.posts.write', 'media.files'])
    await flush()

    const seenOpts: Array<{ createKey?: string; contentKey?: string; signal?: AbortSignal }> = []
    mocks.processBoyaAttachment.mockResolvedValue({ kind: 'image', file, previewUrl: 'blob:p1' })
    mocks.uploadCommunityImage
      .mockImplementationOnce(async (_h, _f, _p, opts) => {
        seenOpts.push(opts)
        throw new ApiError('upload_paused')
      })
      .mockImplementationOnce(async (_h, _f, _p, opts) => {
        seenOpts.push(opts)
        return 'media-boya-1'
      })

    api.clearSlot('check_in')
    await api.onSelectSlotFile('check_in', makeEvent(file))
    expect(api.checkInSlot.value).toBeNull()
    await api.onSelectSlotFile('check_in', makeEvent(file))
    expect(api.checkInSlot.value).toMatchObject({ kind: 'image', id: 'media-boya-1' })
    expect(seenOpts[1]?.createKey).toBe(seenOpts[0]?.createKey)
    expect(seenOpts[1]?.contentKey).toBe(seenOpts[0]?.contentKey)
    expect(mocks.processBoyaAttachment.mock.calls[0]?.[1]?.signal).toBeTruthy()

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

  it('BoyaCourseDetailView snapshots reportMaterialId in payload and locks submit while uncertain', async () => {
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

    // Even if user clicks report on mat-2 (changing reportMaterialId), retrying the uncertain mutation targets mat-1
    reportBtns[1]!.click()
    await flush()
    expect(submitBtn.disabled).toBe(true)

    mocks.communityApi.reportBoyaMaterial.mockResolvedValueOnce({ id: 'rep-1', revision: 1 })
    const retryBtn = host.querySelector<HTMLButtonElement>('#boya-report-form .notice-warning button')!
    retryBtn.click()
    await vi.waitFor(() => expect(mocks.communityApi.reportBoyaMaterial).toHaveBeenCalledTimes(2))

    expect(mocks.communityApi.reportBoyaMaterial.mock.calls[0]![1]).toBe('mat-1')
    expect(mocks.communityApi.reportBoyaMaterial.mock.calls[1]![1]).toBe('mat-1')
    expect(mocks.communityApi.reportBoyaMaterial.mock.calls[1]![2]).toEqual({ reason: 'Invalid QR', category: 'other' })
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
