<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useQueryClient } from '@tanstack/vue-query'
import { queryKeys, staleTimes } from '@stuhelper/sdk/query-keys'
import { useFormat } from '../../app/i18n'
import { useScopedInfiniteQuery, useScopedQuery } from '../../shared/composables/async'
import { useQueryScope } from '../../shared/query'
import { toast } from '../../shared/ui/toast'
import { useAcademic, type Result, type Review } from './api'
import { useAuthorName } from './presentation'
import ReviewCard from './ReviewCard.vue'
import ReviewEditor from './ReviewEditor.vue'

// The discussion under a review, inside its card. Two replies show at first (from the
// list's reply preview, or read when the card scrolls into view); "expand" reads the
// discussion page by page. Replies are grouped under the reply they started from: a
// reply to a reply sits one step in and names who it answers, however deep the chain,
// so the thread stays readable on a phone. Replying happens here, in place.
const props = defineProps<{ root: Review; preview?: Review[]; count?: number; composing: boolean; focusId?: string }>()
const emit = defineEmits<{ compose: [target: Review | undefined]; close: []; replied: [] }>()
const { t } = useI18n()
const format = useFormat()
const api = useAcademic()
const authorName = useAuthorName()
const queryClient = useQueryClient()
const scope = useQueryScope()
const shownCount = 2
const pageSize = 20

const element = ref<HTMLElement>()
const inView = ref(Boolean(props.focusId))
const expanded = ref(Boolean(props.focusId))
const focusTargetId = ref(props.focusId ?? '')
const focusedId = ref(props.focusId)
const extraReplies = shallowRef<Review[]>([])
const updatedRows = shallowRef<Map<string, Review>>(new Map())
const removedIds = shallowRef<Set<string>>(new Set())
const target = shallowRef<Review>()
let observer: IntersectionObserver | undefined
let lastScrolledFocusId = ''

const previewQuery = useScopedQuery(
  (s) => queryKeys.reviews.list(s, { kind: 'reply', root_id: props.root.id, sort: 'oldest', limit: shownCount + 1, mode: 'preview' }),
  (signal) => api.reviews({ kind: 'reply', root_id: props.root.id, sort: 'oldest', limit: shownCount + 1 }, signal),
  {
    enabled: () => !props.preview && !expanded.value && inView.value,
    staleTime: staleTimes.feed,
  },
)

const repliesQuery = useScopedInfiniteQuery<Review>(
  (s) => queryKeys.reviews.list(s, { kind: 'reply', root_id: props.root.id, sort: 'oldest', limit: pageSize, mode: 'thread' }),
  async (cursor, signal) => {
    const page = await api.reviews({ kind: 'reply', root_id: props.root.id, sort: 'oldest', after: cursor || undefined, limit: pageSize }, signal)
    return { items: page.items, next: page.next ?? '' }
  },
  {
    enabled: () => expanded.value,
    staleTime: staleTimes.feed,
  },
)

const baseReplies = computed<Review[]>(() => {
  const source = expanded.value
    ? repliesQuery.items.value
    : props.preview
      ? props.preview.slice(0, shownCount)
      : (previewQuery.data.value?.items ?? []).slice(0, shownCount)
  const seen = new Set<string>()
  const result: Review[] = []
  for (const row of source) {
    if (seen.has(row.id) || removedIds.value.has(row.id)) continue
    seen.add(row.id)
    result.push(updatedRows.value.get(row.id) ?? row)
  }
  return result
})

const focusNeedsFetch = computed(() => {
  const id = focusTargetId.value
  if (!id) return false
  if (baseReplies.value.some((row) => row.id === id)) return false
  if (extraReplies.value.some((row) => row.id === id)) return false
  if (expanded.value && repliesQuery.status.value === 'loading') return false
  return true
})

const focusedReplyQuery = useScopedQuery<Review | null>(
  (s) => queryKeys.reviews.detail(s, focusTargetId.value),
  async (signal) => {
    const reply = await api.review(focusTargetId.value, signal)
    if (reply.root_id !== props.root.id || reply.kind !== 'reply') return null
    return reply
  },
  {
    enabled: focusNeedsFetch,
    staleTime: staleTimes.feed,
  },
)

