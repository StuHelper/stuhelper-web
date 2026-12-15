<script setup lang="ts">
import { useCommunityAction } from './communityAction'
import { communityByline } from './byline'
import AuthorLabel from '../../shared/ui/AuthorLabel.vue'
import { useQueryClient } from '@tanstack/vue-query'
import { Flag, GraduationCap, ImagePlus, Trash2 } from 'lucide-vue-next'
import { computed, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFormat } from '../../app/i18n'
import { errorCode } from '../../shared/api/errors'
import { feature, useCapabilities } from '../../shared/capabilities'
import { useScopedInfiniteQuery, useScopedQuery } from '../../shared/composables/async'
import { queryKeys, staleTimes, useQueryScope } from '../../shared/query'
import EmptyState from '../../shared/ui/EmptyState.vue'
import ErrorNotice from '../../shared/ui/ErrorNotice.vue'
import MutationNotice from '../../shared/ui/MutationNotice.vue'
import PageHeader from '../../shared/ui/PageHeader.vue'
import PagedState from '../../shared/ui/PagedState.vue'
import SheetDialog from '../../shared/ui/SheetDialog.vue'
import { askConfirm } from '../../shared/ui/confirm'
import { useErrorText } from '../../shared/ui/messages'
import { toast } from '../../shared/ui/toast'
import { useCampusId } from '../account/access'
import BoyaCourseFacts from './BoyaCourseFacts.vue'
import CommunityImage from './CommunityImage.vue'
import QrCodeImage from './QrCodeImage.vue'
import {
  useCommunityApi,
  type BoyaMaterial,
} from './api'
import {
  formatAttendanceTag,
  tagsFromMaterial,
} from './attendance'

const props = defineProps<{ id: string }>()

const { t } = useI18n()
const format = useFormat()
const errorText = useErrorText()
const campusId = useCampusId()
const capabilities = useCapabilities()
const canWrite = computed(() => capabilities.has(feature.communityPostsWrite))
const api = useCommunityApi()
const queryClient = useQueryClient()
const queryScope = useQueryScope()

const course = useScopedQuery(
  (scope) => queryKeys.community.boyaCourse(scope, props.id),
  (signal) => api.getBoyaCourse(campusId.value, props.id, signal),
  {
    enabled: () => Boolean(campusId.value && props.id),
    keepData: true,
    staleTime: staleTimes.feed,
  },
)

const materials = useScopedInfiniteQuery<BoyaMaterial>(
  (scope) => queryKeys.community.boyaMaterials(scope, props.id, { school: campusId.value }),
  (cursor, signal) => api.listBoyaMaterials(campusId.value, props.id, { ...(cursor ? { cursor } : {}), limit: 20 }, signal),
  {
    enabled: () => Boolean(campusId.value && props.id),
    keepRows: true,
    staleTime: staleTimes.feed,
  },
)

const reportMaterialId = ref('')
const reportReason = ref('')
const reportMutation = useCommunityAction('report', () => ({ kind: 'boya_material', id: reportMaterialId.value }))
watch([() => props.id, () => queryScope.value.principalId, campusId], () => {
  reportMaterialId.value = ''
})
const deletingMaterials = shallowRef(new Set<string>())

async function removeMaterial(item: BoyaMaterial) {
  if (deletingMaterials.value.has(item.id)) return
  if (!await askConfirm(t('community.boya.deleteMaterialConfirm'))) return
  const nextSet = new Set(deletingMaterials.value)
  nextSet.add(item.id)
  deletingMaterials.value = nextSet
  try {
    await api.deleteBoyaMaterial(campusId.value, item.id, item.revision, crypto.randomUUID())
    toast(t('community.boya.materialDeleted'))
    void queryClient.invalidateQueries({ queryKey: queryKeys.community.boyaCourses(queryScope.value) })
    await Promise.all([materials.reload(), course.reload()])
  } catch (error) {
    toast(errorText(errorCode(error)))
  } finally {
    const cleaned = new Set(deletingMaterials.value)
    cleaned.delete(item.id)
    deletingMaterials.value = cleaned
  }
}

function openReport(id: string) {
  reportReason.value = ''
  reportMaterialId.value = id
  reportMutation.dismiss()
}

