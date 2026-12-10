<script setup lang="ts">
import { useInfiniteQuery, useQuery } from '@tanstack/vue-query'
import { TabsContent } from 'reka-ui'
import { hue } from '../../shared/hue'
import FavoriteButton from '../favorites/FavoriteButton.vue'
import CompareButton from '../search/CompareButton.vue'
import { ChevronDown, Folder, FolderOpen, Package as PackageIcon, PenLine, Upload } from 'lucide-vue-next'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { useFormat } from '../../app/i18n'
import { useUrlParam, withFilters } from '../../shared/pageFilters'
import { ApiError, errorCode } from '../../shared/api/errors'
import { useMutation, useRequestScope, useScopedInfiniteQuery, useScopedQuery } from '../../shared/composables/async'
import { peekSummaryPreview, queryKeys, staleTimes, useBatchers, useQueryScope } from '../../shared/query'
import { rememberPage } from '../../shared/recent'
import AsyncState from '../../shared/ui/AsyncState.vue'
import ErrorNotice from '../../shared/ui/ErrorNotice.vue'
import MutationNotice from '../../shared/ui/MutationNotice.vue'
import PageHeader from '../../shared/ui/PageHeader.vue'
import PagedState from '../../shared/ui/PagedState.vue'
import { knownCredits, listSize, useAcademic, type ObjectSummary, type Result, type ReviewSummary } from './api'
import { subjectPath } from './paths'
import { dimensionLabelKeys, dimensionNames, recommendationLevel } from './ratings/levels'
import RatingLevel from './ratings/RatingLevel.vue'
import ReviewEditor from './ReviewEditor.vue'
import ReviewFeed from './ReviewFeed.vue'
import StatisticsPanel from './StatisticsPanel.vue'
import SubjectNotFound from './SubjectNotFound.vue'
import TeacherHomepagePanel from './TeacherHomepagePanel.vue'
import TeacherNotesPanel from './TeacherNotesPanel.vue'
import PackagePanel from '../resources/PackagePanel.vue'
import { readTrail, rememberTrail } from '../resources/browseState'
import { localName, useResourcesApi, type Directory, type Package, type Resource } from '../resources/api'
import { feature, useCapabilities } from '../../shared/capabilities'
import TabBar from '../../shared/ui/TabBar.vue'

// Course home (课程评价 · 教师对比 · 课程资料) or teacher home (授课评价 · 导师评价 · 主讲课程).
const props = defineProps<{ kind: 'course' | 'teacher'; id: string }>()
const { t, locale } = useI18n()
const capabilities = useCapabilities()
const canReadReviews = computed(() => capabilities.has(feature.reviews))
const canWriteReviews = computed(() => capabilities.has(feature.reviewsWrite))
const canReadResources = computed(() => capabilities.has(feature.resources))
const canWriteResources = computed(() => capabilities.has(feature.resourcesWrite))
const format = useFormat()
const api = useAcademic()
const resourcesApi = useResourcesApi()
const batchers = useBatchers()
const queryScope = useQueryScope()
const route = useRoute()
const router = useRouter()

const composing = ref(false)
const writingReview = computed(() => canWriteReviews.value && composing.value)
const factsOpen = ref(false)
watch(composing, () => { factsOpen.value = false })

// The facts fold only on phones; wide screens keep them open beside nothing else to save.
const narrow = ref(false)
let narrowQuery: MediaQueryList | undefined
const trackNarrow = () => { narrow.value = !!narrowQuery?.matches }
onMounted(() => {
  narrowQuery = typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 760px)') : undefined
  trackNarrow()
  narrowQuery?.addEventListener('change', trackNarrow)
})
onBeforeUnmount(() => narrowQuery?.removeEventListener('change', trackNarrow))
const foldable = computed(() => writingReview.value && narrow.value)
const folded = computed(() => foldable.value && !factsOpen.value)
const published = ref('')

// URL-synced tabs:
// - Course: reviews (default, omitted) | teachers | resources
// - Teacher: teaching (default, omitted) | mentor | courses
type CourseTab = 'reviews' | 'teachers' | 'resources'
type TeacherTab = 'teaching' | 'mentor' | 'courses'
type SubjectTab = CourseTab | TeacherTab

const defaultTab = computed<SubjectTab>(() => (props.kind === 'course' ? 'reviews' : 'teaching'))
const rawTabParam = useUrlParam('tab', '', 'replace')

const tabs = computed<{ value: SubjectTab; label: string }[]>(() => {
  if (props.kind === 'course') {
    return [
      ...(canReadReviews.value ? [{ value: 'reviews' as const, label: t('academic.subject.courseReviews') }] : []),
      { value: 'teachers' as const, label: t('academic.subject.teachers') },
      ...(canReadResources.value ? [{ value: 'resources' as const, label: t('academic.subject.courseResources') }] : []),
    ]
  }
  return [
    ...(canReadReviews.value ? [{ value: 'teaching' as const, label: t('academic.subject.teacherCourseReviews') }] : []),
    ...(canReadReviews.value ? [{ value: 'mentor' as const, label: t('academic.subject.mentorReviews') }] : []),
    { value: 'courses' as const, label: t('academic.subject.courses') },
  ]
})

const tab = computed<SubjectTab>({
  get() {
    const raw = rawTabParam.value
    const allowed = tabs.value.map((item) => item.value)
    if (allowed.includes(raw as SubjectTab)) return raw as SubjectTab
    // Compatibility for links passing ?tab=reviews on teacher pages.
    if (props.kind === 'teacher' && raw === 'reviews' && allowed.includes('teaching')) return 'teaching'
    return allowed.includes(defaultTab.value) ? defaultTab.value : (allowed[0] ?? defaultTab.value)
  },
  set(value: SubjectTab) {
    rawTabParam.value = value === defaultTab.value ? '' : value
  },
})

