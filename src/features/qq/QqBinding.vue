<script setup lang="ts">
import { Bot, CircleCheck, Copy, Link2, MessageSquare } from 'lucide-vue-next'
import { computed, onScopeDispose, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorCode } from '../../shared/api/errors'
import { useLeaveGuard } from '../../shared/composables/leave'
import { useAsync, useMutation } from '../../shared/composables/async'
import { useNow } from '../../shared/composables/clock'
import { isolate } from '../../shared/format'
import ConfirmDialog from '../../shared/ui/ConfirmDialog.vue'
import ErrorNotice from '../../shared/ui/ErrorNotice.vue'
import SheetDialog from '../../shared/ui/SheetDialog.vue'
import { toast } from '../../shared/ui/toast'
import { maskQq, qqErrorCode, useQqBindingApi, type BotPart, type QqCode, type QqPart, type QqStatus } from './api'
import QqConflictReference from './QqConflictReference.vue'

// The three QQ binding parts. Each is verified on its own, and binding is complete only
// when all three are bound. The server reports completion; the page never derives it.
// Without the module the three parts are still listed so people know what binding will
// involve; nothing is requested and every part reads as not open yet. With the module, each
// part has its own switch (`open`): a closed part keeps its saved state but offers no action.
const props = withDefaults(defineProps<{ available?: boolean; open?: Partial<Record<QqPart, boolean>> }>(), { available: true, open: () => ({ onebot: true, official: true, connect: true }) })
const partOpen = (kind: QqPart) => props.available && props.open[kind] === true
const { t, te, locale } = useI18n()
const api = useQqBindingApi()
// The clock only ticks while a verification code is on screen.
const now = useNow(1000, () => !!code.value)
const status = useAsync((signal) => api.status(signal))
if (props.available) void status.reload()

const parts = [
  { kind: 'onebot', icon: MessageSquare, tile: 'var(--c-cyan)' },
  { kind: 'official', icon: Bot, tile: 'var(--c-blue)' },
  { kind: 'connect', icon: Link2, tile: 'var(--c-indigo)' },
] as const
const bound = (value: QqStatus, kind: QqPart) => value[kind].bound
// An account that has only the older QQ login (no UnionID yet) can still remove that login here.
const unlinkable = (value: QqStatus, kind: QqPart) => bound(value, kind) || (kind === 'connect' && value.connect_login === 'reauthorize')
const count = computed(() => (status.data.value ? parts.filter((part) => bound(status.data.value!, part.kind)).length : 0))

/** Error codes from the QQ binding module, mapped to messages with a generic fallback. */
function message(failure: unknown) {
  return messageFor(errorCode(failure))
}
function messageFor(raw: string) {
  const code = qqErrorCode(raw)
  const key = `qq.errors.${code}`
  if (te(key)) return t(key)
  return t(te(`errors.${code}`) ? `errors.${code}` : 'qq.errors.unavailable')
}

// Bot verification: show a one-time code and wait for the bot to report it. Each dialog
// opening, new code or channel switch starts a new round; answers from an older round are
// dropped so a slow reply can never fill another dialog or undo a newer result.
const sheet = ref<BotPart>()
const code = ref<QqCode>()
const codeError = ref('')
const loadingCode = ref(false)
const result = ref<'part' | 'complete'>()
let round = 0
let codeRequest: AbortController | undefined
let statusRequest: AbortController | undefined
let poll: ReturnType<typeof setInterval> | undefined
let lastReturnCheck = -Infinity
const remaining = computed(() => (code.value ? Math.max(0, Math.ceil((Date.parse(code.value.expires_at) - now.value) / 1000)) : 0))
// Whether any target bot answers in the chat; the hint under the code says so.
const botReplies = computed(() => !!code.value?.bots.some((bot) => bot.replies))
async function openCode(kind: BotPart) {
  closeSheet()
  sheet.value = kind
  await newCode()
}
async function newCode() {
  const kind = sheet.value
  if (!kind || loadingCode.value) return
  const current = ++round
  stopChecking()
  codeRequest?.abort()
  codeRequest = new AbortController()
  loadingCode.value = true
  codeError.value = ''
  code.value = undefined
  result.value = undefined
  try {
    // Each request uses a new key, which makes the previous unused code of this part invalid.
    const issued = await api.code(kind, crypto.randomUUID(), locale.value, codeRequest.signal)
    if (current !== round) return
    code.value = issued
    startPolling()
  } catch (failure) {
    if (current === round) codeError.value = message(failure)
  } finally {
    if (current === round) loadingCode.value = false
  }
}

