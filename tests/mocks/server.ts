import { setupServer } from 'msw/node'
import { createHandlers, type MockState } from './handlers'

export function createMockServer(state?: MockState) {
  return setupServer(...createHandlers(state))
}
