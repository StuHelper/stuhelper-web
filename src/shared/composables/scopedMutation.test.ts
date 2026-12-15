// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { effectScope, watch } from 'vue'
import { deferred } from '../../../tests/deferred'
import { ApiError } from '../api/errors'
import { createWebQueryClient } from '../query'
import { useScopedMutation, useScopedQuery } from './async'

describe('Scope-bound writes', () => {
  it('blocks disposed data.set writes and keeps sensitive bodies/results out of TanStack MutationCache', async () => {
    const queryClient = createWebQueryClient()
    const scope = effectScope()
    let resolveWrite: ((val: { phone: string }) => void) | undefined
    const single = scope.run(() => useScopedQuery<{ phone: string }>(
      () => ['acct-a', 'school-1', 'test', 'phone-receipt'],
      async () => ({ phone: 'initial' }),
      { immediate: false, queryClient },
    ))!
    const write = scope.run(() => useScopedMutation({ queryClient }))!

    // Run a write with a sensitive OTP code, then unmount before settlement.
    const pending = write.run('phone:change', { phone: '13800001111', code: '998877' }, () => new Promise<{ phone: string }>((resolve) => { resolveWrite = resolve }))
    scope.stop()
    resolveWrite?.({ phone: '138****1111' })
    const receipt = await pending
    // Disposed mutation must not deliver stale receipt to caller, and disposed data.set must not write cache.
    expect(receipt).toBeUndefined()
    single.data.value = { phone: '138****1111' }
    expect(queryClient.getQueryData(['acct-a', 'school-1', 'test', 'phone-receipt'])).toBeUndefined()

    // Completed mutation on a live scope must never store request closures, bodies, or response payloads in MutationCache.
    const scope2 = effectScope()
    const write2 = scope2.run(() => useScopedMutation({ queryClient }))!
    const saved = await write2.run('phone:live', { phone: '13900002222', code: '112233' }, async () => ({ phone: '139****2222' }))
    expect(saved).toEqual({ phone: '139****2222' })
    const serialized = JSON.stringify(queryClient.getMutationCache().getAll().map((m) => ({
      vars: m.state.variables,
      data: m.state.data,
    })))
    expect(serialized).not.toContain('112233')
    expect(serialized).not.toContain('139****2222')
    expect(serialized).not.toContain('work')
    scope2.stop()
  })

  it('invalidates the origin after an in-flight write outlives its owner without returning the receipt', async () => {
    const queryClient = createWebQueryClient()
    const scope = effectScope()
    const started = deferred<void>()
    const response = deferred<string>()
    const sent = vi.fn(() => {
      started.resolve()
      return response.promise
    })
    const key = ['anon', 'global', 'drafts']
    queryClient.setQueryData(key, ['old'])
    const write = scope.run(() => useScopedMutation({ queryClient, invalidateKeys: () => [key] }))!
    const pending = write.run('save', {}, sent)
    await started.promise
    expect(write.busy.value).toBe(true)
    await write.run('save', {}, sent)
    expect(sent).toHaveBeenCalledTimes(1)
    scope.stop()
    response.resolve('private')
    expect(await pending).toBeUndefined()
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true)
  })

  it('never fires onSuccess when unmounted before execution and isolates per-call onSuccess across failed and subsequent writes', async () => {
    const queryClient = createWebQueryClient()

    // 1. Synchronous unmount before mutationFn starts: 0 sends and 0 onSuccess calls.
    const scope1 = effectScope()
    let sends = 0
    let hookCalls = 0
    const write1 = scope1.run(() => useScopedMutation({
      queryClient,
      onSuccess: () => { hookCalls += 1 },
    }))!
    const pending = write1.run('early-dispose', {}, async () => { sends += 1; return 'ok' })
    scope1.stop()
    await pending
    expect(sends).toBe(0)
    expect(hookCalls).toBe(0)

    // 2. Failed non-uncertain write (409) clears its per-call onSuccess so a subsequent write never runs it.
    const scope2 = effectScope()
    let deletedHookRan = 0
    let appealHookRan = 0
    const write2 = scope2.run(() => useScopedMutation({ queryClient }))!
    const failedDelete = await write2.run(
      'draft:d1:delete',
      { revision: 1 },
      async () => { throw new ApiError('conflict', false, 409) },
      { onSuccess: () => { deletedHookRan += 1 } },
    )
    expect(failedDelete).toBeUndefined()
    expect(deletedHookRan).toBe(0)

    const okAppeal = await write2.run(
      'appeal:t1',
      { reason: 'ok' },
      async () => ({ id: 't1' }),
      { onSuccess: () => { appealHookRan += 1 } },
    )
    expect(okAppeal).toEqual({ id: 't1' })
    expect(deletedHookRan).toBe(0)
    expect(appealHookRan).toBe(1)
    scope2.stop()
  })

  it('preserves the original uncertain operation onSuccess across a rejected new call and isolates sequential watch(busy) writes', async () => {
    const queryClient = createWebQueryClient()

    // 1. Uncertain delete A -> new call B rejected with retry_required -> retry() runs ONLY A's onSuccess.
    const scope1 = effectScope()
    let deleteHook = 0
    let appealHook = 0
    let deleteAttempt = 0
    let appealSends = 0
    const write1 = scope1.run(() => useScopedMutation({ queryClient }))!

    const uncertainRes = await write1.run(
      'draft:a:delete',
      { revision: 1 },
      async () => {
        deleteAttempt += 1
        if (deleteAttempt === 1) throw new ApiError('network', true)
        return { id: 'a', deleted: true }
      },
      { onSuccess: () => { deleteHook += 1 } },
    )
    expect(uncertainRes).toBeUndefined()
    expect(write1.uncertain.value).toBe(true)

    const rejectedAppeal = await write1.run(
      'appeal:b',
      { reason: 'b' },
      async () => {
        appealSends += 1
        return { id: 'b' }
      },
      { onSuccess: () => { appealHook += 1 } },
    )
    expect(rejectedAppeal).toBeUndefined()
    expect(appealSends).toBe(0)
    expect(write1.error.value).toBe('retry_required')

    const retried = await write1.retry()
    expect(retried).toEqual({ id: 'a', deleted: true })
    expect(deleteHook).toBe(1)
    expect(appealHook).toBe(0)
    scope1.stop()

    // 2. Synchronous watch(busy) launching write #2 as soon as write #1 finishes must not cross results or callbacks.
    const scope2 = effectScope()
    const hooks: string[] = []
    let secondPromise: Promise<unknown> | undefined
    const write2 = scope2.run(() => {
      const m = useScopedMutation({ queryClient })
      watch(m.busy, (now, prev) => {
        if (prev && !now && !secondPromise) {
          secondPromise = m.run('second', {}, async () => 'result-2', { onSuccess: () => hooks.push('hook-2') })
        }
      }, { flush: 'sync' })
      return m
    })!

    const firstRes = await write2.run('first', {}, async () => 'result-1', { onSuccess: () => hooks.push('hook-1') })
    const secondRes = await secondPromise
    expect(firstRes).toBe('result-1')
    expect(secondRes).toBe('result-2')
    expect(hooks).toEqual(['hook-1', 'hook-2'])
    scope2.stop()

    // 3. Same-signature run() replay while uncertain must keep the original onSuccess, body, and key.
    const scope3 = effectScope()
    const replayedHooks: string[] = []
    const observedBodies: { revision: number; key: string }[] = []
    let replayAttempt = 0
    const write3 = scope3.run(() => useScopedMutation({ queryClient }))!

    const firstUncertain = await write3.run(
      'draft:d9:delete',
      { revision: 1 },
      async (body, key) => {
        replayAttempt += 1
        observedBodies.push({ revision: body.revision, key })
        if (replayAttempt === 1) throw new ApiError('network', true)
        return { id: 'd9', rev: body.revision }
      },
      { onSuccess: () => replayedHooks.push('orig-hook') },
    )
    expect(firstUncertain).toBeUndefined()
    expect(write3.uncertain.value).toBe(true)

    // Replay via run() with the exact same signature and a different body/callback.
    const sameSigReplay = await write3.run(
      'draft:d9:delete',
      { revision: 2 },
      async () => ({ id: 'd9', rev: 2 }),
      { onSuccess: () => replayedHooks.push('second-should-not-run') },
    )
    expect(sameSigReplay).toEqual({ id: 'd9', rev: 1 })
    expect(observedBodies).toHaveLength(2)
    expect(observedBodies[0]?.revision).toBe(1)
    expect(observedBodies[1]?.revision).toBe(1)
    expect(observedBodies[1]?.key).toBe(observedBodies[0]?.key)
    expect(replayedHooks).toEqual(['orig-hook'])
    scope3.stop()
  })
})
