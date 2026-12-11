import type { components } from '@stuhelper/sdk/generated/notifications'
import { segment, type Http } from '../../shared/api/http'
import { objectValidator } from '../../shared/api/schema'
import { useHttp } from '../../shared/session'

type Schemas = components['schemas']
export type Notification = Schemas['Notification']
export type TitleKey = Schemas['TitleKey']
export type Preferences = Schemas['Preferences']
export type PreferencesUpdate = Schemas['PreferencesUpdate']
export type Unread = Schemas['Unread']
export type ReasonCode = Schemas['ReasonCode']

const parse = {
  page: objectValidator<Schemas['Page']>(['items']),
  unread: objectValidator<Schemas['Unread']>(['count', 'by_box', 'by_type']),
  preferences: objectValidator<Preferences>([]),
}
export const pageSize = 30

/**
 * Use the server-verified target, or its root review for a comment with a known parent.
 */
export function targetRoute(item: Pick<Notification, 'target' | 'title_params'>): string {
  const target = item.target
  const id = encodeURIComponent(target.id)
  // The server adds the root review of a comment only while the reader may open it.
  const context = (item.title_params as Record<string, string | undefined>).context_id
  if (target.kind === 'comment' && context && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(context)) return `/reviews/${encodeURIComponent(context)}`
  if (target.kind === 'community_comment' && context && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(context)) return `/community/posts/${encodeURIComponent(context)}`
  if (target.kind === 'boya_material' && context && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(context)) return `/community/boya/${encodeURIComponent(context)}`
  switch (target.kind) {
    case 'review':
      return `/reviews/${id}`
    case 'resource':
      return `/resources/items/${id}`
    case 'comment':
      return '/me/reviews'
    case 'report':
      return `/me/reviews?tab=requests&task=${id}`
    case 'resource_request':
      return `/me/requests?request=${id}`
    case 'teacher_application':
      return `/me/verification/teacher?application=${id}`
    case 'teacher_homepage_request':
      return `/me/teacher-homepage/requests/${id}`
    case 'verification_operation':
      return '/me/account/identity'
    case 'verification_application':
      return `/me/verification?application=${id}`
    case 'verification_credential':
    case 'verification_removal_request':
      return '/me/verification'
    case 'moderation_appeal':
      return '/me/reviews'
    case 'group_membership':
      return '/me/groups'
    case 'storage_contribution':
      return '/me/storage'
    case 'billing_order':
      return '/me/wallet'
    case 'community_post':
      return `/community/posts/${id}`
    case 'community_comment':
    case 'boya_material':
      return '/community'
    default:
      return ''
  }
}

/** Boxes of the message center, in display order. */
export const boxes = ['interaction', 'review', 'verification', 'system'] as const
export type Box = (typeof boxes)[number]

/** Message key of a title. The contract keys are already namespaced under `notifications.`. */
export const titleMessage = (key: TitleKey) => `notifications.titles.${key.slice('notifications.'.length)}`

/** The caller's in-site notifications. Marking as read needs no idempotency key: it is idempotent by nature. */
export class NotificationsApi {
  constructor(private readonly http: Http) {}

  /** Notifications newest first, all of them or one box. A cursor belongs to the list it was read from. */
  async list(box: Box | undefined, cursor: string, signal?: AbortSignal) {
    const page = await this.http.json('/api/v1/notifications', parse.page, { query: { box, cursor: cursor || undefined, limit: pageSize }, signal })
    return { items: page.items, next: page.next_cursor }
  }

  /** Unread totals: overall, per box and per type, all counted by the server. */
  summary(signal?: AbortSignal) {
    return this.http.json('/api/v1/notifications/unread-count', parse.unread, { signal })
  }

  read(id: string, signal?: AbortSignal) {
    return this.http.json(`/api/v1/notifications/${segment(id)}/read`, parse.unread, { method: 'POST', signal })
  }

  /** Mark everything read, or only one box when given. */
  readAll(box: Box | undefined, signal?: AbortSignal) {
    return this.http.json('/api/v1/notifications/read-all', parse.unread, { method: 'POST', query: box ? { box } : undefined, signal })
  }

  remove(id: string, signal?: AbortSignal) {
    return this.http.json(`/api/v1/notifications/${segment(id)}`, parse.unread, { method: 'DELETE', signal })
  }

  preferences(signal?: AbortSignal) {
    return this.http.json('/api/v1/notifications/preferences', parse.preferences, { signal })
  }

  /** Send only the switch that changed; the server keeps the other one. */
  savePreferences(body: PreferencesUpdate, signal?: AbortSignal) {
    return this.http.json('/api/v1/notifications/preferences', parse.preferences, { method: 'PUT', body, signal })
  }
}

export function useNotificationsApi() {
  return new NotificationsApi(useHttp())
}