const statistics = ref<InstanceType<typeof StatisticsPanel>>()
const courseFeed = ref<InstanceType<typeof ReviewFeed>>()
const mentorFeed = ref<InstanceType<typeof ReviewFeed>>()

// Fetch full course/teacher summary through the shared useScopedQuery wrapper so SubjectView,
// QuickView, and hover prefetch share the exact same queryKey, sentinel handling, and 401/403 denial policy.
// List-row previews are supplied solely as `fallbackPlaceholder` and `refetchOnMount: 'always'`
// ensures every detail entry performs conditional authorization revalidation (304 if unchanged,
// or immediate preview clearance on 403/404) while rendering frame 0 without skeleton flash.
const entryQuery = useScopedQuery<ObjectSummary>(
  (scope) => queryKeys.catalog.summary(scope, props.id),
  async (signal) => {
    const data = await api.summary(props.id, signal)
    if (data.object.kind !== props.kind) throw new ApiError('not_found')
    return data
  },
  {
    staleTime: staleTimes.detail,
    refetchOnMount: 'always',
    fallbackPlaceholder: () => peekSummaryPreview<ObjectSummary>(queryScope.value, props.id),
  },
)

const entryData = computed(() => {
  const value = entryQuery.data.value
  return value && value.object?.id === props.id ? value : undefined
})
const entryStatus = computed<'idle' | 'loading' | 'ready' | 'error'>(() => {
  if (entryQuery.status.value === 'error') return 'error'
  if (entryData.value) return 'ready'
  return entryQuery.status.value
})
const entryError = computed(() => entryQuery.error.value)
const subject = computed(() => entryData.value?.object)
const credits = computed(() => (subject.value ? knownCredits(subject.value) : undefined))
const factsSummary = computed(() => [subject.value?.code, entryData.value?.department?.name].filter((piece): piece is string => !!piece))

// Related teachers (on course page) or related courses (on teacher page).
const related = useScopedInfiniteQuery(
  (scope) => [scope.principalId ?? 'anon', scope.schoolId ?? 'global', 'catalog', 'related', props.kind, props.id],
  async (after, signal) => {
    const page = await api.objects(
      props.kind === 'course'
        ? { kind: 'teacher', course_id: props.id, after, limit: listSize }
        : { kind: 'course', teacher_id: props.id, after, limit: listSize },
      signal,
    )
    return { items: page.items, next: page.next }
  },
  { staleTime: staleTimes.directory },
)

// Batched 5-dimension summaries for teacher comparison matrix or teacher's course list (BATCH-LOOKUP-01).
const relatedSummaries = shallowRef<Record<string, ReviewSummary>>({})
const relatedSummariesError = ref('')
let summaryBatchGeneration = 0

async function loadRelatedSummaries(forceRetry = false) {
  const items = related.items.value
  if (!canReadReviews.value || !items.length) return
  if (props.kind === 'course' && tab.value !== 'teachers') return
  if (props.kind === 'teacher' && tab.value !== 'courses') return
  const missing = forceRetry ? items : items.filter((item) => !(item.id in relatedSummaries.value))
  if (!missing.length) return
  const currentGen = ++summaryBatchGeneration
  relatedSummariesError.value = ''
  const fetcher = props.kind === 'course' ? batchers.teacherSummary : batchers.courseSummary
  const settled = await Promise.allSettled(missing.map((item) => fetcher(item.id)))
  if (currentGen !== summaryBatchGeneration) return
  const next: Record<string, ReviewSummary> = { ...relatedSummaries.value }
  let firstError = ''
  for (let i = 0; i < missing.length; i++) {
    const outcome = settled[i]
    if (outcome?.status === 'fulfilled' && outcome.value) {
      next[missing[i]!.id] = outcome.value
    } else if (outcome?.status === 'rejected' && !firstError) {
      firstError = errorCode(outcome.reason)
    }
  }
  relatedSummaries.value = next
  relatedSummariesError.value = firstError
}

watch(
  () => [related.items.value, props.kind, canReadReviews.value, tab.value] as const,
  () => { void loadRelatedSummaries(false) },
  { immediate: true },
)

// Course resources tab: child directories, breadcrumb trail (?dir= with push), and multi-select batch packaging.
const resourceDir = useUrlParam('dir', '', 'push')
const resourceTrail = shallowRef<Directory[]>(readTrail(resourceDir.value))
const sharedBranchRoots = shallowRef<Directory[]>([])
const sharedBranchError = ref('')
const sharedPathChildren = shallowRef<Map<string, Directory[]>>(new Map())
const sharedPathHydrated = ref(false)
const selectedResourceIds = ref<string[]>([])
const coursePackage = shallowRef<{ result: Package; request: { resource_ids: string[] } }>()
const coursePacking = useMutation()
const coursePackageRequests = useRequestScope()
const trailRequests = useRequestScope()
const branchRequests = useRequestScope()
const courseResourceSchoolId = computed(() => subject.value?.school_id || queryScope.value.schoolId || '')
const resourcesTabActive = computed(() => props.kind === 'course' && tab.value === 'resources' && canReadResources.value)
const effectiveResourceScope = computed(() => ({
  ...queryScope.value,
  schoolId: courseResourceSchoolId.value || queryScope.value.schoolId,
}))

const resourceCapabilitiesQuery = useQuery({
  queryKey: computed(() => [effectiveResourceScope.value, 'resources', 'capabilities'] as const),
  enabled: resourcesTabActive,
  staleTime: staleTimes.dictionaries,
  refetchOnMount: 'always',
  queryFn: ({ signal }) => resourcesApi.capabilities(signal),
})

