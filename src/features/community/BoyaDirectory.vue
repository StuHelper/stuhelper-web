<script setup lang="ts">
import { useQueryClient, type InfiniteData } from '@tanstack/vue-query'
import { CalendarClock, ClipboardList, GraduationCap, MapPin, UserCheck, Users } from 'lucide-vue-next'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { useFormat } from '../../app/i18n'
import type { PageResult, useScopedInfiniteQuery } from '../../shared/composables/async'
import { queryKeys, useQueryScope } from '../../shared/query'
import EmptyState from '../../shared/ui/EmptyState.vue'
import PagedState from '../../shared/ui/PagedState.vue'
import { useCampusId } from '../account/access'
import type { BoyaCourse } from './api'
import { campusChoices } from './boyaCampuses'
import { formatCourseAttendance } from './attendance'

const props = defineProps<{
  boyaCampus: string
  searchQuery: string
  boyaCourses: ReturnType<typeof useScopedInfiniteQuery<BoyaCourse>>
  canWrite: boolean
}>()
const emit = defineEmits<{ select: [campus: string] }>()
const { t } = useI18n()
const format = useFormat()
const queryClient = useQueryClient()
const queryScope = useQueryScope()
const campusId = useCampusId()

// Keep the choices from the unfiltered pages in this school. A deep link can
// also name a campus with no results, so always offer a way back to All.
const boyaCampusOptions = computed(() => {
  const names = new Set<string>()
  if (props.boyaCampus) {
    const key = queryKeys.community.boyaCourses(queryScope.value, {
      school: campusId.value, campus: undefined, q: props.searchQuery || undefined,
    })
    const listing = queryClient.getQueryData<InfiniteData<PageResult<BoyaCourse>>>(key)
    for (const page of listing?.pages ?? []) {
      for (const course of page.items) if (course.campus_name) names.add(course.campus_name)
    }
    names.add(props.boyaCampus)
  }
  for (const course of props.boyaCourses.items.value) if (course.campus_name) names.add(course.campus_name)
  const labels = {
    xueyuanlu: t('community.boya.xueyuanlu'),
    shahe: t('community.boya.shahe'),
    hangzhou: t('community.boya.hangzhou'),
  }
  return campusChoices(names, campusId.value).map(({ name, key }) => ({ name, label: key ? labels[key] : name }))
})

function seedBoyaCourse(course: BoyaCourse) {
  queryClient.setQueryData(queryKeys.community.boyaCourse(queryScope.value, course.id), course)
}

