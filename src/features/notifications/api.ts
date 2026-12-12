import type { components } from '@stuhelper/sdk/generated/notifications'
import { NotificationsClient, notificationBoxes, type NotificationItem as Notification } from '@stuhelper/sdk/notifications'
import { useSdk } from '../../shared/session'

export type { NotificationItem as Notification, UnreadSummary as Unread } from '@stuhelper/sdk/notifications'
type Schemas = components['schemas']
export type TitleKey = Schemas['TitleKey']
export type ReasonCode = Schemas['ReasonCode']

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
export const boxes = notificationBoxes
export type Box = (typeof boxes)[number]

/** Message key of a title. The contract keys are already namespaced under `notifications.`. */
export const titleMessage = (key: TitleKey) => `notifications.titles.${key.slice('notifications.'.length)}`

export function useNotificationsApi() {
  return new NotificationsClient(useSdk().http)
}
