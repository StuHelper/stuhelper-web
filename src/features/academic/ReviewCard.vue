<script setup lang="ts">
import ViolationSelect from '../moderation/ViolationSelect.vue'
import type { ViolationCategory } from '../moderation/categories'
import { useModerationReason } from '../moderation/reason'
import { Flag, MessageCircle, ThumbsDown, ThumbsUp, TriangleAlert } from 'lucide-vue-next'
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRouter } from 'vue-router'
import { useFormat } from '../../app/i18n'
import { feature, useCapabilities } from '../../shared/capabilities'
import { useMutation } from '../../shared/composables/async'
import { useOverflow } from '../../shared/composables/overflow'
import { useCopyGuard, useDevtoolsShield, watermarkImage } from '../../shared/protection'
import { useSession } from '../../shared/session'
import ConfirmDialog from '../../shared/ui/ConfirmDialog.vue'
import MutationNotice from '../../shared/ui/MutationNotice.vue'
import StatusTag from '../../shared/ui/StatusTag.vue'
import { subjectPath, useAcademic, type NamedObject, type Review, type ReviewAction, type Submission } from './api'
import { reviewLink, safeAvatar, stateTone, useAuthorName } from './presentation'
import EnrollmentBadge from './EnrollmentBadge.vue'
import RatingBands from './RatingBands.vue'
// The thread renders cards for its replies, so it is loaded on use to avoid an import cycle.
const ReviewThread = defineAsyncComponent(() => import('./ReviewThread.vue'))

const props = withDefaults(defineProps<{ review: Review; names?: ReadonlyMap<string, NamedObject>; standalone?: boolean; appendable?: boolean; replyEnabled?: boolean; hideTarget?: boolean; compact?: boolean; nested?: boolean; focused?: boolean; answers?: string; focusReply?: string }>(), { names: () => new Map(), standalone: false, appendable: false, replyEnabled: false, hideTarget: false, compact: false, nested: false, focused: false, answers: '', focusReply: undefined })
const emit = defineEmits<{ updated: [review: Review]; removed: [id: string]; reply: [review: Review] }>()
const { t } = useI18n()
const format = useFormat()
const router = useRouter()
const api = useAcademic()
const capabilities = useCapabilities()
const canWrite = computed(() => capabilities.has(feature.reviewsWrite))
const write = useMutation()
const authorName = useAuthorName()

type Panel = '' | 'report' | 'edit_request' | 'delete_request'
const panel = ref<Panel>('')
const confirming = ref<'' | 'withdraw' | 'delete'>('')
const { reason, reasonText, reasonTooLong, reasonCounter, reasonCounterId } = useModerationReason()
const category = ref<ViolationCategory | ''>('')
const proposed = ref('')
const appendBody = ref('')
const success = ref('')

