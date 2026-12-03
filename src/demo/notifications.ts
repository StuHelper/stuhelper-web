import * as d from './data'
import type { Notification } from '../features/notifications/api'

// In-memory notifications following the notifications contract and its title catalog.
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
const review = d.reviews.find((entry) => entry.mine)!
const reviewTitleParams = { content_id: review.id, content_name: review.title, content_name_state: 'available' } as const
// 按时间从新到旧，覆盖消息中心的四个分类。
const items: Notification[] = [
  { id: 'n3', type: 'interaction', source_module: 'reviews', target: { kind: 'review', id: review.id }, title_key: 'notifications.interaction.reply', title_params: reviewTitleParams, created_at: d.ago(0, 2), read_at: null, target_status: 'accessible', count: 3 },
  { id: 'n2', type: 'business', source_module: 'verification', target: { kind: 'verification_application', id: 'app1' }, title_key: 'notifications.student_verification.approved', title_params: { application_id: 'app1' }, created_at: d.ago(1), read_at: null, target_status: 'accessible', count: 1 },
  { id: 'n1', type: 'business', source_module: 'resources', target: { kind: 'resource', id: 'gone' }, title_key: 'notifications.content.removed', title_params: { content_id: 'gone', content_name: '', content_name_state: 'inaccessible' }, created_at: d.ago(3), read_at: d.ago(2), target_status: 'inaccessible', count: 1 },
  { id: 'n6', type: 'interaction', source_module: 'reviews', target: { kind: 'review', id: review.id }, title_key: 'notifications.interaction.like', title_params: reviewTitleParams, created_at: d.ago(0, 5), read_at: null, target_status: 'accessible', count: 12 },
  { id: 'n5', type: 'security', source_module: 'platform', target: { kind: 'verification_operation', id: 'sec-1' }, title_key: 'notifications.system.security', title_params: { reference_id: 'sec-1' }, created_at: d.ago(0, 8), read_at: null, target_status: 'accessible', count: 1 },
  { id: 'n4', type: 'business', source_module: 'platform', target: { kind: 'verification_operation', id: 'ntc-7' }, title_key: 'notifications.system.notice', title_params: { reference_id: 'ntc-7' }, created_at: d.ago(2), read_at: d.ago(1), target_status: 'accessible', count: 1 },
]
const preferences = { reply_enabled: true, like_enabled: true }
const boxNames = ['interaction', 'review', 'verification', 'system'] as const
// Mirrors the server's BoxForTitleKey.
function boxOf(key: string) {
  const subject = key.slice('notifications.'.length).split('.')[0] ?? ''
  if (subject === 'interaction') return 'interaction'
  if (['content', 'resource_removal', 'report', 'appeal', 'teacher_homepage_request'].includes(subject)) return 'review'
  if (subject.endsWith('_verification') || subject.startsWith('verification_')) return 'verification'
  return 'system'
}
const inBox = (box: string | null) => items.filter((item) => !box || boxOf(item.title_key) === box)

function unreadSummary() {
  const unread = items.filter((item) => !item.read_at)
  const by_box = Object.fromEntries(boxNames.map((box) => [box, unread.filter((item) => boxOf(item.title_key) === box).length]))
  const by_type = Object.fromEntries(['interaction', 'business', 'security', 'account'].map((type) => [type, unread.filter((item) => item.type === type).length]))
  return { count: unread.length, by_box, by_type }
}

export async function notificationsRoute(p: string, method: string, init?: RequestInit, query = new URLSearchParams()): Promise<Response | undefined> {
  if (!p.startsWith('/notifications')) return undefined
  if (p === '/notifications' && method === 'GET') return json({ items: inBox(query.get('box')), next_cursor: '' })
  if (p === '/notifications/unread-count' && method === 'GET') return json(unreadSummary())
  if (p === '/notifications/read-all' && method === 'POST') {
    for (const item of inBox(query.get('box'))) item.read_at ??= new Date().toISOString()
    return json(unreadSummary())
  }
  if (p === '/notifications/preferences') {
    if (method === 'PUT') Object.assign(preferences, JSON.parse(String(init?.body ?? '{}')))
    return json(preferences)
  }
  const target = /^\/notifications\/([^/]+)(\/read)?$/.exec(p)
  const index = target ? items.findIndex((entry) => entry.id === decodeURIComponent(target[1]!)) : -1
  if (index >= 0) {
    if (target?.[2] && method === 'POST') {
      items[index]!.read_at ??= new Date().toISOString()
      return json(unreadSummary())
    }
    if (!target?.[2] && method === 'DELETE') {
      items.splice(index, 1)
      return json(unreadSummary())
    }
  }
  return json({ code: 'not_found' }, 404)
}
