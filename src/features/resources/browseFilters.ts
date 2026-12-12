import { computed, onActivated, onBeforeUnmount, onDeactivated, reactive, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFormat } from '../../app/i18n'
import type { usePageFilters } from '../../shared/pageFilters'
import { useScopedQuery } from '../../shared/composables/async'
import { queryKeys, staleTimes, useBatchers } from '../../shared/query'
import { useAcademic } from '../academic/api'
import { useCampusId } from '../account/access'
import { localName, typeExtension, type Directory, type Value, type ResourcesApi } from './api'
import { parseAttributes, readTrail, rememberTrail } from './browseState'

export const browseFilterKeys = ['q', 'category', 'course_id', 'dir', 'attrs', 'file_type', 'sort'] as const
type BrowsePage = ReturnType<typeof usePageFilters<typeof browseFilterKeys[number]>>

export function useBrowseFilters(api: ResourcesApi, page: BrowsePage) {
  const { t, locale } = useI18n()
  const format = useFormat()
  const catalog = useAcademic()
  const batchers = useBatchers()
  const campus = useCampusId()
  const applied = computed(() => {
    const f = page.values.value
    return {
      q: f.q,
      category: f.category,
      course: f.course_id,
      dir: f.dir,
      fileType: /^[a-z0-9]{1,12}$/.test(f.file_type) ? f.file_type : '',
      sort: (f.sort === 'id' ? 'id' : 'newest') as 'newest' | 'id',
      fields: parseAttributes(f.attrs),
    }
  })
  const text = ref(applied.value.q)
  const filtering = ref(false)
  const draft = reactive({ category: '', course: '', fileType: '' })
  const draftFields = ref<Record<string, Value | undefined>>({})
  const trail = shallowRef<Directory[]>([])

  const setup = useScopedQuery(
    (scope) => [...queryKeys.resources.categories(scope), 'setup'],
    async (signal) => {
      const [capabilities, categories] = await Promise.all([api.capabilities(signal), api.categories(signal)])
      return { capabilities, categories }
    },
    { staleTime: staleTimes.dictionaries },
  )
  // Category colours follow the current category list (see categoryTone).
  const categoryOrder = computed(() => setup.data.value?.categories.map((item) => item.id) ?? [])
  const defaultTypes = ['pdf', 'zip', 'docx', 'pptx', 'txt', 'png', 'jpg']
  const fileTypes = computed(() => {
    const configured = (setup.data.value?.capabilities.allowed_types ?? []).map(typeExtension).filter((ext): ext is string => !!ext)
    return [...new Set(configured.length ? configured : defaultTypes)]
  })
  const courseName = useScopedQuery(
    (scope) => [...queryKeys.scopePrefix(scope), 'resources', 'course-name', applied.value.course],
    async () => (applied.value.course ? (await batchers.catalogObject(applied.value.course))?.name ?? '' : ''),
    { enabled: computed(() => Boolean(applied.value.course)), staleTime: staleTimes.dictionaries },
  )
  const appliedCategory = computed(() => setup.data.value?.categories.find((item) => item.id === applied.value.category))
  const draftCategory = computed(() => setup.data.value?.categories.find((item) => item.id === draft.category))
  const directory = computed(() => trail.value.at(-1))

  const chips = computed(() => {
    const list: { key: string; label: string; clear: Record<string, undefined> }[] = []
    if (applied.value.category) list.push({ key: 'category', label: appliedCategory.value ? localName(appliedCategory.value.names, locale.value) : t('resources.category'), clear: { category: undefined, attrs: undefined } })
    if (applied.value.course) list.push({ key: 'course', label: courseName.data.value || t('academic.course'), clear: { course_id: undefined, dir: undefined } })
    if (applied.value.fileType) list.push({ key: 'file_type', label: applied.value.fileType.toUpperCase(), clear: { file_type: undefined } })
    const count = Object.keys(applied.value.fields).length
    if (count) list.push({ key: 'fields', label: t('resources.browse.fieldCount', { count: format.value.number(count) }, count), clear: { attrs: undefined } })
    return list
  })

  // The page stays alive behind other pages (App.vue). While it is hidden it must not navigate,
  // so late results from work started here are kept but never move the reader.
  const active = ref(true)
  onActivated(() => { active.value = true })
  // Same-level search/filter updates use `replace` so typing/filtering does not pollute history;
  // directory drilldown uses `push` so Back steps out of folders cleanly.
  function navigate(changes: Record<string, string | undefined>) {
    if (active.value) page.replace(changes)
  }
  function pushNavigation(changes: Record<string, string | undefined>) {
    if (active.value) page.push(changes)
  }
  function search() {
    navigate({ q: text.value.trim() || undefined })
  }
  function openFilters() {
    draft.category = applied.value.category
    draft.course = applied.value.course
    draft.fileType = applied.value.fileType
    draftFields.value = { ...applied.value.fields }
    filtering.value = true
  }
  function applyFilters() {
    const fields = Object.fromEntries(Object.entries(draftFields.value).filter(([, value]) => value !== undefined))
    const courseChanged = draft.course !== applied.value.course
    filtering.value = false
    navigate({ q: text.value.trim() || undefined, category: draft.category || undefined, course_id: draft.course || undefined, file_type: draft.fileType || undefined, attrs: Object.keys(fields).length ? JSON.stringify(fields) : undefined, ...(courseChanged ? { dir: undefined } : {}) })
  }
  function enter(next: Directory) {
    rememberTrail(next.id, [...trail.value, next])
    pushNavigation({ dir: next.id })
  }
  function leaveTo(depth: number) {
    pushNavigation({ dir: trail.value[depth - 1]?.id })
  }

  // Opening the sheet restores URL fields. Only a change made while it is open resets them.
  watch(() => draft.category, () => {
    if (filtering.value) draftFields.value = {}
  }, { flush: 'sync' })
  watch([page.signature, campus], () => {
    text.value = applied.value.q
    trail.value = readTrail(applied.value.dir)
  }, { immediate: true })

  // Recently visited courses (only the viewer's own; at most 20, kept 90 days). The server
  // records a visit when a course page is read.
  const recent = useScopedQuery(
    (scope) => [...queryKeys.scopePrefix(scope), 'catalog', 'recent-courses'],
    (signal) => catalog.recentCourses(signal),
    { staleTime: staleTimes.feed },
  )
  const clearingRecent = ref(false)
  async function clearRecent() {
    clearingRecent.value = true
    try {
      await catalog.clearRecentCourses()
      if (applied.value.course && recent.data.value?.items.some((row) => row.course.id === applied.value.course)) navigate({ course_id: undefined, dir: undefined })
      if (active.value) await recent.reload()
    } catch {
      // The list stays as it was; a failed clear is shown by the unchanged list.
    } finally {
      clearingRecent.value = false
    }
  }
  const recentRows = computed(() => recent.data.value?.items ?? [])
  const courseLabel = computed(() => recentRows.value.find((row) => row.course.id === applied.value.course)?.course.name ?? courseName.data.value ?? '')

  // Typing waits for a pause and replaces the current entry, so back does not step
  // through every key press. Enter searches immediately.
  let typing: ReturnType<typeof setTimeout> | undefined
  // A pending search must not write into another page's state after this one is left.
  onBeforeUnmount(() => { active.value = false; clearTimeout(typing) })
  // Leaving drops what was only being prepared: an unsent search, the open filter sheet and its
  // draft. Applied filters, rows and the scroll position stay for the way back.
  onDeactivated(() => {
    active.value = false
    clearTimeout(typing)
    text.value = applied.value.q
    filtering.value = false
  })
  watch(text, (value) => {
    clearTimeout(typing)
    if (value.trim() === applied.value.q) return
    const expectedSignature = page.signature.value
    typing = setTimeout(() => {
      if (active.value && page.signature.value === expectedSignature) page.replace({ q: value.trim() || undefined })
    }, 300)
  })

  const activeFilters = computed(() => [
    ...chips.value.map((chip) => ({ key: chip.key, label: chip.label, clear: () => navigate(chip.clear) })),
    ...(applied.value.q ? [{ key: 'q', label: `“${applied.value.q}”`, clear: () => { text.value = ''; navigate({ q: undefined }) } }] : []),
  ])
  function clearAll() {
    text.value = ''
    navigate({ q: undefined, category: undefined, course_id: undefined, attrs: undefined, file_type: undefined, dir: undefined })
  }

  return {
    active, lookupCourse: batchers.catalogObject, applied, appliedCategory, categoryOrder, setup, campus,
    enter, leaveTo, directory, trail, navigate, recent, recentRows, clearingRecent, clearRecent,
    courseLabel, activeFilters, clearAll, text, search, openFilters, filtering, draft, draftFields,
    draftCategory, fileTypes, applyFilters,
  }
}
