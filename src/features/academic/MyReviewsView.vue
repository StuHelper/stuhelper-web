<script setup lang="ts">
import { coursePath } from './paths'
import { useQueryClient, type InfiniteData } from '@tanstack/vue-query'
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { useCopyGuard } from '../../shared/protection'
import { useErrorText } from '../../shared/ui/messages'
import { useFormat } from '../../app/i18n'
import { ApiError, errorCode } from '../../shared/api/errors'
import { useNow } from '../../shared/composables/clock'
import { useScopedInfiniteQuery, useScopedMutation, useScopedQuery, type PageResult } from '../../shared/composables/async'
import ConfirmDialog from '../../shared/ui/ConfirmDialog.vue'
import ErrorNotice from '../../shared/ui/ErrorNotice.vue'
import { feature, useCapabilities } from '../../shared/capabilities'
import { useResourcesApi } from '../resources/api'
import MutationNotice from '../../shared/ui/MutationNotice.vue'
import PagedState from '../../shared/ui/PagedState.vue'
import StatusTag from '../../shared/ui/StatusTag.vue'
import TabBar from '../../shared/ui/TabBar.vue'
import { useAccess, useCampusId } from '../account/access'
import { useUrlParam } from '../../shared/pageFilters'
import { queryKeys, staleTimes, useQueryScope } from '../../shared/query'
import MeLayout from '../account/MeLayout.vue'
import { arrayCursor, listSize, useAcademic, type Draft, type OwnOverview, type Reference, type Result, type Review, type Task } from './api'
import RowMore from '../../shared/ui/RowMore.vue'
import { ChevronRight, Trash2 } from 'lucide-vue-next'
import { stateTone } from './presentation'
import ReviewEditor from './ReviewEditor.vue'

// The author's own reviews, drafts, votes and requests. Names come from own-record references,
// so the page keeps working after content admission lapses.
type Tab = 'entries' | 'drafts' | 'requests'
type Row = { kind: 'review'; review: Review } | { kind: 'draft'; draft: Draft } | { kind: 'task'; task: Task }
type PendingItem = OwnOverview['pending_courses']['items'][number]

const { t, te } = useI18n()
const format = useFormat()
const route = useRoute()
const router = useRouter()
const api = useAcademic()
const resources = useResourcesApi()
const capabilities = useCapabilities()
const canWriteReviews = computed(() => capabilities.has(feature.reviewsWrite))
const queryClient = useQueryClient()
const campus = useCampusId()
const now = useNow()
let disposed = false
onBeforeUnmount(() => { disposed = true })
const write = useScopedMutation({
  invalidateKeys: (scope) => [
    [scope.principalId ?? 'anon', scope.schoolId ?? 'global', 'reviews', 'own-overview'],
    [scope.principalId ?? 'anon', scope.schoolId ?? 'global', 'reviews', 'my-task'],
  ],
})

