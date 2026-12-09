import * as v from 'valibot'
import type { components as Catalog } from '@stuhelper/sdk/generated/catalog'
import type { components as Moderation } from '@stuhelper/sdk/generated/moderation'
import type { components as Reviews } from '@stuhelper/sdk/generated/reviews'
import { ApiError } from '../../shared/api/errors'
import { saveBlob, segment, type Http, type Query } from '../../shared/api/http'
import { arrayValidator, isPublicReviewId, objectValidator, publicReviewIdSchema, validatorOf } from '../../shared/api/schema'
import { decodeReviewResponse, textEncodingHeader, textEncodingVersion } from './text-encoding'
import { inject } from 'vue'
import { sessionKey, useHttp } from '../../shared/session'
import { subjectPath as catalogSubjectPath, type Addressable } from './paths'

export type CatalogObject = Catalog['schemas']['Object']
export type ObjectKind = CatalogObject['kind']
export type ObjectPage = Catalog['schemas']['Page']
export type ObjectSummary = Catalog['schemas']['PublicSummary']
export type Enrollment = Catalog['schemas']['Enrollment']
export type OwnSchedule = Catalog['schemas']['OwnSchedule']
export type ScheduleMeeting = Catalog['schemas']['ScheduleMeeting']
export type Timetable = Catalog['schemas']['Timetable']
export type DirectoryPage = Catalog['schemas']['DirectoryPage']
export type DirectoryItem = Catalog['schemas']['DirectoryItem']
export type DirectoryFacet = Catalog['schemas']['DirectoryFacet']
export type DirectorySort = 'hot' | 'recommend' | 'reviews' | 'name'
export type Recommendation = Catalog['schemas']['Recommendation']
export type RecentCourses = Catalog['schemas']['RecentCourses']
export type NextClassDay = Catalog['schemas']['NextClassDay']
export type Review = Reviews['schemas']['View']
export type OwnVote = Reviews['schemas']['OwnVote']
export type ReviewKind = ReviewInput['kind']
export type ReviewInput = Reviews['schemas']['Input']
export type Grade = Reviews['schemas']['Grade']
export type ReviewPage = Reviews['schemas']['Page']
export type Statistics = Reviews['schemas']['Statistics']
export type Band = Reviews['schemas']['Band']
export type Draft = Reviews['schemas']['DraftView']
export type DraftWrite = Reviews['schemas']['DraftWrite']
export type ReviewAction = Reviews['schemas']['Action']
export type ReviewActionResult = Reviews['schemas']['ReviewActionResult']
export type AssessmentMethod = Reviews['schemas']['AssessmentMethod']
export type TeacherNote = Reviews['schemas']['TeacherNote']
export type TeacherNotes = Reviews['schemas']['TeacherNotes']
export type TeacherNoteInput = Reviews['schemas']['TeacherNoteInput']
export type Result = Reviews['schemas']['Result']
/** Result of saving or deleting a draft. Its ID is the private draft ID, or the public ID of a withdrawn entry. */
export type DraftResult = Reviews['schemas']['DraftResult']
export type Composer = Reviews['schemas']['Composer']
export type DisclosureKey = Reviews['schemas']['DisclosureKey']
export type DisclosureOption = Reviews['schemas']['DisclosureOption']
export type PresentationView = Reviews['schemas']['PresentationView']
export type Submission = Moderation['schemas']['Submission']
export type Task = Moderation['schemas']['TaskView']
export type Reference = Reviews['schemas']['Reference']
export type ReviewSummary = Reviews['schemas']['ReviewSummary']
export type ReviewSummaries = Reviews['schemas']['ReviewSummaries']
export type OwnOverview = Reviews['schemas']['OwnOverview']
/** The name fields a review card shows. Catalog objects and own-record references both provide them. */
export type NamedObject = { id: string; kind: string; name: string }

// Community review reads carry title and body in text encoding v1; see text-encoding.ts.
const reviewTextHeaders = { [textEncodingHeader]: textEncodingVersion }
// Base64url expands UTF-8. A page can contain 20 roots with three replies each,
// or up to 100 own entries. Details and other endpoints use the default limit.
const reviewPageBytes = 10 * 1024 * 1024
function encoded<T>(validate: (value: unknown) => T) {
  return (value: unknown) => validate(decodeReviewResponse(value))
}

const catalogKindSchema = v.picklist([
  'school',
  'department',
  'category',
  'nature',
  'term',
  'course',
  'teacher',
  'term_course',
  'class',
  'assignment',
  'schedule',
])

