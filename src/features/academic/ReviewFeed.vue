<script setup lang="ts">
import AppSelect from '../../shared/ui/AppSelect.vue'
import { computed, nextTick, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ApiError } from '../../shared/api/errors'
import { useAsync, usePaged } from '../../shared/composables/async'
import AsyncState from '../../shared/ui/AsyncState.vue'
import PagedState from '../../shared/ui/PagedState.vue'
import { listSize, useAcademic, type CatalogObject, type Review } from './api'
import { readingPaused } from '../../shared/protection'
import ReviewCard from './ReviewCard.vue'

// Course reviews of one course or one teacher, or mentor reviews of a teacher.
const props = withDefaults(defineProps<{ kind: 'course' | 'mentor'; targetId?: string; teacherId?: string; schoolId?: string; filterable?: boolean; pinnedId?: string; focusReply?: string }>(), { targetId: undefined, teacherId: undefined, schoolId: undefined, filterable: false, pinnedId: undefined, focusReply: undefined })
const { t } = useI18n()
const api = useAcademic()
const term = ref('')
const teacher = ref('')
const sort = ref<'upvotes' | 'newest' | 'oldest'>('upvotes')
const names = shallowRef(new Map<string, CatalogObject>())

const feed = usePaged(async (after, signal) => {
  // The list carries each review's reply count and first replies, so cards need no request of their own.
  const page = await api.reviews({ kind: props.kind, target_id: props.targetId, teacher_id: props.teacherId || teacher.value, term_id: term.value, sort: sort.value, after, limit: listSize, include_reply_preview: 'true' }, signal)
  const found = await api.lookup(page.items.flatMap((row) => [row.target_id, row.term_id, ...(row.teacher_ids ?? [])]), signal)
  signal.throwIfAborted()
  names.value = new Map([...(after ? names.value : []), ...found])
  return page
}, { keepRows: true })

const filters = useAsync(async (signal) => {
  if (!props.filterable || props.kind !== 'course' || !props.schoolId) return { terms: [], teachers: [] }
  const [terms, teachers] = await Promise.all([
    // Only the terms this course was offered in, the same range the review editor offers.
    api.options({ kind: 'term', course_id: props.targetId, school_id: props.schoolId }, signal),
    props.teacherId || !props.targetId ? Promise.resolve([]) : api.options({ kind: 'teacher', course_id: props.targetId, school_id: props.schoolId }, signal),
  ])
  return { terms, teachers }
})

// A link to one review (from a notification, search or "my reviews") lands here with that
// review pinned above the list and its discussion open at the linked reply.
const pinned = useAsync(async (signal) => {
  if (!props.pinnedId) return undefined
  const review = await api.review(props.pinnedId, signal)
  if (review.id !== review.root_id || review.kind !== props.kind) {
    throw new ApiError('not_found')
  }
  const found = await api.lookup([review.target_id, review.term_id, ...(review.teacher_ids ?? [])], signal)
  if (review.target_id !== props.targetId) {
    const kind = review.kind === 'mentor' ? 'teacher' : 'course'
    const target = (await api.resolution(review.target_id, signal)).object
    if (target.kind !== kind || (target.canonical_id || target.id) !== props.targetId) throw new ApiError('not_found')
    found.set(review.target_id, target)
  }
  return { review, names: found }
})
watch(() => [props.pinnedId, props.kind, props.targetId], () => void pinned.reload(), { immediate: true })
// The pinned review comes into view once; a linked reply then takes over from the thread.
watch(() => pinned.data.value?.review.id, async (id) => {
  if (!id || props.focusReply) return
  await nextTick()
  document.getElementById(`review-${id}`)?.scrollIntoView({ block: 'start' })
})
const listed = computed(() => feed.items.value.filter((row) => row.id !== pinned.data.value?.review.id))

function update(review: Review) {
  if (pinned.data.value?.review.id === review.id) pinned.data.value = { ...pinned.data.value, review }
  feed.items.value = feed.items.value.map((row) => (row.id === review.id ? review : row))
}
function remove(id: string) {
  if (pinned.data.value?.review.id === id) pinned.data.value = undefined
  feed.items.value = feed.items.value.filter((row) => row.id !== id)
}

