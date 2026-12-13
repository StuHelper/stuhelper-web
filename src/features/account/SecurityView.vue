<script setup lang="ts">
import { Fingerprint } from 'lucide-vue-next'
import LoginDevices from './LoginDevices.vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { useScopedQuery } from '../../shared/composables/async'
import { staleTimes } from '../../shared/query'
import { useErrorText } from '../../shared/ui/messages'
import QqBinding from '../qq/QqBinding.vue'
import { useVerification } from '../verification/api'
import PhoneManage from './PhoneManage.vue'
import AccountClosure from './AccountClosure.vue'
import MeLayout from './MeLayout.vue'
import { feature, useCapabilities } from '../../shared/capabilities'

const capabilities = useCapabilities()

// Account and security: identity facts, QQ binding, signing out everywhere and closing
// the StuHelper account. Each section loads and fails on its own.
const { t } = useI18n()
const errorText = useErrorText()
const verification = useVerification()

const identity = useScopedQuery(
  (scope) => [scope.principalId ?? 'anon', scope.schoolId ?? 'global', 'verification', 'summary'],
  (signal) => verification.get('Summary', '/api/v1/verification/summary', signal),
  { staleTime: staleTimes.feed },
)
</script>

<template>
  <MeLayout
    :title="t('security.title')"
    :description="t('security.description')"
  >
    <section
      class="section"
      aria-labelledby="security-identity"
    >
      <h2
        id="security-identity"
        class="d-title"
      >
        {{ t('security.identity') }}
      </h2>
      <ul class="group">
        <PhoneManage />
        <li class="group-row has-icon">
          <span
            class="icon-tile"
            style="--tile:var(--c-indigo)"
          ><Fingerprint aria-hidden="true" /></span>
          <span class="group-body">
            <span class="group-title">{{ t('security.realName') }}</span>
            <span
              v-if="identity.status.value === 'loading'"
              class="skeleton-tag"
              aria-hidden="true"
            />
            <span
              v-else-if="identity.status.value === 'error'"
              class="group-detail"
            >{{ errorText(identity.error.value) }}</span>
            <span
              v-else
              class="group-detail"
            >{{ identity.data.value?.identity_verified ? t('security.realNameDone') : t('security.realNamePending') }}</span>
          </span>
          <RouterLink
            v-if="identity.status.value === 'ready'"
            class="btn btn-sm"
            :class="{ 'btn-primary': !identity.data.value?.identity_verified }"
            to="/me/account/identity"
          >
            {{ identity.data.value?.identity_verified ? t('security.view') : t('security.verify') }}
          </RouterLink>
          <button
            v-else-if="identity.status.value === 'error'"
            class="btn btn-sm"
            type="button"
            @click="identity.reload()"
          >
            {{ t('common.retry') }}
          </button>
        </li>
      </ul>
    </section>

    <!-- Shown once the module list is known, so the section does not flip from "not open" to live. -->
    <QqBinding
      v-if="capabilities.status.value !== 'idle' && capabilities.status.value !== 'loading'"
      :available="capabilities.has(feature.qq)"
      :open="{ connect: capabilities.has(feature.qqConnect), onebot: capabilities.has(feature.qqOnebot) }"
      :code-available="capabilities.has(feature.qqBot)"
    />

    <LoginDevices />
    <AccountClosure />
  </MeLayout>
</template>
