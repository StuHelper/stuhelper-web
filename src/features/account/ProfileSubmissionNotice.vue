<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { Profile } from '../../shared/session'

defineProps<{
  nickname?: Profile['nickname_submission_state'] | 'applied'
  avatar?: Profile['avatar_submission_state'] | 'applied'
}>()
const { t } = useI18n()
</script>

<template>
  <p
    v-if="nickname"
    role="status"
    class="notice small"
    :class="nickname === 'rejected' ? 'notice-warning' : 'notice-info'"
  >
    {{ t(`profile.nicknameReview.${nickname}`) }}
  </p>
  <p
    v-if="avatar"
    role="status"
    class="notice small"
    :class="avatar === 'failed' || avatar === 'rejected' ? 'notice-warning' : 'notice-info'"
  >
    {{ t(`profile.avatar.${avatar}`) }}
  </p>
</template>