const target = computed(() => props.names.get(props.review.target_id))
// Several teachers may be chosen. No teacher means the review is about the course as a whole.
const teacherNames = computed(() => (props.review.teacher_ids ?? []).map((id) => props.names.get(id)?.name ?? t('common.unknown')))
const teacherText = computed(() => (teacherNames.value.length ? format.value.list(teacherNames.value) : t('academic.review.noTeacher')))
// The author's own grade or withdrawal, shown as entered.
const gradeText = computed(() => {
  const grade = props.review.grade
  if (!grade) return ''
  if (grade.scale === 'withdrawn') return t('academic.grade.withdrawnDisplay')
  const value = grade.scale === 'percent' ? format.value.number(grade.value) : t(`academic.grade.${grade.scale === 'five_level' ? 'five' : 'two'}.${grade.value}`)
  return t('academic.grade.display', { value })
})
const term = computed(() => (props.review.term_id ? props.names.get(props.review.term_id) : undefined))
const avatar = computed(() => (props.review.author.anonymous ? '' : safeAvatar(props.review.author.profile?.avatar)))
const locked = computed(() => write.busy.value || write.uncertain.value)
const isRoot = computed(() => props.review.id === props.review.root_id)
// Enrollment is shown by the status badge above; an old disclosure of it would repeat it.
const shownDisclosures = computed(() => props.review.author.disclosures ?? [])
const published = computed(() => props.review.state === 'published')
const editWindowMs = 5 * 60_000
const remainingSeconds = ref(0)
// Only course reviews wait out the first-publication window before a follow-up; mentor comments do not.
const appendWaiting = computed(() => props.review.kind === 'course' && remainingSeconds.value > 0)
// When the server still refuses a follow-up, its own reopening time wins over the device clock.
const appendRetryAt = computed(() => (write.error.value === 'append_window_not_open' && write.retryAt.value ? Date.parse(write.retryAt.value) : NaN))
const editCountdownText = computed(() => {
  if (!remainingSeconds.value) return ''
  const mins = Math.floor(remainingSeconds.value / 60)
  const secs = String(remainingSeconds.value % 60).padStart(2, '0')
  return t('academic.review.editWindowRemaining', { time: `${mins}:${secs}` })
})
watch([() => props.review.id, () => props.review.can_edit, () => props.review.published_at], ([id, canEdit, publishedAt], _before, onCleanup) => {
  remainingSeconds.value = 0
  if (!canEdit || !props.review.mine || !publishedAt) return
  const end = Math.min(Date.parse(publishedAt) + editWindowMs, Date.now() + editWindowMs)
  if (!Number.isFinite(end)) return
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout>
  onCleanup(() => { controller.abort(); clearTimeout(timer) })
  // A fast device clock can reach zero before the server closes the edit window.
  // Only the author's server record can change the available actions.
  const retryUntil = Date.now() + editWindowMs + 30_000
  async function refresh() {
    try {
      const current = await api.myEntry(id, controller.signal)
      if (controller.signal.aborted) return
      if (current.revision >= props.review.revision) emit('updated', current)
      if (!current.can_edit) return
    } catch {
      // Preserve the last server decision during a failed background refresh.
    }
    if (!controller.signal.aborted && Date.now() < retryUntil) timer = setTimeout(refresh, 30_000)
  }
  function tick() {
    remainingSeconds.value = Math.max(0, Math.ceil((end - Date.now()) / 1000))
    if (remainingSeconds.value) timer = setTimeout(tick, 1000)
    else void refresh()
  }
  tick()
}, { immediate: true })
// In a list a long body is folded to a few lines. The control appears only when text is actually cut off.
const bodyElement = ref<HTMLElement>()
// Review text cannot be copied out of the card, and is hidden while developer tools are open.
const cardElement = ref<HTMLElement>()
useCopyGuard(cardElement)
const shielded = useDevtoolsShield()
const session = useSession()
// The reader's short account code, repeated faintly over the review text.
const watermark = computed(() => (props.nested ? 'none' : watermarkImage(session.session.value?.profile.id.replace(/-/g, '').slice(0, 8) ?? '')))
const expanded = ref(false)
// The body is measured where the browser has just laid it out, and the measurement follows the
// node: the reading protection removes the body and creates a new one when it lifts (see useOverflow).
const overflowing = useOverflow(bodyElement, { observe: () => props.compact, measure: () => !expanded.value })

// What the pending write does once it succeeds, so a retry of the original request finishes it too.
let finish: (result: never) => void | Promise<void> = () => {}

async function act(action: ReviewAction) {
  success.value = ''
  finish = (result) => acted(action, result)
  const result = await write.run(`act:${props.review.id}:${action.action}`, action, (body, key) => api.act(props.review.id, body, key))
  if (result) await acted(action, result)
}

async function acted(action: ReviewAction, result: { state: string }) {
  if (action.action === 'append') appendBody.value = ''
  if (result.state === 'withdrawn') {
    await router.push({ path: '/me/reviews', query: { tab: 'drafts' } })
    return
  }
  if (action.action === 'delete') {
    emit('removed', props.review.id)
    return
  }
  try {
    emit('updated', props.review.mine ? await api.myEntry(props.review.id) : await api.review(props.review.id))
  } catch {
    // The write succeeded; the list refresh will show the current state.
  }
}

// Votes show as one number: agreements minus disagreements, which can be negative.
const score = computed(() => props.review.upvotes - props.review.downvotes)
// A review that many readers voted down (net -10 or lower) stays readable but is dimmed
// and carries a short warning, so it does not read with the same weight as the others.
const lowScoreLimit = -10
const disputed = computed(() => props.review.state === 'published' && score.value <= lowScoreLimit)
// In a list, replies are written in the card, opened only by its "reply" button.
const composing = ref(false)
const threadKey = ref(0)
function replied() {
  emit('updated', { ...props.review, reply_count: (props.review.reply_count ?? 0) + 1 })
}

