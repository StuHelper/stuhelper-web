<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ArrowDown, CircleCheck, Clock3 } from 'lucide-vue-next'
import { localeOptions } from '../../app/i18n'
import { errorCode } from '../../shared/api/errors'
import ErrorNotice from '../../shared/ui/ErrorNotice.vue'
import SheetDialog from '../../shared/ui/SheetDialog.vue'
import { reviewFaqSlug, useLegalApi, type ReadingAttempt } from '../legal/api'
import { layoutFaq } from './faq-layout'

// Before the first course review goes out, its author reads the review FAQ through: at
// least 20 seconds and to the end of the text. The server starts the timer when the text
// is handed out and checks time, version, language and digest on confirmation; reaching
// the end is detected here. Closing the dialog keeps the review as typed.
// `publish` when a refused publication opened it (confirming sends the review); otherwise it
// opened with the editor and confirming only lets the author write.
const props = withDefaults(defineProps<{ open: boolean; publish?: boolean }>(), { publish: true })
const emit = defineEmits<{ confirmed: []; close: [] }>()
const { t, locale } = useI18n()
const api = useLegalApi()

const attempt = shallowRef<ReadingAttempt>()
const loading = ref(false)
const error = ref('')
const note = ref('')
const busy = ref(false)
const reachedEnd = ref(false)
// How far the text has been scrolled (0–1), drawn with the remaining time as one progress bar.
const scrolled = ref(0)
// Deadlines on the page's own monotonic clock driven by the server's `available_at` timestamp.
const totalWaitMs = ref(0)
const readyAt = ref(0)
const now = ref(0)
const scroller = ref<HTMLElement>()
const rail = ref<HTMLElement>()
let ticker: ReturnType<typeof setInterval> | undefined
let controller: AbortController | undefined

const layout = computed(() => (attempt.value ? layoutFaq(attempt.value.document.html, attempt.value.document.version) : { html: '', headings: [] }))
// The contents rail lists the questions once there are enough of them to be worth a list.
const contents = computed(() => (layout.value.headings.filter((heading) => heading.kind === 'question').length >= 3 ? layout.value.headings : []))
// The heading of the part being read, marked in the contents.
const active = ref('')
const dir = computed(() => localeOptions.find((item) => item.value === attempt.value?.document.locale)?.direction ?? 'auto')
const secondsLeft = computed(() => Math.max(0, Math.ceil((readyAt.value - now.value) / 1000)))
const ready = computed(() => !!attempt.value && secondsLeft.value === 0 && reachedEnd.value)
// Both conditions must be met, so the bar shows the one that is further behind.
const progress = computed(() => {
  if (!attempt.value) return 0
  const time = totalWaitMs.value > 0 ? 1 - Math.min(1, Math.max(0, (readyAt.value - now.value) / totalWaitMs.value)) : 1
  return Math.min(time, reachedEnd.value ? 1 : scrolled.value)
})

function stop() {
  if (frame) cancelAnimationFrame(frame)
  frame = 0
  controller?.abort()
  if (ticker) clearInterval(ticker)
  ticker = undefined
}

async function start() {
  stop()
  controller = new AbortController()
  const { signal } = controller
  loading.value = true
  error.value = ''
  reachedEnd.value = false
  scrolled.value = 0
  active.value = ''
  attempt.value = undefined
  try {
    const status = await api.readingStatus(reviewFaqSlug, locale.value, signal)
    if (signal.aborted) return
    if (!status.required) {
      emit('confirmed')
      return
    }
    const opened = await api.startReading(reviewFaqSlug, locale.value, signal)
    if (signal.aborted) return
    // Respect the server's policy-controlled `available_at` timestamp without a hardcoded client floor.
    const serverWait = Date.parse(opened.available_at) - Date.now()
    const waitMs = Number.isFinite(serverWait) ? Math.max(0, serverWait) : 0
    totalWaitMs.value = waitMs
    readyAt.value = performance.now() + waitMs
    now.value = performance.now()
    attempt.value = opened
    ticker = setInterval(() => { now.value = performance.now() }, 250)
    await nextTick()
    checkEnd()
    markActive()
  } catch (failure) {
    if (signal.aborted) return
    if (errorCode(failure) === 'reading_not_required') emit('confirmed')
    else error.value = errorCode(failure)
  } finally {
    if (!signal.aborted) loading.value = false
  }
}

