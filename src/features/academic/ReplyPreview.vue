<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { useAcademic, type Review } from './api'
import { useAuthorName } from './presentation'
import { useFormat } from '../../app/i18n'

// The first replies of a discussion, shown under its review in a list. Lists read
// with include_reply_preview (reviews 0.7) carry the preview and the reply count, so
// nothing more is requested. Older servers send neither; then the replies are read
// when the review scrolls into view. "Expand" reads more replies in place; choosing a
// reply opens the discussion with the reply form aimed at it.
const props = defineProps<{ rootId: string; to: string; preview?: Review[]; count?: number }>()
const shownCount = 2
const expandedCount = 20
const { t } = useI18n()
const api = useAcademic()
const authorName = useAuthorName()
const format = useFormat()
const root = ref<HTMLElement>()
const replies = shallowRef<Review[]>([])
const more = ref(false)
const expanded = ref(false)
const expanding = ref(false)
const total = ref(0)
const controller = new AbortController()
let observer: IntersectionObserver | undefined

async function load() {
  try {
    // One more than shown tells whether the discussion continues.
    const page = await api.reviews({ kind: 'reply', root_id: props.rootId, sort: 'oldest', limit: shownCount + 1 }, controller.signal)
    replies.value = page.items.slice(0, shownCount)
    more.value = page.items.length > shownCount
  } catch {
    // The preview is an addition to the review. Without it the card still links to the discussion, which reports its own errors.
  }
}

async function expand() {
  if (expanding.value) return
  expanding.value = true
  try {
    const page = await api.reviews({ kind: 'reply', root_id: props.rootId, sort: 'oldest', limit: expandedCount }, controller.signal)
    replies.value = page.items
    expanded.value = true
    // A longer discussion keeps a link to the full page instead of loading everything here.
    total.value = Math.max(props.count ?? 0, page.items.length)
    more.value = !!page.next
  } catch {
    // Expanding failed; the link to the full discussion stays available.
  } finally {
    expanding.value = false
  }
}
const replyTarget = (reply: Review) => ({ path: props.to, query: { reply: reply.id } })
onMounted(() => {
  if (props.preview) {
    replies.value = props.preview.slice(0, shownCount)
    more.value = (props.count ?? props.preview.length) > shownCount
    return
  }
  if (typeof IntersectionObserver === 'undefined' || !root.value) {
    void load()
    return
  }
  observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return
    observer?.disconnect()
    void load()
  }, { rootMargin: '200px 0px' })
  observer.observe(root.value)
})
onBeforeUnmount(() => {
  observer?.disconnect()
  controller.abort()
})
</script>

<template>
  <div
    ref="root"
    class="replies"
    :class="{ filled: replies.length }"
  >
    <ul
      v-if="replies.length"
      class="reply-list"
      :aria-label="t('academic.replies.title')"
    >
      <li
        v-for="reply in replies"
        :key="reply.id"
      >
        <RouterLink
          class="reply"
          :to="replyTarget(reply)"
          :aria-label="`${authorName(reply)}：${reply.body}`"
          :title="t('academic.replies.replyingTo', { name: authorName(reply) })"
        >
          <span
            class="reply-avatar"
            aria-hidden="true"
          >{{ [...authorName(reply)][0] }}</span>
          <span
            class="reply-text"
            :class="{ clamped: !expanded }"
          >
            <b>{{ authorName(reply) }}</b>
            <span class="reply-body">{{ reply.body }}</span>
          </span>
        </RouterLink>
      </li>
    </ul>
    <button
      v-if="more && !expanded"
      class="reply-more"
      type="button"
      :disabled="expanding"
      @click="expand"
    >
      {{ t('academic.replies.expand') }}
    </button>
    <RouterLink
      v-else-if="more"
      class="reply-more"
      :to="to"
    >
      {{ t('academic.replies.viewAll', { count: format.number(total) }) }}
    </RouterLink>
  </div>
</template>

<style scoped>
.replies.filled { display: grid; gap: .5rem; padding: .75rem .875rem; border-radius: var(--radius); background: var(--fill); animation: replies-in .35s var(--ease-out); }
@keyframes replies-in { from { opacity: 0; transform: translateY(-4px); } }
.reply-list { display: grid; gap: .5rem; }
.reply { display: flex; align-items: flex-start; gap: .5rem; min-width: 0; margin: -.25rem -.375rem; padding: .25rem .375rem; border-radius: calc(var(--radius) - 4px); color: inherit; text-decoration: none; }
.reply:hover { background: var(--fill-strong); text-decoration: none; }
.reply-avatar { flex: none; display: grid; place-items: center; width: 22px; height: 22px; border-radius: 50%; background: var(--fill-strong); color: var(--label-2); font-size: .6875rem; font-weight: 650; }
.reply-text { min-width: 0; font-size: .875rem; line-height: 1.5; overflow-wrap: anywhere; }
.reply-text.clamped { display: -webkit-box; overflow: hidden; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; }
.reply-text b { margin-inline-end: .375rem; font-weight: 600; }
.reply-body { color: var(--label-2); }
.reply-more { justify-self: start; padding: 0; border: 0; background: none; color: var(--accent); font: inherit; font-size: .8125rem; font-weight: 550; cursor: pointer; }
.reply-more:hover { text-decoration: underline; text-underline-offset: .15em; }
</style>