// The page reads the binding from the account status every two seconds, at once when the
// reader comes back from the QQ app, and one last time when the code runs out. Those two
// events replace an in-flight poll because its snapshot may predate the bot submission.
async function check(replace = false) {
  const kind = sheet.value
  const current = round
  if (!kind || !code.value || result.value || (statusRequest && !replace)) return
  statusRequest?.abort()
  const request = new AbortController()
  statusRequest = request
  try {
    const latest = await api.status(request.signal)
    if (statusRequest !== request || current !== round) return
    status.data.value = latest
    if (bound(latest, kind)) {
      stopPolling()
      result.value = latest.complete ? 'complete' : 'part'
    }
  } catch {
    // A failed check is retried on the next tick or when the reader comes back.
  } finally {
    if (statusRequest === request) statusRequest = undefined
  }
}
function startPolling() {
  stopPolling()
  poll = setInterval(() => void check(), 2000)
}
function stopPolling() {
  clearInterval(poll)
  poll = undefined
}
function stopChecking() {
  stopPolling()
  statusRequest?.abort()
  statusRequest = undefined
  lastReturnCheck = -Infinity
}
function closeSheet() {
  round++
  stopChecking()
  codeRequest?.abort()
  codeRequest = undefined
  loadingCode.value = false
  sheet.value = undefined
  code.value = undefined
  codeError.value = ''
  result.value = undefined
}
function onReturn() {
  if (document.visibilityState !== 'visible' || !sheet.value || !code.value || result.value) return
  const returnedAt = performance.now()
  // Switching back to the browser can dispatch visibilitychange and focus together.
  if (returnedAt - lastReturnCheck < 120) return
  lastReturnCheck = returnedAt
  void check(true)
}
document.addEventListener('visibilitychange', onReturn)
window.addEventListener('focus', onReturn)
onScopeDispose(() => {
  closeSheet()
  document.removeEventListener('visibilitychange', onReturn)
  window.removeEventListener('focus', onReturn)
})
watch(remaining, (value, previous) => {
  if (value > 0 || !previous) return
  stopPolling()
  void check(true)
})
async function copy() {
  if (!code.value) return
  try {
    await navigator.clipboard.writeText(code.value.copy_text)
    toast(t('qq.copied'))
  } catch {
    toast(t('qq.copyFailed'))
  }
}

// QQ Connect leaves the site for the QQ authorization page and returns to /me/qq/callback,
// which confirms the binding (QqCallbackView).
// The QQ login (Casdoor) and the QQ Connect binding are separate records of the same QQ.
const loginHint = computed(() => {
  const login = status.data.value?.connect_login
  return login === 'reauthorize' || login === 'out_of_sync' ? t(`qq.login.${login}`) : ''
})
const leaving = ref(false)
async function connect() {
  leaving.value = true
  try {
    const authorization = await api.startConnect(crypto.randomUUID())
    window.location.assign(authorization.url)
  } catch (failure) {
    leaving.value = false
    toast(message(failure))
  }
}

