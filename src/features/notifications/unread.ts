import { computed, readonly, ref, shallowRef } from 'vue'
import { errorCode } from '../../shared/api/errors'
import { createRequestScope } from '../../shared/composables/requestScope'
import type { Unread } from './api'

// The bell, home to-do list and message center all show the same account summary.
const summary = shallowRef<Unread>()
const error = ref('')
const writing = ref(false)
const reads = createRequestScope()
const writes = createRequestScope()
let loadedAt = 0
let pending: Promise<void> | undefined
const freshFor = 60_000

export const unreadSummary = readonly(summary)
export const unreadCount = computed(() => summary.value?.count)
export const unreadError = readonly(error)
export const unreadWriting = readonly(writing)

function record(value: Unread) {
  summary.value = value
  error.value = ''
  loadedAt = Date.now()
}

export function refreshUnread(read: (signal: AbortSignal) => Promise<Unread>, force = false) {
  if (pending) return pending
  if (!force && summary.value && Date.now() - loadedAt < freshFor) return Promise.resolve()
  const signal = reads.start()
  const request = read(signal)
    .then((value) => {
      if (!signal.aborted) record(value)
    }, (failure) => {
      if (!signal.aborted) error.value = errorCode(failure)
    })
    .finally(() => { if (pending === request) pending = undefined })
  pending = request
  return request
}

/** Run one change at a time and record the unread summary returned with that write. */
export async function writeUnread(write: (signal: AbortSignal) => Promise<Unread>) {
  if (writing.value) return false
  const signal = writes.start()
  writing.value = true
  try {
    const value = await write(signal)
    if (signal.aborted) return false
    reads.cancel()
    pending = undefined
    record(value)
    return true
  } catch (failure) {
    if (signal.aborted) return false
    throw failure
  } finally {
    if (!signal.aborted) writing.value = false
  }
}

export function resetUnread() {
  reads.cancel()
  writes.cancel()
  pending = undefined
  summary.value = undefined
  error.value = ''
  writing.value = false
  loadedAt = 0
}
