<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFormat } from '../../app/i18n'
import { useRequestScope } from '../../shared/composables/async'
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
const shownCount = 2
const pageSize = 20

const element = ref<HTMLElement>()
const replies = shallowRef<Review[]>([])
const extraReplies = shallowRef<Review[]>([])
const focusedId = ref(props.focusId)
const next = ref('')
const expanded = ref(false)
const loading = ref(false)
const failed = ref(false)
const more = ref(false)
const target = shallowRef<Review>()
const listRequests = useRequestScope()
const focusRequests = useRequestScope()
let observer: IntersectionObserver | undefined

const visible = computed(() => {
  const loaded = new Set(replies.value.map((row) => row.id))
  return [...replies.value, ...extraReplies.value.filter((row) => !loaded.has(row.id))]
})
const remaining = computed(() => Math.max(0, (props.count ?? 0) - visible.value.length))

async function readFirst() {
  const signal = listRequests.start()
  try {
    // One more than shown tells whether the discussion continues.
    const page = await api.reviews({ kind: 'reply', root_id: props.root.id, sort: 'oldest', limit: shownCount + 1 }, signal)
    if (signal.aborted) return
    replies.value = page.items.slice(0, shownCount)
    more.value = page.items.length > shownCount
  } catch {
    // The preview is an addition to the review; the card still offers "reply".
  }
}

async function expand(after = '') {
  if (loading.value) return
  observer?.disconnect()
  const signal = listRequests.start()
  loading.value = true
  failed.value = false
  try {
    const page = await api.reviews({ kind: 'reply', root_id: props.root.id, sort: 'oldest', after: after || undefined, limit: pageSize }, signal)
    if (signal.aborted) return
    const known = new Set(after ? replies.value.map((row) => row.id) : [])
    replies.value = [...(after ? replies.value : []), ...page.items.filter((row) => !known.has(row.id))]
    next.value = page.next ?? ''
    expanded.value = true
    more.value = false
  } catch {
    if (!signal.aborted) failed.value = true
  } finally {
    if (!signal.aborted) loading.value = false
  }
}

async function focusReply(id: string, signal: AbortSignal) {
  if (signal.aborted) return
  if (!visible.value.some((row) => row.id === id)) {
    try {
      const reply = await api.review(id, signal)
      if (signal.aborted || reply.root_id !== props.root.id || reply.kind !== 'reply') return
      extraReplies.value = [...extraReplies.value, reply]
    } catch {
      return
    }
  }
  focusedId.value = id
  await nextTick()
  if (signal.aborted) return
  const card = element.value?.querySelector<HTMLElement>(`#review-${CSS.escape(id)}`)
  if (card) {
    card.tabIndex = -1
    card.focus({ preventScroll: true })
    card.scrollIntoView({ block: 'center' })
  }
}

onMounted(() => {
  if (props.focusId) {
    const id = props.focusId
    const signal = focusRequests.start()
    void expand().then(() => focusReply(id, signal))
    return
  }
  if (props.preview) {
    replies.value = props.preview.slice(0, shownCount)
    more.value = (props.count ?? props.preview.length) > shownCount
    return
  }
  if (typeof IntersectionObserver === 'undefined' || !element.value) {
    void readFirst()
    return
  }
  observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return
    observer?.disconnect()
    void readFirst()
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
    await focusReply(result.id, focusRequests.start())
  }
}
function update(row: Review) {
  extraReplies.value = extraReplies.value.map((item) => (item.id === row.id ? row : item))
  replies.value = replies.value.map((item) => (item.id === row.id ? row : item))
}
function remove(id: string) {
  extraReplies.value = extraReplies.value.filter((item) => item.id !== id)
  replies.value = replies.value.filter((item) => item.id !== id)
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