const unlinking = ref<QqPart>()
const unlinkWrite = useMutation()
useLeaveGuard(() => unlinkWrite.uncertain.value ? t('common.leaveUncertain') : unlinkWrite.busy.value ? t('common.leaveUnsaved') : '')
const busy = unlinkWrite.busy
async function unlink() {
  const kind = unlinking.value
  const value = status.data.value
  if (!kind || !value || busy.value) return
  const saved = unlinkWrite.uncertain.value ? await unlinkWrite.retry() : await unlinkWrite.run(`unlink:${kind}`, { kind, revision: value[kind].revision }, (body, key) => api.unlink(body.kind, body.revision, key))
  if (!saved) {
    const failure = unlinkWrite.error.value ?? ''
    toast(messageFor(failure))
    // The stored state moved on elsewhere: show the current one instead of the stale revision.
    if (/revision_conflict|casdoor_conflict/.test(failure)) { unlinking.value = undefined; void status.reload() }
    return
  }
  // The unlink answer may carry the QQ number in an older form, so the account state is read
  // again quietly. Apply the readback only while this unlink is still the latest known state.
  const unlinked = saved as QqStatus
  const current = round
  status.data.value = unlinked
  void api.status().then((latest) => {
    if (current === round && status.data.value === unlinked) status.data.value = latest
  }, () => undefined)
  unlinking.value = undefined
  toast(t('qq.unlinked', { part: t(`qq.parts.${kind}.title`) }))
}
function detail(value: QqStatus, kind: QqPart) {
  if (!bound(value, kind)) return t(`qq.parts.${kind}.hint`)
  return kind === 'onebot' && value.qq_number ? t('qq.parts.onebot.number', { number: isolate(maskQq(value.qq_number)) }) : t('qq.bound')
}
</script>

