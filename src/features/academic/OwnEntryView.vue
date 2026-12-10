<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useScopedQuery } from '../../shared/composables/async'
import { staleTimes } from '../../shared/query'
import AsyncState from '../../shared/ui/AsyncState.vue'
import BackLink from '../../shared/ui/BackLink.vue'
import MeLayout from '../account/MeLayout.vue'
import { useAcademic, type Review } from './api'
import ReviewCard from './ReviewCard.vue'

// One of the author's own entries, including entries that are not public.
const props = defineProps<{ id: string }>()
const { t } = useI18n()
const router = useRouter()
const api = useAcademic()
const entry = useScopedQuery(
  (scope) => [scope.principalId ?? 'anon', scope.schoolId ?? 'global', 'reviews', 'own-entry', props.id],
  async (signal) => {
    const review = await api.myEntry(props.id, signal)
    return { review, names: await api.references([review.target_id, review.term_id, ...(review.teacher_ids ?? [])], signal) }
  },
  { staleTime: staleTimes.detail },
)
function updated(review: Review) {
  if (entry.data.value) entry.data.value = { ...entry.data.value, review }
}
</script>

<template>
  <MeLayout :title="t('me.ownEntry')">
    <div class="stack">
      <p>
        <BackLink
          v-slot="{ parent }"
          to="/me/reviews"
        >
          {{ parent ? t('me.backToReviews') : t('common.back') }}
        </BackLink>
      </p>
      <AsyncState
        :status="entry.status.value"
        :error="entry.error.value"
        @retry="entry.reload"
      >
        <ReviewCard
          v-if="entry.data.value"
          :review="entry.data.value.review"
          :names="entry.data.value.names"
          appendable
          @updated="updated"
          @removed="router.replace('/me/reviews')"
        />
      </AsyncState>
    </div>
  </MeLayout>
</template>