const popped = ref(0)
function vote(value: 1 | -1) {
  popped.value = props.review.my_vote === value ? 0 : value
  void act({ action: 'vote', revision: props.review.revision, vote: props.review.my_vote === value ? 0 : value })
}

async function confirm() {
  const action = confirming.value
  if (!action) return
  await act({ action, revision: props.review.revision })
  if (!write.error.value) confirming.value = ''
}

function openPanel(next: Panel) {
  panel.value = panel.value === next ? '' : next
  reason.value = ''
  category.value = ''
  proposed.value = next === 'edit_request' ? props.review.body : ''
  success.value = ''
}

async function submitTask() {
  const kind = panel.value
  if (!kind || !reasonText.value || reasonTooLong.value) return
  if (kind === 'report' && !category.value) return
  const submission: Submission = { object_id: props.review.id, kind, reason: reasonText.value, evidence: [], ...(kind === 'report' && category.value ? { category: category.value } : {}), ...(kind === 'edit_request' ? { proposed_body: proposed.value } : {}) }
  finish = () => submitted(kind)
  const task = await write.run(`task:${props.review.id}:${kind}`, submission, (body, key) => api.submitTask(body, key))
  if (task) submitted(kind)
}

function submitted(kind: Panel) {
  success.value = t(kind === 'report' ? 'academic.review.reportSent' : 'academic.review.requestSent')
  panel.value = ''
}

async function retry() {
  const result = await write.retry()
  if (!write.error.value) {
    panel.value = ''
    confirming.value = ''
    if (result) await finish(result as never)
  }
}
</script>

