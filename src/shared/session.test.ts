// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import sessionContract from '../../contracts/session.openapi.json'
import { schemaOf } from './api/schema'
import { refreshUnread, unreadCount } from '../features/notifications/unread'
import { toggleCompare, compareList } from '../features/search/compare'
import { favoriteOf, rememberFavorite } from '../features/favorites/state'
import { sessionFetch } from './api/transport'
import { createApp, h, nextTick, ref } from 'vue';
import { createI18n } from 'vue-i18n';
import SessionNotice from './ui/SessionNotice.vue';
import { createSessionStore, sessionKey, takeSignOutNotice } from './session'
import { createAccessStore } from '../features/account/access'

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })
const logoutSchema = sessionContract.paths['/api/v1/auth/logout'].post.responses['200'].content['application/json'].schema
const parseLogout = schemaOf<{ signed_out: boolean; upstream_ended?: boolean }>({ Logout: logoutSchema }, 'Logout')
const previousUnread = {
  count: 3,
  by_box: { interaction: 3, review: 0, verification: 0, system: 0 },
  by_type: { interaction: 3, business: 0, security: 0, account: 0 },
}
const session = { authenticated: true, content_school_id: 'school', profile: { id: '00000000-0000-4000-8000-000000000001', nickname: 'A', nickname_required: false, bio: '', visibility: { school: true, badge: true, department: true, grade: false, reviews: true, resources: true }, group_card_consent: { school: false, grade: false, department: false, name: false, student_id: false, gender: false, nickname: false }, revision: 1 }, csrf_token: 'a'.repeat(43), phone_bound: false, administrator: false, expires_at: '2030-01-01T00:00:00Z', consent_required: false }