// Links in the FAQ (privacy policy, terms) open in a new tab so the review being written stays.
function openLink(event: MouseEvent) {
  const link = event.target instanceof Element ? event.target.closest('a[href]') : null
  if (!(link instanceof HTMLAnchorElement)) return
  event.preventDefault()
  window.open(link.href, '_blank', 'noopener')
}

// The end counts as reached when the last line is in view, or at once when the text fits.
function checkEnd() {
  const element = scroller.value
  if (!element || reachedEnd.value) return
  const range = element.scrollHeight - element.clientHeight
  scrolled.value = range > 0 ? Math.min(1, element.scrollTop / range) : 1
  if (element.scrollTop + element.clientHeight >= element.scrollHeight - 8) reachedEnd.value = true
}

// The active heading is the last one in the top part of the visible text (a fifth of it, at most
// 80px, so a jump marks the question it landed on and not the next one when that is close below).
// At the end of the text it is the last heading, which may never reach that line.
let frame = 0
function markActive() {
  frame = 0
  const element = scroller.value
  if (!element || contents.value.length === 0) return
  const top = element.getBoundingClientRect().top + Math.min(element.clientHeight / 5, 80)
  const atEnd = element.scrollTop + element.clientHeight >= element.scrollHeight - 8
  let current = contents.value[0]?.id ?? ''
  for (const heading of contents.value) {
    const target = element.querySelector(`[id="${heading.id}"]`)
    if (target && (atEnd || target.getBoundingClientRect().top <= top)) current = heading.id
  }
  active.value = current
}

function onScroll() {
  checkEnd()
  if (!frame) frame = requestAnimationFrame(markActive)
}

// Jumps inside the text's own scrolling region and moves focus to the heading, so reading
// (and a screen reader) continues there.
function jump(id: string) {
  const element = scroller.value
  const target = element?.querySelector<HTMLElement>(`[id="${id}"]`)
  if (!element || !target) return
  const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const top = element.scrollTop + target.getBoundingClientRect().top - element.getBoundingClientRect().top - 12
  element.scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' })
  // After a keyboard press the browser shows this focus as :focus-visible; after a pointer click it does not.
  target.focus({ preventScroll: true })
  active.value = id
}

async function confirm() {
  const current = attempt.value
  const signal = controller?.signal
  if (!current || !ready.value || busy.value || !signal || signal.aborted) return
  busy.value = true
  note.value = ''
  error.value = ''
  try {
    await api.confirmReading(reviewFaqSlug, { version: current.document.version, locale: current.document.locale, digest: current.document.digest, scrolled_to_end: true }, signal)
    if (signal.aborted) return
    stop()
    emit('confirmed')
  } catch (failure) {
    if (signal.aborted) return
    const code = errorCode(failure)
    if (code === 'reading_not_required') {
      stop()
      emit('confirmed')
    } else if (code === 'reading_version_changed' || code === 'reading_not_started') {
      // A newer FAQ was published while reading: read that one from the start.
      note.value = t('academic.faq.changed')
      await start()
    } else if (code === 'reading_too_early') {
      note.value = t('academic.faq.tooEarly')
      now.value = performance.now()
      readyAt.value = now.value + 3000
    } else {
      error.value = code
    }
  } finally {
    busy.value = false
  }
}

// Keeps the marked question in view inside the contents rail, which scrolls on its own.
watch(active, (id) => {
  const nav = rail.value
  const item = id ? nav?.querySelector<HTMLElement>(`[data-target="${id}"]`) : null
  if (!nav || !item) return
  const top = item.offsetTop - nav.offsetTop
  if (top < nav.scrollTop) nav.scrollTop = top - 8
  else if (top + item.offsetHeight > nav.scrollTop + nav.clientHeight) nav.scrollTop = top + item.offsetHeight - nav.clientHeight + 8
}, { flush: 'post' })

