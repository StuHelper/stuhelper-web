import { coursePath, teacherPath } from '../academic/paths'
import contract from '../../../contracts/search.openapi.json'
import type { components, operations } from '../../api/search.gen'
import type { Http } from '../../shared/api/http'
import { schemaOf } from '../../shared/api/schema'
import { useHttp } from '../../shared/session'

type Schemas = components['schemas']
export type SearchItem = Schemas['Item']
export type Target = Schemas['Target']
export type Vote = Schemas['Vote']
export type SearchKind = Target['kind']
type SearchQuery = NonNullable<operations['search']['parameters']['query']>

export function searchText(text: string) {
  let query = ''
  let count = 0
  for (const letter of text.trim()) {
    if (count++ >= 200) break
    query += letter
  }
  return query
}

const schemas = contract.components.schemas
const parse = {
  page: schemaOf<Schemas['Page']>(schemas, 'Page'),
  votes: schemaOf<Schemas['Votes']>(schemas, 'Votes'),
}
export const pageSize = 20

/** Local page of a search target. Only kind and ID decide the address. */
export function targetRoute(target: Target) {
  const id = encodeURIComponent(target.id)
  switch (target.kind) {
    case 'school':
      return `/schools/${id}/courses`
    case 'course':
      return coursePath(target.id)
    case 'teacher':
      return teacherPath(target.id)
    case 'review':
      return `/reviews/${id}`
    case 'resource':
      return `/resources/items/${id}`
  }
}

/**
 * Search, popular courses and teachers, and the caller's own votes. The server
 * checks current visibility of every result against its source module, so a
 * result here can still open as unavailable if it was removed a moment ago.
 */
export class SearchApi {
  constructor(private readonly http: Http) {}

  async search(query: SearchQuery, cursor: string, signal?: AbortSignal) {
    const page = await this.http.json('/api/v1/search', parse.page, { query: { ...query, cursor: cursor || undefined, limit: query.limit ?? pageSize }, signal })
    return { items: page.items, next: page.next_cursor }
  }

  async popular(kind: 'course' | 'teacher', cursor: string, signal?: AbortSignal) {
    const page = await this.http.json('/api/v1/search/popular', parse.page, { query: { kind, cursor: cursor || undefined, limit: pageSize }, signal })
    return { items: page.items, next: page.next_cursor, windowDays: page.window_days }
  }

  async myVotes(cursor: string, signal?: AbortSignal) {
    const page = await this.http.json('/api/v1/search/my-votes', parse.votes, { query: { cursor: cursor || undefined, limit: pageSize }, signal })
    return { items: page.items, next: page.next_cursor }
  }
}

export function useSearchApi() {
  return new SearchApi(useHttp())
}
