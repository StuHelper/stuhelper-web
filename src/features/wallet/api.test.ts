import { expect, it } from 'vitest'
import { Http } from '../../shared/api/http'
import { WalletApi, minorText, parseIvory, quotedAmount } from './api'

it('formats minor units as a two-decimal amount without floating-point rounding', () => {
  expect(minorText(0)).toBe('0.00')
  expect(minorText(5)).toBe('0.05')
  expect(minorText(123456)).toBe('1234.56')
  expect(minorText(-1010)).toBe('-10.10')
  expect(minorText(9007199254740991)).toBe('90071992547409.91')
})

it('reads typed Ivory amounts with at most two decimals', () => {
  expect(parseIvory('12')).toBe(1200)
  expect(parseIvory(' 12.5 ')).toBe(1250)
  expect(parseIvory('0,07')).toBe(7)
  expect(parseIvory('0.10')).toBe(10)
  for (const text of ['', '1.234', '-1', '1e3', 'abc', '.5']) expect(parseIvory(text)).toBeUndefined()
})

it('reads the price of the chosen account without converting its units', () => {
  expect(quotedAmount({ points: 50, ivory_minor: 75 }, 'ivory')).toBe(75)
  expect(quotedAmount({ points: 50, ivory_minor: 75 }, 'points')).toBe(50)
  expect(quotedAmount({ points: null, ivory_minor: 75 }, 'points')).toBe(0)
})

it('distinguishes a changed price from other conflicts on both purchase endpoints', async () => {
  const calls: string[] = []
  const api = new WalletApi(new Http(async (input) => {
    calls.push(String(input))
    return Response.json({ code: 'billing_conflict', reason: calls.length === 3 ? 'invalid_state' : 'price_changed' }, { status: 409 })
  }))
  const membership = { plan_id: 'plan', account: 'ivory', expected_amount: 75 } as const
  await expect(api.buyMembership(membership, 'membership')).rejects.toMatchObject({ code: 'billing_price_changed', uncertain: false })
  await expect(api.unlockResource({ resource_id: 'resource', account: 'points', expected_amount: 50 }, 'resource')).rejects.toMatchObject({ code: 'billing_price_changed', uncertain: false })
  await expect(api.buyMembership(membership, 'membership')).rejects.toMatchObject({ code: 'billing_conflict', uncertain: false })
  expect(calls).toEqual(['/api/v1/billing/memberships', '/api/v1/billing/resource-unlocks', '/api/v1/billing/memberships'])
})

it('sends each write with the caller idempotency key and rejects responses outside the contract', async () => {
  const sent: { url: string; key: string | null; body: unknown }[] = []
  const order = { id: 'order', kind: 'topup', state: 'awaiting_payment', amount_minor: 1000, points: 0, reference: '', channel: 'demo-pay', reason: '', created_at: '2026-11-08T00:00:00Z', allocations: [], original_points: 0, original_amount_minor: 0, receipt_reference: '', failure_code: '' }
  const api = new WalletApi(new Http(async (input, init) => {
    sent.push({ url: String(input), key: new Headers(init?.headers).get('Idempotency-Key'), body: init?.body ? JSON.parse(String(init.body)) : undefined })
    return sent.length === 1 ? Response.json(order) : Response.json({ ...order, state: 'settled' })
  }))
  await expect(api.topup({ channel: 'demo-pay', amount_minor: 1000 }, 'key-1')).resolves.toMatchObject({ state: 'awaiting_payment' })
  await expect(api.refresh('order', 'key-2')).rejects.toMatchObject({ code: 'write_response_unrecognized', uncertain: true })
  expect(sent[0]).toMatchObject({ key: 'key-1', body: { channel: 'demo-pay', amount_minor: 1000 } })
  expect(sent[1]!.url).toContain('/api/v1/billing/orders/order/refresh')
  expect(sent[1]!.key).toBe('key-2')
})

it('updates payout details for the selected refund and reads back only the masked record', async () => {
  let stored: unknown = null
  const reads: string[] = []
  const masked = { method: '***', name: '***', account: '***' }
  const api = new WalletApi(new Http(async (url, init) => {
    reads.push(String(url))
    if (init?.method === 'PUT') {
      expect(new Headers(init.headers).get('Idempotency-Key')).toBe('payee-key')
      stored = JSON.parse(String(init.body))
    }
    return Response.json(masked)
  }))
  const input = { method: 'test method', name: 'Test recipient', account: 'sample account' }
  expect(await api.setPayee('refund', input, 'payee-key')).toEqual(masked)
  expect(stored).toEqual(input)
  expect(await api.payee('refund')).toEqual(masked)
  expect(reads).toEqual(Array(2).fill('/api/v1/billing/refunds/refund/payee'))
})
