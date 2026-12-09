<script setup lang="ts">
import { ShieldCheck } from 'lucide-vue-next'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useGuard } from '../../shared/guard'
import { useErrorText } from '../../shared/ui/messages'
import SheetDialog from '../../shared/ui/SheetDialog.vue'
import { loadTencentCaptcha, mapTencentCaptchaLanguage } from './tencentCaptcha'

const { t, locale } = useI18n()
const errorText = useErrorText()
const guard = useGuard()
const widgetOpen = ref(false)
const localError = ref('')
const pending = computed(() => guard?.pending.value ?? null)
const verifying = computed(() => widgetOpen.value || Boolean(guard?.verifying.value))
const open = computed(() => pending.value !== null)
const failureMessage = computed(() => {
  if (localError.value) return localError.value
  const code = guard?.lastError.value ?? ''
  if (!code) return ''
  return code === 'forbidden' ? t('guard.challenge.failed') : errorText(code)
})

watch(() => pending.value?.challenge.nonce, () => {
  widgetOpen.value = false
  localError.value = ''
})

function close() {
  widgetOpen.value = false
  localError.value = ''
  guard?.cancelChallenge()
}

async function startVerification() {
  const active = pending.value
  if (!active || !guard || verifying.value) return
  widgetOpen.value = true
  localError.value = ''
  guard.clearError()

  let Captcha
  try {
    Captcha = await loadTencentCaptcha()
  } catch {
    widgetOpen.value = false
    localError.value = t('guard.challenge.loadFailed')
    return
  }

  // If the challenge was cancelled or replaced while the script was loading, do not open a stale widget.
  if (pending.value?.challenge.nonce !== active.challenge.nonce) {
    widgetOpen.value = false
    return
  }

  try {
    const widget = new Captcha(
      active.challenge.captcha_app_id,
      (res) => {
        widgetOpen.value = false
        if (pending.value?.challenge.nonce !== active.challenge.nonce) return
        if (res.ret === 0 && res.ticket && res.randstr) {
          guard.submitProof({ ticket: res.ticket, randstr: res.randstr })
          return
        }
        // ret === 2 indicates user explicitly dismissed the Tencent Captcha modal.
        if (res.ret !== 2) {
          localError.value = t('guard.challenge.failed')
        }
      },
      { userLanguage: mapTencentCaptchaLanguage(locale.value) },
    )
    widget.show()
  } catch {
    widgetOpen.value = false
    localError.value = t('guard.challenge.loadFailed')
  }
}
</script>

<template>
  <SheetDialog
    :open="open"
    :title="t('guard.challenge.title')"
    :description="t('guard.challenge.detail')"
    @close="close"
  >
    <div
      v-if="pending"
      class="stack guard-challenge-body"
      data-testid="guard-challenge-dialog"
    >
      <p class="row small muted">
        <ShieldCheck aria-hidden="true" />
        <span>{{ t('guard.challenge.level', { level: pending.challenge.level }) }}</span>
      </p>
      <p
        v-if="failureMessage"
        class="small error"
        role="alert"
        data-testid="guard-challenge-error"
      >
        {{ failureMessage }}
      </p>
      <div class="form-actions">
        <button
          class="btn"
          type="button"
          data-testid="guard-challenge-cancel"
          @click="close"
        >
          {{ t('common.cancel') }}
        </button>
        <button
          class="btn btn-primary"
          type="button"
          :disabled="verifying"
          data-testid="guard-challenge-confirm"
          @click="startVerification"
        >
          {{ t('guard.challenge.verify') }}
        </button>
      </div>
    </div>
  </SheetDialog>
</template>

<style scoped>
.guard-challenge-body { padding-block: .5rem; }
</style>
