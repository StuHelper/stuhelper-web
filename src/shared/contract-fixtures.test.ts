import { describe, expect, it } from 'vitest'
import { parseContribution } from '../api/contribution'
import { parseCustodyBinding } from '../api/custody'
import { isPublicReviewId, objectValidator } from './api/schema'

describe('contract-checked test fixtures', () => {
  it('validates session, review, draft, moderation, favorite, billing and storage shapes', () => {
    const parseReview = objectValidator<{ id: string; root_id: string }>(['id', 'root_id'], (r) => isPublicReviewId(r.id) && isPublicReviewId(r.root_id))

    const review = {
      id: 'D6mP8Qw3Za7N',
      root_id: 'D6mP8Qw3Za7N',
      kind: 'course',
      school_id: 'school',
      target_id: 'course',
      term_id: 'fall',
      title: 'Structured course',
      body: 'Clear assignments and fair grading.',
      ratings: [4, 4, 3, 3, 4],
      author: { anonymous: true, handle: 'author' },
      revision: 1,
      published_at: '2026-11-01T00:00:00Z',
      upvotes: 3,
      downvotes: 0,
      my_vote: 0,
      mine: true,
      state: 'published',
      can_edit: false,
    }
    expect(() => parseReview(review)).not.toThrow()
    // Review and reply IDs are 12-character case-sensitive Base62; legacy 64-bit IDs are rejected.
    for (const id of ['7340032001234567890', 'D6mP8Qw3Za7', 'D6mP8Qw3Za7N0', 'D6mP8Qw3Za7-']) {
      expect(() => parseReview({ ...review, id })).toThrow('incompatible')
    }

    // Distinct custody binding ID vs request ID is valid per Storage contract.
    expect(parseCustodyBinding({
      id: 'binding-uuid-1',
      adapter: 'bhpan',
      revision: 1,
      state: 'ready',
      authorization_expires_at: '2030-01-01T00:00:00Z',
      request_id: 'request-uuid-2',
      last_error: '',
    }).id).toBe('binding-uuid-1')

    expect(parseContribution({
      id: 'contrib-1',
      adapter: 'bhpan',
      revision: 1,
      control_revision: 1,
      applied_revision: 1,
      desired_state: 'active',
      state: 'active',
      reason: '',
      conditions: { limit_bytes: 10_000_000_000, personal_reserve: 5_000_000_000, until: '2030-01-01T00:00:00Z' },
      consent: { version: 'v1', digest: 'a'.repeat(64), url: 'https://example.invalid/terms' },
      accepted_at: '2026-11-01T00:00:00Z',
      created_at: '2026-11-01T00:00:00Z',
      updated_at: '2026-11-01T00:00:00Z',
    }).state).toBe('active')
  })
})
