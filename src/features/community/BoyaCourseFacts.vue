<script setup lang="ts">
import { Building2, CalendarClock, CheckCircle2, ClipboardCheck, Clock, GraduationCap, MapPin, Tag, UserCheck, Users } from 'lucide-vue-next'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFormat } from '../../app/i18n'
import BoyaRichDescription from './BoyaRichDescription.vue'
import type { BoyaCourse } from './api'
import { formatBoyaTime } from './boyaTime'
import { formatCourseAttendance } from './attendance'

const props = defineProps<{ course: BoyaCourse }>()
const { t } = useI18n()
const format = useFormat()
const formatDateTime = (iso?: string) => formatBoyaTime(format.value, iso)
const isDialablePhone = (phone?: string) => Boolean(phone && /^[+\d][\d\s-]{4,}$/.test(phone.trim()))
const courseAttendance = computed(() => formatCourseAttendance(props.course, t))
</script>

<template>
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
        v-if="course.start_at"
        class="community-boya-kv community-boya-kv-wide"
      >
        <dt>
          <CalendarClock
            class="inline-ico"
            aria-hidden="true"
          /> {{ t('community.boya.courseTime') }}
        </dt>
        <dd>{{ formatDateTime(course.start_at) + (course.end_at ? ` – ${formatDateTime(course.end_at)}` : '') }}</dd>
      </div>
      <div
        v-if="course.select_start_at || course.select_end_at"
        class="community-boya-kv community-boya-kv-wide"
      >
        <dt>
          <Clock
            class="inline-ico"
            aria-hidden="true"
          /> {{ course.select_start_at && course.select_end_at
            ? t('community.boya.selectWindow')
            : course.select_start_at ? t('community.boya.selectStartOnly') : t('community.boya.selectEndOnly') }}
        </dt>
        <dd>
          {{ course.select_start_at && course.select_end_at
            ? `${formatDateTime(course.select_start_at)} – ${formatDateTime(course.select_end_at)}`
            : formatDateTime(course.select_end_at || course.select_start_at) }}
        </dd>
      </div>
      <div
        v-if="course.cancel_end_at"
        class="community-boya-kv"
      >
        <dt>
          <Clock
            class="inline-ico"
            aria-hidden="true"
          /> {{ t('community.boya.cancelDeadline') }}
        </dt>
        <dd>{{ formatDateTime(course.cancel_end_at) }}</dd>
      </div>
      <div class="community-boya-kv">
        <dt>
          <MapPin
            class="inline-ico"
            aria-hidden="true"
          /> {{ t('community.aid.location') }}
        </dt>
        <dd>{{ course.location || t('common.unknown') }}</dd>
      </div>
      <div class="community-boya-kv">
        <dt>
          <UserCheck
            class="inline-ico"
            aria-hidden="true"
          /> {{ t('community.boya.teacherLabel') }}
        </dt>
        <dd>{{ course.teacher_name || t('common.unknown') }}</dd>
      </div>
      <div class="community-boya-kv">
        <dt>
          <Building2
            class="inline-ico"
            aria-hidden="true"
          /> {{ t('community.boya.collegeLabel') }}
        </dt>
        <dd>{{ course.college_name || t('common.unknown') }}</dd>
      </div>
      <div class="community-boya-kv">
        <dt>
          <MapPin
            class="inline-ico"
            aria-hidden="true"
          /> {{ t('community.boya.campusLabel') }}
        </dt>
        <dd>{{ course.campus_name || t('common.unknown') }}</dd>
      </div>
      <div
        v-if="course.audience_college"
        class="community-boya-kv"
      >
        <dt>
          <Building2
            class="inline-ico"
            aria-hidden="true"
          /> {{ t('community.boya.openCollegeLabel') }}
        </dt>
        <dd>{{ course.audience_college }}</dd>
      </div>
      <div
        v-if="course.audience_term"
        class="community-boya-kv"
      >
        <dt>
          <GraduationCap
            class="inline-ico"
            aria-hidden="true"
          /> {{ t('community.boya.openTermLabel') }}
        </dt>
        <dd>{{ course.audience_term }}</dd>
      </div>
      <div
        v-if="course.audience_group"
        class="community-boya-kv"
      >
        <dt>
          <Users
            class="inline-ico"
            aria-hidden="true"
          /> {{ t('community.boya.openGroupLabel') }}
        </dt>
        <dd>{{ course.audience_group }}</dd>
      </div>
      <div
        v-if="course.select_type"
        class="community-boya-kv"
      >
        <dt>
          <ClipboardCheck
            class="inline-ico"
            aria-hidden="true"
          /> {{ t('community.boya.selectTypeLabel') }}
        </dt>
        <dd>{{ t(`community.boya.selectTypes.${course.select_type}`) }}</dd>
      </div>
      <div
        v-if="course.default_sign_type"
        class="community-boya-kv"
      >
        <dt>
          <CheckCircle2
            class="inline-ico"
            aria-hidden="true"
          /> {{ t('community.boya.signTypeLabel') }}
        </dt>
        <dd>{{ t(`community.boya.attendance.defaultSign.${course.default_sign_type}`) }}</dd>
      </div>
      <div
        v-if="course.category_full_name || course.category_name"
        class="community-boya-kv"
      >
        <dt>
          <Tag
            class="inline-ico"
            aria-hidden="true"
          /> {{ t('community.boya.categoryLabel') }}
        </dt>
        <dd>{{ course.category_full_name || course.category_name }}</dd>
      </div>
      <div class="community-boya-kv">
        <dt>
          <ClipboardCheck
            class="inline-ico"
            aria-hidden="true"
          /> {{ t('community.boya.homeworkLabel') }}
        </dt>
        <dd>{{ course.has_homework ? t('community.boya.hasHomework') : t('community.boya.noHomework') }}</dd>
      </div>
      <div class="community-boya-kv">
        <dt>
          <Users
            class="inline-ico"
            aria-hidden="true"
          /> {{ t('community.boya.capacityLabel') }}
        </dt>
        <dd>{{ format.number(course.max_count) }}</dd>
      </div>
      <div
        v-if="course.contact_name || course.contact_phone"
        class="community-boya-kv"
      >
        <dt>
          <UserCheck
            class="inline-ico"
            aria-hidden="true"
          /> {{ t('community.boya.contactNameLabel') }}
        </dt>
        <dd class="community-boya-contact-dd">
          <span v-if="course.contact_name">{{ course.contact_name }}</span>
          <a
            v-if="course.contact_phone && isDialablePhone(course.contact_phone)"
            :href="`tel:${course.contact_phone.trim()}`"
            class="community-boya-phone-link"
          >{{ course.contact_phone }}</a>
          <span v-else-if="course.contact_phone">{{ course.contact_phone }}</span>
        </dd>
      </div>
    </dl>

    <div
      v-if="course.has_homework || course.homework_requirement"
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
          v-if="course.homework_start_at || course.homework_end_at"
          class="subtle small"
        >
          {{ [formatDateTime(course.homework_start_at), formatDateTime(course.homework_end_at)].filter(Boolean).join(' – ') }}
        </span>
      </div>
      <p
        v-if="course.homework_requirement"
        class="community-boya-homework-text"
      >
        {{ course.homework_requirement }}
      </p>
    </div>

    <div
      v-if="course.description_blocks?.length || course.description_html || course.description"
      class="community-boya-intro"
    >
      <h3 class="community-boya-section-label">
        {{ t('community.boya.introTitle') }}
      </h3>
      <BoyaRichDescription
        :blocks="course.description_blocks"
        :html="course.description_html"
        :text="course.description"
      />
    </div>
  </section>
</template>

<style scoped>
.boya-detail-hero { gap: .75rem; padding: 1rem 1.125rem; }
.community-boya-attendance-box { display: flex; flex-wrap: wrap; align-items: baseline; gap: .375rem .625rem; padding: .5625rem .75rem; border-radius: var(--radius-sm); background: var(--bg); }
.community-boya-attendance-box.is-mutual_aid { background: var(--info-soft); }
.community-boya-attendance-box.is-mutual_aid .community-attendance-summary { color: var(--info); }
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
.inline-ico { inline-size: .8125rem; block-size: .8125rem; vertical-align: middle; }
</style>
