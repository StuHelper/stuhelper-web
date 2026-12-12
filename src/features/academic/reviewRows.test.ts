import { expect, it } from 'vitest'
import type { Draft } from './api'
import { removeDraft } from './reviewRows'

it('preserves pages from a newer visit when a draft deletion finishes late', () => {
  const draft = (id: string) => ({ kind: 'draft' as const, draft: { id } as Draft })
  const first = { names: {}, items: [draft('keep')], next: 'more' }
  const second = { names: {}, items: [draft('delete'), draft('last')], next: '' }
  const data = { pages: [first, second], pageParams: ['', 'more'] }
  expect(removeDraft(data, 'delete', true)).toEqual({
    pages: [first, { ...second, items: [draft('last')] }], pageParams: ['', 'more'],
  })
  expect(removeDraft(data, 'keep', false)).toEqual({ pages: [{ ...first, items: [] }], pageParams: [''] })
  expect(data.pages[1]?.items).toHaveLength(2)
})
