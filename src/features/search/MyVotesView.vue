<script setup lang="ts">
import { ThumbsDown, ThumbsUp } from 'lucide-vue-next'
import { shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { feature, useCapabilities } from '../../shared/capabilities'
import VoteWithdrawal from './VoteWithdrawal.vue'
import { useScopedInfiniteQuery } from '../../shared/composables/async'
import { queryKeys, staleTimes } from '../../shared/query'
import PagedState from '../../shared/ui/PagedState.vue'
import MeLayout from '../account/MeLayout.vue'
import { arrayCursor, listSize, useAcademic, type OwnVote, type Reference } from '../academic/api'

// Withdrawal uses the review service's own-vote action even after campus eligibility expires.
const { t } = useI18n()
const academic = useAcademic()
const capabilities = useCapabilities()
const names = shallowRef(new Map<string, Reference>())
const list = useScopedInfiniteQuery<OwnVote>(
  (scope) => [...queryKeys.scopePrefix(scope), 'reviews', 'my-votes'],
  async (after, signal) => {
    const items = await academic.myVotes({ after, limit: listSize }, signal)
    return { items, next: arrayCursor(items, row => row.id) }
  },
  { keepRows: true, staleTime: staleTimes.feed },
)
// Titles come from the caller's own references, which stay readable after content admission lapses.
watch(list.items, async (items) => {
  const missing = items.map((vote) => vote.target_id).filter((id) => !names.value.has(id))
  if (!missing.length) return
  try {
    names.value = new Map([...names.value, ...await academic.references(missing)])
  } catch {
    // Titles are optional; each row still links to its review.
  }
})
</script>

<template>
  <MeLayout
    :title="t('search.votes.title')"
    :description="t('search.votes.description')"
  >
    <PagedState
      :status="list.status.value"
      :error="list.error.value"
      :count="list.items.value.length"
      :next="list.next.value"
      :appending="list.appending.value"
      :empty-text="t('search.votes.empty')"
      @retry="list.reload"
      @more="list.loadMore"
    >
      <ul class="group">
        <li
          v-for="vote in list.items.value"
          :key="vote.id"
        >
          <RouterLink
            class="group-row has-icon"
            :to="`/reviews/${encodeURIComponent(vote.id)}`"
          >
            <span class="icon-tile"><component
              :is="vote.my_vote === 1 ? ThumbsUp : ThumbsDown"
              aria-hidden="true"
            /></span>
            <span class="group-body">
              <span class="group-title">{{ names.get(vote.target_id)?.name ?? t('search.votes.review') }}</span>
              <span class="subtle">{{ t(vote.my_vote === 1 ? 'search.votes.up' : 'search.votes.down') }}</span>
            </span>
          </RouterLink>
          <VoteWithdrawal
            v-if="capabilities.has(feature.reviewsWrite)"
            :id="vote.id"
            @withdrawn="list.reload"
          />
        </li>
      </ul>
    </PagedState>
  </MeLayout>
</template>