const courseDirectoriesQuery = useInfiniteQuery({
  queryKey: computed(() =>
    queryKeys.resources.directories(effectiveResourceScope.value, {
      schoolId: courseResourceSchoolId.value,
      courseId: props.id,
      parentId: resourceDir.value || undefined,
    }),
  ),
  enabled: computed(() => resourcesTabActive.value && Boolean(courseResourceSchoolId.value)),
  initialPageParam: '',
  staleTime: staleTimes.directory,
  refetchOnMount: 'always',
  queryFn: async ({ pageParam, signal }) => {
    const page = await resourcesApi.directories({
      school_id: courseResourceSchoolId.value,
      course_id: props.id,
      parent_id: resourceDir.value || undefined,
      after: pageParam || undefined,
    }, signal)
    return { items: page.items, next: page.next_cursor ?? '' }
  },
  getNextPageParam: (lastPage) => lastPage.next || undefined,
})

const courseResourcesQuery = useInfiniteQuery({
  queryKey: computed(() =>
    queryKeys.resources.list(effectiveResourceScope.value, {
      courseId: props.id,
      directoryId: resourceDir.value || undefined,
    }),
  ),
  enabled: resourcesTabActive,
  initialPageParam: '',
  staleTime: staleTimes.directory,
  refetchOnMount: 'always',
  queryFn: async ({ pageParam, signal }) => {
    const page = await resourcesApi.list({
      course_id: props.id,
      directory_id: resourceDir.value || undefined,
      after: pageParam || undefined,
    }, signal)
    return { items: page.items, next: page.next_cursor ?? '' }
  },
  getNextPageParam: (lastPage) => lastPage.next || undefined,
})

const courseDirectoryItems = computed<Directory[]>(() =>
  courseDirectoriesQuery.data.value?.pages.flatMap((page) => page.items) ?? [],
)
const courseResourceItems = computed<Resource[]>(() =>
  courseResourcesQuery.data.value?.pages.flatMap((page) => page.items) ?? [],
)
const courseResourcesStatus = computed<'idle' | 'loading' | 'ready' | 'error'>(() => {
  if (!resourcesTabActive.value) return 'idle'
  if (courseResourcesQuery.isError.value && !courseResourceItems.value.length) return 'error'
  if (courseResourcesQuery.isPending.value) return 'loading'
  return 'ready'
})
const courseResourcesError = computed(() =>
  courseResourcesQuery.error.value ? errorCode(courseResourcesQuery.error.value) : '',
)
const courseDirectoriesError = computed(() =>
  courseDirectoriesQuery.error.value ? errorCode(courseDirectoriesQuery.error.value) : '',
)
const resourceCapabilitiesError = computed(() =>
  resourceCapabilitiesQuery.error.value ? errorCode(resourceCapabilitiesQuery.error.value) : '',
)

function recordSharedPathLinks(chain: Directory[]) {
  if (chain.length < 2) return
  let changed = false
  const next = new Map(sharedPathChildren.value)
  for (let i = 0; i < chain.length - 1; i++) {
    const parent = chain[i]!
    const child = chain[i + 1]!
    if (!child.course_id) {
      const existing = next.get(parent.id) ?? []
      if (!existing.some((item) => item.id === child.id)) {
        next.set(parent.id, [...existing, child])
        changed = true
      }
    }
  }
  if (changed) sharedPathChildren.value = next
}

const visibleCourseDirectories = computed(() => {
  const base = courseDirectoryItems.value
  const extras = resourceDir.value
    ? (sharedPathChildren.value.get(resourceDir.value) ?? [])
    : sharedBranchRoots.value
  if (!extras.length) return base
  const seen = new Set(base.map((item) => item.id))
  const uniqueExtras = extras.filter((item) => !seen.has(item.id))
  return uniqueExtras.length ? [...base, ...uniqueExtras] : base
})

function isCompleteTrail(trail: Directory[]): boolean {
  return trail.length > 0 && !trail[0]!.parent_id && trail.every((item) => Object.keys(item.names).length > 0)
}

function enterResourceDir(dir: Directory) {
  if (coursePacking.busy.value || coursePacking.uncertain.value) return
  const next = [...resourceTrail.value, dir]
  recordSharedPathLinks(next)
  if (isCompleteTrail(next)) {
    rememberTrail(dir.id, next)
  }
  resourceDir.value = dir.id
}

function leaveResourceDir(depth: number) {
  if (coursePacking.busy.value || coursePacking.uncertain.value) return
  recordSharedPathLinks(resourceTrail.value)
  resourceDir.value = resourceTrail.value[depth - 1]?.id ?? ''
}

function toggleResourceSelection(id: string) {
  if (coursePacking.busy.value || coursePacking.uncertain.value) return
  selectedResourceIds.value = selectedResourceIds.value.includes(id)
    ? selectedResourceIds.value.filter((item) => item !== id)
    : [...selectedResourceIds.value, id]
}

