import { scopedKey } from '@stuhelper/sdk/query-keys'
import { computed, ref, shallowRef, watch, type Ref } from 'vue'
import { useUrlParam } from '../../shared/pageFilters'
import { errorCode } from '../../shared/api/errors'
import { useMutation, useRequestScope, useScopedInfiniteQuery, useScopedQuery } from '../../shared/composables/async'
import { queryKeys, staleTimes, useQueryScope } from '../../shared/query'
import { readTrail, rememberTrail } from '../resources/browseState'
import { useResourcesApi, type Directory, type Package, type Resource } from '../resources/api'

export function useCourseResources(
  props: { kind: 'course' | 'teacher'; id: string },
  tab: Readonly<Ref<string>>,
  subject: Readonly<Ref<{ school_id?: string } | undefined>>,
  canReadResources: Readonly<Ref<boolean>>,
) {
  const resourcesApi = useResourcesApi()
  const queryScope = useQueryScope()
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

  const resourceCapabilitiesQuery = useScopedQuery(
    () => scopedKey(effectiveResourceScope.value, 'resources', 'capabilities'),
    (signal) => resourcesApi.capabilities(signal),
    {
      enabled: resourcesTabActive,
      staleTime: staleTimes.dictionaries,
      keepData: true,
    },
  )

  const courseDirectoriesQuery = useScopedInfiniteQuery<Directory>(
    () =>
      queryKeys.resources.directories(effectiveResourceScope.value, {
        schoolId: courseResourceSchoolId.value,
        courseId: props.id,
        parentId: resourceDir.value || undefined,
      }),
    async (after, signal) => {
      const page = await resourcesApi.directories({
        school_id: courseResourceSchoolId.value,
        course_id: props.id,
        parent_id: resourceDir.value || undefined,
        after: after || undefined,
      }, signal)
      return { items: page.items, next: page.next_cursor ?? '' }
    },
    {
      enabled: computed(() => resourcesTabActive.value && Boolean(courseResourceSchoolId.value)),
      staleTime: staleTimes.directory,
      keepRows: true,
    },
  )

  const courseResourcesQuery = useScopedInfiniteQuery<Resource>(
    () =>
      queryKeys.resources.list(effectiveResourceScope.value, {
        courseId: props.id,
        directoryId: resourceDir.value || undefined,
      }),
    async (after, signal) => {
      const page = await resourcesApi.list({
        course_id: props.id,
        directory_id: resourceDir.value || undefined,
        after: after || undefined,
      }, signal)
      return { items: page.items, next: page.next_cursor ?? '' }
    },
    {
      enabled: resourcesTabActive,
      staleTime: staleTimes.directory,
      keepRows: true,
    },
  )

  const courseDirectoryItems = computed<Directory[]>(() => courseDirectoriesQuery.items.value)
  const courseResourceItems = computed<Resource[]>(() => courseResourcesQuery.items.value)
  const courseResourcesStatus = computed<'idle' | 'loading' | 'ready' | 'error'>(() => {
    if (!resourcesTabActive.value) return 'idle'
    if (courseResourcesQuery.status.value === 'error' && !courseResourceItems.value.length) return 'error'
    if (courseResourcesQuery.status.value === 'loading' && !courseResourceItems.value.length) return 'loading'
    if (courseResourcesQuery.status.value === 'idle') return 'loading'
    return 'ready'
  })
  const courseResourcesError = computed(() => courseResourcesQuery.error.value)
  const courseDirectoriesError = computed(() => courseDirectoriesQuery.error.value)
  const resourceCapabilitiesError = computed(() => resourceCapabilitiesQuery.error.value)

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
      await resourceCapabilitiesQuery.reload()
      caps = resourceCapabilitiesQuery.data.value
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

  watch(() => [props.kind, props.id], () => {
    resourceTrail.value = []
    sharedBranchRoots.value = []
    sharedBranchError.value = ''
    sharedPathChildren.value = new Map()
    sharedPathHydrated.value = false
    selectedResourceIds.value = []
    coursePackage.value = undefined
    coursePackageRequests.cancel()
    coursePacking.dismiss()
  })

  watch(() => [queryScope.value.principalId, queryScope.value.schoolId] as const, () => {
    selectedResourceIds.value = []
    coursePackage.value = undefined
    coursePackageRequests.cancel()
    coursePacking.dismiss()
  })

  return {
    resourceDir, resourceTrail, sharedBranchError, selectedResourceIds,
    coursePackage, coursePacking, resourceCapabilitiesQuery, courseDirectoriesQuery,
    courseResourcesQuery, courseResourceItems, courseResourcesStatus, courseResourcesError,
    courseDirectoriesError, resourceCapabilitiesError, visibleCourseDirectories, enterResourceDir,
    leaveResourceDir, toggleResourceSelection, loadSharedBranchRoots, createCoursePackage,
    uploadResourceLocation,
  }
}
