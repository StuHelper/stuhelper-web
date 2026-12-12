<script setup lang="ts">
import CompareButton from '../search/CompareButton.vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { useFormat } from '../../app/i18n'
import ErrorNotice from '../../shared/ui/ErrorNotice.vue'
import PagedState from '../../shared/ui/PagedState.vue'
import { knownCredits } from './api'
import type { useRelatedSubjects } from './relatedSubjects'
import { subjectPath } from './paths'
import { dimensionLabelKeys, dimensionNames, recommendationLevel } from './ratings/levels'
import RatingLevel from './ratings/RatingLevel.vue'

const props = defineProps<{
  kind: 'teacher' | 'course'
  canReadReviews: boolean
  comparison: ReturnType<typeof useRelatedSubjects>
}>()
const { related, relatedSummaries, relatedSummariesError, loadRelatedSummaries } = props.comparison
const { t } = useI18n()
const format = useFormat()
const route = useRoute()
const router = useRouter()
// Jump from Teacher Comparison matrix straight into that teacher's filtered reviews tab.
function filterReviewsByTeacher(teacherId: string) {
  const query: Record<string, string | null | (string | null)[]> = { ...route.query, teacher: teacherId }
  delete query.tab
  void router.replace({ path: route.path, query })
}
</script>

<template>
  <p
    v-if="kind === 'course' && canReadReviews && related.items.value.length"
    class="small muted"
  >
    {{ t('academic.subject.teacherCompareScope') }}
  </p>
  <ErrorNotice
    v-if="relatedSummariesError"
    :code="relatedSummariesError"
    @retry="loadRelatedSummaries"
  />
  <PagedState
    :status="related.status.value"
    :error="related.error.value"
    :count="related.items.value.length"
    :next="related.next.value"
    :appending="related.appending.value"
    :empty-text="t(kind === 'course' ? 'academic.subject.noTeachers' : 'academic.subject.noCourses')"
    @retry="related.reload"
    @more="related.loadMore"
  >
    <ul
      class="grid related teacher-compare-grid"
    >
      <li
        v-for="item in related.items.value"
        :key="item.id"
        class="card stack-sm teacher-compare-card"
      >
        <div
          v-if="kind === 'course'"
          class="row teacher-compare-head"
        >
          <RouterLink
            class="card-title"
            :to="subjectPath('teacher', item)"
          >
            {{ item.name }}
          </RouterLink>
          <CompareButton
            v-if="canReadReviews"
            :id="item.id"
            kind="teacher"
          />
        </div>
        <template v-else>
          <RouterLink
            class="card-title"
            :to="subjectPath('course', item)"
          >
            {{ item.name }}
          </RouterLink>
          <span class="small muted">{{ knownCredits(item) === undefined ? t('academic.subject.creditsUnknown') : t('academic.subject.credits', { credits: format.number(knownCredits(item) ?? 0) }) }}</span>
        </template>
        <template v-if="relatedSummaries[item.id]">
          <div class="row small muted teacher-compare-meta">
            <span>{{ t('browse.reviewCount', { p0: format.number(relatedSummaries[item.id]!.review_count) }) }}</span>
            <RatingLevel
              v-if="recommendationLevel[relatedSummaries[item.id]!.recommendation]"
              :level="recommendationLevel[relatedSummaries[item.id]!.recommendation]"
            />
          </div>
          <dl class="teacher-compare-dims">
            <div
              v-for="(dim, idx) in dimensionNames"
              :key="dim"
              class="teacher-compare-dim"
            >
              <dt class="subtle">
                {{ t(dimensionLabelKeys[dim]) }}
              </dt>
              <dd>
                <RatingLevel
                  v-if="relatedSummaries[item.id]!.dimensions[idx]?.level"
                  :level="relatedSummaries[item.id]!.dimensions[idx]!.level"
                  :dimension="dim"
                />
                <span
                  v-else
                  class="subtle"
                >{{ t('browse.levelNone') }}</span>
              </dd>
            </div>
          </dl>
        </template>
        <div
          v-if="kind === 'course' && canReadReviews"
          class="row teacher-compare-actions"
        >
          <button
            class="btn btn-sm"
            type="button"
            @click="filterReviewsByTeacher(item.id)"
          >
            {{ t('academic.subject.filterByTeacher') }}
          </button>
        </div>
      </li>
    </ul>
  </PagedState>
</template>

<style scoped>
.related { list-style: none; }
.teacher-compare-head { justify-content: space-between; align-items: center; gap: .5rem; }
.teacher-compare-meta { justify-content: space-between; align-items: center; }
.teacher-compare-dims { display: grid; gap: .375rem; margin: 0; }
.teacher-compare-dim { display: flex; justify-content: space-between; align-items: center; gap: .5rem; font-size: .875rem; }
.teacher-compare-dim dt, .teacher-compare-dim dd { margin: 0; }
.teacher-compare-actions { justify-content: flex-start; margin-top: .25rem; }
</style>
