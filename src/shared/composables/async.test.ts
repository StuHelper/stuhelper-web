// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import { ApiError } from '../api/errors'
import { createWebQueryClient } from '../query'
import { useScopedInfiniteQuery, useScopedQuery } from './async'

describe('TanStack Vue Query scoped loaders (useScopedQuery / useScopedInfiniteQuery)', () => {
  it('ends pagination when a cursor returns to an earlier page', async () => {
    const queryClient = createWebQueryClient()
    const scope = effectScope()
    const cursors: string[] = []
    const paged = scope.run(() => useScopedInfiniteQuery(
      () => ['member', 'school', 'cyclic-list'],
      async (cursor) => {
        cursors.push(cursor)
        return { items: [cursor || 'first'], next: cursor === 'a' ? 'b' : 'a' }
      },
      { immediate: false, queryClient },
    ))!
    await paged.reload()
    await paged.loadMore()
    await paged.loadMore()
    expect(paged.next.value).toBe('')
    await paged.loadMore()
    expect(cursors).toEqual(['', 'a', 'b'])
    expect(paged.items.value).toEqual(['first', 'a', 'b'])
    scope.stop()
  })

  it('restarts a versioned directory after a stale cursor without appending old rows', async () => {
    const queryClient = createWebQueryClient()
    const scope = effectScope()
    const cursors: string[] = []
    const paged = scope.run(() => useScopedInfiniteQuery(
      (s) => [s.principalId ?? 'anon', s.schoolId ?? 'global', 'test', 'reset-conflict'],
      async (cursor) => {
        cursors.push(cursor)
        if (cursor) throw new ApiError('conflict', false, 409)
        return cursors.length === 1 ? { items: ['old'], next: 'stale' } : { items: ['new'], next: '' }
      },
      { resetOnConflict: true, immediate: false, queryClient },
    ))!
    await paged.reload()
    await paged.loadMore()
    expect(cursors).toEqual(['', 'stale', ''])
    expect(paged.items.value).toEqual(['new'])
    expect(paged.status.value).toBe('ready')
    expect(paged.next.value).toBe('')
    scope.stop()
  })

  it('does not loop when the first page also rejects a reset', async () => {
    const queryClient = createWebQueryClient()
    const scope = effectScope()
    let reads = 0
    const paged = scope.run(() => useScopedInfiniteQuery(
      (s) => [s.principalId ?? 'anon', s.schoolId ?? 'global', 'test', 'no-loop'],
      async () => {
        if (++reads > 1) throw new ApiError('conflict', false, 409)
        return { items: ['old'], next: 'stale' }
      },
      { resetOnConflict: true, immediate: false, queryClient },
    ))!
    await paged.reload()
    await paged.loadMore()
    expect(reads).toBe(3)
    expect(paged.items.value).toEqual([])
    expect(paged.status.value).toBe('error')
    scope.stop()
  })

  it('appends pages and keeps shown rows when the next page fails', async () => {
    const queryClient = createWebQueryClient()
    const scope = effectScope()
    let fail = false
    const paged = scope.run(() => useScopedInfiniteQuery(
      (s) => [s.principalId ?? 'anon', s.schoolId ?? 'global', 'test', 'append'],
      async (cursor) => {
        if (fail) throw new ApiError('network')
        return cursor ? { items: [3], next: '' } : { items: [1, 2], next: 'c2' }
      },
      { immediate: false, queryClient },
    ))!
    await paged.reload()
    expect(paged.items.value).toEqual([1, 2])
    fail = true
    await paged.loadMore()
    expect(paged.items.value).toEqual([1, 2])
    expect(paged.error.value).toBe('network')
    fail = false
    await paged.loadMore()
    expect(paged.items.value).toEqual([1, 2, 3])
    expect(paged.next.value).toBe('')
    scope.stop()
  })

  it('clears private rows and their cursor on HTTP denial regardless of the business code', async () => {
    const responses = [[401, 'billing_unauthenticated'], [403, 'billing_forbidden'], [403, 'school_restricted']] as const
    for (const [status, code] of responses) {
      const queryClient = createWebQueryClient()
      const scope = effectScope()
      const paged = scope.run(() => useScopedInfiniteQuery(
        (s) => [s.principalId ?? 'anon', s.schoolId ?? 'global', 'test', 'deny', status, code],
        async (cursor) => {
          if (cursor) throw new ApiError(code, false, status)
          return { items: ['private order'], next: 'more' }
        },
        { immediate: false, queryClient },
      ))!
      await paged.reload()
      expect(paged.items.value).toEqual(['private order'])
      await paged.loadMore()
      expect(paged.items.value).toEqual([])
      expect(paged.next.value).toBe('')
      expect(paged.error.value).toBe(code)
      expect(queryClient.getQueryData(['anon', 'global', 'test', 'deny', status, code])).toBeUndefined()
      scope.stop()
    }
  })

  it('clears private rows when access is revoked', async () => {
    const queryClient = createWebQueryClient()
    const scope = effectScope()
    let denied = false
    const paged = scope.run(() => useScopedInfiniteQuery(
      (s) => [s.principalId ?? 'anon', s.schoolId ?? 'global', 'test', 'revoked'],
      async () => {
        if (denied) throw new ApiError('forbidden')
        return { items: ['private'], next: 'more' }
      },
      { immediate: false, queryClient },
    ))!
    await paged.reload()
    denied = true
    await paged.loadMore()
    expect(paged.items.value).toEqual([])
    scope.stop()
  })

  it('keeps authorized rows on a transient background failure and clears them on revocation', async () => {
    const queryClient = createWebQueryClient()
    const scope = effectScope()
    const key = ['member', 'school', 'background-list']
    let failure: ApiError | undefined
    const list = scope.run(() => useScopedInfiniteQuery(() => key, async () => {
      if (failure) throw failure
      return { items: ['private'], next: 'cursor' }
    }, { keepRows: true, queryClient }))!
    try {
      await list.query.suspense()
      failure = new ApiError('network')
      await queryClient.invalidateQueries({ queryKey: key })
      expect(list.items.value).toEqual(['private'])
      expect(list.error.value).toBe('network')
      failure = new ApiError('unauthenticated', false, 401)
      await queryClient.invalidateQueries({ queryKey: key })
      expect(list.items.value).toEqual([])
      expect(list.next.value).toBe('')
      expect(queryClient.getQueryData(key)).toBeUndefined()
    } finally {
      scope.stop()
    }
  })

  it('keeps the previous rows while a reload is in flight and clears them when it fails', async () => {
    const queryClient = createWebQueryClient()
    const scope = effectScope()
    const pending: { resolve: (value: { items: string[]; next: string }) => void; reject: (failure: unknown) => void }[] = []
    const paged = scope.run(() => useScopedInfiniteQuery<string>(
      (s) => [s.principalId ?? 'anon', s.schoolId ?? 'global', 'test', 'keep-rows'],
      () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
      { keepRows: true, immediate: false, queryClient },
    ))!
    const first = paged.reload()
    expect(paged.refreshing.value).toBe(false)
    pending[0]?.resolve({ items: ['old'], next: 'old-cursor' })
    await first
    const second = paged.reload()
    expect(paged.items.value).toEqual(['old'])
    expect(paged.refreshing.value).toBe(true)
    expect(paged.next.value).toBe('')
    pending[1]?.resolve({ items: ['new'], next: '' })
    await second
    expect(paged.items.value).toEqual(['new'])
    expect(paged.refreshing.value).toBe(false)
    const third = paged.reload()
    expect(paged.items.value).toEqual(['new'])
    pending[2]?.reject(new ApiError('network'))
    await third
    expect(paged.items.value).toEqual([])
    expect(paged.status.value).toBe('error')
    expect(paged.refreshing.value).toBe(false)
    scope.stop()
  })

  it('ignores a stale response after a newer load', async () => {
    const queryClient = createWebQueryClient()
    const scope = effectScope()
    const resolvers: ((value: string) => void)[] = []
    const value = scope.run(() => useScopedQuery(
      (s) => [s.principalId ?? 'anon', s.schoolId ?? 'global', 'test', 'stale'],
      () => new Promise<string>((resolve) => resolvers.push(resolve)),
      { immediate: false, queryClient },
    ))!
    const first = value.reload()
    const second = value.reload()
    resolvers[1]?.('new')
    await second
    resolvers[0]?.('old')
    await first
    expect(value.data.value).toBe('new')
    scope.stop()
  })

  it('clears only the denied query on background refetch and recovers on retry', async () => {
    const queryClient = createWebQueryClient()
    const scope = effectScope()
    const key = ['acct', 'school', 'detail']
    const sibling = [...key, 'other']
    let denied = false
    const value = scope.run(() => useScopedQuery(() => key, async () => {
      if (denied) throw new ApiError('school_restricted', false, 403)
      return 'private'
    }, { queryClient }))!
    try {
      await value.query.suspense()
      queryClient.setQueryData(sibling, 'sibling')
      denied = true
      await queryClient.invalidateQueries({ queryKey: key, exact: true })
      expect(value.status.value).toBe('error')
      expect(value.error.value).toBe('school_restricted')
      expect(value.data.value).toBeUndefined()
      expect(queryClient.getQueryData(key)).toBeUndefined()
      expect(queryClient.getQueryData(sibling)).toBe('sibling')
      denied = false
      await value.reload()
      expect(value.data.value).toBe('private')
      expect(value.error.value).toBe('')
    } finally {
      scope.stop()
    }
  })

  it('keeps a value during refresh when requested and clears it on denial', async () => {
    const queryClient = createWebQueryClient()
    const scope = effectScope()
    try {
      let response = Promise.resolve(2)
      const value = scope.run(() => useScopedQuery(
        (s) => [s.principalId ?? 'anon', s.schoolId ?? 'global', 'test', 'keep-data'],
        () => response,
        { keepData: true, immediate: false, queryClient },
      ))!
      await value.reload()
      response = Promise.resolve(1)
      const refresh = value.reload()
      expect(value.data.value).toBe(2)
      await refresh
      expect(value.data.value).toBe(1)
      response = Promise.reject(new ApiError('forbidden', false, 403))
      await value.reload()
      expect(value.data.value).toBeUndefined()
      expect(value.status.value).toBe('error')
      expect(queryClient.getQueryData(['anon', 'global', 'test', 'keep-data'])).toBeUndefined()
    } finally {
      scope.stop()
    }
  })

  it('overwrites denied payload in cache and never re-displays it as placeholder across filters or schools', async () => {
    const queryClient = createWebQueryClient()
    const scope = effectScope()
    try {
      const school = ref('school-a')
      const filter = ref('f1')
      let mode: 'ok' | 'deny' | 'hang' = 'ok'
      const value = scope.run(() => useScopedQuery(
        () => ['acct-1', school.value, 'test', 'placeholder-guard', filter.value],
        async () => {
          if (mode === 'deny') throw new ApiError('forbidden', false, 403)
          if (mode === 'hang') return await new Promise<string>(() => {})
          return `${school.value}:${filter.value}`
        },
        { keepData: true, immediate: false, queryClient },
      ))!

      await value.reload()
      expect(value.data.value).toBe('school-a:f1')

      mode = 'deny'
      await value.reload()
      expect(value.data.value).toBeUndefined()
      expect(queryClient.getQueryData(['acct-1', 'school-a', 'test', 'placeholder-guard', 'f1'])).toBeUndefined()

      // Switching filter while hanging must NEVER re-display the denied payload as placeholder.
      mode = 'hang'
      filter.value = 'f2'
      await nextTick()
      expect(value.data.value).toBeUndefined()

      // Populate school-a:f2, enter same-school placeholder on school-a:f3 (hanging), then switch to school-b:f3 (hanging):
      // consecutive transitions through placeholder must NEVER leak school-a data into school-b.
      mode = 'ok'
      await value.reload()
      expect(value.data.value).toBe('school-a:f2')
      mode = 'hang'
      filter.value = 'f3'
      await nextTick()
      expect(value.data.value).toBe('school-a:f2')
      school.value = 'school-b'
      await nextTick()
      expect(value.data.value).toBeUndefined()
    } finally {
      scope.stop()
    }
  })

  it('blocks cross-school consecutive placeholder reuse and placeholder writes on useScopedInfiniteQuery', async () => {
    const queryClient = createWebQueryClient()
    const scope = effectScope()
    try {
      const school = ref('school-a')
      const folder = ref('folder-a')
      let mode: 'ok' | 'hang' = 'ok'
      const paged = scope.run(() => useScopedInfiniteQuery(
        () => ['acct-1', school.value, 'test', 'infinite-placeholder-guard', folder.value],
        async () => {
          if (mode === 'hang') return await new Promise<{ items: string[]; next: string }>(() => {})
          return { items: [`${school.value}:${folder.value}`], next: 'c2' }
        },
        { keepRows: true, immediate: false, queryClient },
      ))!

      await paged.reload()
      expect(paged.items.value).toEqual(['school-a:folder-a'])

      // Switch folder within same school while hanging: placeholder rows show, cursor is hidden, and items.set is blocked.
      mode = 'hang'
      folder.value = 'folder-b'
      await nextTick()
      expect(paged.items.value).toEqual(['school-a:folder-a'])
      expect(paged.next.value).toBe('')
      paged.items.value = ['mutated-placeholder']
      expect(queryClient.getQueryData(['acct-1', 'school-a', 'test', 'infinite-placeholder-guard', 'folder-b'])).toBeUndefined()

      // Consecutive switch to school-b while still in placeholder state: must clear placeholder immediately.
      school.value = 'school-b'
      await nextTick()
      expect(paged.items.value).toEqual([])
    } finally {
      scope.stop()
    }
  })

  it('prevents aborted or superseded 403 denials from overwriting newer data or resurrecting cleared keys', async () => {
    const queryClient = createWebQueryClient()
    const scope = effectScope()
    try {
      const rejectors: ((err: unknown) => void)[] = []
      const resolvers: ((val: string) => void)[] = []
      const value = scope.run(() => useScopedQuery(
        () => ['acct-1', 'school-1', 'test', 'same-key-late-403'],
        () => new Promise<string>((resolve, reject) => {
          resolvers.push(resolve)
          rejectors.push(reject)
        }),
        { keepData: true, immediate: false, queryClient },
      ))!

      const first = value.reload()
      const second = value.reload()
      resolvers[1]?.('fresh-ok')
      await second
      expect(value.data.value).toBe('fresh-ok')

      // First (aborted/superseded) fetch now throws 403: must NOT clobber second fetch's fresh data.
      rejectors[0]?.(new ApiError('forbidden', false, 403))
      await first
      await nextTick()
      expect(value.data.value).toBe('fresh-ok')
      expect(queryClient.getQueryData(['acct-1', 'school-1', 'test', 'same-key-late-403'])).toBe('fresh-ok')

      // Start a third fetch, remove the key and dispose, then reject with 403: must NOT resurrect the deleted key.
      const third = value.reload()
      queryClient.removeQueries({ queryKey: ['acct-1', 'school-1', 'test', 'same-key-late-403'], exact: true })
      scope.stop()
      rejectors[2]?.(new ApiError('forbidden', false, 403))
      await third
      await nextTick()
      expect(queryClient.getQueryCache().find({ queryKey: ['acct-1', 'school-1', 'test', 'same-key-late-403'], exact: true })).toBeUndefined()
    } finally {
      scope.stop()
    }
  })

  it('isolates a late 403 rejection on a previous infinite-query filter from wiping the active filter', async () => {
    const queryClient = createWebQueryClient()
    const scope = effectScope()
    try {
      const filter = ref('A')
      let rejectOldPage2: ((err: unknown) => void) | undefined
      const paged = scope.run(() => useScopedInfiniteQuery(
        () => ['acct-1', 'school-1', 'test', 'late-403', filter.value],
        async (cursor) => {
          if (filter.value === 'A' && !cursor) return { items: ['A1'], next: 'A-p2' }
          if (cursor === 'A-p2') {
            return await new Promise<{ items: string[]; next: string }>((_, reject) => { rejectOldPage2 = reject })
          }
          return { items: ['B1'], next: '' }
        },
        { immediate: false, queryClient },
      ))!

      await paged.reload()
      expect(paged.items.value).toEqual(['A1'])
      const oldMore = paged.loadMore()
      await nextTick()
      expect(rejectOldPage2).toBeDefined()

      // Switch to filter B and load it completely while filter A's page 2 is still in flight.
      filter.value = 'B'
      await nextTick()
      await paged.reload()
      expect(paged.items.value).toEqual(['B1'])
      expect(paged.status.value).toBe('ready')

      // Late aborted 403 arrives for filter A's page 2: must leave active filter B untouched.
      rejectOldPage2?.(new ApiError('forbidden', false, 403))
      await oldMore
      await nextTick()
      expect(paged.items.value).toEqual(['B1'])
      expect(paged.status.value).toBe('ready')
      expect(paged.error.value).toBe('')
      expect(queryClient.getQueryData(['acct-1', 'school-1', 'test', 'late-403', 'B'])).toEqual({ pages: [{ items: ['B1'], next: '' }], pageParams: [''] })
    } finally {
      scope.stop()
    }
  })

  it('clears observer immediately when assigning undefined to data and preserves pageParams when mutating items', async () => {
    const queryClient = createWebQueryClient()
    const scope = effectScope()
    try {
      const single = scope.run(() => useScopedQuery<string>(
        () => ['acct-1', 'school-1', 'test', 'pinned-clear'],
        async () => 'pinned-review',
        { immediate: false, queryClient },
      ))!
      await single.reload()
      expect(single.data.value).toBe('pinned-review')
      single.data.value = undefined
      expect(single.data.value).toBeUndefined()

      const paged = scope.run(() => useScopedInfiniteQuery(
        () => ['acct-1', 'school-1', 'test', 'preserve-pages'],
        async (cursor) => (cursor ? { items: ['row-3'], next: '' } : { items: ['row-1', 'row-2'], next: 'cursor-2' }),
        { immediate: false, queryClient },
      ))!
      await paged.reload()
      await paged.loadMore()
      expect(paged.items.value).toEqual(['row-1', 'row-2', 'row-3'])
      paged.items.value = paged.items.value.map((row) => (row === 'row-2' ? 'row-2-edited' : row))
      const cached = queryClient.getQueryData<{ pages: { items: string[]; next: string }[]; pageParams: string[] }>(['acct-1', 'school-1', 'test', 'preserve-pages'])
      expect(cached?.pageParams).toEqual(['', 'cursor-2'])
      expect(cached?.pages).toEqual([
        { items: ['row-1', 'row-2-edited'], next: 'cursor-2' },
        { items: ['row-3'], next: '' },
      ])
      paged.items.value = ['new', ...paged.items.value]
      expect(paged.pages.value.map(page => page.items)).toEqual([['new', 'row-1', 'row-2-edited'], ['row-3']])
      paged.items.value = paged.items.value.filter(item => item !== 'row-1')
      expect(paged.pages.value.map(page => page.items)).toEqual([['new', 'row-2-edited'], ['row-3']])
      paged.items.value = [...paged.items.value, 'last']
      expect(paged.pages.value.map(page => page.items)).toEqual([['new', 'row-2-edited'], ['row-3', 'last']])
      expect(paged.query.data.value?.pageParams).toEqual(['', 'cursor-2'])
    } finally {
      scope.stop()
    }
  })

  it('aborts the first in-flight keepData reload when a second reload starts before initial settlement', async () => {
    const queryClient = createWebQueryClient()
    const scope = effectScope()
    try {
      const signals: AbortSignal[] = []
      const resolvers: ((v: string) => void)[] = []
      const value = scope.run(() => useScopedQuery(
        () => ['acct-1', 'school-1', 'test', 'initial-keep-cancel'],
        (signal) => {
          signals.push(signal)
          return new Promise<string>((resolve) => { resolvers.push(resolve) })
        },
        { keepData: true, immediate: false, queryClient },
      ))!

      const first = value.reload()
      const second = value.reload()
      expect(signals).toHaveLength(2)
      expect(signals[0]?.aborted).toBe(true)
      expect(signals[1]?.aborted).toBe(false)
      resolvers[1]?.('second-answer')
      await second
      resolvers[0]?.('first-answer')
      await first
      expect(value.data.value).toBe('second-answer')
    } finally {
      scope.stop()
    }
  })

  it('preserves order rows when a business conflict leaves the account authorized', async () => {
    const queryClient = createWebQueryClient()
    const scope = effectScope()
    try {
      const paged = scope.run(() => useScopedInfiniteQuery(
        (s) => [s.principalId ?? 'anon', s.schoolId ?? 'global', 'test', 'business-conflict'],
        async (cursor) => {
          if (cursor) throw new ApiError('billing_conflict', false, 409)
          return { items: ['existing order'], next: 'more' }
        },
        { immediate: false, queryClient },
      ))!
      await paged.reload()
      await paged.loadMore()
      expect(paged.items.value).toEqual(['existing order'])
      expect(paged.next.value).toBe('more')
      expect(paged.error.value).toBe('billing_conflict')
    } finally {
      scope.stop()
    }
  })
})