const visible = computed(() => {
  const loaded = new Set(baseReplies.value.map((row) => row.id))
  const extras: Review[] = []
  for (const row of extraReplies.value) {
    if (!loaded.has(row.id) && !removedIds.value.has(row.id)) {
      loaded.add(row.id)
      extras.push(updatedRows.value.get(row.id) ?? row)
    }
  }
  const fetchedFocus = focusedReplyQuery.data.value
  if (fetchedFocus && fetchedFocus.root_id === props.root.id && fetchedFocus.kind === 'reply' && !loaded.has(fetchedFocus.id) && !removedIds.value.has(fetchedFocus.id)) {
    extras.push(updatedRows.value.get(fetchedFocus.id) ?? fetchedFocus)
  }
  return [...baseReplies.value, ...extras]
})

const remaining = computed(() => Math.max(0, (props.count ?? 0) - visible.value.length))
const loading = computed(() => expanded.value && repliesQuery.status.value === 'loading')
const failed = computed(() => expanded.value && repliesQuery.status.value === 'error')
const next = computed(() => (expanded.value ? repliesQuery.next.value : ''))
const more = computed(() => {
  if (expanded.value) return false
  if (props.preview) return (props.count ?? props.preview.length) > shownCount
  return (previewQuery.data.value?.items.length ?? 0) > shownCount
})

async function scrollToFocusedReply(id: string) {
  if (!id || lastScrolledFocusId === id) return
  focusedId.value = id
  await nextTick()
  const card = element.value?.querySelector<HTMLElement>(`#review-${CSS.escape(id)}`)
  if (card) {
    lastScrolledFocusId = id
    card.tabIndex = -1
    card.focus({ preventScroll: true })
    card.scrollIntoView({ block: 'center' })
  }
}

watch(
  [focusTargetId, () => visible.value.some((row) => row.id === focusTargetId.value)],
  ([id, present]) => {
    if (id && present) {
      void scrollToFocusedReply(id)
    }
  },
  { immediate: true },
)

function expand(after = '') {
  if (loading.value) return
  observer?.disconnect()
  if (!expanded.value) {
    expanded.value = true
    return
  }
  if (after) {
    void repliesQuery.loadMore()
  } else {
    void repliesQuery.reload()
  }
}

onMounted(() => {
  if (props.focusId || props.preview) return
  if (typeof IntersectionObserver === 'undefined' || !element.value) {
    inView.value = true
    return
  }
  observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return
    observer?.disconnect()
    inView.value = true
  }, { rootMargin: '200px 0px' })
  observer.observe(element.value)
})
onBeforeUnmount(() => observer?.disconnect())

// Each reply joins the group of the first reply in its chain. A parent that is not loaded
// yet (or was removed) leaves the reply at the top level rather than hiding it.
const groups = computed(() => {
  const byId = new Map(visible.value.map((row) => [row.id, row]))
  const top = (row: Review): Review => {
    let current = row
    for (let depth = 0; depth < 50; depth++) {
      const parent = current.parent_id ? byId.get(current.parent_id) : undefined
      if (!parent) return current
      current = parent
    }
    return current
  }
  const result = new Map<string, { head: Review; children: Review[] }>()
  for (const row of visible.value) {
    const head = top(row)
    const group = result.get(head.id) ?? { head, children: [] }
    if (head.id !== row.id) group.children.push(row)
    result.set(head.id, group)
  }
  return [...result.values()]
})
// The name a nested reply answers, when it answers someone other than its group's head.
function answers(row: Review, head: Review) {
  if (!row.parent_id || row.parent_id === head.id) return ''
  const parent = visible.value.find((item) => item.id === row.parent_id)
  return parent ? authorName(parent) : ''
}

function compose(row?: Review) {
  target.value = row
  emit('compose', row)
}
watch(() => props.composing, (open) => { if (!open) target.value = undefined })

async function submitted(result: Result) {
  toast(t(result.state === 'pending' ? 'academic.editor.pending' : 'academic.editor.published'))
  target.value = undefined
  emit('close')
  if (result.state === 'published') {
    emit('replied')
    lastScrolledFocusId = ''
    focusTargetId.value = result.id
    void queryClient.invalidateQueries({
      queryKey: queryKeys.reviews.list(scope.value, { kind: 'reply', root_id: props.root.id, sort: 'oldest', limit: pageSize, mode: 'thread' }),
    })
    void queryClient.invalidateQueries({
      queryKey: queryKeys.reviews.list(scope.value, { kind: 'reply', root_id: props.root.id, sort: 'oldest', limit: shownCount + 1, mode: 'preview' }),
    })
  }
}
function update(row: Review) {
  const nextMap = new Map(updatedRows.value)
  nextMap.set(row.id, row)
  updatedRows.value = nextMap
  extraReplies.value = extraReplies.value.map((item) => (item.id === row.id ? row : item))
  if (expanded.value) {
    repliesQuery.items.value = repliesQuery.items.value.map((item) => (item.id === row.id ? row : item))
  }
}
function remove(id: string) {
  const nextRemoved = new Set(removedIds.value)
  nextRemoved.add(id)
  removedIds.value = nextRemoved
  extraReplies.value = extraReplies.value.filter((item) => item.id !== id)
  if (expanded.value) {
    repliesQuery.items.value = repliesQuery.items.value.filter((item) => item.id !== id)
  }
}
</script>

