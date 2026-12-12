// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import { i18n } from '../../app/i18n'
import ReviewVotes from './ReviewVotes.vue'

it('cancels an active vote and switches directly to the opposite vote', async () => {
  const root = document.createElement('div')
  const onVote = vi.fn()
  const app = createApp(ReviewVotes, { review: { upvotes: 2, downvotes: 4, my_vote: 1 }, locked: false, score: -2, onVote }).use(i18n)
  app.mount(root)
  try {
    const up = root.querySelector<HTMLButtonElement>('.vote.up')!
    const down = root.querySelector<HTMLButtonElement>('.vote.down')!
    expect(up.getAttribute('aria-pressed')).toBe('true')
    expect(down.getAttribute('aria-pressed')).toBe('false')
    expect(root.querySelector('.vote-score')?.classList.contains('negative')).toBe(true)
    up.click()
    down.click()
    await nextTick()
    expect(onVote.mock.calls).toEqual([[0], [-1]])
    expect(down.dataset.pop).toBe('true')
  } finally {
    app.unmount()
  }
})