async function resolveSchoolAncestors(schoolId: string, targetParentId: string, byId: Map<string, Directory>, signal: AbortSignal) {
  // Bounded BFS over visible school-level directories (course_id omitted) aligned with backend limits:
  // MaxDirectoryDepth = 16, max page size = 100, max cursor pages = 100.
  const queue: string[] = ['']
  const visitedParents = new Set<string>([''])
  const maxLevels = 16
  const maxPages = 100
  let level = 0
  while (queue.length && !byId.has(targetParentId) && level < maxLevels && !signal.aborted) {
    const levelSize = queue.length
    level += 1
    for (let i = 0; i < levelSize && !byId.has(targetParentId) && !signal.aborted; i++) {
      const parentId = queue.shift()!
      let after = ''
      for (let pageIndex = 0; pageIndex < maxPages && !byId.has(targetParentId) && !signal.aborted; pageIndex++) {
        const page = await resourcesApi.directories({
          school_id: schoolId,
          parent_id: parentId || undefined,
          limit: 100,
          after: after || undefined,
        }, signal)
        for (const node of page.items) {
          if (!byId.has(node.id)) byId.set(node.id, node)
          // Only traverse school-shared directories (empty course_id) when searching for shared ancestors.
          if (!node.course_id && !visitedParents.has(node.id)) {
            visitedParents.add(node.id)
            queue.push(node.id)
          }
        }
        if (!page.next_cursor || page.next_cursor === after) break
        after = page.next_cursor
      }
    }
  }
}

async function loadSharedBranchRoots(schoolId: string) {
  const signal = branchRequests.start()
  try {
    const page = await resourcesApi.directories({
      school_id: schoolId,
      course_id: props.id,
      tree: true,
      limit: undefined,
    }, signal)
    if (signal.aborted) return
    const byId = new Map<string, Directory>()
    for (const node of page.items) byId.set(node.id, node)
    // Course branches whose parent_id lies outside the course tree are attached to a school-shared parent.
    sharedBranchRoots.value = page.items.filter((node) => Boolean(node.parent_id) && !byId.has(node.parent_id!))
    sharedBranchError.value = ''
  } catch (failure) {
    if (!signal.aborted) {
      sharedBranchRoots.value = []
      sharedBranchError.value = errorCode(failure)
    }
  }
}

async function hydrateResourceTrail(dirId: string, schoolId: string) {
  const cached = readTrail(dirId)
  resourceTrail.value = cached
  recordSharedPathLinks(cached)
  const needsSharedChildren = cached.length > 0 && !cached[cached.length - 1]!.course_id && !sharedPathHydrated.value
  // Cold deep link, school-shared parent branch, reload on a shared ancestor, or rapid drilldown before tree arrived:
  // recover full ancestor chain and complete shared-path children leading to all of this course's branches.
  if (!dirId || !schoolId || (isCompleteTrail(cached) && !needsSharedChildren)) return
  const signal = trailRequests.start()
  try {
    const page = await resourcesApi.directories({
      school_id: schoolId,
      course_id: props.id,
      tree: true,
      limit: undefined,
    }, signal)
    if (signal.aborted || resourceDir.value !== dirId) return
    const byId = new Map<string, Directory>()
    for (const node of page.items) byId.set(node.id, node)
    const buildChainFor = (targetId: string) => {
      const chain: Directory[] = []
      const seen = new Set<string>()
      let cursor: string | undefined = targetId
      while (cursor && !seen.has(cursor)) {
        seen.add(cursor)
        const node = byId.get(cursor)
        if (!node) break
        chain.unshift(node)
        cursor = node.parent_id || undefined
      }
      return chain
    }
    let chain = buildChainFor(dirId)
    // If the target or its top course node sits under a school-shared directory omitted by course tree=true, resolve visible school ancestors.
    const missingParent = chain.length === 0 ? dirId : chain[0]!.parent_id
    if (missingParent && !byId.has(missingParent)) {
      await resolveSchoolAncestors(schoolId, missingParent, byId, signal)
      if (signal.aborted || resourceDir.value !== dirId) return
      chain = buildChainFor(dirId)
    }
    // When landing directly on a school-shared ancestor, also link shared children leading to this course's branches.
    if (chain.length && !chain[chain.length - 1]!.course_id) {
      const sharedBranches = page.items.filter((node) => Boolean(node.parent_id) && !byId.has(node.parent_id!))
      for (const branch of sharedBranches) {
        if (branch.parent_id && !byId.has(branch.parent_id)) {
          await resolveSchoolAncestors(schoolId, branch.parent_id, byId, signal)
          if (signal.aborted || resourceDir.value !== dirId) return
        }
      }
      for (const node of page.items) {
        if (node.parent_id) recordSharedPathLinks(buildChainFor(node.id))
      }
      sharedPathHydrated.value = true
    }
    if (chain.length) {
      recordSharedPathLinks(chain)
      if (isCompleteTrail(chain)) {
        rememberTrail(dirId, chain)
      }
      resourceTrail.value = chain
    }
  } catch {
    // Keep the generic current-folder breadcrumb fallback if tree lookup is unavailable.
  }
}

async function createCoursePackage(request: { resource_ids: string[] }) {
  if (coursePacking.busy.value || coursePacking.uncertain.value) return
  const signal = coursePackageRequests.start()
  let caps = resourceCapabilitiesQuery.data.value
  if (!caps) {
    const result = await resourceCapabilitiesQuery.refetch()
    caps = result.data
  }
  if (signal.aborted || !caps) return
  await coursePacking.run(`course-package:${JSON.stringify(request)}`, request, async (body: { resource_ids: string[] }, key: string) => {
    const result = await resourcesApi.createPackage(body, key)
    if (!signal.aborted) coursePackage.value = { result, request: body }
    return result
  })
  if (signal.aborted) coursePacking.dismiss()
}

const uploadResourceLocation = computed(() => ({
  path: '/resources/new',
  query: {
    course_id: props.id,
    ...(resourceDir.value ? { directory_id: resourceDir.value } : {}),
  },
}))