watch(() => props.open, (open) => {
  note.value = ''
  if (open) void start()
  else stop()
}, { immediate: true })
onBeforeUnmount(stop)
</script>

<template>
  <SheetDialog
    :open="open"
    reading
    fixed-actions
    :title="t(publish ? 'academic.faq.title' : 'academic.faq.titleWrite')"
    :description="t(publish ? 'academic.faq.description' : 'academic.faq.descriptionWrite')"
    @close="emit('close')"
  >
    <div class="faq-reading">
      <p
        v-if="note"
        class="notice notice-warning"
        role="status"
      >
        {{ note }}
      </p>
      <ErrorNotice
        v-if="error"
        :code="error"
        @retry="attempt ? confirm() : start()"
      />
      <p
        v-else-if="loading"
        class="muted"
        role="status"
      >
        {{ t('common.loading') }}
      </p>
      <div
        v-if="attempt"
        class="faq-layout"
        :class="{ 'has-contents': contents.length > 0 }"
      >
        <!-- Reading progress along the top edge of the text: the condition further behind. -->
        <span
          class="faq-meter"
          :class="{ done: ready }"
          aria-hidden="true"
        ><i :style="{ inlineSize: `${Math.round(progress * 100)}%` }" /></span>
        <nav
          v-if="contents.length"
          ref="rail"
          class="faq-contents"
          :aria-label="t('academic.faq.contents')"
          :lang="attempt.document.locale"
          :dir="dir"
        >
          <p
            class="faq-contents-heading"
            aria-hidden="true"
          >
            {{ t('academic.faq.contents') }}
          </p>
          <ul>
            <li
              v-for="heading in contents"
              :key="heading.id"
              :class="`faq-contents-${heading.kind}`"
            >
              <button
                type="button"
                :data-target="heading.id"
                :aria-current="active === heading.id ? 'location' : undefined"
                @click="jump(heading.id)"
              >
                <span
                  v-if="heading.number"
                  class="faq-contents-number"
                  aria-hidden="true"
                >{{ heading.number }}</span>
                <span>{{ heading.text }}</span>
              </button>
            </li>
          </ul>
        </nav>
        <div
          ref="scroller"
          class="faq-text"
          tabindex="0"
          :lang="attempt.document.locale"
          :dir="dir"
          :aria-label="attempt.document.title"
          @scroll.passive="onScroll"
        >
          <!-- The server's rendered, sanitised help HTML; its digest is what the confirmation names. -->
          <!-- eslint-disable vue/no-v-html -->
          <div
            class="faq-body"
            @click="openLink"
            v-html="layout.html"
          />
          <!-- eslint-enable vue/no-v-html -->
        </div>
      </div>
      <div
        v-if="attempt"
        class="faq-actions"
      >
        <!-- The remaining time and the scrolling requirement show side by side, so it is clear
             that both are needed; the confirm button keeps its place once it unlocks. -->
        <p
          class="faq-progress"
          aria-live="polite"
        >
          <span
            v-if="secondsLeft"
            class="faq-chip faq-chip-wait"
          ><Clock3 aria-hidden="true" />{{ t('academic.faq.wait', { seconds: secondsLeft }) }}</span>
          <span
            v-if="!reachedEnd"
            class="faq-chip faq-chip-scroll"
          ><ArrowDown aria-hidden="true" />{{ t('academic.faq.scroll') }}</span>
          <span
            v-if="ready"
            class="faq-chip faq-chip-ready"
          ><CircleCheck aria-hidden="true" />{{ t(publish ? 'academic.faq.ready' : 'academic.faq.readyWrite') }}</span>
        </p>
        <button
          class="btn"
          type="button"
          @click="emit('close')"
        >
          {{ t('common.cancel') }}
        </button>
        <button
          class="btn btn-primary"
          type="button"
          :disabled="!ready || busy"
          :aria-busy="busy || undefined"
          @click="confirm"
        >
          {{ busy ? t('academic.faq.confirming') : t(publish ? 'academic.faq.confirm' : 'academic.faq.confirmRead') }}
        </button>
      </div>
    </div>
  </SheetDialog>
