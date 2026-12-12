/** Each new request invalidates the preceding signal, even if the caller cannot abort the underlying work. */
export function createRequestScope() {
  let current: AbortController | undefined
  function cancel() {
    current?.abort()
    current = undefined
  }
  function start() {
    cancel()
    current = new AbortController()
    return current.signal
  }
  return { start, cancel }
}