<template>
  <article
    :id="`review-${review.id}`"
    ref="cardElement"
    :style="{ '--watermark': watermark }"
    class="card review"
    :class="{ reply: !isRoot && !nested, nested, focused, disputed }"
  >
    <!-- The title leads; under it, author, time, term and teachers share one line and wrap
         only when they do not fit. The corner holds the author's own state or the report action. -->
    <header class="review-head">
      <img
        v-if="avatar"
        class="review-avatar"
        :src="avatar"
        alt=""
        width="32"
        height="32"
        loading="lazy"
        referrerpolicy="no-referrer"
      >
      <span
        v-else
        class="review-avatar"
        aria-hidden="true"
      >{{ [...authorName(review)][0] }}</span>
      <div class="review-heading">
        <h3
          v-if="review.title"
          class="review-title"
          dir="auto"
        >
          <span v-if="standalone || shielded">{{ shielded ? '' : review.title }}</span>
          <RouterLink
            v-else
            :to="reviewLink(review)"
          >
            {{ review.title }}
          </RouterLink>
        </h3>
        <p class="review-byline">
          <span class="review-name">{{ authorName(review) }}</span>
          <StatusTag
            v-if="!isRoot && review.author.handle === 'author'"
            tone="info"
          >
            {{ t('academic.author.op') }}
          </StatusTag>
          <StatusTag
            v-if="review.featured"
            tone="success"
          >
            {{ t('academic.review.featured') }}
          </StatusTag>
          <span
            v-if="answers"
            class="review-answers"
          >{{ t('academic.replies.answers', { name: answers }) }}</span>
          <!-- Date, term and teacher are isolated pieces: each keeps its own direction (a Chinese name
               inside an Arabic page) and stays on one line, while the list may wrap between them.
               The separators are drawn by CSS so they follow the interface direction. -->
          <span class="subtle review-meta">
            <bdi
              v-if="review.published_at"
              class="meta-piece"
            ><time :datetime="review.published_at">{{ format.dateTime(review.published_at) }}</time></bdi>
            <bdi
              v-if="term"
              class="meta-piece"
            >{{ term.name }}</bdi>
            <bdi
              v-if="hideTarget && review.kind === 'course' && isRoot"
              class="meta-piece"
              :class="{ long: teacherText.length > 12 }"
            >{{ teacherText }}</bdi>
          </span>
          <EnrollmentBadge
            v-if="review.kind === 'course' && isRoot && review.enrollment_status"
            :status="review.enrollment_status"
          />
        </p>
      </div>
      <div class="review-corner">
        <StatusTag
          v-if="review.mine"
          :tone="stateTone(review.state)"
        >
          {{ t(`academic.state.${review.state}`) }}
        </StatusTag>
        <button
          v-else-if="published"
          class="btn btn-sm btn-ghost corner-action"
          type="button"
          :disabled="locked"
          :aria-expanded="panel === 'report'"
          @click="openPanel('report')"
        >
          <Flag aria-hidden="true" /><span>{{ t('academic.review.report') }}</span>
        </button>
      </div>
    </header>

    <p
      v-if="target && !standalone && isRoot && !hideTarget"
      class="review-context small"
    >
      <RouterLink :to="subjectPath(target)">
        <bdi>{{ target.name }}</bdi>
      </RouterLink>
      <template v-if="review.kind === 'course'">
        · <bdi>{{ teacherText }}</bdi>
      </template>
    </p>

    <p
      v-if="disputed"
      class="review-warning"
      role="note"
    >
      <TriangleAlert aria-hidden="true" />{{ t('academic.review.lowScoreWarning') }}
    </p>

    <p
      v-if="gradeText"
      class="review-grade small"
    >
      {{ gradeText }}
    </p>
    <p
      v-if="shielded"
      class="protect-hidden"
      role="note"
    >
      {{ t('academic.protect.hidden') }}
    </p>
    <p
      v-else
      ref="bodyElement"
      class="review-body prewrap ugc"
      dir="auto"
      :class="{ clamped: compact && !expanded }"
    >
      {{ review.body }}
    </p>
    <section
      v-for="item in shielded ? [] : review.appends"
      :key="item.id"
      class="review-followup"
    >
      <span class="review-followup-label">{{ t('academic.followUp') }}</span>
      <p
        class="prewrap ugc review-append"
        dir="auto"
      >
        {{ item.body }}
      </p>
      <small v-if="review.mine && item.review_requested">{{ t('verification.states.pending_review') }}</small>
      <small v-else-if="review.mine && item.state === 'rejected'">{{ t('verification.states.rejected') }}</small>
    </section>
    <form
      v-if="canWrite && (standalone || appendable) && review.mine && isRoot && published"
      class="review-followup review-followup-form"
      @submit.prevent="act({ action: 'append', revision: review.revision, body: appendBody.trim() })"
    >
      <label
        class="review-followup-label"
        :for="`append-${review.id}`"
      >{{ t('academic.followUp') }}</label>
      <textarea
        :id="`append-${review.id}`"
        v-model="appendBody"
        class="textarea"
        rows="2"
        maxlength="4000"
        required
        dir="auto"
        :disabled="locked"
        :aria-describedby="Number.isFinite(appendRetryAt) || (appendWaiting && review.published_at) ? `append-${review.id}-wait` : undefined"
      />
      <div class="review-followup-actions">
        <p
          v-if="Number.isFinite(appendRetryAt)"
          :id="`append-${review.id}-wait`"
          class="small muted"
          role="status"
        >
          {{ t('academic.followUpOpensAt', { time: format.dateTime(appendRetryAt, { dateStyle: 'medium', timeStyle: 'medium' }) }) }}
        </p>
        <p
          v-else-if="appendWaiting && review.published_at"
          :id="`append-${review.id}-wait`"
          class="small muted"
        >
          {{ t('academic.followUpOpensAt', { time: format.dateTime(Date.parse(review.published_at) + editWindowMs) }) }}
        </p>
        <button
          type="submit"
          class="btn btn-sm btn-primary"
          :disabled="locked || !appendBody.trim() || appendWaiting"
        >
          {{ t('academic.submitFollowUp') }}
        </button>
      </div>
    </form>
    <button
      v-if="compact && (overflowing || expanded)"
      class="review-more"
      type="button"
      :aria-expanded="expanded"
      @click="expanded = !expanded"
    >
      {{ t(expanded ? 'academic.review.collapse' : 'academic.review.expand') }}
    </button>

    <ul
      v-if="shownDisclosures.length"
      class="row disclosures"
      :aria-label="t('academic.disclosure.shown')"
    >
      <li
        v-for="option in shownDisclosures"
        :key="option.key"
        class="tag tag-info"
      >
        {{ t(`academic.disclosure.labels.${option.key}`) }}<template v-if="option.key !== 'teacher' && option.key !== 'real_name'">
          · {{ option.value }}
        </template>
      </li>
    </ul>

    <!-- The ratings, replies and the author's own actions start the row; the vote sits at its end as one
         control: agree, the difference, disagree. Each button's name carries its own count. -->
    <footer class="review-foot">
      <RatingBands
        v-if="review.kind === 'course' && review.ratings.some((level) => level > 0)"
        class="review-bands"
        :bands="review.ratings.map((level) => ({ level, samples: 1, courses: 1 }))"
        inline
        :school-id="review.school_id"
        :samples="false"
        compact
      />
      <div class="row review-actions">
        <button
          v-if="canWrite && (replyEnabled || (compact && isRoot)) && published"
          class="btn btn-sm btn-ghost reply-action"
          type="button"
          :disabled="locked"
          @click="compact && isRoot ? (composing = true) : emit('reply', review)"
        >
          <MessageCircle aria-hidden="true" />{{ t('academic.review.reply') }}
        </button>
        <template v-if="canWrite && review.can_edit">
          <span
            v-if="editCountdownText"
            class="subtle mono"
          >{{ editCountdownText }}</span>
          <button
            class="btn btn-sm"
            type="button"
            :disabled="locked"
            @click="confirming = 'withdraw'"
          >
            {{ t('academic.review.withdraw') }}
          </button>
          <button
            class="btn btn-sm btn-danger"
            type="button"
            :disabled="locked"
            @click="confirming = 'delete'"
          >
            {{ t('academic.review.delete') }}
          </button>
        </template>
        <template v-else-if="review.mine && review.state !== 'deleted'">
          <button
            class="btn btn-sm btn-ghost"
            type="button"
            :disabled="locked"
            :aria-expanded="panel === 'edit_request'"
            @click="openPanel('edit_request')"
          >
            {{ t('academic.review.requestEdit') }}
          </button>
          <button
            class="btn btn-sm btn-ghost"
            type="button"
            :disabled="locked"
            :aria-expanded="panel === 'delete_request'"
            @click="openPanel('delete_request')"
          >
            {{ t('academic.review.requestDelete') }}
          </button>
        </template>
      </div>
      <!-- Replies are answered, not voted on; only reviews carry a vote. -->
      <div
        v-if="canWrite && published && !nested"
        class="vote-pill"
        role="group"
        :aria-label="t('academic.review.votes')"
      >
        <button
          class="vote up"
          type="button"
          :aria-pressed="review.my_vote === 1"
          :aria-label="t('academic.review.upvote', { count: format.number(review.upvotes) })"
          :title="t('academic.review.upvote', { count: format.number(review.upvotes) })"
          :disabled="locked"
          :data-pop="popped === 1 || undefined"
          @click="vote(1)"
          @animationend="popped = 0"
        >
          <ThumbsUp aria-hidden="true" /><span class="vote-count">{{ format.number(review.upvotes) }}</span>
        </button>
        <span
          class="vote-score"
          :class="score > 0 ? 'positive' : score < 0 ? 'negative' : 'zero'"
          :aria-label="t('academic.review.score', { count: format.number(score) })"
        >{{ format.number(score) }}</span>
        <button
          class="vote down"
          type="button"
          :aria-pressed="review.my_vote === -1"
          :aria-label="t('academic.review.downvote', { count: format.number(review.downvotes) })"
          :title="t('academic.review.downvote', { count: format.number(review.downvotes) })"
          :disabled="locked"
          :data-pop="popped === -1 || undefined"
          @click="vote(-1)"
          @animationend="popped = 0"
        >
          <ThumbsDown aria-hidden="true" /><span class="vote-count">{{ format.number(review.downvotes) }}</span>
        </button>
      </div>
    </footer>

    <form
      v-if="panel"
      class="review-panel stack"
      @submit.prevent="submitTask"
    >
      <p class="small muted">
        {{ t(`academic.review.panelHint.${panel}`) }}
      </p>
      <ViolationSelect
        v-if="panel === 'report'"
        v-model="category"
        :disabled="locked"
      />
      <div class="field">
        <label class="field">
          <span class="field-label">{{ t('academic.review.reason') }}</span>
          <textarea
            v-model="reason"
            class="textarea"
            rows="3"
            required
            :disabled="locked"
            :aria-invalid="reasonTooLong || undefined"
            :aria-describedby="reasonCounterId"
          />
        </label>
        <bdi
          :id="reasonCounterId"
          :class="reasonTooLong ? 'field-error' : 'field-hint'"
          dir="ltr"
        >{{ reasonCounter }}</bdi>
      </div>
      <label
        v-if="panel === 'edit_request'"
        class="field"
      >
        <span class="field-label">{{ t('academic.review.proposedBody') }}</span>
        <textarea
          v-model="proposed"
          class="textarea"
          rows="8"
          maxlength="16000"
          required
          :disabled="locked"
        />
      </label>
      <div class="form-actions">
        <button
          class="btn btn-primary btn-sm"
          type="submit"
          :disabled="locked || !reasonText || reasonTooLong || (panel === 'report' && !category)"
        >
          {{ t('common.submit') }}
        </button>
        <button
          class="btn btn-sm"
          type="button"
          :disabled="locked"
          @click="panel = ''"
        >
          {{ t('common.cancel') }}
        </button>
      </div>
    </form>

    <MutationNotice
      v-if="!confirming"
      :busy="write.busy.value"
      :error="Number.isFinite(appendRetryAt) ? '' : write.error.value"
      :uncertain="write.uncertain.value"
      :success="success"
      @retry="retry"
    />

    <ReviewThread
      v-if="compact && isRoot && published"
      :key="`${threadKey}:${focusReply ?? ''}`"
      :root="review"
      :preview="review.reply_preview"
      :count="review.reply_count"
      :composing="composing"
      :focus-id="focusReply"
      @compose="composing = true"
      @close="composing = false"
      @replied="replied"
    />
    <ConfirmDialog
      :open="confirming !== ''"
      :title="t(confirming === 'delete' ? 'academic.review.deleteTitle' : 'academic.review.withdrawTitle')"
      :message="t(confirming === 'delete' ? (isRoot ? 'academic.review.deleteRootConfirm' : 'academic.review.deleteReplyConfirm') : 'academic.review.withdrawConfirm')"
      :confirm-label="t(confirming === 'delete' ? 'academic.review.delete' : 'academic.review.withdraw')"
      :danger="confirming === 'delete'"
      :busy="write.busy.value"
      :error="write.error.value"
      :uncertain="write.uncertain.value"
      @retry="retry"
      @confirm="confirm"
      @cancel="confirming = ''"
    />
  </article>