</template>

<style scoped>
/* One scrolling region: the FAQ text takes the space left in the sheet and the actions stay below it.
   On wide screens a contents rail stands at the inline start of the text and scrolls on its own. */
.faq-reading { display: flex; flex: 1 1 auto; flex-direction: column; gap: .75rem; min-block-size: 0; }
.faq-layout { position: relative; display: grid; flex: 1 1 auto; grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); min-block-size: 8rem; overflow: hidden; border-radius: var(--radius-lg); background: var(--surface); box-shadow: inset 0 0 0 1px var(--separator); }
.faq-text { position: relative; min-block-size: 0; overflow-y: auto; overscroll-behavior: contain; border-radius: inherit; }
.faq-text:focus-visible { outline: 3px solid var(--focus-ring); outline-offset: -3px; }

.faq-meter { position: absolute; inset-block-start: 0; inset-inline: 0; z-index: 1; block-size: 3px; background: var(--fill); overflow: hidden; }
.faq-meter i { display: block; block-size: 100%; border-start-end-radius: 3px; border-end-end-radius: 3px; background: var(--accent-fill); transition: inline-size .25s linear, background-color .3s; }
.faq-meter.done i { background: var(--success); }

/* Contents rail: numbered questions under their group names, the one being read marked. */
.faq-contents { display: none; min-block-size: 0; padding: 1rem .625rem; overflow-y: auto; overscroll-behavior: contain; border-inline-end: 1px solid var(--separator); background: color-mix(in srgb, var(--fill) 45%, transparent); }
.faq-contents-heading { margin: 0 0 .5rem; padding-inline: .625rem; color: var(--label-3); font-size: .75rem; font-weight: 650; letter-spacing: .06em; }
.faq-contents ul { display: grid; gap: 2px; margin: 0; padding: 0; list-style: none; }
.faq-contents button { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: start; gap: .5rem; inline-size: 100%; min-block-size: 36px; padding: .4375rem .625rem; border: 0; border-radius: 10px; background: none; color: var(--label-2); font: inherit; font-size: .875rem; line-height: 1.45; text-align: start; cursor: pointer; transition: background-color .2s, color .2s; }
.faq-contents button:hover { background: var(--fill); color: var(--label); }
.faq-contents button:focus-visible { outline: 3px solid var(--focus-ring); outline-offset: -3px; }
.faq-contents button[aria-current] { background: var(--accent-soft); color: var(--accent); font-weight: 600; }
.faq-contents-group:not(:first-child) { margin-block-start: .75rem; }
.faq-contents-group button { grid-template-columns: minmax(0, 1fr); color: var(--label); font-size: .8125rem; font-weight: 700; }
.faq-contents-number { display: grid; place-items: center; min-inline-size: 1.375rem; block-size: 1.375rem; margin-block-start: .0625rem; padding-inline: .25rem; border-radius: var(--pill); background: var(--fill); font-size: .75rem; font-weight: 650; font-variant-numeric: tabular-nums; }
/* --chip-on keeps white numbers at 4.5:1 or more in both appearances (--accent-fill is 3.98:1 in dark). */
.faq-contents button[aria-current] .faq-contents-number { background: var(--chip-on); color: var(--on-accent); }

