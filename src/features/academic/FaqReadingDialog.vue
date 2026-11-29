<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { localeOptions } from '../../app/i18n'
import { errorCode } from '../../shared/api/errors'
import ErrorNotice from '../../shared/ui/ErrorNotice.vue'
import SheetDialog from '../../shared/ui/SheetDialog.vue'
import { layoutDocument } from '../legal/document'
import { reviewFaqSlug, useLegalApi, type ReadingAttempt } from '../legal/api'

// Before the first course review goes out, its author reads the review FAQ through: at
// least 20 seconds and to the end of the text. The server starts the timer when the text
// is handed out and checks time, version, language and digest on confirmation; reaching
// the end is detected here. Closing the dialog keeps the review as typed.
const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ confirmed: []; close: [] }>()
const { t, locale } = useI18n()
const api = useLegalApi()
const minimumMs = 20_000

const attempt = shallowRef<ReadingAttempt>()
const loading = ref(false)
const error = ref('')
const note = ref('')
const busy = ref(false)
const reachedEnd = ref(false)
// Deadlines on the page's own monotonic clock, so a wrong system clock cannot shorten them.
const readyAt = ref(0)
const now = ref(0)
const scroller = ref<HTMLElement>()
let ticker: ReturnType<typeof setInterval> | undefined
let controller: AbortController | undefined

const html = computed(() => (attempt.value ? layoutDocument(attempt.value.document.html, attempt.value.document.version).html : ''))
const dir = computed(() => localeOptions.find((item) => item.value === attempt.value?.document.locale)?.direction ?? 'auto')
const secondsLeft = computed(() => Math.max(0, Math.ceil((readyAt.value - now.value) / 1000)))
const ready = computed(() => !!attempt.value && secondsLeft.value === 0 && reachedEnd.value)

function stop() {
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
    // The server's earliest instant counts too, read as a distance from now.
    const serverWait = Date.parse(opened.available_at) - Date.now()
    readyAt.value = performance.now() + Math.max(minimumMs, Number.isFinite(serverWait) ? serverWait : 0)
    now.value = performance.now()
    attempt.value = opened
    ticker = setInterval(() => { now.value = performance.now() }, 250)
    await nextTick()
    checkEnd()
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
  if (element.scrollTop + element.clientHeight >= element.scrollHeight - 8) reachedEnd.value = true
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
    wide
    :title="t('academic.faq.title')"
    :description="t('academic.faq.description')"
    @close="emit('close')"
  >
    <div class="faq-reading stack-sm">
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
        ref="scroller"
        class="faq-text"
        tabindex="0"
        :lang="attempt.document.locale"
        :dir="dir"
        :aria-label="attempt.document.title"
        @scroll.passive="checkEnd"
      >
        <!-- The server's rendered, sanitised help HTML; its digest is what the confirmation names. -->
        <!-- eslint-disable vue/no-v-html -->
        <div
          class="faq-body"
          @click="openLink"
          v-html="html"
        />
        <!-- eslint-enable vue/no-v-html -->
      </div>
      <div
        v-if="attempt"
        class="faq-actions"
      >
        <p
          class="faq-progress subtle"
          aria-live="polite"
        >
          <template v-if="secondsLeft">
            {{ t('academic.faq.wait', { seconds: secondsLeft }) }}
          </template>
          <template v-else-if="!reachedEnd">
            {{ t('academic.faq.scroll') }}
          </template>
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
          {{ busy ? t('academic.faq.confirming') : t('academic.faq.confirm') }}
        </button>
      </div>
    </div>
  </SheetDialog>
</template>

<style scoped>
.faq-text { max-height: min(58dvh, 36rem); overflow-y: auto; padding: 1rem 1.125rem; border-radius: var(--radius); background: var(--fill); overscroll-behavior: contain; }
.faq-text:focus-visible { outline: 3px solid color-mix(in srgb, var(--accent-fill) 55%, transparent); outline-offset: 2px; }
.faq-body { font-size: .9375rem; line-height: 1.8; overflow-wrap: anywhere; }
.faq-body :deep(h1) { margin-block-end: .75rem; font-size: 1.25rem; font-weight: 700; }
.faq-body :deep(h2) { margin-block: 1.5rem .5rem; font-size: 1.0625rem; font-weight: 650; }
.faq-body :deep(h2:first-child) { margin-block-start: 0; }
.faq-body :deep(h3) { margin-block: 1rem .375rem; font-size: 1rem; font-weight: 620; }
.faq-body :deep(p), .faq-body :deep(ul), .faq-body :deep(ol) { margin-block: .5rem; }
.faq-body :deep(ul), .faq-body :deep(ol) { padding-inline-start: 1.375rem; }
.faq-body :deep(ul) { list-style: disc; }
.faq-body :deep(ol) { list-style: decimal; }
.faq-body :deep(a) { color: var(--accent); text-decoration: underline; text-underline-offset: .2em; }
.faq-actions { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; }
.faq-progress { flex: 1; min-width: 10rem; margin: 0; font-size: .8125rem; font-variant-numeric: tabular-nums; }
</style>
