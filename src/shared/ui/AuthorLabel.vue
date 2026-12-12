<script setup lang="ts">
import { closedAccountNumber } from '@stuhelper/sdk/validators'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'

const props = defineProps<{ name: string; signed: boolean }>()
const number = computed(() => props.signed && closedAccountNumber(props.name))
const { t } = useI18n()
</script>

<template>
  <RouterLink
    v-if="number"
    to="/profiles/closed"
  >
    <bdi>{{ t('profile.closedLabel', { number }) }}</bdi>
  </RouterLink>
  <span v-else>{{ name }}</span>
</template>
