// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { HttpClient, type TransportRequest } from '@stuhelper/sdk/transport'
import zhCN from '../../locales/zh-CN.json'
import {
  boyaMaterialPurpose,
  CommunityApi,
  communityPostPurpose,
  mediaReferenceUrl,
  mutualAidChannels,
} from './api'
import { aggregateAttendanceTags, formatAttendanceSummary, formatCourseAttendance } from './attendance'
import { sanitizeRichHtmlToNodes } from './richDescription'

function lookupZh(key: string): string {
  return key.split('.').reduce<unknown>((acc, part) => (acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[part] : undefined), zhCN) as string
}

describe('Boya attendance aggregation & CommunityApi', () => {
  it('opens mutual aid only to boya right now', () => {
    expect(mutualAidChannels).toEqual(['boya'])
    expect(communityPostPurpose).toBe('community_post_image')
    expect(boyaMaterialPurpose).toBe('boya_material_image')
    expect(mediaReferenceUrl('ref/1')).toBe('/api/v1/media/references/ref%2F1/content')
  })

  it('aggregates progressive Boya attendance uploads into combined summary', () => {
    const firstOnly = aggregateAttendanceTags([
      {
        id: 'm1',
        created_at: '2026-12-07T10:00:00Z',
        attendance_tags: [{ method: 'self', stages: ['check_in', 'check_out'] }],
      },
    ])
    expect(formatAttendanceSummary(firstOnly, lookupZh)).toBe('自主签到签退')

    const combined = aggregateAttendanceTags([
      {
        id: 'm1',
        created_at: '2026-12-07T10:00:00Z',
        attendance_tags: [{ method: 'self', stages: ['check_in', 'check_out'] }],
      },
      {
        id: 'm2',
        created_at: '2026-12-07T11:30:00Z',
        attendance_tags: [
          { method: 'qr', stages: ['check_out'], has_location: true },
          { method: 'roll_call', stages: ['check_in'] },
        ],
      },
    ])
    expect(combined).toEqual([
      { method: 'self', stages: ['check_in', 'check_out'] },
      { method: 'qr', stages: ['check_out'], has_location: true },
      { method: 'roll_call', stages: ['check_in'] },
    ])
    expect(formatAttendanceSummary(combined, lookupZh)).toBe('自主签到签退+扫码签退[有定位]+点名签到')
  })

  it('falls back to default sign type when no mutual-aid tags exist', () => {
    const regular = formatCourseAttendance({ default_sign_type: 'regular' }, lookupZh)
    expect(regular.mode).toBe('default')
    expect(regular.summary).toBe(lookupZh('community.boya.attendance.defaultSign.regular'))

    const mutual = formatCourseAttendance({
      default_sign_type: 'regular',
      attendance_tags: [{ method: 'qr', stages: ['check_in'], has_location: false }],
    }, lookupZh)
    expect(mutual.mode).toBe('mutual_aid')
    expect(mutual.summary).toBe('扫码签到[无定位]')
  })

  it('sanitizes rich Boya HTML descriptions safely without executable tags', () => {
    const nodes = sanitizeRichHtmlToNodes('<p>Hello<script>alert(1)</script><img src="/sscv/a.png"><img src="/relative.png"><img src="//other.invalid/a.png"><img src="https://school-a.invalid/sscv/a.png" alt="poster"><a href="javascript:alert(1)">bad</a></p>')
    expect(nodes).toEqual([
      {
        type: 'element',
        tag: 'p',
        children: [
          { type: 'text', text: 'Hello' },
          { type: 'img', src: 'https://school-a.invalid/sscv/a.png', alt: 'poster' },
          { type: 'text', text: 'bad' },
        ],
      },
    ])
  })

  it('encodes school_id, Boya course queries, attendance payload, and Idempotency-Key through @stuhelper/sdk', async () => {
    const calls: TransportRequest[] = []
    const http = new HttpClient(async (req) => {
      calls.push(req)
      const url = new URL(req.url, 'http://localhost')
      if (url.pathname === '/api/v1/community/posts' && req.method === 'GET') {
        return { status: 200, headers: {}, json: { items: [], next_cursor: 'c2' } }
      }
      if (url.pathname === '/api/v1/community/posts' && req.method === 'POST') {
        return { status: 201, headers: {}, json: { id: 'p-new', revision: 1, state: 'published' } }
      }
      if (url.pathname === '/api/v1/community/posts/p-new/like') {
        return { status: 200, headers: {}, json: { active: true, count: 1 } }
      }
      if (url.pathname === '/api/v1/community/boya/courses/b1/materials' && req.method === 'POST') {
        return { status: 201, headers: {}, json: { id: 'm-new', revision: 1, state: 'published' } }
      }
      if (url.pathname === '/api/v1/community/boya/materials/m-new/reports' && req.method === 'POST') {
        return { status: 201, headers: {}, json: { id: 'rep-1', revision: 1 } }
      }
      if (url.pathname === '/api/v1/community/posts/p-new' && req.method === 'DELETE') {
        return { status: 204, headers: {} }
      }
      return { status: 200, headers: {}, json: { items: [] } }
    })

    const api = new CommunityApi(http)
    const listed = await api.listPosts('school-a', { zone: 'square', channel: 'course' })
    expect(listed).toEqual({ items: [], next: 'c2' })

    const created = await api.createPost('school-a', {
      zone: 'square',
      channel: 'course',
      title: 'Selection tips',
      body: 'Check teacher syllabus early.',
      anonymous: true,
    }, 'key-post-1')
    expect(created).toEqual({ id: 'p-new', revision: 1, state: 'published' })

    const liked = await api.setLike('school-a', 'p-new', true, 'key-like-1')
    expect(liked).toEqual({ active: true, count: 1 })

    const material = await api.createBoyaMaterial('school-a', 'b1', {
      attendance_tags: [
        { method: 'qr', stages: ['check_out'], has_location: true },
      ],
      check_out_attachment: { image: 'media-1' },
      anonymous: false,
    }, 'key-mat-1')
    expect(material).toEqual({ id: 'm-new', revision: 1, state: 'published' })

    await api.reportBoyaMaterial('school-a', 'm-new', { category: 'qr_code', reason: 'Contains attendance QR' }, 'key-rep-1')
    await api.deletePost('school-a', 'p-new', 1, 'key-del-1')

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET /api/v1/community/posts?zone=square&channel=course&school_id=school-a',
      'POST /api/v1/community/posts?school_id=school-a',
      'PUT /api/v1/community/posts/p-new/like?school_id=school-a',
      'POST /api/v1/community/boya/courses/b1/materials?school_id=school-a',
      'POST /api/v1/community/boya/materials/m-new/reports?school_id=school-a',
      'DELETE /api/v1/community/posts/p-new?school_id=school-a&revision=1',
    ])
    expect(calls[1]!.headers['Idempotency-Key']).toBe('key-post-1')
    expect(calls[2]!.headers['Idempotency-Key']).toBe('key-like-1')
    expect(calls[3]!.headers['Idempotency-Key']).toBe('key-mat-1')
  })
})

it('keeps anonymous community bylines local and unlinked even when given a closed display name', async () => {
  const { communityByline } = await import('./byline')
  const display_name = '已注销用户#012345678912'
  expect(communityByline({ anonymous: true, display_name }, 'Anonymous')).toEqual({ name: 'Anonymous', signed: false })
  expect(communityByline(undefined, 'Anonymous')).toEqual({ name: 'Anonymous', signed: false })
  expect(communityByline({ anonymous: false, display_name }, 'Anonymous')).toEqual({ name: display_name, signed: true })
})