watch(() => [tab.value, props.id, resourceDir.value, canReadResources.value, subject.value?.school_id] as const, ([activeTab, , dirId, enabled, subjectSchoolId]) => {
  const schoolId = subjectSchoolId || queryScope.value.schoolId || ''
  trailRequests.cancel()
  branchRequests.cancel()
  resourceTrail.value = readTrail(dirId)
  recordSharedPathLinks(resourceTrail.value)
  sharedBranchRoots.value = []
  sharedBranchError.value = ''
  if (!coursePacking.uncertain.value) {
    selectedResourceIds.value = []
    coursePackage.value = undefined
    coursePackageRequests.cancel()
  }
  if (props.kind === 'course' && activeTab === 'resources' && enabled) {
    if (dirId && schoolId) {
      void hydrateResourceTrail(dirId, schoolId)
    } else if (!dirId && schoolId) {
      void loadSharedBranchRoots(schoolId)
    }
  }
}, { immediate: true })

// Jump from Teacher Comparison matrix straight into that teacher's filtered reviews tab.
function filterReviewsByTeacher(teacherId: string) {
  const query: Record<string, string | null | (string | null)[]> = { ...route.query, teacher: teacherId }
  delete query.tab
  void router.replace({ path: route.path, query })
}

// The review launcher opens a course with `write=1` and, for an own course, its term and teachers.
const launchTerm = ref<string>()
const launchTeachers = ref<string[]>()
watch(composing, (open) => { if (!open) { launchTerm.value = undefined; launchTeachers.value = undefined } })
watch(() => [props.kind, props.id, route.query.write] as const, ([kind, , write]) => {
  if (kind !== 'course' || write !== '1') return
  if (canWriteReviews.value) {
    launchTerm.value = typeof route.query.term === 'string' ? route.query.term : undefined
    launchTeachers.value = typeof route.query.teachers === 'string' && route.query.teachers ? route.query.teachers.split(',') : undefined
    composing.value = true
  }
  const rest = { ...route.query }
  delete rest.write
  delete rest.term
  delete rest.teachers
  void router.replace({ query: rest, hash: route.hash })
}, { immediate: true })

// A review link lands with `review=<root id>` (and `reply=<id>` for a reply in its discussion).
const pinnedReview = computed(() => (typeof route.query.review === 'string' ? route.query.review : undefined))
const focusReply = computed(() => (typeof route.query.reply === 'string' ? route.query.reply : undefined))

watch(() => [props.kind, props.id], () => {
  if (route.query.write !== '1') composing.value = false
  published.value = ''
  summaryBatchGeneration++
  relatedSummaries.value = {}
  relatedSummariesError.value = ''
  resourceTrail.value = []
  sharedBranchRoots.value = []
  sharedBranchError.value = ''
  sharedPathChildren.value = new Map()
  sharedPathHydrated.value = false
  selectedResourceIds.value = []
  coursePackage.value = undefined
  coursePackageRequests.cancel()
  coursePacking.dismiss()
  void related.reload()
}, { immediate: true })

watch(() => [queryScope.value.principalId, queryScope.value.schoolId] as const, () => {
  selectedResourceIds.value = []
  coursePackage.value = undefined
  coursePackageRequests.cancel()
  coursePacking.dismiss()
})

watch(subject, (value) => {
  if (value) rememberPage({ path: subjectPath(props.kind, value), title: value.name, kind: props.kind, id: value.id })
})

function submitted(result: Result) {
  composing.value = false
  published.value = t(result.state === 'pending' ? 'academic.editor.pending' : 'academic.editor.published')
  statistics.value?.refresh()
  courseFeed.value?.refresh()
  mentorFeed.value?.refresh()
}
</script>