</template>

<style scoped>
.review { position: relative; display: grid; gap: .625rem; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
/* 读者账号短码水印覆盖在卡片上，不挡点击，打印时连同正文一起不输出。 */
.review::after { content: ''; position: absolute; inset: 0; z-index: 1; border-radius: inherit; background-image: var(--watermark, none); background-repeat: repeat; pointer-events: none; }
@media print { .review { visibility: hidden; } }
/* 输入框和行内回复编辑器保持正常选择与粘贴。 */
.review :is(input, textarea, select, .editor) { -webkit-user-select: text; user-select: text; -webkit-touch-callout: default; }
.review.reply { box-shadow: none; background: color-mix(in srgb, var(--surface) 60%, transparent); }
.review-head { display: flex; align-items: flex-start; gap: .625rem; }
.review-avatar { flex: 0 0 32px; display: grid; place-items: center; width: 32px; height: 32px; border-radius: 50%; object-fit: cover; background: var(--fill-strong); color: var(--label-2); font-size: .875rem; font-weight: 600; }
.review-heading { display: grid; flex: 1; align-content: center; gap: .125rem; min-width: 0; min-height: 32px; }
.review-byline { display: flex; flex-wrap: wrap; align-items: center; gap: .25rem .5rem; min-width: 0; margin: 0; }
.review-name { font-size: .875rem; font-weight: 550; }
.review-title + .review-byline .review-name { color: var(--label-2); font-size: .8125rem; }
.review-meta { display: inline-flex; flex-wrap: wrap; align-items: baseline; column-gap: .3125rem; font-size: .8125rem; }
/* Short pieces such as a date or a two- or three-character name never break inside; long ones still may. */
.meta-piece { white-space: nowrap; }
.meta-piece:not(:last-child)::after { content: "·"; margin-inline-start: .3125rem; }
.meta-piece.long { white-space: normal; }
.review-corner { display: flex; flex: none; align-items: center; gap: .25rem; margin-block-start: -.125rem; margin-inline-end: -.375rem; }
.corner-action { min-height: 30px; padding-inline: .5rem; color: var(--label-3); font-size: .8125rem; }
.corner-action:hover { color: var(--label); }
.corner-action svg { width: 14px; height: 14px; }
.review-title { font-size: 1.125rem; font-weight: 650; letter-spacing: var(--tracking-title); }
.review-title a { color: inherit; }
.review-title a:hover { color: var(--accent); text-decoration: none; }
.review-context { color: var(--label-2); }
/* Long text reads at about 40 Chinese characters a line; the card and its action row stay full width. */
/* Follow-ups sit under the review body as a quiet indented block, like a postscript. */
.review-followup { display: grid; gap: .375rem; padding-inline-start: .875rem; border-inline-start: 2px solid var(--separator); }
.review-followup-label { color: var(--label-2); font-size: .75rem; font-weight: 600; letter-spacing: .02em; }
.review-followup .review-append { margin: 0; }
.review-followup-form { border-inline-start-color: color-mix(in srgb, var(--accent) 35%, transparent); }
.review-followup-form .textarea { inline-size: 100%; min-block-size: 4.5rem; resize: vertical; }
.review-followup-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: .5rem .75rem; }
.review-followup-actions p { flex: 1; min-inline-size: 12rem; margin: 0; }
/* A title is one short line: it keeps its own direction (dir="auto") but lines up with the
   interface's start edge beside the byline, so a Chinese title sits on the right in Arabic. */