<template>
  <section
    ref="element"
    class="thread"
    :class="{ filled: groups.length || composing }"
    :aria-label="t('academic.replies.title')"
  >
    <ol
      v-if="groups.length"
      class="thread-groups"
    >
      <li
        v-for="group in groups"
        :key="group.head.id"
        class="thread-group"
      >
        <ReviewCard
          :review="group.head"
          nested
          :focused="group.head.id === focusedId"
          reply-enabled
          @reply="compose"
          @updated="update"
          @removed="remove"
        />
        <ol
          v-if="group.children.length"
          class="thread-children"
        >
          <li
            v-for="row in group.children"
            :key="row.id"
          >
            <ReviewCard
              :review="row"
              nested
              :focused="row.id === focusedId"
              :answers="answers(row, group.head)"
              reply-enabled
              @reply="compose"
              @updated="update"
              @removed="remove"
            />
          </li>
        </ol>
      </li>
    </ol>

    <div
      v-if="more || next || failed"
      class="thread-more"
    >
      <button
        class="link-button"
        type="button"
        :disabled="loading"
        :aria-busy="loading || undefined"
        @click="expand(expanded ? next : '')"
      >
        {{ failed ? t('common.retry') : !expanded && remaining ? t('academic.replies.expandCount', { count: format.number(remaining) }) : t('academic.replies.loadMore') }}
      </button>
    </div>

    <div
      v-if="composing"
      class="thread-composer"
    >
      <p
        v-if="target"
        class="thread-target"
      >
        <span>{{ t('academic.replies.replyingTo', { name: authorName(target) }) }}</span>
        <button
          class="link-button"
          type="button"
          @click="target = undefined"
        >
          {{ t('academic.replies.cancelTarget') }}
        </button>
      </p>
      <!-- One editor for the whole thread: choosing another reply only changes whom it
           answers, so text already typed stays. -->
      <ReviewEditor
        inline
        kind="reply"
        :target-id="root.target_id"
        :school-id="root.school_id"
        :parent-id="target?.id ?? root.id"
        :placeholder="t('academic.replies.placeholder', { name: authorName(target ?? root) })"
        @submitted="submitted"
        @cancel="emit('close')"
      />
    </div>
  </section>
</template>

<style scoped>
.thread.filled { display: grid; gap: .75rem; padding: .75rem .875rem; border-radius: var(--radius); background: var(--fill); animation: thread-in .3s var(--ease-out); cursor: auto; }
@keyframes thread-in { from { opacity: 0; transform: translateY(-4px); } }
.thread-groups { display: grid; gap: .875rem; margin: 0; padding: 0; list-style: none; }
.thread-group { display: grid; gap: .5rem; }
/* Replies to a reply sit one step in, joined to their group by a thin line on the start side. */
.thread-children { display: grid; gap: .5rem; margin: 0; padding: 0; padding-inline-start: .75rem; margin-inline-start: 1rem; border-inline-start: 2px solid var(--separator); list-style: none; }
.thread-more { display: flex; }
.link-button { padding: 0; border: 0; background: none; color: var(--accent); font: inherit; font-size: .8125rem; font-weight: 550; cursor: pointer; }
.link-button:hover { text-decoration: underline; text-underline-offset: .15em; }
.link-button:disabled { opacity: .6; cursor: default; }
/* Touch: "more replies" and similar text buttons get a 40px target with 12px side room. */
@media (pointer: coarse) { .link-button { min-block-size: 40px; padding-inline: 12px; margin-inline-start: -12px; } }
.thread-composer { display: grid; gap: .375rem; padding-block-start: .25rem; }
 @media (max-width: 600px) { .thread.filled { padding: .625rem .75rem; } .thread-children { margin-inline-start: .25rem; padding-inline-start: .625rem; } }
.thread-target { display: flex; flex-wrap: wrap; align-items: center; gap: .25rem .75rem; margin: 0; color: var(--label-2); font-size: .8125rem; }
</style>