<template>
  <SubjectNotFound
    v-if="entryStatus === 'error' && entryError === 'not_found'"
    :kind="kind"
  />
  <AsyncState
    v-else
    skeleton="detail"
    :status="entryStatus"
    :error="entryError"
    @retry="entryQuery.reload()"
  >
    <div
      v-if="entryData && subject"
      class="stack-lg appear"
    >
      <PageHeader
        class="subject-head"
        :back="kind === 'course' ? '/courses' : '/teachers'"
        :back-label="t(kind === 'course' ? 'nav.courses' : 'nav.teachers')"
        :title="subject.name"
      >
        <p
          v-if="subject.course_type === 'sports_project'"
          class="muted"
        >
          <span class="tag">{{ t('academic.subject.sportsProject') }}</span>
        </p>
        <p
          v-if="entryData.department"
          class="muted"
        >
          {{ entryData.department.name }}
        </p>
        <p
          v-if="subject.inactive"
          class="notice notice-warning small"
        >
          {{ t('academic.subject.inactiveNotice') }}
        </p>
        <template #actions>
          <FavoriteButton
            v-if="capabilities.has(feature.favorites)"
            :id="id"
            :kind="kind"
            text
          />
          <CompareButton
            v-if="canReadReviews"
            :id="id"
            :kind="kind"
          />
          <RouterLink
            v-if="kind === 'course' && canReadResources"
            class="btn"
            :to="withFilters('/resources', { course: subject.id })"
          >
            {{ t('academic.subject.resources') }}
          </RouterLink>
          <button
            v-if="canWriteReviews && !composing && !subject.inactive"
            class="btn btn-primary write"
            type="button"
            @click="composing = true"
          >
            <PenLine aria-hidden="true" />{{ t(kind === 'course' ? 'academic.subject.writeCourse' : 'academic.subject.writeMentor') }}
          </button>
        </template>
      </PageHeader>

      <p
        v-if="published"
        class="notice notice-success"
        role="status"
      >
        {{ published }}
      </p>

      <div class="subject-layout">
        <div class="stack-lg">
          <TeacherNotesPanel
            v-if="kind === 'course' && canReadReviews"
            :key="`note:${id}`"
            :course-id="id"
            :visible="!writingReview"
          />
          <ReviewEditor
            v-if="writingReview"
            :key="`review:${id}`"
            :kind="kind === 'course' ? 'course' : 'mentor'"
            :target-id="id"
            :school-id="subject.school_id"
            :initial-term-id="launchTerm"
            :initial-teacher-ids="launchTeachers"
            @submitted="submitted"
            @cancel="composing = false"
          />
          <template v-else>
            <StatisticsPanel
              v-if="canReadReviews"
              ref="statistics"
              :kind="kind"
              :target-id="id"
              :school-id="subject.school_id"
            />
            <TeacherHomepagePanel
              v-if="kind === 'teacher'"
              :teacher-id="id"
            />

            <section class="section">
              <TabBar
                v-model="tab"
                :tabs="tabs"
                :label="t('academic.subject.sections')"
                id-prefix="subject"
              >
                <TabsContent
                  v-if="kind === 'course' && canReadReviews"
                  value="reviews"
                  class="tab-panel"
                >
                  <ReviewFeed
                    v-if="tab === 'reviews'"
                    ref="courseFeed"
                    kind="course"
                    sync-url
                    :pinned-id="pinnedReview"
                    :focus-reply="focusReply"
                    :target-id="id"
                    :school-id="subject.school_id"
                    filterable
                  />
                </TabsContent>
                <TabsContent
                  v-if="kind === 'teacher' && canReadReviews"
                  value="teaching"
                  class="tab-panel"
                >
                  <ReviewFeed
                    v-if="tab === 'teaching'"
                    ref="courseFeed"
                    kind="course"
                    sync-url
                    :focus-reply="focusReply"
                    :teacher-id="id"
                    :school-id="subject.school_id"
                    filterable
                  />
                </TabsContent>
                <TabsContent
                  v-if="kind === 'teacher' && canReadReviews"
                  value="mentor"
                  class="tab-panel"
                >
                  <ReviewFeed
                    v-if="tab === 'mentor'"
                    ref="mentorFeed"
                    kind="mentor"
                    :pinned-id="route.query.tab === 'mentor' ? pinnedReview : undefined"
                    :focus-reply="focusReply"
                    :target-id="id"
                    :school-id="subject.school_id"
                  />
                </TabsContent>
                <TabsContent
                  v-if="kind === 'course' && canReadResources"
                  value="resources"
                  class="tab-panel stack"
                >
                  <div class="row course-resources-bar">
                    <RouterLink
                      class="btn btn-sm"
                      :to="sharedBranchError && !resourceDir ? '/resources' : withFilters('/resources', { course: subject.id, dir: resourceDir || undefined })"
                    >
                      <FolderOpen aria-hidden="true" />{{ t('academic.subject.browseAllResources') }}
                    </RouterLink>
                    <RouterLink
                      v-if="canWriteResources"
                      class="btn btn-sm btn-primary"
                      :to="uploadResourceLocation"
                    >
                      <Upload aria-hidden="true" />{{ t('resources.upload') }}
                    </RouterLink>
                    <button
                      v-if="selectedResourceIds.length"
                      class="btn btn-sm"
                      type="button"
                      :disabled="coursePacking.busy.value || coursePacking.uncertain.value"
                      @click="createCoursePackage({ resource_ids: selectedResourceIds })"
                    >
                      <PackageIcon aria-hidden="true" />{{ `${t('resources.browse.downloadSelected')} (${format.number(selectedResourceIds.length)})` }}
                    </button>
                  </div>
                  <nav
                    v-if="resourceDir || resourceTrail.length"
                    class="row small muted"
                    :aria-label="t('resources.browse.folderPath')"
                  >
                    <button
                      class="btn btn-sm btn-quiet"
                      type="button"
                      :disabled="coursePacking.busy.value || coursePacking.uncertain.value"
                      @click="leaveResourceDir(0)"
                    >
                      {{ t('resources.browse.root') }}
                    </button>
                    <template
                      v-for="(crumb, idx) in resourceTrail"
                      :key="crumb.id"
                    >
                      <span aria-hidden="true">/</span>
                      <button
                        class="btn btn-sm btn-quiet"
                        type="button"
                        :disabled="coursePacking.busy.value || coursePacking.uncertain.value"
                        @click="leaveResourceDir(idx + 1)"
                      >
                        {{ localName(crumb.names, locale) || t('resources.browse.currentFolder') }}
                      </button>
                    </template>
                  </nav>
                  <ErrorNotice
                    v-if="resourceCapabilitiesQuery.isError.value"
                    :code="resourceCapabilitiesError"
                    @retry="() => resourceCapabilitiesQuery.refetch()"
                  />
                  <MutationNotice
                    :busy="coursePacking.busy.value"
                    :error="coursePacking.error.value"
                    :uncertain="coursePacking.uncertain.value"
                    @retry="coursePacking.retry()"
                  />
                  <PackagePanel
                    v-if="coursePackage && resourceCapabilitiesQuery.data.value"
                    :pack="coursePackage.result"
                    :limit="resourceCapabilitiesQuery.data.value.max_package_bytes"
                    :busy="coursePacking.busy.value || coursePacking.uncertain.value"
                    @recreate="createCoursePackage(coursePackage.request)"
                  />
                  <ErrorNotice
                    v-if="courseDirectoriesQuery.isError.value"
                    :code="courseDirectoriesError"
                    @retry="() => courseDirectoriesQuery.refetch()"
                  />
                  <ErrorNotice
                    v-else-if="sharedBranchError && !resourceDir"
                    :code="sharedBranchError"
                    @retry="loadSharedBranchRoots(subject.school_id || queryScope.schoolId || '')"
                  />
                  <div
                    v-if="visibleCourseDirectories.length"
                    class="stack-sm"
                  >
                    <ul class="grid related">
                      <li
                        v-for="dir in visibleCourseDirectories"
                        :key="dir.id"
                      >
                        <button
                          class="card card-link row"
                          type="button"
                          :disabled="coursePacking.busy.value || coursePacking.uncertain.value"
                          @click="enterResourceDir(dir)"
                        >
                          <Folder aria-hidden="true" />
                          <span class="truncate">{{ localName(dir.names, locale) }}</span>
                        </button>
                      </li>
                    </ul>
                    <button
                      v-if="courseDirectoriesQuery.hasNextPage.value"
                      class="btn btn-sm"
                      type="button"
                      :disabled="courseDirectoriesQuery.isFetchingNextPage.value"
                      @click="() => courseDirectoriesQuery.fetchNextPage()"
                    >
                      {{ t('common.loadMore') }}
                    </button>
                  </div>
                  <PagedState
                    :status="courseResourcesStatus"
                    :error="courseResourcesError"
                    :count="courseResourceItems.length + visibleCourseDirectories.length"
                    :next="courseResourcesQuery.hasNextPage.value ? 'next' : ''"
                    :appending="courseResourcesQuery.isFetchingNextPage.value"
                    :empty-text="t('academic.subject.noResources')"
                    @retry="() => courseResourcesQuery.refetch()"
                    @more="() => courseResourcesQuery.fetchNextPage()"
                  >
                    <ul class="list">
                      <li
                        v-for="item in courseResourceItems"
                        :key="item.id"
                        class="card row course-resource-row"
                      >
                        <input
                          type="checkbox"
                          :checked="selectedResourceIds.includes(item.id)"
                          :disabled="coursePacking.busy.value || coursePacking.uncertain.value"
                          :aria-label="item.current?.metadata.title || item.id"
                          @change="toggleResourceSelection(item.id)"
                        >
                        <RouterLink
                          class="course-resource-link stack-sm"
                          :to="`/resources/items/${encodeURIComponent(item.id)}`"
                        >
                          <span class="card-title">{{ item.current?.metadata.title || item.id }}</span>
                          <span
                            v-if="item.current?.metadata.description"
                            class="small muted truncate"
                          >{{ item.current.metadata.description }}</span>
                        </RouterLink>
                      </li>
                    </ul>
                  </PagedState>
                </TabsContent>
                <TabsContent
                  :value="kind === 'course' ? 'teachers' : 'courses'"
                  class="tab-panel stack"
                >
                  <p
                    v-if="kind === 'course' && canReadReviews && related.items.value.length"
                    class="small muted"
                  >
                    {{ t('academic.subject.teacherCompareScope') }}
                  </p>
                  <ErrorNotice
                    v-if="relatedSummariesError"
                    :code="relatedSummariesError"
                    @retry="loadRelatedSummaries(true)"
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
                    <!-- Course page: Teacher Comparison Matrix (教师对比) -->
                    <ul
                      v-if="kind === 'course'"
                      class="grid related teacher-compare-grid"
                    >
                      <li
                        v-for="item in related.items.value"
                        :key="item.id"
                        class="card stack-sm teacher-compare-card"
                      >
                        <div class="row teacher-compare-head">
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
                        <div class="row teacher-compare-actions">
                          <button
                            v-if="canReadReviews"
                            class="btn btn-sm"
                            type="button"
                            @click="filterReviewsByTeacher(item.id)"
                          >
                            {{ t('academic.subject.filterByTeacher') }}
                          </button>
                        </div>
                      </li>
                    </ul>
                    <!-- Teacher page: Courses Taught (主讲课程) -->
                    <ul
                      v-else
                      class="grid related teacher-compare-grid"
                    >
                      <li
                        v-for="item in related.items.value"
                        :key="item.id"
                        class="card stack-sm teacher-compare-card"
                      >
                        <RouterLink
                          class="card-title"
                          :to="subjectPath('course', item)"
                        >
                          {{ item.name }}
                        </RouterLink>
                        <span class="small muted">{{ knownCredits(item) === undefined ? t('academic.subject.creditsUnknown') : t('academic.subject.credits', { credits: format.number(knownCredits(item) ?? 0) }) }}</span>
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
                      </li>
                    </ul>
                  </PagedState>
                </TabsContent>
              </TabBar>
            </section>
          </template>
        </div>

        <aside
          class="card stack facts-card"
          :class="{ folded }"
        >
          <div class="facts-head">
            <h2 class="facts-title">
              {{ t('academic.subject.facts') }}
            </h2>
            <button
              v-if="foldable"
              class="facts-toggle"
              type="button"
              :aria-expanded="factsOpen"
              :aria-label="t('academic.subject.facts')"
              @click="factsOpen = !factsOpen"
            >
              <span
                v-if="folded"
                class="facts-summary subtle"
              ><span
                v-for="piece in factsSummary"
                :key="piece"
                class="truncate"
              >{{ piece }}</span></span>
              <ChevronDown
                class="facts-chevron"
                aria-hidden="true"
              />
            </button>
          </div>
          <dl
            v-if="!folded"
            id="subject-facts"
            class="facts"
          >
            <div>
              <dt>{{ t(kind === 'course' ? 'academic.directory.college' : 'academic.directory.department') }}</dt>
              <dd>{{ entryData.department?.name || t('common.notProvided') }}</dd>
            </div>
            <template v-if="kind === 'course'">
              <div>
                <dt>{{ t('academic.subject.code') }}</dt>
                <dd class="mono">
                  {{ subject.code || t('common.notProvided') }}
                </dd>
              </div>
              <div>
                <dt>{{ t('academic.subject.creditsLabel') }}</dt>
                <dd>{{ credits === undefined ? t('academic.subject.creditsUnknown') : format.number(credits) }}</dd>
              </div>
              <div>
                <dt>{{ t('academic.directory.category') }}</dt>
                <dd class="row">
                  <RouterLink
                    v-for="category in entryData.categories"
                    :key="category.id"
                    class="tag tag-hue"
                    :style="{ '--hue': hue(category.id) }"
                    :to="withFilters('/courses', { category: category.id })"
                  >
                    {{ category.name }}
                  </RouterLink>
                  <span v-if="!entryData.categories.length">{{ t('common.notProvided') }}</span>
                </dd>
              </div>
              <div>
                <dt>{{ t('academic.directory.nature') }}</dt>
                <dd class="row">
                  <RouterLink
                    v-for="nature in entryData.natures"
                    :key="nature.id"
                    class="tag tag-info"
                    :to="withFilters('/courses', { nature: nature.id })"
                  >
                    {{ nature.name }}
                  </RouterLink>
                  <span v-if="!entryData.natures.length">{{ t('common.notProvided') }}</span>
                </dd>
              </div>
            </template>
            <template v-if="kind === 'course'">
              <div v-if="subject.english_name">
                <dt>{{ t('academic.subject.englishName') }}</dt>
                <dd>{{ subject.english_name }}</dd>
              </div>
              <div v-if="subject.former_codes?.length">
                <dt>{{ t('academic.subject.formerCodes') }}</dt>
                <dd class="mono">
                  {{ format.list(subject.former_codes) }}
                </dd>
              </div>
              <div v-if="subject.former_names?.length">
                <dt>{{ t('academic.subject.formerNames') }}</dt>
                <dd>{{ format.list(subject.former_names) }}</dd>
              </div>
              <div v-if="typeof subject.hours === 'number'">
                <dt>{{ t('academic.subject.hours') }}</dt>
                <dd>{{ format.number(subject.hours) }}</dd>
              </div>
            </template>
            <div v-else-if="subject.aliases.length">
              <dt>{{ t('academic.subject.aliases') }}</dt>
              <dd>{{ format.list(subject.aliases) }}</dd>
            </div>
          </dl>
          <div
            v-if="!composing && (kind === 'teacher' || subject.biography)"
            class="stack-sm"
          >
            <h3>{{ t('academic.subject.biography') }}</h3>
            <p class="prewrap small">
              {{ subject.biography || t('common.notProvided') }}
            </p>
          </div>
          <RouterLink
            v-if="kind === 'teacher'"
            class="btn btn-sm find-courses"
            :to="withFilters('/courses', { teacher: subject.id })"
          >
            {{ t('academic.subject.findCourses') }}
          </RouterLink>
        </aside>
      </div>
    </div>
  </AsyncState>
