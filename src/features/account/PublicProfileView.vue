<script setup lang="ts">
import { closedAccountNumber } from '@stuhelper/sdk/validators'
import ClosedProfile from './ClosedProfile.vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import type { components } from '@stuhelper/sdk/generated/session'
import { segment } from '../../shared/api/http'
import { objectValidator } from '../../shared/api/schema'
import { useScopedQuery } from '../../shared/composables/async'
import { queryKeys, staleTimes } from '../../shared/query'
import { useHttp } from '../../shared/session'
import AsyncState from '../../shared/ui/AsyncState.vue'
import ProfileAvatar from './ProfileAvatar.vue'

type PublicProfile = components['schemas']['PublicProfile']
const parsePublic = objectValidator<PublicProfile>(['id', 'nickname', 'affiliations'])

const props = defineProps<{ id: string; preview?: boolean }>()
const { t } = useI18n()
const http = useHttp()
const profile = useScopedQuery(
  (scope) => queryKeys.profiles.public(scope, props.id),
  (signal) => http.json(`/api/v1/profiles/${segment(props.id)}`, parsePublic, { signal }),
  { staleTime: staleTimes.detail },
)
const facts = (row: PublicProfile['affiliations'][number]) => [row.school_name, row.department, row.grade].filter(Boolean).join(' · ')
</script>

<template>
  <div :class="{ 'public-profile': !preview }">
    <AsyncState
      :status="profile.status.value"
      :error="profile.error.value"
      skeleton="detail"
      @retry="profile.reload()"
    >
      <ClosedProfile v-if="profile.data.value && closedAccountNumber(profile.data.value.nickname) !== undefined" />
      <article
        v-else-if="profile.data.value"
        class="stack"
        :class="{ card: !preview }"
      >
        <div class="row profile-intro">
          <ProfileAvatar
            :id="profile.data.value.id"
            :nickname="profile.data.value.nickname"
            :version="profile.data.value.avatar_version_id"
          />
          <div class="group-body">
            <component
              :is="preview ? 'b' : 'h1'"
              dir="auto"
            >
              {{ profile.data.value.nickname }}
            </component>
            <span
              v-for="(row, index) in profile.data.value.affiliations"
              :key="index"
              class="subtle"
            >
              <bdi v-if="facts(row)">{{ facts(row) }}</bdi>
              <template v-if="row.badge">{{ facts(row) ? ' · ' : '' }}{{ t(`profile.badge.${row.badge}`) }}</template>
            </span>
          </div>
        </div>
        <p
          v-if="profile.data.value.bio"
          class="prewrap"
          dir="auto"
        >
          {{ profile.data.value.bio }}
        </p>
        <p
          v-if="profile.data.value.facts_state === 'unavailable'"
          class="notice notice-info small"
        >
          {{ t('profile.factsUnavailable') }}
        </p>
        <div
          v-if="preview"
          class="row"
        >
          <RouterLink
            class="btn btn-sm"
            :to="`/profiles/${segment(id)}`"
          >
            {{ t('profile.openPublic') }}
          </RouterLink>
        </div>
      </article>
    </AsyncState>
  </div>
</template>

<style scoped>
.public-profile { max-inline-size: 42rem; margin-inline: auto; }
.profile-intro { flex-wrap: nowrap; gap: 1rem; }
.avatar { --avatar: 56px; }
</style>