describe('multi-page refresh', () => {
  it('holds all rows until the refreshed cursor chain is ready and discards a superseded response', async () => {
    const scope = effectScope()
    const queryClient = createWebQueryClient()
    let continuing!: () => void
    const nextPage = new Promise<void>(resolve => { continuing = resolve })
    const pending: ((value: { items: string[]; next: string }) => void)[] = []
    const cursors: string[] = []
    const paged = scope.run(() => useScopedInfiniteQuery<string>(
      () => ['member', 'school', 'multi-page'],
      (cursor) => {
        cursors.push(cursor)
        if (cursors.length <= 2) return Promise.resolve({ items: [cursor || 'a'], next: cursor ? '' : 'b' })
        if (cursor === 'd') continuing()
        return new Promise(resolve => pending.push(resolve))
      },
      { immediate: false, keepRows: true, queryClient },
    ))!
    try {
      await paged.reload()
      await paged.loadMore()
      const old = paged.reload()
      expect(paged.items.value).toEqual(['a', 'b'])
      const latest = paged.reload()
      pending[1]!({ items: ['c'], next: 'd' })
      await nextPage
      expect(paged.items.value).toEqual(['a', 'b'])
      expect(cursors).toEqual(['', 'b', '', '', 'd'])
      pending[2]!({ items: ['d'], next: '' })
      await latest
      pending[0]!({ items: ['stale'], next: '' })
      await old
      expect(paged.items.value).toEqual(['c', 'd'])
      expect(paged.refreshing.value).toBe(false)
    } finally {
      scope.stop()
    }
  })
})

it('restarts a conflicted multi-page cursor at the first page even with keepRows', async () => {
  const scope = effectScope()
  const queryClient = createWebQueryClient()
  const cursors: string[] = []
  const list = scope.run(() => useScopedInfiniteQuery<string>(
    () => ['member', 'school', 'conflict-after-two'],
    async (cursor) => {
      cursors.push(cursor)
      if (cursor === 'obsolete') throw new ApiError('conflict', false, 409)
      if (cursors.length > 3) return { items: ['fresh'], next: 'new' }
      return { items: [cursor || 'first'], next: cursor ? 'obsolete' : 'second' }
    },
    { queryClient, keepRows: true, resetOnConflict: true, immediate: false },
  ))!
  try {
    await list.reload()
    await list.loadMore()
    await list.loadMore()
    expect(cursors).toEqual(['', 'second', 'obsolete', ''])
    expect(list.items.value).toEqual(['fresh'])
    expect(list.next.value).toBe('new')
  } finally {
    scope.stop()
  }
})
