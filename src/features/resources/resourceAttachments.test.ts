import { expect, it } from 'vitest'
import { attachmentVersionIds } from './resourceAttachments'

it('replaces files in place and appends new files in selection order', () => {
  const kept = [{ version_id: 'first' }, { version_id: 'second' }, { version_id: 'third' }]
  const queued = [
    { version: { id: 'new-1' } },
    { replaces: 'third', version: { id: 'replace-3' } },
    { version: { id: 'new-2' } },
    { replaces: 'first', version: { id: 'replace-1' } },
  ]
  expect(attachmentVersionIds(kept, queued)).toEqual(['replace-1', 'second', 'replace-3', 'new-1', 'new-2'])
  expect(attachmentVersionIds(kept.slice(1), [])).toEqual(['second', 'third'])
})