function applyDraftDeletion(originScope: Parameters<typeof queryKeys.reviews.mine>[0], deletedId: string) {
  const draftsKey = [...queryKeys.reviews.mine(originScope), 'drafts']
  if (!disposed) {
    // Same active visit: return cleanly to page 1 so the list reloads from the start.
    queryClient.setQueryData<InfiniteData<ReviewListPage, string>>(draftsKey, (current) => {
      if (!current || current.pages.length === 0) return current
      return {
        pages: [{
          ...current.pages[0]!,
          items: current.pages[0]!.items.filter((row) => !(row.kind === 'draft' && row.draft.id === deletedId)),
        }],
        pageParams: [current.pageParams[0] ?? ''],
      }
    })
  } else {
    // Late answer after leaving this visit: remove only the deleted draft without shrinking a newer visit's loaded pages.
    queryClient.setQueryData<InfiniteData<ReviewListPage, string>>(draftsKey, (current) => {
      if (!current) return current
      return {
        pages: current.pages.map((p) => ({
          ...p,
          items: p.items.filter((row) => !(row.kind === 'draft' && row.draft.id === deletedId)),
        })),
        pageParams: [...current.pageParams],
      }
    })
  }
  void queryClient.invalidateQueries({ queryKey: draftsKey, exact: true })
}
const tabNames: Tab[] = ['entries', 'drafts', 'requests']
const rawTabParam = useUrlParam('tab', 'entries', 'replace')
const tab = computed<Tab>({
  get: () => tabNames.find((value) => value === rawTabParam.value) ?? 'entries',
  set: (value) => void router.replace({ query: { ...route.query, tab: value, task: undefined } }),
})
const tabs = computed(() => tabNames.map((value) => ({ value, label: t(`me.reviewTabs.${value}`) })))
const access = useAccess()
const editingSchool = computed(() => access.state.value === 'verified' ? access.campus.value?.id ?? '' : '')
const editing = shallowRef<Draft>()
const composingPending = shallowRef<{ courseId: string; termId: string; schoolId: string }>()
const errorText = useErrorText()
// The own-review list shows titles only, never review text: the full text stays behind the
// entry page's ReviewCard with its watermark and copy guard.
const listElement = ref<HTMLElement>()
useCopyGuard(listElement)
const queryScope = useQueryScope()
const editError = ref('')
const removing = shallowRef<{ kind: 'draft'; draft: Draft }>()
const appealing = shallowRef<Task>()
const appealReason = ref('')
const success = ref('')
const overview = useScopedQuery(
  (scope) => [scope.principalId ?? 'anon', scope.schoolId ?? 'global', 'reviews', 'own-overview'],
  (signal) => api.overview(signal),
  { staleTime: staleTimes.feed },
)
const pendingCourses = computed(() => (overview.data.value?.pending_courses.state === 'available' ? overview.data.value.pending_courses.items : []))

interface ReviewListPage extends PageResult<Row> {
  names: Record<string, Reference>
}
const rows = useScopedInfiniteQuery<Row, ReviewListPage>(
  (scope) => [...queryKeys.reviews.mine(scope), tab.value],
  async (after, signal) => {
    const query = { after, limit: listSize }
    let items: Row[]
    let next: string
    let ids: (string | undefined)[]
    if (tab.value === 'entries') {
      const page = await api.myEntries({ ...query, sort: 'newest' }, signal)
      items = page.items.map((review) => ({ kind: 'review', review }))
      next = page.next
      ids = page.items.flatMap((row) => [row.target_id, row.term_id, ...(row.teacher_ids ?? [])])
    } else if (tab.value === 'drafts') {
      const list = await api.myDrafts(query, signal)
      items = list.map((draft) => ({ kind: 'draft', draft }))
      next = arrayCursor(list, (row) => row.id)
      ids = list.flatMap((row) => row.reference_ids)
    } else {
      const page = await api.myTasks(query, signal)
      items = page.items.map((task) => ({ kind: 'task', task }))
      next = page.next_cursor
      ids = []
    }
    const found = await api.references(ids, signal).catch(error => {
      if (error instanceof ApiError && error.status === 404) return new Map<string, Reference>()
      throw error
    })
    return { items, next, names: Object.fromEntries(found) }
  },
  { staleTime: staleTimes.feed },
)
const names = computed(() => {
  const merged = new Map<string, Reference>()
  for (const p of rows.pages.value) {
    for (const [id, refItem] of Object.entries(p.names)) merged.set(id, refItem)
  }
  return merged
})

const requestedTask = computed(() => tab.value === 'requests' && typeof route.query.task === 'string' ? route.query.task : '')
watch(() => `${queryScope.value.principalId ?? ''}|${queryScope.value.schoolId ?? ''}`, (next, prev) => {
  if (!prev || next === prev) return
  editing.value = undefined
  composingPending.value = undefined
})
const selectedTask = useScopedQuery(
  (scope) => [scope.principalId ?? 'anon', scope.schoolId ?? 'global', 'reviews', 'my-task', requestedTask.value],
  (signal) => api.myTask(requestedTask.value, signal),
  { enabled: computed(() => Boolean(requestedTask.value)), staleTime: staleTimes.feed },
)
const shownRows = computed<Row[]>(() => {
  const task = selectedTask.data.value
  return task ? [{ kind: 'task', task }, ...rows.items.value.filter((row) => key(row) !== task.id)] : rows.items.value
})
watch(selectedTask.data, async (task) => {
  if (!task) return
  await nextTick()
  if (selectedTask.data.value === task) listElement.value?.querySelector<HTMLElement>('[aria-current="true"]')?.focus()
})