describe('application session', () => {
  it('reloads the verification summary when the account changes during revalidation', async () => {
    let id = session.profile.id
    let school = session.content_school_id
    const account = createSessionStore(async () => Response.json({ ...session, content_school_id: school, profile: { ...session.profile, id } }))
    const summary = (verified: boolean) => Response.json({
      identity_verified: verified, campus_eligibility: false, teacher_verified: false,
      evaluated_at: '2026-01-01T00:00:00Z', next_evaluation_at: null, revision: 1,
    })
    let finish!: (value: Response) => void
    const next = new Promise<Response>(resolve => { finish = resolve })
    const reads: Array<{ account: string; school: string | null }> = []
    const access = createAccessStore(async input => {
      const url = new URL(String(input), window.location.origin)
      if (url.pathname !== '/api/v1/verification/summary') return Response.json([])
      reads.push({ account: id, school: url.searchParams.get('school_id') })
      return id === session.profile.id ? summary(true) : next
    }, account)
    await account.reload()
    await vi.waitFor(() => expect(access.summary.value?.identity_verified).toBe(true))
    await account.reload()
    expect(reads).toEqual([{ account: id, school }])
    id = '00000000-0000-4000-8000-000000000002'
    school = 'other-school'
    await account.reload()
    expect(reads).toEqual([
      { account: session.profile.id, school: session.content_school_id },
      { account: id, school },
    ])
    expect(access.summary.value).toBeUndefined()
    finish(summary(false))
    await vi.waitFor(() => expect(access.summary.value?.identity_verified).toBe(false))
  })
  it('clears recent pages on every sign-out path using contract-valid logout response', async () => {
    const removed: string[] = []
    const paths: string[] = []
    vi.stubGlobal('localStorage', { removeItem: (key: string) => removed.push(key) })
    vi.stubGlobal('window', { location: { assign: () => {} } })
    const body = parseLogout({ signed_out: true, upstream_ended: true })
    const store = createSessionStore(async (input) => {
      paths.push(String(input))
      return Response.json(body, { status: 200 })
    })
    await store.signOut(false)
    await store.signOut(true)
    expect(paths).toEqual(['/api/v1/auth/logout', '/api/v1/auth/logout-all'])
    expect(removed.filter(key => key === 'stuhelper.recent')).toHaveLength(2)
  })

  it('remembers which sign-out ran for one page only and ignores anything malformed', async () => {
    vi.stubGlobal('window', { location: { assign: () => {} } })
    const store = createSessionStore(async () => Response.json({ signed_out: true, upstream_ended: true }))
    await store.signOut(true)
    expect(takeSignOutNotice()).toEqual({ scope: 'all', upstreamEnded: true })
    expect(takeSignOutNotice()).toBeUndefined()
    for (const raw of ['{', '{"scope":"other","upstreamEnded":true}', '{"scope":"all"}', 'null']) {
      sessionStorage.setItem('stuhelper.signedOut', raw)
      expect(takeSignOutNotice()).toBeUndefined()
    }
  })

  it('clears the current account but reports all-device sign-out as unconfirmed after a 401', async () => {
    const store = createSessionStore(async (_input, init) => init?.method === 'POST'
      ? Response.json({ code: 'unauthenticated' }, { status: 401 })
      : Response.json(session))
    await store.reload()
    await refreshUnread(async () => previousUnread, true)
    expect(unreadCount.value).toBe(3)
    const assign = vi.fn()
    vi.stubGlobal('window', { location: { assign } })

    await store.signOut(true)

    expect(store.state.value).toBe('guest')
    expect(store.session.value).toBeNull()
    expect(unreadCount.value).toBeUndefined()
    expect(takeSignOutNotice()).toEqual({ scope: 'allUnconfirmed' })
    expect(takeSignOutNotice()).toBeUndefined()
    expect(assign).toHaveBeenCalledExactlyOnceWith('/')
  })

  it('forgets saved return filters and unread counts when the current session ends', async () => {
    const store = createSessionStore(vi.fn<typeof fetch>())
    sessionStorage.setItem('stuhelper.returnFilters', JSON.stringify({ path: '/courses', filters: { q: 'previous search' } }))
    await refreshUnread(async () => previousUnread, true)
    expect(unreadCount.value).toBe(3)
    store.invalidate()
    expect(sessionStorage.getItem('stuhelper.returnFilters')).toBeNull()
    expect(unreadCount.value).toBeUndefined()
  })

  it.each([200, 401, 403])('clears account data on logout response %i while preserving appearance', async status => {
    const store = createSessionStore(async () => status === 200
      ? Response.json({ signed_out: true, upstream_ended: false })
      : new Response(null, { status }))
    localStorage.setItem('stuhelper.recent', 'private')
    localStorage.setItem('stuhelper.theme', 'dark')
    sessionStorage.setItem('stuhelper.folder.course', 'private')
    rememberFavorite('course', 'test', null)
    toggleCompare('course', 'test')
    vi.stubGlobal('window', { location: { assign: () => {} } })
    if (status === 403) await expect(store.signOut(false)).rejects.toMatchObject({ status: 403 })
    else {
      await store.signOut(false)
      expect(takeSignOutNotice()).toEqual({ scope: 'device', upstreamEnded: false })
    }
    await nextTick()
    expect(store.state.value).toBe('guest')
    expect(localStorage.getItem('stuhelper.recent')).toBeNull()
    expect(localStorage.getItem('stuhelper.compare')).toBeNull()
    expect(compareList.course).toEqual([])
    expect(favoriteOf('course', 'test')).toBeUndefined()
    expect(sessionStorage.getItem('stuhelper.folder.course')).toBeNull()
    expect(localStorage.getItem('stuhelper.theme')).toBe('dark')
  })

  it('adds the session-bound CSRF value on writes only and stays same-origin', async () => {
    vi.stubGlobal('window', { location: { href: 'https://app.example/', origin: 'https://app.example' } })
    vi.stubGlobal('document', { cookie: 'other=1; stuhelper_csrf=current-csrf' })
    const received: RequestInit[] = []
    vi.stubGlobal('fetch', function (this: unknown, _input: RequestInfo | URL, init?: RequestInit) {
      expect(this).toBeUndefined()
      received.push(init ?? {})
      return Promise.resolve(Response.json({}))
    })
    await sessionFetch('/api/v1/profiles/me', { method: 'PUT' })
    await sessionFetch('/api/v1/auth/session')
    expect(new Headers(received[0]?.headers).get('X-CSRF-Token')).toBe('current-csrf')
    expect(new Headers(received[1]?.headers).get('X-CSRF-Token')).toBeNull()
    expect(received[0]?.credentials).toBe('same-origin')
    expect(() => sessionFetch('https://external.example/', { method: 'POST' })).toThrow('session_origin_mismatch')
  })

  it('distinguishes a guest from an unavailable or malformed session', async () => {
    vi.useFakeTimers();
    const responses = [Response.json({ code: 'unauthenticated' }, { status: 401 }), Response.json({}, { status: 503 }), Response.json({ ...session, profile: { ...session.profile, revision: '1' } }), Response.json(session)]
    const store = createSessionStore(async () => responses.shift() ?? Response.json({}, { status: 500 }))
    await Promise.all([store.reload(), vi.advanceTimersByTimeAsync(8000)])
    expect(store.state.value).toBe('guest')
    await Promise.all([store.reload(), vi.advanceTimersByTimeAsync(8000)])
    expect(store.state.value).toBe('error')
    await Promise.all([store.reload(), vi.advanceTimersByTimeAsync(8000)])
    expect(store.state.value).toBe('error')
    await Promise.all([store.reload(), vi.advanceTimersByTimeAsync(8000)])
    expect(store.state.value).toBe('member')
    expect(store.session.value?.profile.nickname).toBe('A')
  })

  it('discards a late profile response after changing accounts or returning to the original', async () => {
    for (const returnToOriginal of [false, true]) {
      let finish!: (response: Response) => void
      const request = new Promise<Response>(resolve => { finish = resolve })
      let active = session
      const store = createSessionStore(async (_input, init) => init?.method === 'PUT' ? request : Response.json(active))
      await store.reload()

      const pending = store.saveProfile({ nickname: 'Old edit', revision: 1 }, 'previous-account')
      const other = { ...session.profile, id: '00000000-0000-4000-8000-000000000002', nickname: 'Current account' }
      active = { ...session, profile: other }
      await store.reload()
      if (returnToOriginal) {
        active = { ...session, profile: { ...session.profile, nickname: 'Current edit', revision: 3 } }
        await store.reload()
      }
      finish(Response.json({ ...session.profile, nickname: 'Old edit', revision: 2 }))

      expect(await pending).toBeUndefined()
      expect(store.session.value?.profile).toEqual(active.profile)
    }
  })

  it('updates the profile with an idempotency key and keeps the session in sync', async () => {
    const calls: RequestInit[] = []
    const store = createSessionStore(async (_input, init) => {
      calls.push(init ?? {})
      return init?.method === 'PUT' ? Response.json({ ...session.profile, nickname: 'B', revision: 2 }) : Response.json(session)
    })
    await store.reload()
    await store.saveProfile({ nickname: 'B', revision: 1 }, 'key-1')
    expect(new Headers(calls[1]?.headers).get('Idempotency-Key')).toBe('key-1')
    expect(store.session.value?.profile).toEqual({ ...session.profile, nickname: 'B', revision: 2 })
  })
})