</template>

<style scoped>
@media (max-width: 760px) {
  .subject-head, .subject-head :deep(.page-header-main) { min-width: 0; max-width: 100%; }
  .subject-head :deep(.page-actions) { flex-wrap: wrap; width: 100%; min-width: 0; gap: .5rem; }
  .subject-head :deep(.page-actions .btn) { flex: 1 1 auto; min-height: 40px; padding-block: .25rem; padding-inline: .875rem; font-size: .875rem; }
  .subject-head :deep(.page-actions .write) { order: -1; flex-basis: 100%; min-height: 44px; font-size: .9375rem; }
}
.related { list-style: none; }
.subject-layout { display: grid; gap: 1rem; }
.facts-card { order: -1; padding-block: 1rem; }
.facts-card h2 { font-size: .9375rem; color: var(--label-2); }
.facts-card .facts { display: flex; flex-wrap: wrap; gap: .75rem 2.5rem; }
.facts-card .facts > div { flex: 0 1 auto; min-width: 0; }
@media (max-width: 600px) {
  .facts-card { padding-block: .875rem; }
  .facts-card .facts { gap: .5rem 1.5rem; }
}
.find-courses { justify-self: start; }
.facts-head { display: flex; align-items: center; gap: .75rem; min-width: 0; }
.facts-toggle { display: flex; flex: 1; align-items: center; justify-content: flex-end; gap: .5rem; min-width: 0; min-block-size: 44px; padding: 0; border: 0; background: none; color: var(--label); font: inherit; text-align: start; cursor: pointer; }
.facts-summary { display: flex; flex: 1; gap: .375rem; min-width: 0; }
.facts-summary > :not(:last-child)::after { content: " ·"; }
.facts-chevron { flex: none; width: 1.125rem; height: 1.125rem; color: var(--label-3); transition: transform .2s; }
.facts-toggle[aria-expanded="true"] .facts-chevron { transform: rotate(180deg); }
.teacher-compare-head { justify-content: space-between; align-items: center; gap: .5rem; }
.teacher-compare-meta { justify-content: space-between; align-items: center; }
.teacher-compare-dims { display: grid; gap: .375rem; margin: 0; }
.teacher-compare-dim { display: flex; justify-content: space-between; align-items: center; gap: .5rem; font-size: .875rem; }
.teacher-compare-dim dt, .teacher-compare-dim dd { margin: 0; }
.teacher-compare-actions { justify-content: flex-start; margin-top: .25rem; }
.course-resources-bar { justify-content: space-between; flex-wrap: wrap; gap: .5rem; }
.course-resource-row { align-items: center; gap: .75rem; }
.course-resource-link { flex: 1; min-width: 0; text-decoration: none; color: inherit; }
.tab-panel { min-width: 0; }
.tab-panel[hidden] { display: none; }
@media (max-width: 760px) {
  .subject-layout { gap: .75rem; }
  .facts-card.folded { padding-block: .25rem; }
}
</style>
