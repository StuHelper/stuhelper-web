import { expect, it } from 'vitest'
import { decodeField, decodeReviewResponse, encodeField, encodeReviewResponse } from './text-encoding'

// Shared vectors from the Reviews service (REVIEWENC, OpenAPI 0.15.0).
const nonce = 'AAECAwQFBgcICQoLDA0ODw'
const vectors: [string, string, 'title' | 'body' | 'append', string, string][] = [
  [nonce, 'review-1', 'title', '课程评价', 'xRWf4WA60J4qWJrd'],
  [nonce, 'reply-7', 'body', '你好 👩🏽‍💻', 'K77w8OG3adLTlPmJzryq1YeNPD2ing'],
  [nonce, 'append-9', 'append', 'العربية 中文 🧪', 'ccictFjbhLbywZzWwen_eLThGhGWVqD8z-U'],
  [nonce, 'reply-7', 'title', '', ''],
  ['__79_Pv6-fj39vX08_Lx8A', 'reply-7', 'body', '你好 👩🏽‍💻', '01kPDx5Ili0rcwZ2MUNVKliKA8JigQ'],
  [nonce, 'review-1', 'body', '﻿正文\nline', '0lkb2GVNW5857sg7u-Y'],
]

it.each(vectors)('decodes and encodes the shared vector %#', (seed, id, role, plain, encoded) => {
  expect(decodeField(encoded, seed, id, role)).toBe(plain)
  expect(encodeField(plain, seed, id, role)).toBe(encoded)
})

it('decodes a page with reply previews and appends, and drops the root marker', () => {
  const plain = {
    items: [{
      id: 'r1', title: '标题', body: '正文',
      appends: [{ id: 'a1', body: '追评' }],
      reply_preview: [{ id: 'p1', title: '', body: '回复 🧪' }],
    }],
    next: 'n',
  }
  const encoded = encodeReviewResponse(plain, nonce) as { items: { title: string; body: string }[]; text_encoding: string }
  expect(encoded.text_encoding).toBe('v1')
  expect(encoded.items[0]!.body).not.toBe('正文')
  expect(decodeReviewResponse(encoded)).toEqual(plain)
})

it('decodes a detail and passes an unmarked response through unchanged', () => {
  const detail = { id: 'r2', title: 'T', body: 'B', appends: [{ id: 'a2', body: 'more' }] }
  expect(decodeReviewResponse(encodeReviewResponse(detail, nonce))).toEqual(detail)
  expect(decodeReviewResponse(detail)).toBe(detail)
})

it('rejects an unknown marker, a bad nonce and undecodable text', () => {
  expect(() => decodeReviewResponse({ text_encoding: 'v2', nonce, items: [] })).toThrow()
  expect(() => decodeReviewResponse({ text_encoding: 'v1', nonce: 'AAEC', items: [] })).toThrow()
  expect(() => decodeReviewResponse({ text_encoding: 'v1', items: [] })).toThrow()
  expect(() => decodeReviewResponse({ text_encoding: 'v1', nonce, id: 'r', title: 'not base64!', body: '' })).toThrow()
  // A lone 0xFF byte is not UTF-8: mask it with the first keystream byte of this field.
  const key = atob(encodeField('\0', nonce, 'r', 'body').replace(/-/g, '+').replace(/_/g, '/') + '==').charCodeAt(0)
  const invalid = btoa(String.fromCharCode(key ^ 0xff)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  expect(() => decodeField(invalid, nonce, 'r', 'body')).toThrow()
})
