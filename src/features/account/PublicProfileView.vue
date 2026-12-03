<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import sessionContract from '../../../contracts/session.openapi.json'
import type { components } from '../../api/session.gen'
import { segment } from '../../shared/api/http'
import { schemaOf } from '../../shared/api/schema'
import { useAsync } from '../../shared/composables/async'
import { useHttp } from '../../shared/session'
import AsyncState from '../../shared/ui/AsyncState.vue'

type PublicProfile = components['schemas']['PublicProfile']
const parsePublic = schemaOf<PublicProfile>(sessionContract.components.schemas, 'PublicProfile')

const props = defineProps<{ id: string; preview?: boolean }>()
const { t } = useI18n()
const http = useHttp()
const path = computed(() => `/api/v1/profiles/${segment(props.id)}`)
const profile = useAsync((signal) => http.json(path.value, parsePublic, { signal }))
const avatarFailed = ref(false)
watch(path, () => { void profile.reload() }, { immediate: true })
watch(() => profile.data.value?.avatar_version_id, () => { avatarFailed.value = false })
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
      <article
        v-if="profile.data.value"
        class="stack"
        :class="{ card: !preview }"
      >
        <div class="row profile-intro">
          <img
            v-if="profile.data.value.avatar_version_id && !avatarFailed"
            class="avatar"
            :src="`${path}/avatar`"
            alt=""
            @error="avatarFailed = true"
          >
          <span
            v-else
            class="avatar"
            aria-hidden="true"
          >{{ [...profile.data.value.nickname][0] }}</span>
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
.avatar { display: grid; flex: none; place-items: center; inline-size: 56px; block-size: 56px; border-radius: 50%; background: linear-gradient(145deg, #5e9cff, var(--c-blue)); color: #fff; font-size: 1.375rem; font-weight: 600; object-fit: cover; }
</style>
