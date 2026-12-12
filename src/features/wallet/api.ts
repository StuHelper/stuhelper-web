import type { components, operations } from '@stuhelper/sdk/generated/billing'
import { ApiError } from '../../shared/api/errors'
import { segment, type Http } from '../../shared/api/http'
import { arrayValidator, objectValidator } from '../../shared/api/schema'
import { useHttp } from '../../shared/session'

type Schemas = components['schemas']
export type Wallet = Schemas['Wallet']
export type Entry = Schemas['Entry']
export type Payee = Schemas['Payee']
export type Order = Schemas['Order']
export type Channel = Schemas['Channel']
export type Offer = Schemas['Offer']
export type ResourcePrice = Schemas['ResourcePrice']
export type Membership = Schemas['Membership']
export type Reward = Schemas['Reward']
export type RewardRule = Schemas['RewardRulePage']['items'][number]
// The contract adds an anyOf requiring at least one price; the full shape is the member carrying an id.
export type Plan = Extract<Schemas['PublicMembershipPlan'], { id: string }>
export type PayAccount = 'points' | 'ivory'
export type UnlockQuote = operations['unlockResource']['requestBody']['content']['application/json']
type MembershipQuote = operations['buyMembership']['requestBody']['content']['application/json']

const parsePlan = objectValidator<Plan>(['id'], (plan) => {
  const pts = typeof plan.points === 'number' && plan.points >= 1
  const iv = typeof plan.ivory_minor === 'number' && plan.ivory_minor >= 1
  return pts || iv
})

const orderStates = new Set<Order['state']>([
  'submitted', 'processing', 'succeeded', 'failed', 'rejected', 'awaiting_details',
  'awaiting_manual', 'awaiting_payment', 'expired', 'cancelled', 'needs_review',
  'review_query_pending', 'paid', 'fulfilled', 'refunded',
])

const parse = {
  payee: objectValidator<Payee>([]),
  wallet: objectValidator<Wallet>(['points', 'ivory_minor']),
  ledger: objectValidator<Schemas['LedgerPage']>(['items']),
  orders: objectValidator<Schemas['OrderPage']>(['items']),
  order: objectValidator<Order>(['id', 'kind', 'state'], (o) => orderStates.has(o.state)),
  rewards: objectValidator<Schemas['RewardPage']>(['items']),
  rewardRules: objectValidator<Schemas['RewardRulePage']>(['items']),
  channels: objectValidator<Schemas['ChannelList']>(['items']),
  offers: objectValidator<Schemas['OfferList']>(['items']),
  price: objectValidator<ResourcePrice>([]),
  memberships: arrayValidator(objectValidator<Membership>(['plan_id', 'valid_from'])),
  plans: arrayValidator(parsePlan),
}

/** Order states that will not change any more. */
export const finalStates: Order['state'][] = ['succeeded', 'failed', 'rejected', 'expired', 'cancelled', 'fulfilled', 'refunded']

/**
 * The caller's points and Ivory. Ivory amounts are in minor units (0.01 Ivory); a CNY top-up
 * credits 1 Ivory per 1 CNY. Points are whole numbers and may carry an expiry per lot.
 */
export class WalletApi {
  constructor(private readonly http: Http) {}

  wallet(signal?: AbortSignal) {
    return this.http.json('/api/v1/billing/wallet', parse.wallet, { signal })
  }

  ledger(after: string, signal?: AbortSignal) {
    return this.http.json('/api/v1/billing/ledger', parse.ledger, { query: { after, limit: 30 }, signal })
  }

  orders(after: string, signal?: AbortSignal) {
    return this.http.json('/api/v1/billing/orders', parse.orders, { query: { after, limit: 30 }, signal })
  }

  order(id: string, signal?: AbortSignal) {
    return this.http.json(`/api/v1/billing/orders/${segment(id)}`, parse.order, { signal })
  }

  rewards(after: string, signal?: AbortSignal) {
    return this.http.json('/api/v1/billing/rewards', parse.rewards, { query: { after, limit: 30 }, signal })
  }

  rewardRules(after: string, signal?: AbortSignal) {
    return this.http.json('/api/v1/billing/reward-rules', parse.rewardRules, { query: { after, limit: 30 }, signal })
  }

