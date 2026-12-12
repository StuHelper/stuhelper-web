import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ApiError } from '../../shared/api/errors'
import { snapshot } from '../../shared/api/mutation'
import { useMutation, useScopedQuery } from '../../shared/composables/async'
import { queryKeys, staleTimes } from '../../shared/query'
import { useCampusId } from '../account/access'
import type { OwnCourse } from '../academic/ownCourses'
import type { Metadata, Resource, ResourcesApi } from './api'

export function draftPayload(metadata: Metadata, tags: string[], consent: boolean,
  terms: { version: string; digest: string }, categoryRevision: number, revision: number) {
  const body = snapshot(metadata)
  body.category_revision = categoryRevision
  body.tags = [...tags]
  if (body.origin.kind === 'original') {
    body.origin = { kind: 'original', consent: { accepted: consent, version: terms.version, digest: terms.digest } }
  } else {
    delete body.origin.consent
    if (body.origin.kind === 'unknown') delete body.origin.source
  }
  return { revision, metadata: body }
}

export function useResourceDraft(props: { id?: string }, api: ResourcesApi) {
  const route = useRoute()
  const campus = useCampusId()
  const router = useRouter()
  const saving = useMutation()
  const entry = shallowRef<Resource>()
  const tags = ref<string[]>([])
  const tagsInvalid = computed(() => tags.value.length > 20 || tags.value.some(tag => [...tag].length > 64))
  const consent = ref(false)
  function queryId(...names: string[]) {
    for (const name of names) {
      const raw = route.query[name]
      if (typeof raw === 'string' && raw.length > 0 && raw.length <= 128) return raw
    }
    return ''
  }

  function initialDirectory() {
    if (props.id) return undefined
    const raw = queryId('dir', 'directory_id')
    return raw && raw.length <= 128 ? raw : undefined
  }

  const metadata = ref<Metadata>({
    title: '',
    description: '',
    tags: [],
    category_id: '',
    category_revision: 1,
    attributes: {},
    associations: { school_id: campus.value, course_id: queryId('course_id', 'course'), term_id: queryId('term_id', 'term'), teacher_id: queryId('teacher_id', 'teacher') },
    directory_id: initialDirectory(),
    access: 'public',
    origin: { kind: 'unknown' },
  })

  const initialSetupId = props.id ?? 'new'
  const setup = useScopedQuery(
    (scope) => [...queryKeys.scopePrefix(scope), 'resources', 'editor-setup', initialSetupId],
    async (signal) => {
      const [capabilities, listed, item] = await Promise.all([
        api.capabilities(signal),
        api.categories(signal).catch(failure => {
          if (props.id && failure instanceof ApiError && failure.status === 403) return undefined
          throw failure
        }),
        props.id ? api.item(props.id, signal) : undefined,
      ])
      const version = item?.proposal ?? item?.current
      // An owner may read the category stored with their version after directory access expires.
      const categories = listed ?? (item?.owned && version ? [version.category] : undefined)
      if (!categories) throw new ApiError('forbidden', false, 403)
      entry.value = item
      if (version) {
        metadata.value = snapshot(version.metadata)
        tags.value = [...version.metadata.tags]
        // A consent given to an older version of the terms does not carry over: the author
        // has to read and accept the current terms again before this version is submitted.
        const given = version.metadata.origin.consent
        consent.value = !!given?.accepted && given.version === capabilities.terms.version && given.digest === capabilities.terms.digest
      }
      if (!metadata.value.category_id) metadata.value.category_id = categories[0]?.id ?? ''
      await nextTick()
      baseline.value = snapshot(draft())
      return { capabilities, categories, canBrowse: listed !== undefined }
    },
    { immediate: false, staleTime: staleTimes.sensitive },
  )

  const capabilities = computed(() => setup.data.value?.capabilities)
  const category = computed(() => setup.data.value?.categories.find((item) => item.id === metadata.value.category_id))
  const draft = () => ({ metadata: metadata.value, tags: tags.value, consent: consent.value })
  const baseline = ref<ReturnType<typeof draft>>()
  const dirty = computed(() => !!baseline.value && JSON.stringify(draft()) !== JSON.stringify(baseline.value))
  function applyEnrollment(row: OwnCourse) {
    const initial = baseline.value?.metadata.associations
    const current = metadata.value.associations
    if (!initial || entry.value || props.id || initial.course_id !== row.courseId ||
      current.course_id !== row.courseId || current.term_id !== initial.term_id || current.teacher_id !== initial.teacher_id) return
    if (!current.term_id) initial.term_id = current.term_id = row.termId
    if (!current.teacher_id && current.term_id === row.termId && row.teacherIds.length === 1) {
      initial.teacher_id = current.teacher_id = row.teacherIds[0]
    }
  }
  watch(() => metadata.value.associations.course_id, (next, previous) => {
    if (baseline.value && next !== previous) metadata.value.directory_id = undefined
  })
  const courseMissing = computed(() => !!setup.data.value?.canBrowse && !metadata.value.associations.course_id)
  function changeCategory() {
    metadata.value.attributes = {}
    metadata.value.category_revision = category.value?.revision ?? 1
  }

  async function save() {
    const current = category.value
    const terms = capabilities.value?.terms
    if (!current || !terms || tagsInvalid.value || courseMissing.value) return
    const id = entry.value?.id
    const write = draftPayload(metadata.value, tags.value, consent.value, terms, current.revision, entry.value?.revision ?? 0)
    const result = await saving.run(id ? `update:${id}` : 'create', write, (value, key) => (id ? api.updateDraft(id, value, key) : api.createDraft(value, key)))
    if (result) saved(result)
  }
  async function retrySave() {
    const result = await saving.retry()
    // The retried write is the original create or update of this resource.
    if (result) saved(result as Resource)
  }
  function saved(result: Resource) {
    entry.value = result
    baseline.value = snapshot(draft())
    if (!props.id) void router.replace(`/resources/items/${encodeURIComponent(result.id)}/edit`)
  }

  return {
    entry, metadata, tags, tagsInvalid, consent, dirty, saving, setup, capabilities,
    category, courseMissing, changeCategory, applyEnrollment, save, retrySave,
  }
}