const catalogObjectSchema = v.looseObject({
  id: v.string(),
  kind: catalogKindSchema,
  school_id: v.string(),
  name: v.string(),
})

const catalogRefSchema = v.looseObject({
  id: v.string(),
  name: v.string(),
})

const catalogSummarySchema = v.looseObject({
  object: catalogObjectSchema,
  school: catalogObjectSchema,
  department: v.nullable(catalogObjectSchema),
  categories: v.array(catalogObjectSchema),
  natures: v.array(catalogObjectSchema),
  courses: v.array(catalogRefSchema),
  teachers: v.array(catalogRefSchema),
  course_count: v.number(),
  teacher_count: v.number(),
})

const directoryFacetSchema = v.looseObject({
  id: v.string(),
  name: v.string(),
  count: v.number(),
})

const directoryItemSchema = v.looseObject({
  object: catalogObjectSchema,
  departments: v.array(catalogObjectSchema),
  categories: v.array(catalogObjectSchema),
  review_count: v.number(),
  recommendation: v.string(),
  dimensions: v.array(v.unknown()),
  heat: v.number(),
})

const directoryPageSchema = v.looseObject({
  items: v.array(directoryItemSchema),
  next: v.string(),
  total: v.number(),
  category_facets: v.array(directoryFacetSchema),
  department_facets: v.array(directoryFacetSchema),
  facet_total: v.number(),
})

const reviewAuthorSchema = v.looseObject({
  anonymous: v.boolean(),
  handle: v.string(),
  disclosures: v.optional(v.array(v.looseObject({
    key: v.string(),
    value: v.string(),
    required: v.optional(v.boolean()),
  }))),
  profile: v.optional(v.looseObject({
    name: v.string(),
    avatar: v.optional(v.nullable(v.string())),
  })),
})

const reviewGradeSchema = v.looseObject({
  scale: v.picklist(['percent', 'five_level', 'two_level', 'withdrawn']),
})

const reviewAppendSchema = v.looseObject({
  id: v.string(),
  body: v.string(),
})

const reviewBaseFields = {
  id: publicReviewIdSchema,
  root_id: publicReviewIdSchema,
  parent_id: v.optional(publicReviewIdSchema),
  parent_author_handle: v.optional(v.string()),
  parent_visible: v.optional(v.boolean()),
  can_edit: v.boolean(),
  state: v.string(),
  kind: v.string(),
  school_id: v.string(),
  target_id: v.string(),
  term_id: v.optional(v.string()),
  grade: v.optional(reviewGradeSchema),
  teacher_ids: v.optional(v.array(v.string())),
  attributed_teacher_ids: v.optional(v.array(v.string())),
  title: v.string(),
  body: v.string(),
  ratings: v.array(v.number()),
  author: reviewAuthorSchema,
  revision: v.number(),
  published_at: v.nullable(v.string()),
  upvotes: v.number(),
  downvotes: v.number(),
  my_vote: v.number(),
  mine: v.boolean(),
  featured: v.optional(v.boolean()),
  reply_count: v.optional(v.number()),
  enrollment_status: v.optional(v.picklist(['enrolled', 'not_enrolled', 'unknown'])),
  assessment_method: v.optional(v.string()),
}

const reviewReplySchema = v.looseObject({
  ...reviewBaseFields,
  appends: v.optional(v.array(reviewAppendSchema)),
})

const reviewSchema = v.looseObject({
  ...reviewBaseFields,
  reply_preview: v.optional(v.array(reviewReplySchema)),
  appends: v.optional(v.array(reviewAppendSchema)),
})

const reviewPageSchema = v.looseObject({
  items: v.array(reviewSchema),
  next: v.string(),
  low_score_fold_threshold: v.optional(v.number()),
})

const reviewSummaryItemSchema = v.looseObject({
  target_id: v.string(),
  kind: v.picklist(['course', 'teacher']),
  review_count: v.number(),
  recommendation: v.string(),
  dimensions: v.array(v.unknown()),
})

const reviewSummariesSchema = v.looseObject({
  items: v.array(reviewSummaryItemSchema),
})

const recentCoursesSchema = v.looseObject({
  items: v.array(v.looseObject({
    course: catalogObjectSchema,
  })),
})

