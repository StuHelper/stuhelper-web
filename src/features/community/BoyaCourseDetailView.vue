<script setup lang="ts">
import { useQueryClient } from '@tanstack/vue-query'
import {
  Building2,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Flag,
  GraduationCap,
  ImagePlus,
  MapPin,
  Tag,
  Trash2,
  UserCheck,
  Users,
} from 'lucide-vue-next'
import { computed, ref, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFormat } from '../../app/i18n'
import { errorCode } from '../../shared/api/errors'
import { feature, useCapabilities } from '../../shared/capabilities'
import { useMutation, useScopedInfiniteQuery, useScopedQuery } from '../../shared/composables/async'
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
import BoyaRichDescription from './BoyaRichDescription.vue'
import CommunityImage from './CommunityImage.vue'
import QrCodeImage from './QrCodeImage.vue'
import {
  useCommunityApi,
  type BoyaMaterial,
} from './api'
import {
  formatAttendanceTag,
  formatCourseAttendance,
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
const reportMutation = useMutation()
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
  reportMutation.dismiss()
  reportMaterialId.value = id
}

function handleReportSubmitted(receipt: unknown) {
  if (!receipt) return
  reportMaterialId.value = ''
  toast(t('community.detail.reportSubmitted'))
}

async function submitReport() {
  if (!reportMaterialId.value || !reportReason.value.trim()) return
  const receipt = await reportMutation.run('boya-material-report', { reason: reportReason.value.trim(), category: 'other' }, (data, key) =>
    api.reportBoyaMaterial(campusId.value, reportMaterialId.value, data, key),
  )
  handleReportSubmitted(receipt)
}

async function retryReport() {
  handleReportSubmitted(await reportMutation.retry())
}