function handleReportSubmitted(receipt: unknown) {
  if (!receipt) return
  reportMaterialId.value = ''
  toast(t('community.detail.reportSubmitted'))
}

async function submitReport() {
  const targetId = reportMaterialId.value
  const reason = reportReason.value.trim()
  if (!targetId || !reason || reportMutation.busy.value || reportMutation.uncertain.value) return
  const school = campusId.value
  const receipt = await reportMutation.run(
    { id: targetId, reason, category: 'other' as const },
    ({ id, ...data }, key) => api.reportBoyaMaterial(school, id, data, key),
  )
  handleReportSubmitted(receipt)
}

async function retryReport() {
  if (reportMutation.busy.value) return
  handleReportSubmitted(await reportMutation.retry())
}

</script>

<template>
  <div class="stack">
    <PageHeader
      :title="course.data.value?.course_name || t('community.channels.boya')"
      :eyebrow="course.data.value ? [course.data.value.semester_name, course.data.value.category_full_name || course.data.value.category_name].filter(Boolean).join(' · ') : undefined"
      back="/community?zone=mutual_aid&channel=boya"
      :back-label="t('community.channels.boya')"
    >
      <template
        v-if="canWrite && course.data.value"
        #actions
      >
        <RouterLink
          class="btn btn-primary"
          :to="`/community/boya/${encodeURIComponent(id)}/attendance`"
        >
          <ImagePlus aria-hidden="true" />
          <span>{{ t('community.boya.addAttendanceBtn') }}</span>
        </RouterLink>
      </template>
    </PageHeader>

    <ErrorNotice
      v-if="course.status.value === 'error'"
      :code="course.error.value"
      @retry="course.reload()"
    />

    <template v-else-if="course.data.value">
      <BoyaCourseFacts :course="course.data.value" />

      <section
        class="stack"
        aria-labelledby="boya-materials-heading"
      >
        <h2
          id="boya-materials-heading"
          class="d-title"
        >
          {{ t('community.boya.materialsTitle') }}
        </h2>

        <PagedState
          :status="materials.status.value"
          :error="materials.error.value"
          :count="materials.items.value.length"
          :next="materials.next.value"
          :appending="materials.appending.value"
          @retry="materials.reload()"
          @more="materials.loadMore()"
        >
          <template #empty>
            <EmptyState
              :icon="GraduationCap"
              :text="t('community.boya.noMaterialsTitle')"
              :hint="t('community.boya.noMaterialsText')"
            />
          </template>
          <div class="community-materials-grid">
            <article
              v-for="item in materials.items.value"
              :key="item.id"
              class="card stack-sm"
            >
              <div class="row-between community-meta-row">
                <div class="row">
                  <span class="community-author"><AuthorLabel
                    v-bind="communityByline(item.author, t('community.anonymousStudent'))"
                  /></span>
                  <span class="subtle small">{{ format.ago(item.created_at) }}</span>
                </div>
                <div class="row">
                  <span
                    v-if="item.state === 'pending_review'"
                    class="community-tag status-pending"
                  >{{ t('community.states.pending_review') }}</span>
                  <button
                    type="button"
                    class="btn btn-sm btn-ghost"
                    :aria-label="t('community.detail.report')"
                    @click="openReport(item.id)"
                  >
                    <Flag
                      class="inline-ico"
                      aria-hidden="true"
                    />
                  </button>
                  <button
                    v-if="item.author.is_viewer"
                    type="button"
                    class="btn btn-sm btn-ghost"
                    :aria-label="t('common.remove')"
                    :disabled="deletingMaterials.has(item.id)"
                    @click="removeMaterial(item)"
                  >
                    <Trash2
                      class="inline-ico"
                      aria-hidden="true"
                    />
                  </button>
                </div>
              </div>
              <div class="community-attendance-row">
                <span
                  v-for="(tag, idx) in tagsFromMaterial(item)"
                  :key="`${item.id}-${tag.method}-${idx}`"
                  class="community-tag community-tag-attendance"
                >{{ formatAttendanceTag(tag, t) }}</span>
              </div>
              <h3
                v-if="item.title"
                class="community-card-title"
              >
                {{ item.title }}
              </h3>
              <p
                v-if="item.description"
                class="subtle small"
              >
                {{ item.description }}
              </p>
              <div
                v-if="item.check_in_attachment || item.check_out_attachment"
                class="community-att-grid"
              >
                <div
                  v-if="item.check_in_attachment"
                  class="community-att-item stack-sm"
                >
                  <span class="subtle small">{{ t('community.boya.checkInSlotTitle') }}</span>
                  <QrCodeImage
                    v-if="item.check_in_attachment.qr_payload"
                    :payload="item.check_in_attachment.qr_payload"
                    :alt="t('community.boya.checkInSlotTitle')"
                  />
                  <CommunityImage
                    v-else-if="item.check_in_attachment.image"
                    :ref-id="item.check_in_attachment.image"
                    :alt="t('community.boya.checkInSlotTitle')"
                  />
                </div>
                <div
                  v-if="item.check_out_attachment"
                  class="community-att-item stack-sm"
                >
                  <span class="subtle small">{{ t('community.boya.checkOutSlotTitle') }}</span>
                  <QrCodeImage
                    v-if="item.check_out_attachment.qr_payload"
                    :payload="item.check_out_attachment.qr_payload"
                    :alt="t('community.boya.checkOutSlotTitle')"
                  />
                  <CommunityImage
                    v-else-if="item.check_out_attachment.image"
                    :ref-id="item.check_out_attachment.image"
                    :alt="t('community.boya.checkOutSlotTitle')"
                  />
                </div>
              </div>
              <div
                v-if="item.tags?.length"
                class="community-tags-row"
              >
                <span
                  v-for="tag in item.tags"
                  :key="tag"
                  class="subtle small"
                >{{ `#${tag}` }}</span>
              </div>
            </article>
          </div>
        </PagedState>
      </section>
    </template>

    <SheetDialog
      :open="Boolean(reportMaterialId)"
      :title="t('community.detail.reportTitle')"
      @close="reportMaterialId = ''"
    >
      <form
        id="boya-report-form"
        class="stack"
        @submit.prevent="submitReport"
      >
        <label class="field">
          <span>{{ t('community.detail.reportReason') }}</span>
          <textarea
            v-model="reportReason"
            class="input"
            rows="4"
            maxlength="500"
            :placeholder="t('community.detail.reportPlaceholder')"
            required
          />
        </label>
        <MutationNotice
          :busy="reportMutation.busy.value"
          :error="reportMutation.error.value"
          :uncertain="reportMutation.uncertain.value"
          @retry="retryReport"
        />
        <div class="sheet-actions">
          <button
            type="button"
            class="btn"
            @click="reportMaterialId = ''"
          >
            {{ t('common.cancel') }}
          </button>
          <button
            type="submit"
            class="btn btn-primary"
            :disabled="reportMutation.busy.value || reportMutation.uncertain.value"
          >
            {{ t('common.submit') }}
          </button>
        </div>
      </form>
    </SheetDialog>
  </div>
</template>

<style scoped>
.community-attendance-row { display: flex; flex-wrap: wrap; gap: .375rem; }
.community-materials-grid { display: grid; gap: .75rem; grid-template-columns: repeat(auto-fill, minmax(min(100%, 22rem), 1fr)); }
.community-meta-row { gap: .5rem; flex-wrap: wrap; }
.community-author { color: var(--label-2); font-weight: 550; }
.community-card-title { font-size: .9375rem; font-weight: 620; line-height: 1.35; }
.community-att-grid { display: flex; flex-wrap: wrap; gap: .625rem; }
.community-att-item { padding: .5rem; border-radius: var(--radius-sm); background: var(--bg); }
.community-tags-row { display: flex; flex-wrap: wrap; gap: .375rem; }
.community-tag { display: inline-flex; align-items: center; gap: .25rem; padding: .125rem .625rem; border-radius: var(--pill); background: var(--fill); color: var(--label-2); font-size: .75rem; font-weight: 600; }
.community-tag-attendance { background: var(--info-soft); color: var(--info); }
.community-tag.status-pending { background: var(--warning-soft); color: var(--warning); }
.inline-ico { inline-size: .8125rem; block-size: .8125rem; vertical-align: middle; }
</style>