const parseReviewItem = validatorOf(reviewSchema) as (value: unknown) => Review
const parseDraftItem = objectValidator<Draft>(['id', 'revision', 'input'])
const parseResultItem = objectValidator<Result>(['id', 'state'], (item) => isPublicReviewId(item.id))

const filterOptionSchema = v.strictObject({
  id: v.string(),
  name: v.string(),
  count: v.pipe(v.number(), v.integer(), v.minValue(1)),
})
const filterOptionsSchema = v.strictObject({
  kind: v.picklist(['course', 'teacher']),
  total: v.pipe(v.number(), v.integer(), v.minValue(0)),
  departments: v.array(filterOptionSchema),
  categories: v.array(filterOptionSchema),
  natures: v.array(filterOptionSchema),
})
const objectPageSchema = v.strictObject({
  items: v.array(catalogObjectSchema),
  next: v.optional(v.string()),
})

const parse = {
  object: validatorOf(catalogObjectSchema) as (value: unknown) => CatalogObject,
  objectPage: validatorOf(objectPageSchema) as (value: unknown) => ObjectPage,
  filterOptions: validatorOf(filterOptionsSchema) as (value: unknown) => Catalog['schemas']['FilterOptions'],
  summary: validatorOf(catalogSummarySchema) as (value: unknown) => ObjectSummary,
  resolution: validatorOf(v.looseObject({ object: catalogObjectSchema, ids: v.array(v.string()) })) as (value: unknown) => Catalog['schemas']['Resolution'],
  enrollmentReferences: objectValidator<Catalog['schemas']['References']>(['items']),
  lookup: validatorOf(v.looseObject({ items: v.array(catalogObjectSchema) })) as (value: unknown) => Catalog['schemas']['Lookup'],
  enrollments: arrayValidator(objectValidator<Enrollment>(['course_id', 'term_id'])),
  schedule: objectValidator<Catalog['schemas']['OwnSchedulePage']>(['items']),
  directory: validatorOf(directoryPageSchema) as (value: unknown) => DirectoryPage,
  recent: validatorOf(recentCoursesSchema) as (value: unknown) => RecentCourses,
  recentRecorded: objectValidator<Catalog['schemas']['RecentRecorded']>(['recorded']),
  recentCleared: objectValidator<Catalog['schemas']['RecentCleared']>(['cleared']),
  nextClassDay: objectValidator<NextClassDay>([]),
  review: parseReviewItem,
  ownVotes: arrayValidator(objectValidator<OwnVote>(['id', 'target_id'])),
  reviewPage: validatorOf(reviewPageSchema) as (value: unknown) => ReviewPage,
  statistics: validatorOf(v.looseObject({ dimensions: v.array(v.unknown()) })) as (value: unknown) => Statistics,
  draft: parseDraftItem,
  drafts: arrayValidator(parseDraftItem),
  result: parseResultItem,
  voteCancellation: objectValidator<Reviews['schemas']['VoteCancellationReceipt']>([]),
  teacherNote: objectValidator<TeacherNote>(['teacher_id', 'revision']),
  teacherNotes: objectValidator<TeacherNotes>(['items']),
  draftResult: objectValidator<DraftResult>(['id']),
  composer: objectValidator<Composer>([]),
  references: objectValidator<Reviews['schemas']['References']>(['items']),
  presentation: objectValidator<PresentationView>([]),
  summaries: validatorOf(reviewSummariesSchema) as (value: unknown) => ReviewSummaries,
  overview: objectValidator<OwnOverview>([]),
  task: objectValidator<Task>(['id', 'state']),
  taskPage: objectValidator<Moderation['schemas']['TaskPage']>(['items']),
}

/** The five course dimensions, in contract order. */
export const dimensions = ['recommendation', 'quality', 'difficulty', 'workload', 'grading'] as const

/** Ask for one page more than shown so list endpoints without a cursor can tell whether more rows exist. */
export const listSize = 20

type PresentationCache = Map<string, { expires: number; request: Promise<PresentationView> }>
const presentations = new WeakMap<object, PresentationCache>()

/**
 * Catalog, reviews and moderation requests used by the academic pages. Every
 * response is validated against the provider contract before it is typed.
 */
export class AcademicApi {
  constructor(private readonly http: Http, private readonly owner: () => object = () => http) {}

  objects(query: Query, signal?: AbortSignal) {
    return this.http.json('/api/v1/catalog/objects', parse.objectPage, { query, signal })
  }