const formatDateTime = (iso?: string) => (iso ? format.value.dateTime(iso, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '')
const isDialablePhone = (phone?: string) => Boolean(phone && /^[+\d][\d\s-]{4,}$/.test(phone.trim()))
const courseAttendance = computed(() => (
  course.data.value
    ? formatCourseAttendance(course.data.value, t)
    : { mode: 'none' as const, sourceLabel: '', summary: t('community.boya.attendance.none'), tags: [] }
))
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
      <section class="card stack-sm boya-detail-hero">
        <div
          class="community-boya-attendance-box"
          :class="`is-${courseAttendance.mode}`"
        >
          <span class="subtle small">{{ t('community.boya.attendance.currentStatus') }}</span>
          <p class="community-attendance-summary">
            {{ courseAttendance.summary }}
          </p>
        </div>

        <dl class="community-boya-kv-grid">
          <div
            v-if="course.data.value.start_at"
            class="community-boya-kv community-boya-kv-wide"
          >
            <dt>
              <CalendarClock
                class="inline-ico"
                aria-hidden="true"
              /> {{ t('community.boya.courseTime') }}
            </dt>
            <dd>{{ formatDateTime(course.data.value.start_at) + (course.data.value.end_at ? ` – ${formatDateTime(course.data.value.end_at)}` : '') }}</dd>
          </div>
          <div
            v-if="course.data.value.select_start_at || course.data.value.select_end_at"
            class="community-boya-kv community-boya-kv-wide"
          >
            <dt>
              <Clock
                class="inline-ico"
                aria-hidden="true"
              /> {{ t('community.boya.selectWindow') }}
            </dt>
            <dd>
              {{ course.data.value.select_start_at && course.data.value.select_end_at
                ? `${formatDateTime(course.data.value.select_start_at)} – ${formatDateTime(course.data.value.select_end_at)}`
                : formatDateTime(course.data.value.select_end_at || course.data.value.select_start_at) }}
            </dd>
          </div>
          <div
            v-if="course.data.value.cancel_end_at"
            class="community-boya-kv"
          >
            <dt>
              <Clock
                class="inline-ico"
                aria-hidden="true"
              /> {{ t('community.boya.cancelDeadline') }}
            </dt>
            <dd>{{ formatDateTime(course.data.value.cancel_end_at) }}</dd>
          </div>
          <div class="community-boya-kv">
            <dt>
              <MapPin
                class="inline-ico"
                aria-hidden="true"
              /> {{ t('community.aid.location') }}
            </dt>
            <dd>{{ course.data.value.location || t('common.unknown') }}</dd>
          </div>
          <div class="community-boya-kv">
            <dt>
              <UserCheck
                class="inline-ico"
                aria-hidden="true"
              /> {{ t('community.boya.teacherLabel') }}
            </dt>
            <dd>{{ course.data.value.teacher_name || t('common.unknown') }}</dd>
          </div>
          <div class="community-boya-kv">
            <dt>
              <Building2
                class="inline-ico"
                aria-hidden="true"
              /> {{ t('community.boya.collegeLabel') }}
            </dt>
            <dd>{{ course.data.value.college_name || t('common.unknown') }}</dd>
          </div>
          <div class="community-boya-kv">
            <dt>
              <MapPin
                class="inline-ico"
                aria-hidden="true"
              /> {{ t('community.boya.campusLabel') }}
            </dt>
            <dd>{{ course.data.value.campus_name || t('common.unknown') }}</dd>
          </div>
          <div
            v-if="course.data.value.audience_college"
            class="community-boya-kv"
          >
            <dt>
              <Building2
                class="inline-ico"
                aria-hidden="true"
              /> {{ t('community.boya.openCollegeLabel') }}
            </dt>
            <dd>{{ course.data.value.audience_college }}</dd>
          </div>
          <div
            v-if="course.data.value.audience_term"
            class="community-boya-kv"
          >
            <dt>
              <GraduationCap
                class="inline-ico"
                aria-hidden="true"
              /> {{ t('community.boya.openTermLabel') }}
            </dt>
            <dd>{{ course.data.value.audience_term }}</dd>
          </div>
          <div
            v-if="course.data.value.audience_group"
            class="community-boya-kv"
          >
            <dt>
              <Users
                class="inline-ico"
                aria-hidden="true"
              /> {{ t('community.boya.openGroupLabel') }}
            </dt>
            <dd>{{ course.data.value.audience_group }}</dd>
          </div>
          <div
            v-if="course.data.value.select_type"
            class="community-boya-kv"
          >
            <dt>
              <ClipboardCheck
                class="inline-ico"
                aria-hidden="true"
              /> {{ t('community.boya.selectTypeLabel') }}
            </dt>
            <dd>{{ t(`community.boya.selectTypes.${course.data.value.select_type}`) }}</dd>
          </div>
          <div
            v-if="course.data.value.default_sign_type"
            class="community-boya-kv"
          >
            <dt>
              <CheckCircle2
                class="inline-ico"
                aria-hidden="true"
              /> {{ t('community.boya.signTypeLabel') }}
            </dt>
            <dd>{{ t(`community.boya.attendance.defaultSign.${course.data.value.default_sign_type}`) }}</dd>
          </div>
          <div
            v-if="course.data.value.category_full_name || course.data.value.category_name"
            class="community-boya-kv"
          >
            <dt>
              <Tag
                class="inline-ico"
                aria-hidden="true"
              /> {{ t('community.boya.categoryLabel') }}
            </dt>
            <dd>{{ course.data.value.category_full_name || course.data.value.category_name }}</dd>
          </div>
          <div class="community-boya-kv">
            <dt>
              <ClipboardCheck
                class="inline-ico"
                aria-hidden="true"
              /> {{ t('community.boya.homeworkLabel') }}
            </dt>
            <dd>{{ course.data.value.has_homework ? t('community.boya.hasHomework') : t('community.boya.noHomework') }}</dd>
          </div>
          <div class="community-boya-kv">
            <dt>
              <Users
                class="inline-ico"
                aria-hidden="true"
              /> {{ t('community.boya.capacityLabel') }}
            </dt>
            <dd>{{ format.number(course.data.value.max_count) }}</dd>
          </div>
          <div
            v-if="course.data.value.contact_name || course.data.value.contact_phone"
            class="community-boya-kv"
          >
            <dt>
              <UserCheck
                class="inline-ico"
                aria-hidden="true"
              /> {{ t('community.boya.contactNameLabel') }}
            </dt>
            <dd class="community-boya-contact-dd">
              <span v-if="course.data.value.contact_name">{{ course.data.value.contact_name }}</span>
              <a
                v-if="course.data.value.contact_phone && isDialablePhone(course.data.value.contact_phone)"
                :href="`tel:${course.data.value.contact_phone.trim()}`"
                class="community-boya-phone-link"
              >{{ course.data.value.contact_phone }}</a>
              <span v-else-if="course.data.value.contact_phone">{{ course.data.value.contact_phone }}</span>
            </dd>
          </div>
        </dl>

        <div
          v-if="course.data.value.has_homework || course.data.value.homework_requirement"
          class="community-boya-homework"
        >
          <div class="row-between community-meta-row">
            <span class="community-boya-section-label row">
              <ClipboardCheck
                class="inline-ico"
                aria-hidden="true"
              /> {{ t('community.boya.homeworkTitle') }}
            </span>
            <span
              v-if="course.data.value.homework_start_at || course.data.value.homework_end_at"
              class="subtle small"
            >
              {{ [formatDateTime(course.data.value.homework_start_at), formatDateTime(course.data.value.homework_end_at)].filter(Boolean).join(' – ') }}
            </span>
          </div>
          <p
            v-if="course.data.value.homework_requirement"
            class="community-boya-homework-text"
          >
            {{ course.data.value.homework_requirement }}
          </p>
        </div>

        <div
          v-if="course.data.value.description_html || course.data.value.description"
          class="community-boya-intro"
        >
          <h3 class="community-boya-section-label">
            {{ t('community.boya.introTitle') }}
          </h3>
          <BoyaRichDescription
            :html="course.data.value.description_html"
            :text="course.data.value.description"
          />
        </div>
      </section>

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
              :title="t('community.boya.noMaterialsTitle')"
              :text="t('community.boya.noMaterialsText')"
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
                  <span class="community-author">{{ item.author.anonymous ? t('community.anonymousStudent') : (item.author.display_name || t('community.anonymousStudent')) }}</span>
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
            :disabled="reportMutation.busy.value"
          >
            {{ t('common.submit') }}
          </button>
        </div>
      </form>
    </SheetDialog>
  </div>
</template>

<style scoped>
.boya-detail-hero { gap: .75rem; padding: 1rem 1.125rem; }
.community-boya-attendance-box { display: flex; flex-wrap: wrap; align-items: baseline; gap: .375rem .625rem; padding: .5625rem .75rem; border-radius: var(--radius-sm); background: var(--bg); }
.community-boya-attendance-box.is-mutual_aid { background: var(--info-soft); }
.community-boya-attendance-box.is-mutual_aid .community-attendance-summary { color: var(--info); }
.community-attendance-row { display: flex; flex-wrap: wrap; gap: .375rem; }
.community-attendance-summary { margin: 0; font-size: .9375rem; font-weight: 650; color: var(--label); overflow-wrap: anywhere; }
.community-boya-kv-grid {
  margin: 0;
  display: grid;
  column-gap: 1.5rem;
  grid-template-columns: repeat(auto-fit, minmax(11.5rem, 1fr));
}
.community-boya-kv {
  margin: 0;
  display: grid;
  gap: .125rem;
  padding: .4375rem 0;
  border-block-end: .5px solid var(--separator);
  background: transparent;
}
.community-boya-kv dt {
  display: inline-flex;
  align-items: center;
  gap: .25rem;
  color: var(--label-3);
  font-size: .75rem;
}
.community-boya-kv dd {
  margin: 0;
  color: var(--label);
  font-size: .84375rem;
  font-weight: 560;
  overflow-wrap: anywhere;
}
@media (min-width: 720px) {
  .community-boya-kv-wide { grid-column: span 2; }
}
.community-boya-contact-dd { display: flex; flex-wrap: wrap; align-items: baseline; gap: .125rem .375rem; }
.community-boya-phone-link { color: var(--accent); text-decoration: none; font-variant-numeric: tabular-nums; }
.community-boya-phone-link:hover { text-decoration: underline; }
.community-boya-homework { display: grid; gap: .25rem; padding: .5rem .75rem; border-radius: var(--radius-sm); background: var(--warning-soft); }
.community-boya-homework-text { margin: 0; color: var(--label); font-size: .84375rem; line-height: 1.5; white-space: pre-line; }
.community-boya-intro { display: grid; gap: .375rem; padding-block-start: .5rem; border-block-start: .5px solid var(--separator); }
.community-boya-section-label { margin: 0; font-size: .875rem; font-weight: 650; color: var(--label); }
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
