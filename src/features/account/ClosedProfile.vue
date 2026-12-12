<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { UserRoundX } from 'lucide-vue-next'

const { t } = useI18n()
</script>

<template>
  <article class="card stack closed-profile">
    <UserRoundX
      aria-hidden="true"
      :size="32"
    />
    <h1>{{ t('profile.closedTitle') }}</h1>
    <p class="subtle">
      {{ t('profile.closedNotice') }}
    </p>
  </article>
</template>

<style scoped>
.closed-profile { max-inline-size: 36rem; margin-inline: auto; padding: 2rem; overflow-wrap: anywhere; }
</style>