const openingResource = shallowRef<Task>()
const resourceReference = useScopedQuery(
  (scope) => [scope.principalId ?? 'anon', scope.schoolId ?? 'global', 'resources', 'own-review-ref', openingResource.value?.id ?? ''],
  (signal) => resources.ownReviewReference(resourceVersion(openingResource.value), signal),
  { immediate: false, staleTime: 0 },
)
watch(tab, () => {
  resourceReference.clear()
  openingResource.value = undefined
  editing.value = undefined
  composingPending.value = undefined
  success.value = ''
})

// Loaded pages and scroll restoration are preserved in TanStack Vue Query's scope-bound cache
// (`[principalId, schoolId, 'reviews', 'mine', tab]`), eliminating all window.history.state writes.
async function reloadRows() {
  if (requestedTask.value) void selectedTask.reload()
  await rows.reload()
}
async function more() {
  await rows.loadMore()
}

function key(row: Row) {
  switch (row.kind) {
    case 'review': return row.review.id
    case 'draft': return row.draft.id
    case 'task': return row.task.id
  }
}



function remaining(expires: string) {
  const minutes = Math.max(0, Math.ceil((Date.parse(expires) - now.value) / 60_000))
  return t('academic.editor.remaining', { hours: format.value.number(Math.floor(minutes / 60)), minutes: format.value.number(minutes % 60) })
}

async function edit(draft: Draft) {
  editError.value = ''
  try {
    // Open the current saved copy, which another device may have changed.
    const current = await api.draft(draft.id)
    editing.value = current
  } catch (failure) {
    editError.value = errorCode(failure)
  }
}

async function startPending(item: PendingItem) {
  editError.value = ''
  editing.value = undefined
  try {
    const obj = await api.object(item.course_id)
    composingPending.value = { courseId: obj.id, termId: item.term_id, schoolId: obj.school_id }
  } catch (failure) {
    if (campus.value) {
      composingPending.value = { courseId: item.course_id, termId: item.term_id, schoolId: campus.value }
    } else {
      editError.value = errorCode(failure)
    }
  }
}

function edited(result: Result) {
  editing.value = undefined
  composingPending.value = undefined
  success.value = t(result.state === 'pending' ? 'academic.editor.pending' : 'academic.editor.published')
  void overview.reload()
  void reloadRows()
}

async function confirmRemove() {
  const target = removing.value
  if (!target) return
  const deletedId = target.draft.id
  const result = await write.run(
    `draft:${deletedId}:delete`,
    { revision: target.draft.revision },
    (body, key) => api.deleteDraft(deletedId, body, key),
    { onSuccess: (originScope) => applyDraftDeletion(originScope, deletedId) },
  )
  if (!result) return
  removing.value = undefined
}

// A task whose entry is past the reference retention period comes back with an empty
// object_id. Its record and state stay readable; the content link and appeals, which need
// that ID, are left out.
function hasObject(task: Task) {
  return !!task.submission.object_id
}

function resourceVersion(task?: Task) {
  const object = task?.submission.object_id ?? ''
  return object.startsWith('resource:') ? object.slice('resource:'.length) : ''
}

function taskContentPath(task: Task) {
  const object = task.submission.object_id
  if (!object || object.includes(':')) return ''
  return `${task.submission.kind === 'report' ? '/reviews' : '/me/reviews/entries'}/${encodeURIComponent(object)}`
}

async function openResource(task: Task) {
  openingResource.value = task
  await resourceReference.reload()
  const id = resourceReference.data.value?.resource_id
  if (openingResource.value === task && id) await router.push(`/resources/items/${encodeURIComponent(id)}`)
}

function waitingAppeal(task: Task) {
  return task.state === 'waiting' && task.submission.kind === 'appeal' && !!task.submission.previous_task_id
}

const supplementing = computed(() => !!appealing.value && waitingAppeal(appealing.value))

function finishAppeal() {
  success.value = t(supplementing.value ? 'me.evidenceAdded' : 'academic.review.requestSent')
  appealing.value = undefined
  appealReason.value = ''
}