.review-title { text-align: match-parent; }
.review-body.clamped { display: -webkit-box; overflow: hidden; -webkit-line-clamp: 5; line-clamp: 5; -webkit-box-orient: vertical; }
.review-more { justify-self: start; padding: 0; border: 0; background: none; color: var(--accent); font: inherit; font-size: .875rem; font-weight: 550; cursor: pointer; }
.review-more:hover { text-decoration: underline; text-underline-offset: .15em; }
.review-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .5rem; }
.review-actions { gap: .25rem .375rem; }
.review-actions:empty { display: none; }
.review-bands { flex: 1 1 24rem; min-width: 0; }
.review-actions .btn-ghost { padding-inline: .625rem; }
.vote-pill { display: inline-flex; align-items: center; gap: .375rem; margin-inline-start: auto; }
/* 赞和踩各是一个带数字的描边按钮，中间是差额。选中后按钮填满本色，图标变实心。 */
.vote { --vote: var(--success); position: relative; display: inline-flex; align-items: center; gap: .3125rem; height: 28px; padding-inline: .5rem; border: 1.5px solid color-mix(in srgb, var(--vote) 70%, transparent); border-radius: 6px; background: transparent; color: var(--vote); font: inherit; font-size: .8125rem; font-weight: 600; font-variant-numeric: tabular-nums; cursor: pointer; transition: background-color .15s, color .15s, border-color .15s; }
.vote.down { --vote: var(--danger); }
.vote svg { width: 15px; height: 15px; }
.vote:hover:not(:disabled) { border-color: var(--vote); background: color-mix(in srgb, var(--vote) 12%, transparent); }
.vote:focus-visible { outline: 3px solid color-mix(in srgb, var(--accent-fill) 55%, transparent); outline-offset: 1px; }
/* In dark mode the selected fill is the bright green or red, so the label turns dark to keep 4.5:1. */
.vote[aria-pressed="true"] { border-color: var(--vote); background: var(--vote); color: light-dark(#fff, #161617); }
.vote[aria-pressed="true"]:hover:not(:disabled) { background: color-mix(in srgb, var(--vote) 88%, #000); }
.vote[aria-pressed="true"] svg { fill: currentColor; stroke-width: 1.75; }
.vote:disabled { opacity: .5; cursor: default; }
.vote-count { min-width: 1ch; }
.vote-score { min-width: 2ch; color: var(--label); font-size: .875rem; line-height: 1; font-weight: 700; font-variant-numeric: tabular-nums; text-align: center; }
.vote-score.zero { color: var(--label-3); }
.vote-score.positive { color: var(--success); }
.vote-score.negative { color: var(--danger); }
.review.disputed { opacity: .62; filter: saturate(.5); transition: opacity .2s, filter .2s; }
.review.disputed:hover, .review.disputed:focus-within { opacity: .92; filter: none; }
.review-warning { display: flex; align-items: center; gap: .375rem; margin: 0; color: var(--warning); font-size: .8125rem; font-weight: 550; }
.review-warning svg { flex: none; width: 14px; height: 14px; }
@media (max-width: 480px) { .corner-action span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; } }
.review.nested { gap: .375rem; padding: 0; border-radius: 0; background: none; box-shadow: none; }
.review.nested .review-head { gap: .5rem; }
.review.nested .review-avatar { flex-basis: 24px; width: 24px; height: 24px; font-size: .6875rem; }
.review.nested .review-heading { min-height: 24px; }
.review.nested .review-byline { gap: .125rem .375rem; }
.review.nested .review-name { font-size: .8125rem; }
.review.nested .review-meta { font-size: .75rem; }
.review.nested .review-body { padding-inline-start: 2rem; font-size: .875rem; line-height: 1.6; }
.review.nested { grid-template-columns: minmax(0, 1fr) auto; column-gap: .5rem; }
.review.nested > * { grid-column: 1 / -1; }
/* A reply keeps its reply button and vote on its name line, so each reply takes two lines. */
.review.nested > .review-head { grid-column: 1; grid-row: 1; }
.review.nested > .review-foot { grid-column: 2; grid-row: 1; flex-wrap: nowrap; align-self: start; }
.review.nested .corner-action span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.review.nested .review-actions .btn { min-height: 26px; padding-inline: .375rem; font-size: .75rem; }
.review.nested .corner-action { min-height: 26px; }
/* The report flag and the reply button share one height and centre on the name line. */
.review.nested .review-head { align-items: center; }
.review.nested .review-corner { margin-block-start: 0; margin-inline-end: 0; }
.review.nested > .review-foot { align-self: center; }
.review.nested .review-actions .btn, .review.nested .corner-action { height: 26px; min-height: 26px; }
.review.focused { margin: -.375rem; padding: .375rem; border-radius: calc(var(--radius) - 4px); background: color-mix(in srgb, var(--accent-fill) 10%, transparent); }
.review-answers { color: var(--label-2); font-size: .75rem; }
.reply-action svg { width: 14px; height: 14px; }
/* 手机上评价卡片更紧凑：小一号的头像、标题和正文，更小的间距和内边距。 */
@media (max-width: 600px) {
  .review { gap: .5rem; }
  .review.card:not(.nested) { padding: .875rem 1rem; }
  .review:not(.nested) > .review-head > .review-avatar { display: none; }
  .review-byline { gap: .125rem .375rem; }
  .review-body.clamped { -webkit-line-clamp: 6; line-clamp: 6; }
  .review.nested .review-body { padding-inline-start: 0; }
  .review.nested .review-actions .btn { padding-inline: .25rem; }
  .review-name { font-size: .875rem; }
  .review-meta { font-size: .75rem; }
  .review-title { font-size: 1rem; }
  .review-body { font-size: .9375rem; line-height: 1.6; }
  .review-more { font-size: .8125rem; }
  .review-foot { gap: .375rem; }
  .review-actions .btn-ghost { min-height: 30px; padding-inline: .375rem; font-size: .8125rem; }
  .vote { height: 28px; padding-inline: .4375rem; }
}
/* Touch screens: every vote, reply and report target is at least 40px tall, 44px where controls crowd,
   with 8px between groups. The real button grows rather than a pseudo-element, so neighbouring
   targets never overlap. A nested reply moves its actions to a second line, at the logical end. */
@media (pointer: coarse) {
  .vote-pill { gap: .5rem; }
  .vote { height: auto; min-block-size: 40px; padding-inline: .625rem; border-radius: 10px; }
  .review-foot { gap: .5rem; }
  .review-actions { gap: .5rem; }
  .review-actions .btn-ghost, .review.nested .review-actions .btn { height: auto; min-block-size: 40px; padding-inline: .625rem; }
  .corner-action, .review.nested .corner-action { height: auto; min-block-size: 44px; min-inline-size: 44px; }
  .review-more { min-block-size: 40px; padding-inline: .75rem; margin-inline-start: -.75rem; }
  .review.nested > .review-foot { grid-column: 1 / -1; grid-row: auto; justify-content: flex-end; }
}
.review-panel { padding: 1rem; border-radius: var(--radius); background: var(--fill); cursor: auto; }
.review-panel .input, .review-panel .textarea { background: var(--surface); }
</style>