  channels(signal?: AbortSignal) {
    return this.http.json('/api/v1/billing/channels', parse.channels, { signal })
  }

  offers(signal?: AbortSignal) {
    return this.http.json('/api/v1/billing/offers', parse.offers, { signal })
  }

  topup(body: { channel: string; amount_minor: number }, key: string) {
    return this.http.json('/api/v1/billing/topups', parse.order, { method: 'POST', body, key })
  }

  purchase(body: { offer_id: string; version: number }, key: string) {
    return this.http.json('/api/v1/billing/purchases', parse.order, { method: 'POST', body, key })
  }

  refund(body: Schemas['RefundInput'], key: string) {
    return this.http.json('/api/v1/billing/refunds', parse.order, { method: 'POST', body, key })
  }

  cancelRefund(id: string, key: string) {
    return this.http.json(`/api/v1/billing/refunds/${segment(id)}/cancel`, parse.order, { method: 'POST', key })
  }

  payee(id: string, signal?: AbortSignal) {
    return this.http.json(`/api/v1/billing/refunds/${segment(id)}/payee`, parse.payee, { signal })
  }

  setPayee(id: string, body: Payee, key: string) {
    return this.http.json(`/api/v1/billing/refunds/${segment(id)}/payee`, parse.payee, { method: 'PUT', body, key })
  }

  receipt(id: string, body: { receipt_reference: string }, key: string) {
    return this.http.json(`/api/v1/billing/refunds/${segment(id)}/receipt`, parse.order, { method: 'POST', body, key })
  }

  /** Ask the payment provider for the current result. Only a confirmed payment credits Ivory. */
  refresh(id: string, key: string, signal?: AbortSignal) {
    return this.http.json(`/api/v1/billing/orders/${segment(id)}/refresh`, parse.order, { method: 'POST', key, signal })
  }

  /** Price of a restricted resource; either price may be absent when that account is not accepted. */
  resourcePrice(id: string, signal?: AbortSignal) {
    return this.http.json(`/api/v1/billing/resource-prices/${segment(id)}`, parse.price, { signal })
  }

  /**
   * Pay for a resource. A paid order still waits for the resources module to grant
   * access; it ends as fulfilled, or refunded to the same account when the resource
   * can no longer be delivered.
   */
  unlockResource(body: UnlockQuote, key: string) {
    return this.buyQuoted('/api/v1/billing/resource-unlocks', body, key)
  }

  /** Plans on sale. Only enabled plans with at least one price are listed. */
  plans(signal?: AbortSignal) {
    return this.http.json('/api/v1/billing/membership-plans', parse.plans, { query: { limit: 100 }, signal })
  }

  /** Buy or renew a plan; renewing the same plan extends it from its current end. */
  buyMembership(body: MembershipQuote, key: string) {
    return this.buyQuoted('/api/v1/billing/memberships', body, key)
  }

  memberships(signal?: AbortSignal) {
    return this.http.json('/api/v1/billing/memberships', parse.memberships, { signal })
  }

  cancel(id: string, key: string) {
    return this.http.json(`/api/v1/billing/orders/${segment(id)}/cancel`, parse.order, { method: 'POST', key })
  }

  private async buyQuoted(path: string, body: UnlockQuote | MembershipQuote, key: string) {
    try {
      return await this.http.json(path, parse.order, { method: 'POST', body, key })
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409 && failure.details?.reason === 'price_changed') {
        throw new ApiError('billing_price_changed', false, 409)
      }
      throw failure
    }
  }
}

export function useWalletApi() {
  return new WalletApi(useHttp())
}

/** Minor units to a decimal string with two places, without floating-point rounding. */
export function minorText(minor: number) {
  const sign = minor < 0 ? '-' : ''
  const value = Math.abs(minor)
  return `${sign}${Math.trunc(value / 100)}.${String(value % 100).padStart(2, '0')}`
}

/** A typed Ivory amount with up to two decimals, in minor units; undefined when it is not one. */
export function parseIvory(text: string) {
  const match = /^(\d{1,13})(?:[.,](\d{1,2}))?$/.exec(text.trim())
  if (!match) return undefined
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
}

export function quotedAmount(price: { points?: number | null; ivory_minor?: number | null } | undefined, account: PayAccount) {
  return account === 'points' ? price?.points ?? 0 : price?.ivory_minor ?? 0
}