  filterOptions(kind: 'course' | 'teacher', schoolId?: string, signal?: AbortSignal) {
    return this.http.json('/api/v1/catalog/filter-options', parse.filterOptions, { query: { kind, school_id: schoolId }, signal })
  }

  /**
   * Course or teacher directory rows with department, category, review count, rating bands
   * and heat, plus facet counts under the current filters. The server applies visibility
   * (content state, school, teacher marks); the client only renders what it returns.
   */
  directory(query: Query & { kind: 'course' | 'teacher'; sort?: DirectorySort }, signal?: AbortSignal) {
    return this.http.json('/api/v1/catalog/directory', parse.directory, { query, signal })
  }

  /** The caller's recently visited courses with resource counts (at most 20, kept 90 days). */
  recentCourses(signal?: AbortSignal) {
    return this.http.json('/api/v1/catalog/me/recent-courses', parse.recent, { signal })
  }

  recordRecentCourse(id: string) {
    return this.http.json(`/api/v1/catalog/me/recent-courses/${segment(id)}`, parse.recentRecorded, { method: 'PUT', body: {} })
  }

  clearRecentCourses() {
    return this.http.json('/api/v1/catalog/me/recent-courses', parse.recentCleared, { method: 'DELETE' })
  }

  nextClassDay(signal?: AbortSignal) {
    return this.http.json('/api/v1/catalog/me/next-class-day', parse.nextClassDay, { signal })
  }

  object(id: string, signal?: AbortSignal) {
    return this.http.json(`/api/v1/catalog/objects/${segment(id)}`, parse.object, { signal })
  }

  summary(id: string, signal?: AbortSignal) {
    return this.http.json(`/api/v1/catalog/objects/${segment(id)}/summary`, parse.summary, { signal })
  }

  /** Resolves a published page address or a historical course code. */
  address(kind: 'course' | 'teacher', address: string, signal?: AbortSignal) {
    return this.http.json(`/api/v1/catalog/addresses/${kind}/${segment(address)}`, parse.resolution, { signal })
  }

  /** Resolves an opaque object reference to the current object and page address. */
  resolution(id: string, signal?: AbortSignal) {
    return this.http.json(`/api/v1/catalog/objects/${segment(id)}/resolution`, parse.resolution, { signal })
  }

  /** Resolve display names for up to 100 objects in one request. */
  async lookup(ids: (string | undefined)[], signal?: AbortSignal): Promise<Map<string, CatalogObject>> {
    const unique = [...new Set(ids.filter((id): id is string => !!id))]
    if (unique.length === 0) return new Map()
    const names = new Map<string, CatalogObject>()
    for (let start = 0; start < unique.length; start += 100) {
      const result = await this.http.json('/api/v1/catalog/objects/lookup', parse.lookup, { query: { ids: unique.slice(start, start + 100).join(',') }, signal })
      for (const item of result.items) names.set(item.id, item)
    }
    return names
  }

  /** Only enrollment IDs missing from the public directory need the caller-owned name lookup. */
  async enrollmentReferences(ids: string[], signal?: AbortSignal) {
    const unique = [...new Set(ids)]
    const names = new Map<string, Catalog['schemas']['Reference']>()
    for (let start = 0; start < unique.length; start += 100) {
      const result = await this.http.json('/api/v1/catalog/me/references', parse.enrollmentReferences, {
        query: { ids: unique.slice(start, start + 100).join(',') }, signal,
      })
      for (const item of result.items) names.set(item.id, item)
    }
    return names
  }

  /**
   * Names referenced by the caller's own records, in batches of 100. This works after content
   * admission lapses, so the personal center uses it instead of catalog lookups.
   */
  async references(ids: (string | undefined)[], signal?: AbortSignal): Promise<Map<string, Reference>> {
    const unique = [...new Set(ids.filter((id): id is string => !!id))]
    const names = new Map<string, Reference>()
    for (let start = 0; start < unique.length; start += 100) {
      const result = await this.http.json('/api/v1/reviews/me/references', parse.references, { query: { ids: unique.slice(start, start + 100).join(',') }, signal })
      for (const item of result.items) names.set(item.id, item)
    }
    return names
  }

  /** Every option for a selector. A selector must not silently drop options after the first page. */
  async options(query: Query, signal?: AbortSignal): Promise<CatalogObject[]> {
    const items: CatalogObject[] = []
    let after = ''
    for (let page = 0; page < 10; page++) {
      const result = await this.objects({ ...query, limit: 100, after }, signal)
      items.push(...result.items)
      if (!result.next) return items
      if (result.next === after) throw new ApiError('incompatible')
      after = result.next
    }
    throw new ApiError('capacity_exceeded')
  }

