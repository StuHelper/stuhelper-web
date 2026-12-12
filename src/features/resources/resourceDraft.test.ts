import { expect, it } from 'vitest'
import type { Metadata } from './api'
import { draftPayload } from './resourceDraft'

it('freezes the original draft revision and terms and drops consent when the origin changes', () => {
  const metadata = {
    title: 'Notes', description: '', category_id: 'notes', category_revision: 1,
    tags: [], associations: { school_id: 'school' }, attributes: {}, access: 'public', origin: { kind: 'original' },
  } satisfies Metadata
  const tags = ['one']
  const terms = { version: 'v2', digest: 'current' }
  const first = draftPayload(metadata, tags, true, terms, 2, 7)
  tags.push('two')
  metadata.title = 'New'
  expect(first).toMatchObject({ revision: 7, metadata: { title: 'Notes', tags: ['one'], category_revision: 2,
    origin: { consent: { accepted: true, ...terms } } } })
  const changed = { ...first.metadata, origin: { ...first.metadata.origin, kind: 'unknown' as const } }
  expect(draftPayload(changed, tags, false, terms, 3, 8).metadata.origin).not.toHaveProperty('consent')
  expect(first.metadata.origin.consent).toBeDefined()
})

it('removes previous attribution and source when changing a repost into an original work', () => {
  const metadata: Metadata = {
    title: 'Notes', description: '', category_id: 'notes', category_revision: 1,
    tags: [], associations: { school_id: 'school' }, attributes: {}, access: 'public',
    origin: { kind: 'original', author: 'Earlier', source: 'https://example.invalid', license: 'Earlier license' },
  }
  expect(draftPayload(metadata, [], true, { version: 'v1', digest: 'digest' }, 1, 1).metadata.origin)
    .toEqual({ kind: 'original', consent: { accepted: true, version: 'v1', digest: 'digest' } })
})