watch(() => [props.kind, props.targetId, props.teacherId, props.schoolId], () => {
  feed.clear()
  term.value = ''
  teacher.value = ''
  void feed.reload()
  void filters.reload()
})
watch([term, teacher, sort], () => void feed.reload())
onMounted(() => {
  void feed.reload()
  void filters.reload()
})
defineExpose({ refresh: feed.reload })
const termChoices = computed(() => [{ value: '', label: t('common.all') }, ...(filters.data.value?.terms ?? []).map((item) => ({ value: item.id, label: item.name }))])
const teacherChoices = computed(() => [{ value: '', label: t('common.all') }, ...(filters.data.value?.teachers ?? []).map((item) => ({ value: item.id, label: item.name }))])
</script>

<template>
  <div class="stack feed">
    <div
      v-if="(filterable && kind === 'course') || feed.items.value.length > 1"
      class="row feed-filters"
    >
      <!-- Dropdowns keep the row short however many terms or teachers there are; a long list opens with a search field. -->
      <label
        v-if="filterable && kind === 'course' && termChoices.length > 1"
        class="feed-sort"
      >
        <span class="field-label">{{ t('academic.feed.term') }}</span>
        <AppSelect
          v-model="term"
          class="select"
        >
          <option
            v-for="item in termChoices"
            :key="item.value"
            :value="item.value"
          >{{ item.label }}</option>
        </AppSelect>
      </label>
      <label
        v-if="filterable && kind === 'course' && teacherChoices.length > 1"
        class="feed-sort"
      >
        <span class="field-label">{{ t('academic.feed.teacher') }}</span>
        <AppSelect
          v-model="teacher"
          class="select"
        >
          <option
            v-for="item in teacherChoices"
            :key="item.value"
            :value="item.value"
          >{{ item.label }}</option>
        </AppSelect>
      </label>
      <label class="feed-sort">
        <span class="field-label">{{ t('academic.feed.sort') }}</span>
        <AppSelect
          v-model="sort"
          class="select"
        >
          <option value="upvotes">{{ t('academic.feed.upvotes') }}</option>
          <option value="newest">{{ t('academic.feed.newest') }}</option>
          <option value="oldest">{{ t('academic.feed.oldest') }}</option>
        </AppSelect>
      </label>
    </div>
    <p
      v-if="readingPaused && !listed.length && !pinned.data.value"
      class="protect-hidden"
      role="status"
    >
      {{ t('academic.protect.hidden') }}
    </p>
    <AsyncState
      v-if="pinnedId"
      :status="pinned.status.value"
      :error="pinned.error.value"
      @retry="pinned.reload"
    >
      <div
        v-if="pinned.data.value"
        class="pinned"
      >
        <p class="pinned-label">
          {{ t('academic.replies.pinned') }}
        </p>
        <ReviewCard
          :key="pinned.data.value.review.id"
          compact
          appendable
          :hide-target="!!targetId"
          :review="pinned.data.value.review"
          :names="pinned.data.value.names"
          :focus-reply="focusReply"
          @updated="update"
          @removed="remove"
        />
      </div>
    </AsyncState>
    <PagedState
      :status="feed.status.value"
      :error="feed.error.value"
      :count="listed.length"
      :next="feed.next.value"
      :appending="feed.appending.value"
      :empty-text="t(kind === 'mentor' ? 'academic.feed.emptyMentor' : 'academic.feed.empty')"
      @retry="feed.reload"
      @more="feed.loadMore"
    >
      <ul class="list">
        <li
          v-for="review in listed"
          :key="review.id"
        >
          <ReviewCard
            compact
            :hide-target="!!targetId"
            :review="review"
            :names="names"
            @updated="update"
            @removed="remove"
          />
        </li>
      </ul>
    </PagedState>
  </div>
</template>

<style scoped>
/* 评价一行一条，占满评价区宽度，按时间或赞同顺序从上往下读。 */
.pinned { display: grid; gap: .375rem; }
.pinned-label { margin: 0; color: var(--accent); font-size: .8125rem; font-weight: 600; }
.feed-sort { display: inline-flex; align-items: center; gap: .5rem; white-space: nowrap; }
.feed-sort .select { min-height: 32px; max-width: 14rem; font-size: .8125rem; }
.feed-filters { align-items: center; gap: .5rem 1rem; }
</style>