const formatDateTime = (iso?: string) => (iso ? format.value.dateTime(iso, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '')
</script>

<template>
  <section
    class="stack"
    aria-labelledby="community-boya-heading"
  >
    <div class="row-between">
      <div class="stack-xs">
        <h2
          id="community-boya-heading"
          class="d-title row"
        >
          <GraduationCap aria-hidden="true" />
          <span>{{ t('community.boya.directoryTitle') }}</span>
        </h2>
        <p class="subtle small">
          {{ t('community.boya.directoryHint') }}
        </p>
      </div>
      <div
        v-if="boyaCampusOptions.length"
        class="community-chip-row"
      >
        <button
          type="button"
          class="d-chip"
          :aria-pressed="boyaCampus === ''"
          @click="emit('select', '')"
        >
          {{ t('common.all') }}
        </button>
        <button
          v-for="{ name, label } in boyaCampusOptions"
          :key="name"
          type="button"
          class="d-chip"
          :aria-pressed="boyaCampus === name"
          @click="emit('select', name)"
        >
          {{ label }}
        </button>
      </div>
    </div>

    <PagedState
      :status="boyaCourses.status.value"
      :error="boyaCourses.error.value"
      :count="boyaCourses.items.value.length"
      :next="boyaCourses.next.value"
      :appending="boyaCourses.appending.value"
      :filtered="Boolean(boyaCampus || searchQuery)"
      @retry="boyaCourses.reload()"
      @more="boyaCourses.loadMore()"
    >
      <template #empty>
        <EmptyState
          :icon="GraduationCap"
          :text="t('community.boya.emptyTitle')"
          :hint="t('community.boya.emptyText')"
        />
      </template>
      <div class="community-boya-grid">
        <article
          v-for="course in boyaCourses.items.value"
          :key="course.id"
          class="card stack-sm community-boya-card"
        >
          <div class="stack-sm">
            <div class="row-between community-meta-row">
              <div class="community-badges">
                <span class="community-tag community-tag-accent">{{ course.category_name || t('community.channels.boya') }}</span>
                <span
                  v-if="course.campus_name"
                  class="community-tag"
                >{{ course.campus_name }}</span>
                <span
                  v-if="course.description_images?.length"
                  class="community-tag community-tag-media"
                >{{ t('community.boya.hasImagesBadge') }}</span>
                <span
                  v-if="course.has_homework"
                  class="community-tag community-tag-hw"
                >{{ t('community.boya.homeworkBadge') }}</span>
              </div>
              <span
                v-if="course.start_at"
                class="subtle small row community-boya-time"
              ><CalendarClock
                class="inline-ico"
                aria-hidden="true"
              /> {{ formatDateTime(course.start_at) }}</span>
            </div>

            <h3 class="community-card-title">
              <RouterLink
                :to="`/community/boya/${encodeURIComponent(course.id)}`"
                @click="seedBoyaCourse(course)"
              >
                {{ course.course_name }}
              </RouterLink>
            </h3>

            <p
              v-if="course.description"
              class="community-boya-excerpt"
            >
              {{ course.description }}
            </p>

            <div
              class="community-boya-att-box"
              :class="`is-${formatCourseAttendance(course, t).mode}`"
            >
              <span class="subtle small">{{ t('community.boya.attendance.currentStatus') }}</span>
              <strong class="community-boya-att-val">{{ formatCourseAttendance(course, t).summary }}</strong>
            </div>

            <div class="community-boya-meta">
              <span v-if="course.teacher_name || course.college_name">
                <UserCheck
                  class="inline-ico"
                  aria-hidden="true"
                /> {{ [course.teacher_name, course.college_name].filter(Boolean).join(' · ') }}
              </span>
              <span v-if="course.location">
                <MapPin
                  class="inline-ico"
                  aria-hidden="true"
                /> {{ course.location }}
              </span>
              <span>
                <Users
                  class="inline-ico"
                  aria-hidden="true"
                /> {{ [course.audience_group, t('community.boya.maxCount', { count: format.number(course.max_count) })].filter(Boolean).join(' · ') }}
              </span>
              <span v-if="course.select_end_at">
                <ClipboardList
                  class="inline-ico"
                  aria-hidden="true"
                /> {{ t('community.boya.selectEnd', { time: formatDateTime(course.select_end_at) }) }}
              </span>
            </div>
          </div>

          <div class="community-boya-foot">
            <div class="community-boya-actions">
              <RouterLink
                v-if="canWrite"
                class="btn btn-sm btn-primary"
                :to="`/community/boya/${encodeURIComponent(course.id)}/attendance`"
                @click="seedBoyaCourse(course)"
              >
                {{ t('community.boya.addAttendanceBtn') }}
              </RouterLink>
              <RouterLink
                class="btn btn-sm"
                :to="`/community/boya/${encodeURIComponent(course.id)}`"
                @click="seedBoyaCourse(course)"
              >
                {{ t('community.boya.viewDetailBtn') }}
              </RouterLink>
            </div>
          </div>
        </article>
      </div>
    </PagedState>
  </section>
</template>

<style scoped src="./communityCard.css"></style>
<style scoped>
.community-chip-row { display: flex; flex-wrap: wrap; gap: .375rem; }
.community-boya-grid { display: grid; gap: .75rem; grid-template-columns: repeat(auto-fill, minmax(min(100%, 22rem), 1fr)); }
.community-boya-card { align-content: space-between; gap: .5rem; padding: .875rem 1rem; transition: transform .18s var(--ease), box-shadow .18s var(--ease); }
.community-boya-card:hover { transform: translateY(-1px); box-shadow: var(--shadow-lift); }
.community-boya-time { gap: .25rem; font-variant-numeric: tabular-nums; }
.community-boya-excerpt {
  display: -webkit-box;
  overflow: hidden;
  -webkit-line-clamp: 1;
  line-clamp: 1;
  -webkit-box-orient: vertical;
  margin: 0;
  color: var(--label-2);
  font-size: .8125rem;
  line-height: 1.45;
}
.community-boya-att-box {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: .375rem .5rem;
  padding: .4375rem .625rem;
  border-radius: var(--radius-sm);
  background: var(--bg);
}
.community-boya-att-box.is-mutual_aid { background: var(--info-soft); }
.community-boya-att-val {
  font-size: .84375rem;
  font-weight: 650;
  color: var(--label);
  overflow-wrap: anywhere;
}
.community-boya-att-box.is-mutual_aid .community-boya-att-val { color: var(--info); }
.community-boya-meta { display: grid; gap: .3125rem; color: var(--label-2); font-size: .8125rem; }
.community-boya-meta span { display: inline-flex; align-items: center; gap: .3125rem; overflow-wrap: anywhere; }
.community-boya-foot { display: flex; align-items: center; justify-content: flex-end; gap: .5rem; flex-wrap: wrap; padding-block-start: .625rem; border-block-start: .5px solid var(--separator); }
.community-boya-actions { display: flex; flex-wrap: wrap; gap: .375rem; }
.community-tag-media { background: var(--success-soft); color: var(--success); }
.community-tag-hw { background: var(--warning-soft); color: var(--warning); }
</style>