/* The text column keeps about 40 to 46 characters per line however wide the sheet is. */
.faq-body { counter-reset: faq-question; max-inline-size: 44em; margin-inline: auto; padding: 1.5rem 1.25rem 2.5rem; color: var(--label); font-size: 1.0625rem; line-height: 1.85; overflow-wrap: anywhere; }
.faq-body :deep(:is(h1, h2, h3)) { scroll-margin-block-start: .75rem; }
/* A jump from the contents moves focus to the question; a keyboard jump shows where it landed. */
.faq-body :deep(:is(h1, h2, h3):focus) { outline: none; }
.faq-body :deep(:is(h1, h2, h3):focus-visible) { border-radius: 6px; outline: 3px solid var(--focus-ring); outline-offset: 4px; }
.faq-body :deep(h1) { margin-block-end: .75rem; font-size: 1.25rem; font-weight: 700; }
/* Group names above the questions read as a labelled divider. */
.faq-body :deep(.faq-group) { display: flex; align-items: center; gap: .75rem; margin-block: 2.25rem .25rem; color: var(--accent); font-size: .875rem; font-weight: 700; letter-spacing: .04em; line-height: 1.5; }
.faq-body :deep(.faq-group)::after { content: ''; flex: 1; block-size: 1px; background: color-mix(in srgb, var(--accent) 25%, transparent); }
.faq-body :deep(.faq-group:first-child) { margin-block-start: 0; }
/* Each question with its answer is one section, numbered and separated by a thin line. */
.faq-body :deep(.faq-question) { counter-increment: faq-question; padding-block: 1.375rem; border-block-start: 1px solid var(--separator); }
.faq-body :deep(.faq-group + .faq-question), .faq-body :deep(.faq-question:first-child) { border-block-start: 0; }
.faq-body :deep(.faq-question:has(+ .faq-group)), .faq-body :deep(.faq-question:last-child) { padding-block-end: .5rem; }
.faq-body :deep(.faq-question-title) { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: .75rem; margin-block: 0 .5rem; font-size: 1.1875rem; font-weight: 680; line-height: 1.5; }
.faq-body :deep(.faq-question-title)::before { content: counter(faq-question); content: counter(faq-question) / ''; display: grid; place-items: center; inline-size: 1.75rem; block-size: 1.75rem; margin-block-start: .0625rem; border-radius: 50%; background: var(--accent-soft); color: var(--accent); font-size: .875rem; font-weight: 700; font-variant-numeric: tabular-nums; }
.faq-body :deep(.faq-question > :not(.faq-question-title)) { margin-inline-start: 2.375rem; }
.faq-body :deep(p), .faq-body :deep(ul), .faq-body :deep(ol) { margin-block: .75rem; }
.faq-body :deep(ul), .faq-body :deep(ol) { padding-inline-start: 1.375rem; }
.faq-body :deep(ul) { list-style: disc; }
.faq-body :deep(ol) { list-style: decimal; }
.faq-body :deep(li) { margin-block: .375rem; padding-inline-start: .125rem; }
.faq-body :deep(li::marker) { color: var(--accent); font-weight: 650; }
.faq-body :deep(strong) { font-weight: 650; }
.faq-body :deep(a) { color: var(--accent); text-decoration: underline; text-decoration-color: color-mix(in srgb, var(--accent) 40%, transparent); text-underline-offset: .2em; }
.faq-body :deep(a:hover) { text-decoration-color: currentColor; }
/* Points that open with a bold lead: the lead becomes the title of a tinted block. */
.faq-body :deep(.faq-points) { display: grid; gap: .625rem; padding: 0; list-style: none; counter-reset: faq-point; }
.faq-body :deep(.faq-points > li) { counter-increment: faq-point; margin: 0; padding: .75rem 1rem; border-inline-start: 3px solid var(--accent-fill); border-radius: var(--radius-sm); background: var(--accent-soft); line-height: 1.8; }
.faq-body :deep(.faq-points > li > strong:first-child) { display: block; margin-block-end: .125rem; color: var(--accent); }
.faq-body :deep(ol.faq-points > li > strong:first-child)::before { content: counter(faq-point) '. '; }
/* A paragraph that is entirely bold is a key note. */
.faq-body :deep(.legal-key) { padding: .875rem 1rem; border-radius: var(--radius-sm); background: var(--warning-soft); }
/* Quoted example sentences. */
.faq-body :deep(.faq-quote) { padding: .0625rem .25rem; border-radius: 5px; background: var(--fill); -webkit-box-decoration-break: clone; box-decoration-break: clone; }
.faq-body :deep(.faq-points .faq-quote) { background: color-mix(in srgb, var(--surface) 75%, transparent); }
.faq-body :deep(.legal-table) { margin-block: 1rem; overflow-x: auto; border: 1px solid var(--separator); border-radius: var(--radius-sm); }
.faq-body :deep(table) { inline-size: 100%; border-collapse: collapse; font-size: .9375rem; line-height: 1.65; }
.faq-body :deep(th), .faq-body :deep(td) { padding: .5rem .75rem; border-block-end: 1px solid var(--separator); text-align: start; vertical-align: top; }
.faq-body :deep(th) { background: var(--fill); font-weight: 620; }
.faq-body :deep(blockquote) { margin-block: .75rem; padding-inline-start: 1rem; border-inline-start: 3px solid var(--separator); color: var(--label-2); }