async function appeal() {
  const task = appealing.value
  const text = appealReason.value.trim()
  if (!task || !text) return
  const previous = supplementing.value ? task.submission.previous_task_id : task.id
  if (!previous) return
  const submission = {
    object_id: task.submission.object_id,
    previous_task_id: previous,
    kind: 'appeal' as const,
    reason: supplementing.value ? task.submission.reason : text,
    evidence: supplementing.value ? [text] : [],
  }
  const result = await write.run(
    `appeal:${task.id}`,
    submission,
    (body, key) => api.submitTask(body, key),
    { onSuccess: (originScope) => void queryClient.invalidateQueries({ queryKey: queryKeys.reviews.mine(originScope) }) },
  )
  if (!result) return
  finishAppeal()
}

async function retry() {
  if (await write.retry()) {
    if (appealing.value) finishAppeal()
    removing.value = undefined
  }
}

function taskState(state: string) {
  return te(`academic.taskState.${state}`) ? t(`academic.taskState.${state}`) : t('academic.taskState.waiting')
}
</script>

<template>
  <MeLayout
    :title="t('me.reviews')"
    :description="t('me.reviewsIntro')"
  >
    <div class="stack">
      <TabBar
        v-model="tab"
        :tabs="tabs"
        :label="t('me.reviews')"
        id-prefix="my-reviews"
      />
      <div
        id="my-reviews-panel"
        ref="listElement"
        role="tabpanel"
        :aria-labelledby="`my-reviews-tab-${tab}`"
        class="stack"
      >
        <p
          v-if="tab === 'drafts'"
          class="small muted"
        >
          {{ t('me.draftsHint') }}
        </p>
        <p
          v-if="success"
          class="notice notice-success"
          role="status"
        >
          {{ success }}
        </p>
        <MutationNotice
          v-if="!removing && !appealing"
          :busy="write.busy.value"
          :error="write.error.value"
          :uncertain="write.uncertain.value"
          @retry="retry"
        />
        <p
          v-if="editError"
          class="notice notice-error"
          role="alert"
        >
          {{ errorText(editError) }}
        </p>

        <ReviewEditor
          v-if="editing && canWriteReviews"
          :key="editing.id"
          :kind="editing.input.kind"
          :target-id="editing.input.target_id"
          :school-id="editingSchool"
          :parent-id="editing.parent_id"
          :draft="editing"
          :leave-query="['tab']"
          @submitted="edited"
          @cancel="editing = undefined"
        />

        <ReviewEditor
          v-else-if="composingPending && canWriteReviews"
          :key="`${composingPending.courseId}:${composingPending.termId}`"
          kind="course"
          :target-id="composingPending.courseId"
          :school-id="composingPending.schoolId"
          :initial-term-id="composingPending.termId"
          :leave-query="['tab']"
          @submitted="edited"
          @cancel="composingPending = undefined; void overview.reload()"
        />

        <template v-else>
          <section
            v-if="tab === 'entries' && pendingCourses.length"
            class="card stack-sm"
            aria-labelledby="pending-courses-title"
          >
            <h2
              id="pending-courses-title"
              class="d-title"
            >
              {{ t('me.pendingCoursesTitle') }}
            </h2>
            <ul class="group">
              <li
                v-for="item in pendingCourses"
                :key="`${item.course_id}:${item.term_id}`"
                class="group-row"
              >
                <span class="group-body">
                  <RouterLink
                    class="group-title"
                    :to="coursePath(item.course_id)"
                  >
                    {{ item.course_name }}
                  </RouterLink>
                  <span class="subtle">{{ item.term_name }}</span>
                </span>
                <button
                  v-if="canWriteReviews"
                  class="btn btn-sm btn-primary"
                  type="button"
                  :disabled="write.busy.value || write.uncertain.value"
                  @click="startPending(item)"
                >
                  {{ t('me.writePendingReview') }}
                </button>
              </li>
            </ul>
          </section>

          <ErrorNotice
            v-if="selectedTask.error.value"
            :code="selectedTask.error.value"
            @retry="selectedTask.reload"
          />
          <PagedState
            :status="rows.status.value"
            :error="rows.error.value"
            :count="shownRows.length"
            :next="rows.next.value"
            :appending="rows.appending.value"
            :empty-text="t(`me.reviewEmpty.${tab}`)"
            @retry="reloadRows"
            @more="more"
          >
            <!-- One record per row in all three tabs. A review opens its own page (with the full text,
                 ratings, edit, withdraw and delete); a draft keeps "continue editing" at the row's end
                 and deletion in the row menu; a request shows its state and opens the content. -->
            <ul class="rows own-rows">
              <li
                v-for="row in shownRows"
                :key="key(row)"
                :aria-current="row.kind === 'task' && row.task.id === requestedTask ? 'true' : undefined"
                :tabindex="row.kind === 'task' && row.task.id === requestedTask ? -1 : undefined"
              >
                <div
                  v-if="row.kind === 'review'"
                  class="row-item"
                >
                  <div class="row-main">
                    <RouterLink
                      class="row-title ugc"
                      dir="auto"
                      :to="`/me/reviews/entries/${encodeURIComponent(row.review.id)}`"
                    >
                      {{ row.review.title || t('academic.editor.untitled') }}
                    </RouterLink>
                    <p class="row-meta">
                      <bdi class="wrap">{{ names.get(row.review.target_id)?.name ?? t('common.unknown') }}</bdi>
                      <bdi v-if="row.review.term_id && names.get(row.review.term_id)">{{ names.get(row.review.term_id)?.name }}</bdi>
                      <span
                        v-if="row.review.published_at"
                        class="optional"
                      >{{ format.date(row.review.published_at) }}</span>
                      <span><StatusTag :tone="stateTone(row.review.state)">{{ t(`academic.state.${row.review.state}`) }}</StatusTag></span>
                    </p>
                  </div>
                  <ChevronRight
                    class="chevron"
                    aria-hidden="true"
                  />
                </div>
                <div
                  v-else-if="row.kind === 'draft'"
                  class="row-item"
                >
                  <div class="row-main">
                    <span
                      class="row-title ugc"
                      dir="auto"
                    >{{ row.draft.input.title || t('academic.editor.untitled') }}</span>
                    <p class="row-meta">
                      <bdi class="wrap">{{ names.get(row.draft.input.target_id)?.name ?? t('common.unknown') }}</bdi>
                      <span>{{ t(`academic.kind.${row.draft.input.kind}`) }}</span>
                      <span :class="{ urgent: row.draft.withdrawn }">{{ t(row.draft.withdrawn ? 'me.draftWithdrawn' : 'me.draftNormal') }}</span>
                      <span
                        v-if="row.draft.withdrawn && row.draft.expires_at"
                        class="urgent wrap"
                      >{{ remaining(row.draft.expires_at) }}</span>
                    </p>
                  </div>
                  <div
                    v-if="canWriteReviews"
                    class="row-end"
                  >
                    <button
                      class="btn btn-sm btn-primary"
                      type="button"
                      :disabled="write.busy.value || write.uncertain.value"
                      @click="edit(row.draft)"
                    >
                      {{ t('me.continueEditing') }}
                    </button>
                    <RowMore
                      v-if="!row.draft.withdrawn"
                      :label="t('browse.moreActionsFor', { p0: row.draft.input.title || t('academic.editor.untitled') })"
                      :items="[{ label: t('me.deleteDraft'), icon: Trash2, action: () => { if (!write.busy.value && !write.uncertain.value) removing = { kind: 'draft', draft: row.draft } } }]"
                    />
                  </div>
                </div>
                <div
                  v-else
                  class="row-item task-row"
                >
                  <div class="row-main">
                    <span class="row-title">{{ t(`academic.taskKind.${row.task.submission.kind}`) }}</span>
                    <p class="row-meta">
                      <span>{{ t('me.updatedAt', { time: format.dateTime(row.task.updated_at) }) }}</span>
                      <span><StatusTag :tone="row.task.state === 'applied' ? 'success' : row.task.state === 'failed' ? 'danger' : 'warning'">{{ taskState(row.task.state) }}</StatusTag></span>
                    </p>
                    <!-- Only content the author must act on or read now takes a third line. -->
                    <p
                      v-if="row.task.submission.reason && row.task.submission.reason !== 'content_review'"
                      class="task-extra prewrap ugc"
                      dir="auto"
                    >
                      {{ row.task.submission.reason }}
                    </p>
                    <ul
                      v-if="row.task.submission.kind === 'appeal' && row.task.submission.evidence.length"
                      class="task-extra"
                      :aria-label="t('me.evidenceText')"
                    >
                      <li
                        v-for="(item, index) in row.task.submission.evidence"
                        :key="index"
                        dir="auto"
                      >
                        {{ item }}
                      </li>
                    </ul>
                    <p
                      v-if="row.task.decision?.reason"
                      class="task-extra decision"
                    >
                      {{ t('me.decisionReason', { reason: row.task.decision.reason }) }}
                    </p>
                    <p
                      v-if="row.task.error_code === 'publication_failed'"
                      class="task-extra"
                    >
                      {{ t('errors.publication_failed') }}
                    </p>
                    <p
                      v-if="openingResource?.id === row.task.id && resourceReference.error.value"
                      class="task-extra"
                      role="alert"
                    >
                      {{ errorText(resourceReference.error.value) }}
                    </p>
                  </div>
                  <div class="row-end">
                    <button
                      v-if="hasObject(row.task) && (row.task.can_appeal || waitingAppeal(row.task))"
                      class="btn btn-sm"
                      type="button"
                      :disabled="write.busy.value || write.uncertain.value"
                      @click="appealing = row.task; appealReason = ''"
                    >
                      {{ t(waitingAppeal(row.task) ? 'me.addEvidence' : 'me.appeal') }}
                    </button>
                    <button
                      v-if="resourceVersion(row.task) && capabilities.has(feature.resources)"
                      class="btn btn-sm btn-ghost"
                      type="button"
                      :disabled="openingResource?.id === row.task.id && resourceReference.status.value === 'loading'"
                      @click="openResource(row.task)"
                    >
                      {{ t('me.viewContent') }}
                    </button>
                    <RouterLink
                      v-else-if="taskContentPath(row.task)"
                      class="btn btn-sm btn-ghost"
                      :to="taskContentPath(row.task)"
                    >
                      {{ t('me.viewContent') }}
                    </RouterLink>
                  </div>
                </div>
              </li>
            </ul>
          </PagedState>
        </template>
      </div>
    </div>

    <ConfirmDialog
      :open="!!removing"
      :title="t('me.deleteDraft')"
      :message="t('me.deleteDraftConfirm')"
      :danger="removing?.kind === 'draft'"
      :busy="write.busy.value"
      :error="write.error.value"
      :uncertain="write.uncertain.value"
      @retry="retry"
      @confirm="confirmRemove"
      @cancel="removing = undefined"
    />
    <ConfirmDialog
      :open="!!appealing"
      :title="t(supplementing ? 'me.addEvidence' : 'me.appeal')"
      :message="t(supplementing ? 'me.addEvidenceHint' : 'me.appealHint')"
      :confirm-label="t('common.submit')"
      :busy="write.busy.value"
      :error="write.error.value"
      :uncertain="write.uncertain.value"
      @retry="retry"
      @confirm="appeal"
      @cancel="appealing = undefined"
    >
      <label class="field">
        <span class="field-label">{{ t(supplementing ? 'me.evidenceText' : 'academic.review.reason') }}</span>
        <textarea
          v-model="appealReason"
          class="textarea"
          rows="4"
          maxlength="2000"
          required
        />
      </label>
    </ConfirmDialog>
  </MeLayout>
</template>

<style scoped>
.urgent { color: var(--warning); font-weight: 550; }
.own-rows { -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
.task-row { align-items: flex-start; padding-block: .625rem; }
.task-extra { margin: .25rem 0 0; color: var(--label-2); font-size: .8125rem; line-height: 1.45; }
.task-extra.decision { color: var(--info); }
@media (max-width: 600px) {
  .task-row { flex-wrap: wrap; }
  .task-row .row-end { flex-basis: 100%; justify-content: flex-end; }
}
</style>
