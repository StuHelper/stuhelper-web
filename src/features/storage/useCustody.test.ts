// @vitest-environment happy-dom
import { createApp, h, nextTick } from 'vue';
import { VueQueryPlugin } from '@tanstack/vue-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CustodyError, type CustodyBinding, type CustodyRequest } from '@stuhelper/sdk/domains/storage';
import { createWebQueryClient } from '../../shared/query';
import { custodyWriteTimeoutCeilingMs, createWebCustodyClient } from '../../shared/session';
import { pollDelays } from './polling';
import { useCustody } from './useCustody';
const item: CustodyBinding = { id: 'fixture-id', adapter: 'bhpan', revision: 1, state: 'ready', authorization_expires_at: '2030-01-01T00:00:00Z', request_id: 'fixture-request', last_error: '' };
const body: CustodyRequest = { adapter: 'bhpan', credential: { username: 'fixture', password: 'test-only-secret' }, consent: { accepted: true, version: 'v1', digest: 'a'.repeat(64) }, until: item.authorization_expires_at };
const disposals: (() => void)[] = [];
afterEach(() => { for (const f of disposals.splice(0)) f(); });
async function settle() { for (let n = 0; n < 10; n++) await Promise.resolve(); await nextTick(); }
function fixture() { return { remove: vi.fn(), list: vi.fn().mockResolvedValue({ items: [item], next_cursor: '' }), policy: vi.fn().mockResolvedValue({ version: 'v1', digest: 'a'.repeat(64), url: 'https://example.invalid', max_term_seconds: 86400 }), submit: vi.fn().mockResolvedValue(item), resume: vi.fn().mockResolvedValue(item), requestStatus: vi.fn().mockResolvedValue(item) }; }
function mount(api: Parameters<typeof useCustody>[1], admin = false) {
  let model: ReturnType<typeof useCustody> | undefined;
  const app = createApp({ setup() { model = useCustody(admin, api); return () => h('div'); } })
    .use(VueQueryPlugin, { queryClient: createWebQueryClient() });
  app.mount(document.createElement('div')); disposals.push(() => app.unmount());
  if (!model) throw new Error('fixture failed'); return model;
}
describe('custody request lifecycle', () => {
  it('keeps only an ID after an uncertain submission and recovers by lookup', async () => {
    const api = fixture(); api.submit.mockRejectedValueOnce(new CustodyError('network', true));
    const model = mount(api); await settle(); await model.submit(body);
    const key = model.recovery.value?.key;
    expect(key).toBeTruthy(); expect(Object.keys(model.recovery.value ?? {})).toEqual(['key']);
    expect(JSON.stringify(model.recovery.value)).not.toContain('test-only-secret');
    await model.submit(body); expect(api.submit).toHaveBeenCalledTimes(1);
    await model.recover(); expect(api.requestStatus).toHaveBeenCalledWith(key, expect.any(AbortSignal));
    expect(model.recovery.value).toBeNull(); expect(api.submit).toHaveBeenCalledTimes(1);
  });
  it('clears private data immediately after permission is revoked', async () => {
    const api = fixture(), model = mount(api); await settle(); api.submit.mockRejectedValue(new CustodyError('forbidden'));
    await model.submit(body); expect(model.data.value).toBeNull(); expect(model.recovery.value).toBeNull(); expect(model.error.value).toBe('forbidden');
  });
  it('limits administrators to recovery and ignores stale reads', async () => {
    const api = fixture(); let finish: ((value: { items: CustodyBinding[]; next_cursor: string }) => void) | undefined;
    api.list.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockRejectedValueOnce(new CustodyError('unauthenticated'));
    const model = mount(api, true); await model.reload(); finish?.({ items: [item], next_cursor: '' }); await settle();
    await model.submit(body); expect(api.submit).not.toHaveBeenCalled(); expect(api.policy).not.toHaveBeenCalled(); expect(model.data.value).toBeNull();
  });
  it('prevents simultaneous mutations and clears recovery state on disposal', async () => {
    const api = fixture(); let finish: ((value: CustodyBinding) => void) | undefined;
    api.resume.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const model = mount(api, true); await settle(); const visible = model.data.value?.items[0]; if (!visible) throw new Error("missing fixture"); const task = model.resume(visible); await model.resume(visible);
    expect(api.resume).toHaveBeenCalledTimes(1); disposals.pop()?.(); finish?.(item); await task;
    expect(model.data.value).toBeNull(); expect(model.recovery.value).toBeNull();
  });
});
describe('custody status refresh', () => {
  afterEach(() => { vi.useRealTimers(); });
  it('ignores a late poll after a mutation and its full reload', async () => {
    vi.useFakeTimers();
    const api = fixture(), pending = { items: [{ ...item, state: 'pending' }], next_cursor: '' };
    let finish: ((result: typeof pending) => void) | undefined;
    const late = new Promise<typeof pending>(resolve => { finish = resolve; });
    api.list.mockResolvedValueOnce(pending).mockReturnValueOnce(late);
    const model = mount(api); await settle();
    await vi.advanceTimersByTimeAsync(3_000);
    await model.resume(item);
    finish?.(pending); await settle();
    expect(api.list.mock.calls[1]?.[0].aborted).toBe(true);
    expect(model.data.value?.items[0]?.state).toBe('ready');
    await vi.advanceTimersByTimeAsync(60_000); expect(api.list).toHaveBeenCalledTimes(3);
  });
  it('clears pending accounts when a poll loses authorization', async () => {
    vi.useFakeTimers();
    const api = fixture();
    api.list.mockResolvedValueOnce({ items: [{ ...item, state: 'pending' }], next_cursor: '' }).mockRejectedValue(new CustodyError('unauthenticated'));
    const model = mount(api); await settle(); await vi.advanceTimersByTimeAsync(3_000);
    expect(model.data.value).toBeNull(); expect(model.error.value).toBe('unauthenticated');
    await vi.advanceTimersByTimeAsync(60_000); expect(api.list).toHaveBeenCalledTimes(2);
  });
  it('re-reads a pending account in place until the provider finishes', async () => {
    vi.useFakeTimers();
    const api = fixture(), page = (state: CustodyBinding['state']) => ({ items: [{ ...item, state }], next_cursor: '' });
    api.list.mockReset().mockResolvedValueOnce(page('pending')).mockResolvedValue(page('ready'));
    const model = mount(api); await settle();
    expect(model.data.value?.items[0]?.state).toBe('pending');
    await vi.advanceTimersByTimeAsync(pollDelays[0]); await settle();
    expect(model.data.value?.items[0]?.state).toBe('ready'); expect(api.policy).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000); expect(api.list).toHaveBeenCalledTimes(2);
  });

  it('times out custody writes at 85 seconds and requires lookup before resubmission', async () => {
    vi.useFakeTimers();
    expect(custodyWriteTimeoutCeilingMs).toBe(85_000);
    const api = fixture();
    let signal!: AbortSignal;
    api.submit.mockImplementationOnce((_key, _body, current: AbortSignal) => new Promise((_resolve, reject) => {
      signal = current;
      signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    }));
    const model = mount(api);
    await settle();
    const submission = model.submit(body);
    await vi.advanceTimersByTimeAsync(84_999);
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await submission;
    expect(signal.aborted).toBe(true);
    expect(model.recovery.value?.key).toBeTruthy();
    await model.submit(body);
    expect(api.submit).toHaveBeenCalledTimes(1);
    await model.recover();
    expect(api.requestStatus).toHaveBeenCalledTimes(1);
  });

  it('allows a 25-second synchronous provider custody write without aborting at the 20s default SDK timeout', async () => {
    vi.useFakeTimers();
    let submitted = 0;
    const fetcher: typeof fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.startsWith('/api/v1/storage/custody/policy')) {
        return Promise.resolve(new Response(JSON.stringify({ version: 'v1', digest: 'a'.repeat(64), url: 'https://example.invalid', max_term_seconds: 86400 }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
      }
      if (method === 'GET' && url.startsWith('/api/v1/storage/custody')) {
        return Promise.resolve(new Response(JSON.stringify({ items: [item], next_cursor: '' }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
      }
      if (method === 'POST' && url.startsWith('/api/v1/storage/custody')) {
        submitted += 1;
        const reqKey = new Headers(init?.headers).get('Idempotency-Key') ?? item.request_id;
        return new Promise<Response>((resolve, reject) => {
          const timer = setTimeout(() => {
            resolve(new Response(JSON.stringify({ ...item, id: reqKey, request_id: reqKey, state: 'pending' }), { status: 202, headers: { 'Content-Type': 'application/json' } }));
          }, 25_000);
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
          }, { once: true });
        });
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    };
    const custodyClient = createWebCustodyClient(fetcher);
    const model = mount(custodyClient);
    await vi.advanceTimersByTimeAsync(0);
    await settle();
    expect(model.error.value).toBeNull();
    expect(model.data.value?.items).toHaveLength(1);

    const submitTask = model.submit(body);
    await vi.advanceTimersByTimeAsync(25_000);
    await submitTask;
    await vi.advanceTimersByTimeAsync(0);
    await settle();

    expect(submitted).toBe(1);
    expect(model.error.value).toBeNull();
    expect(model.recovery.value).toBeNull();
  });
});