<template>
  <section
    class="section"
    aria-labelledby="qq-title"
  >
    <div class="row-between">
      <h2
        id="qq-title"
        class="d-title"
      >
        {{ t('qq.title') }}
      </h2>
      <span
        v-if="!available"
        class="tag"
      >{{ t('qq.notOpen') }}</span>
      <span
        v-else-if="status.data.value"
        class="tag"
        :class="status.data.value.complete ? 'tag-success' : ''"
      >{{ status.data.value.complete ? t('qq.complete') : t('qq.progress', { done: count, total: parts.length }) }}</span>
    </div>
    <p
      v-if="!available || (status.data.value && !status.data.value.complete)"
      class="muted small"
    >
      {{ t(available ? 'qq.requirement' : 'qq.notOpenHint') }}
    </p>
    <ErrorNotice
      v-if="status.status.value === 'error'"
      :code="status.error.value"
      @retry="status.reload()"
    />
    <ul
      v-else
      class="group"
      :aria-busy="(available && status.status.value === 'loading') || undefined"
    >
      <li
        v-for="part in parts"
        :key="part.kind"
        class="group-row has-icon"
      >
        <span
          class="icon-tile"
          :style="{ '--tile': part.tile }"
        ><component
          :is="part.icon"
          aria-hidden="true"
        /></span>
        <span class="group-body">
          <span class="group-title">{{ t(`qq.parts.${part.kind}.title`) }}</span>
          <span
            v-if="!available"
            class="group-detail"
          >{{ t(`qq.parts.${part.kind}.hint`) }}</span>
          <span
            v-else-if="!status.data.value"
            class="skeleton-tag"
            aria-hidden="true"
          />
          <span
            v-else
            class="group-detail"
          >{{ detail(status.data.value, part.kind) }}</span>
          <QqConflictReference
            v-if="status.data.value?.[part.kind].conflict_ref"
            :reference="status.data.value[part.kind].conflict_ref"
          />
        </span>
        <span
          v-if="!available || (status.data.value && !partOpen(part.kind) && !bound(status.data.value, part.kind))"
          class="tag"
        >{{ t('qq.notOpen') }}</span>
        <template v-else-if="status.data.value && partOpen(part.kind)">
          <button
            v-if="part.kind === 'connect' && status.data.value.connect_login === 'out_of_sync'"
            class="btn btn-sm btn-primary"
            type="button"
            :disabled="leaving"
            @click="connect"
          >
            {{ t('qq.reauthorize') }}
          </button>
          <button
            v-if="unlinkable(status.data.value, part.kind)"
            class="btn btn-sm"
            type="button"
            :aria-label="t('qq.unlinkPart', { part: t(`qq.parts.${part.kind}.title`) })"
            @click="unlinking = part.kind"
          >
            {{ t('qq.unlink') }}
          </button>
          <button
            v-if="!bound(status.data.value, part.kind) && part.kind === 'connect' && status.data.value.connect_login !== 'out_of_sync'"
            class="btn btn-sm btn-primary"
            type="button"
            :disabled="leaving"
            :aria-label="t('qq.bindPart', { part: t('qq.parts.connect.title') })"
            @click="connect"
          >
            {{ t('qq.authorize') }}
          </button>
          <button
            v-else-if="part.kind !== 'connect' && !bound(status.data.value, part.kind)"
            class="btn btn-sm btn-primary"
            type="button"
            :aria-label="t('qq.bindPart', { part: t(`qq.parts.${part.kind}.title`) })"
            @click="openCode(part.kind)"
          >
            {{ t('qq.bind') }}
          </button>
        </template>
      </li>
    </ul>
    <p
      v-if="loginHint"
      class="muted small"
    >
      {{ loginHint }}
    </p>

    <SheetDialog
      :open="!!sheet"
      :title="sheet ? t('qq.bindPart', { part: t(`qq.parts.${sheet}.title`) }) : ''"
      :description="sheet ? t(`qq.parts.${sheet}.steps`) : ''"
      @close="closeSheet"
    >
      <p
        v-if="codeError"
        class="field-error"
        role="alert"
      >
        {{ codeError }}
      </p>
      <div
        v-else-if="result && sheet"
        class="bound-result"
        role="status"
      >
        <CircleCheck aria-hidden="true" />
        <p>{{ result === 'complete' ? t('qq.completeToast') : t('qq.partBound', { part: t(`qq.parts.${sheet}.title`) }) }}</p>
      </div>
      <template v-else-if="code">
        <p
          class="code"
          :aria-label="t('qq.codeLabel')"
        >
          {{ code.copy_text }}
        </p>
        <p
          v-if="code.bots.length"
          class="muted small center"
        >
          {{ t('qq.sendTo', { bots: code.bots.map((bot) => bot.display_name || bot.bot_id).join(', ') }) }}
        </p>
        <p
          class="subtle center"
          aria-live="polite"
        >
          {{ remaining ? t('qq.expiresIn', { minutes: Math.floor(remaining / 60), seconds: String(remaining % 60).padStart(2, '0') }) : t('qq.expired') }}
        </p>
        <p class="notice notice-warning small">
          {{ t('qq.ownCodeOnly') }}
        </p>
        <p
          v-if="remaining"
          class="notice notice-info small"
          role="status"
        >
          {{ t(botReplies ? 'qq.waitingReply' : 'qq.waiting') }}
        </p>
      </template>
      <p
        v-else
        class="muted center"
        role="status"
      >
        {{ t('common.loading') }}
      </p>
      <div
        v-if="result"
        class="form-actions"
      >
        <button
          class="btn btn-primary"
          type="button"
          @click="closeSheet"
        >
          {{ t('common.close') }}
        </button>
      </div>
      <div
        v-else
        class="form-actions"
      >
        <button
          v-if="code && remaining"
          class="btn btn-primary"
          type="button"
          @click="copy"
        >
          <Copy aria-hidden="true" />{{ t('qq.copy') }}
        </button>
        <button
          class="btn"
          type="button"
          :disabled="loadingCode"
          @click="newCode"
        >
          {{ t('qq.newCode') }}
        </button>
      </div>
    </SheetDialog>
    <ConfirmDialog
      :open="!!unlinking"
      :title="unlinking ? t('qq.unlinkPart', { part: t(`qq.parts.${unlinking}.title`) }) : ''"
      :message="t(unlinking === 'connect' ? 'qq.unlinkConnectWarning' : 'qq.unlinkWarning')"
      :confirm-label="t('qq.unlink')"
      :busy="busy"
      danger
      @confirm="unlink"
      @cancel="!busy && !unlinkWrite.uncertain.value && (unlinking = undefined)"
    />
  </section>
</template>

<style scoped>
.code { padding: 1rem; border-radius: var(--radius); background: var(--fill); font-family: var(--mono); font-size: 1.375rem; font-weight: 600; letter-spacing: .08em; text-align: center; overflow-wrap: anywhere; user-select: all; }
.center { text-align: center; }
.bound-result { display: grid; justify-items: center; gap: .5rem; padding-block: 1.25rem; color: var(--success); font-size: 1.0625rem; font-weight: 600; text-align: center; }
.bound-result svg { inline-size: 2.5rem; block-size: 2.5rem; }
.bound-result p { margin: 0; }
</style>