/* Status chips on their own line, then cancel and confirm side by side, each at least 44px tall. */
.faq-actions { flex: none; display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 3fr); gap: .5rem; }
.faq-progress { grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: center; gap: .375rem .5rem; min-block-size: 1.75rem; margin: 0; font-size: .8125rem; font-variant-numeric: tabular-nums; }
.faq-chip { display: inline-flex; align-items: center; gap: .375rem; padding: .25rem .625rem; border-radius: var(--pill); font-weight: 600; line-height: 1.3; }
.faq-chip svg { flex: none; inline-size: 1rem; block-size: 1rem; }
.faq-chip-wait { background: var(--warning-soft); color: var(--warning); }
.faq-chip-scroll { background: var(--info-soft); color: var(--info); }
.faq-chip-ready { background: var(--success-soft); color: var(--success); }
.faq-actions .btn { min-block-size: 44px; padding-inline: .75rem; }

@media (min-width: 641px) {
  .faq-actions { grid-template-columns: minmax(0, 1fr) auto auto; align-items: center; }
  .faq-progress { grid-column: 1; }
  .faq-actions .btn { padding-inline: 1.25rem; }
}
@media (min-width: 960px) {
  .faq-layout.has-contents { grid-template-columns: 12rem minmax(0, 1fr); }
  .faq-contents { display: block; }
}
@media (max-width: 640px) {
  /* Phones keep every pixel of width for the text: no frame, only lines above and below it. */
  .faq-layout { border-radius: 0; background: none; box-shadow: 0 -1px 0 var(--separator), 0 1px 0 var(--separator); }
  .faq-body { padding: 1rem .125rem 1.75rem; font-size: 1rem; line-height: 1.8; }
  .faq-body :deep(.faq-question-title) { gap: .625rem; font-size: 1.0625rem; }
  .faq-body :deep(.faq-question-title)::before { inline-size: 1.5rem; block-size: 1.5rem; font-size: .8125rem; }
  .faq-body :deep(.faq-question > :not(.faq-question-title)) { margin-inline-start: 0; }
  .faq-body :deep(.faq-points > li) { padding: .625rem .875rem; }
}
/* Short screens (320×360): the text keeps its own region above the actions, so its last line is
   never under them. The sheet's description moves out of sight (it stays the dialog's accessible
   description, and the status chips say the same), the chips get smaller, and the text shrinks to
   the room left, at least 4.5rem. */
@media (max-height: 560px) {
  .faq-reading { gap: .5rem; }
  .faq-layout { min-block-size: 4.5rem; }
  .faq-actions { gap: .375rem .5rem; }
  .faq-progress { gap: .25rem; min-block-size: 0; font-size: .75rem; }
  .faq-chip { padding: .125rem .5rem; }
  .faq-chip svg { inline-size: .875rem; block-size: .875rem; }
}
@media (prefers-reduced-motion: reduce) {
  .faq-meter i, .faq-contents button { transition: none; }
}
</style>