  /**
   * The caller's enrollments, all pages. The endpoint returns a bare array ordered by id and
   * continues after the last id of a full page, so pages are followed until a short one arrives.
   */
  async myEnrollments(signal?: AbortSignal, projectSports = false): Promise<Enrollment[]> {
    const items: Enrollment[] = []
    let after = ''
    for (let page = 0; page < 10; page++) {
      const rows = await this.http.json('/api/v1/catalog/me/enrollments', parse.enrollments, { query: { after: after || undefined, limit: 100, include_term_order: 'true', project_sports: projectSports ? 'true' : undefined }, signal })
      items.push(...rows)
      if (rows.length < 100) return items
      const last = rows.at(-1)?.id ?? ''
      if (!last || last === after) throw new ApiError('incompatible')
      after = last
    }
    throw new ApiError('capacity_exceeded')
  }

  /** The caller's active courses of one term with their meetings and the school timetable, all pages. */
  async mySchedule(termId: string, signal?: AbortSignal): Promise<OwnSchedule[]> {
    const items: OwnSchedule[] = []
    let after = ''
    for (let page = 0; page < 10; page++) {
      const result = await this.http.json('/api/v1/catalog/me/schedule', parse.schedule, { query: { term_id: termId, after: after || undefined, limit: 100 }, signal })
      items.push(...result.items)
      if (!result.next) return items
      if (result.next === after) throw new ApiError('incompatible')
      after = result.next
    }
    throw new ApiError('capacity_exceeded')
  }

  /** iCalendar of the whole term. Fails with schedule_incomplete when times or the timetable are missing. */
  async scheduleCalendar(termId: string, signal?: AbortSignal) {
    saveBlob(await this.http.blob('/api/v1/catalog/me/schedule/calendar', 1 << 20, { query: { term_id: termId }, signal }), 'stuhelper-schedule.ics')
  }

  reviews(query: Query, signal?: AbortSignal) {
    return this.http.json('/api/v1/reviews', encoded(parse.reviewPage), { query, signal, headers: reviewTextHeaders, jsonMaxBytes: reviewPageBytes })
  }

  review(id: string, signal?: AbortSignal) {
    return this.http.json(`/api/v1/reviews/${segment(id)}`, encoded(parse.review), { query: { include_appends: true }, signal, headers: reviewTextHeaders })
  }

  statistics(query: Query, signal?: AbortSignal) {
    return this.http.json('/api/v1/reviews/statistics', parse.statistics, { query, signal })
  }

  /**
   * Rating summaries for up to 100 courses or teachers. With charts the response also carries
   * the five-band distribution (relative bar lengths, not counts) and per-term summaries.
   */
  summaries(kind: 'course' | 'teacher', ids: string[], charts: boolean, signal?: AbortSignal) {
    return this.http.json('/api/v1/reviews/summaries', parse.summaries, { query: { kind, ids: ids.slice(0, 100).join(','), include_charts: charts ? 'true' : undefined }, signal })
  }

  /** The caller's review count, draft count and courses still waiting for a review. */
  overview(signal?: AbortSignal) {
    return this.http.json('/api/v1/reviews/me/overview', parse.overview, { signal })
  }

  composer(query: Query, signal?: AbortSignal) {
    return this.http.json('/api/v1/reviews/compose', parse.composer, { query, signal })
  }

  /** Keep successful school labels briefly within the account that read them. */
  presentation(school: string): Promise<PresentationView> {
    const owner = this.owner()
    const cache = presentations.get(owner) ?? new Map<string, { expires: number; request: Promise<PresentationView> }>()
    presentations.set(owner, cache)
    const current = cache.get(school)
    if (current && current.expires > Date.now()) return current.request
    if (cache.size >= 32) cache.delete(cache.keys().next().value!)
    const request = this.http.json('/api/v1/reviews/presentation', parse.presentation, { query: { school_id: school } })
    cache.set(school, { expires: Date.now() + 300_000, request })
    void request.catch(() => { if (cache.get(school)?.request === request) cache.delete(school) })
    return request
  }

  myEntries(query: Query, signal?: AbortSignal) {
    return this.http.json('/api/v1/reviews/me/entries', encoded(parse.reviewPage), { query, signal, headers: reviewTextHeaders, jsonMaxBytes: reviewPageBytes })
  }