describe('session availability backoff', () => {
  it('coalesces 25 failures, waits with bounded backoff and preserves the signed-in snapshot', async () => {
    vi.useFakeTimers();
    let unavailable = false;
    const fetcher = vi.fn(async () => unavailable ? Response.json({}, { status: 503 }) : Response.json(session));
    const store = createSessionStore(fetcher);
    await store.reload();
    unavailable = true;
    await Promise.all(Array.from({ length: 25 }, () => store.reload()));
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(store.unavailable.value).toBe(true);
    expect(store.state.value).toBe('member');
    expect(store.session.value?.profile.nickname).toBe('A');
    for (const delay of [1000, 2000, 4000, 8000, 8000]) {
      const before = fetcher.mock.calls.length;
      const pending = Array.from({ length: 25 }, () => store.reload());
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(fetcher).toHaveBeenCalledTimes(before);
      await vi.advanceTimersByTimeAsync(1);
      await Promise.all(pending);
      expect(fetcher).toHaveBeenCalledTimes(before + 1);
    }
    unavailable = false;
    const recovered = store.reload();
    await vi.advanceTimersByTimeAsync(8000);
    await recovered;
    expect(store.unavailable.value).toBe(false);
    expect(store.state.value).toBe('member');
  });

  it('clears the snapshot after an explicit rejection even after an outage', async () => {
    vi.useFakeTimers();
    const replies = [Response.json(session), Response.json({}, { status: 503 }), Response.json({}, { status: 401 })];
    const store = createSessionStore(async () => replies.shift() ?? Response.json({}, { status: 401 }));
    await store.reload();
    await store.reload();
    const rejected = store.reload();
    await vi.advanceTimersByTimeAsync(1000);
    await rejected;
    expect(store.session.value).toBeNull();
    expect(store.state.value).toBe('guest');
  });
});


it('the retry component backs off and leaves an in-progress form mounted', async () => {
  vi.useFakeTimers();
  let unavailable = false;
  const fetcher = vi.fn(async () => unavailable ? Response.json({}, { status: 503 }) : Response.json(session));
  const store = createSessionStore(fetcher);
  await store.reload();
  const app = createApp({ setup() {
    const draft = ref('unsaved input');
    return () => h('div', [store.state.value === 'member' ? h('input', { value: draft.value, onInput: (event: Event) => { if (event.target instanceof HTMLInputElement) draft.value = event.target.value; } }) : null, h(SessionNotice)]);
  } });
  app.provide(sessionKey, store);
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en: { account: { unavailable: 'Account unavailable' }, common: { retry: 'Retry' }, page: { session: { unavailable: 'Account unavailable' }, common: { retry: 'Retry' } } } } }));
  const root = document.createElement('div');
  app.mount(root);
  try {
    const input = root.querySelector('input');
    unavailable = true;
    await store.reload();
    await nextTick();
    expect(root.querySelector('[role="status"]')?.textContent).toContain('Account unavailable');
    expect(root.querySelector('input')).toBe(input);
    expect(input?.value).toBe('unsaved input');
    for (let i = 0; i < 25; i++) root.querySelector('button')?.click();
    await vi.advanceTimersByTimeAsync(999);
    expect(fetcher).toHaveBeenCalledTimes(2);
    unavailable = false;
    await vi.advanceTimersByTimeAsync(1);
    await nextTick();
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(root.querySelector('[role="status"]')).toBeNull();
    expect(root.querySelector('input')).toBe(input);
  } finally { app.unmount(); }
});


it('does not restore a session when an in-flight check completes after a 401', async () => {
 let finish: ((value: Response) => void) | undefined;
 const fetcher = vi.fn(() => new Promise<Response>((resolve) => { finish = resolve; }));
 const store = createSessionStore(fetcher);
 const pending = store.reload();
 store.invalidate();
 finish?.(Response.json(session));
 await pending;
 expect(store.state.value).toBe('guest');
 expect(store.session.value).toBeNull();
 expect(fetcher).toHaveBeenCalledOnce();
});
