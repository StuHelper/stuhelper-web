<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Toaster } from 'vue-sonner'
import 'vue-sonner/style.css'

const { t, locale } = useI18n()
const dir = computed<'rtl' | 'ltr'>(() => (locale.value === 'ar-EG' ? 'rtl' : 'ltr'))
</script>

<template>
  <Toaster
    :dir="dir"
    position="bottom-center"
    :visible-toasts="3"
    :container-aria-label="t('common.notificationsRegion')"
    :close-button-aria-label="t('common.close')"
    :toast-options="{ class: 'app-sonner-toast' }"
  />
</template>