  myEntry(id: string, signal?: AbortSignal) {
    return this.http.json(`/api/v1/reviews/me/entries/${segment(id)}`, encoded(parse.review), { query: { include_appends: true }, signal, headers: reviewTextHeaders })
  }

  myDrafts(query: Query, signal?: AbortSignal) {
    return this.http.json('/api/v1/reviews/me/drafts', parse.drafts, { query, signal })
  }

  draft(id: string, signal?: AbortSignal) {
    return this.http.json(`/api/v1/reviews/me/drafts/${segment(id)}`, parse.draft, { signal })
  }

  myVotes(query: Query, signal?: AbortSignal) {
    return this.http.json('/api/v1/reviews/me/votes', parse.ownVotes, { query, signal })
  }

  myTasks(query: Query, signal?: AbortSignal) {
    return this.http.json('/api/v1/moderation/tasks/page', parse.taskPage, { query, signal })
  }

  myTask(id: string, signal?: AbortSignal) {
    return this.http.json(`/api/v1/moderation/tasks/${segment(id)}`, parse.task, { signal })
  }

  publish(input: ReviewInput, key: string) {
    return this.http.json('/api/v1/reviews', parse.result, { method: 'POST', body: input, key })
  }

  reply(parentId: string, input: ReviewInput, key: string) {
    return this.http.json(`/api/v1/reviews/${segment(parentId)}/replies`, parse.result, { method: 'POST', body: input, key })
  }

  act(id: string, action: ReviewAction & { action: 'save_withdrawn' | 'republish' }, key: string): Promise<Result>
  act(id: string, action: ReviewAction, key: string): Promise<ReviewActionResult>
  act(id: string, action: ReviewAction, key: string) {
    const path = `/api/v1/reviews/${segment(id)}/actions`
    const options = { method: 'POST', body: action, key }
    if (action.action === 'vote' && action.vote === 0) return this.http.json(path, parse.voteCancellation, options)
    return this.http.json(path, parse.result, options)
  }

  teacherNotes(courseId: string, after: string, signal?: AbortSignal) {
    return this.http.json(`/api/v1/reviews/courses/${segment(courseId)}/teacher-notes`, parse.teacherNotes, { query: { after }, signal })
  }

  saveTeacherNote(courseId: string, input: TeacherNoteInput, key: string) {
    return this.http.json(`/api/v1/reviews/courses/${segment(courseId)}/teacher-notes`, parse.teacherNote, { method: 'PUT', body: input, key })
  }

  async removeTeacherNote(courseId: string, revision: number, key: string) {
    await this.http.send(`/api/v1/reviews/courses/${segment(courseId)}/teacher-notes`, { method: 'DELETE', body: { revision }, key })
  }

  saveDraft(draft: DraftWrite, key: string) {
    return this.http.json('/api/v1/reviews/me/drafts', parse.draftResult, { method: 'POST', body: draft, key })
  }

  publishDraft(id: string, body: { revision: number; input: ReviewInput }, key: string) {
    return this.http.json(`/api/v1/reviews/me/drafts/${segment(id)}/publish`, parse.result, { method: 'POST', body, key })
  }

  deleteDraft(id: string, body: { revision: number }, key: string) {
    return this.http.json(`/api/v1/reviews/me/drafts/${segment(id)}`, parse.draftResult, { method: 'DELETE', body, key })
  }

  submitTask(submission: Submission, key: string) {
    return this.http.json('/api/v1/moderation/tasks', parse.task, { method: 'POST', body: submission, key })
  }
}

export function useAcademic() {
  const http = useHttp()
  const session = inject(sessionKey, undefined)
  return new AcademicApi(http, () => session?.session.value ?? http)
}

/** Cursor for list endpoints that return a bare array: the last id when the page is full. */
export function arrayCursor<T>(rows: T[], id: (row: T) => string) {
  const last = rows.at(-1)
  return rows.length === listSize && last !== undefined ? id(last) : ''
}

export function subjectPath(object: Addressable & { kind: string }) {
  return object.kind === 'course' || object.kind === 'teacher' ? catalogSubjectPath(object.kind, object) : ''
}

/** Credits are unknown when absent; zero credits is a real value. */
export function knownCredits(object: Pick<CatalogObject, 'credits'>) {
  return typeof object.credits === 'number' && Number.isFinite(object.credits) ? object.credits : undefined
}
