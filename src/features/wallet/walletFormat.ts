import { useFormat } from '../../app/i18n'
import { finalStates, minorText, type Order } from './api'

export function useWalletFormat() {
  const format = useFormat()
  const ivory = (minor: number) => format.value.number(minorText(minor), { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const cny = (minor: number) => format.value.currency(minorText(minor), 'CNY')
  const points = (value: number) => format.value.number(value)
  return { format, ivory, points, cny }
}

export const stateTone = (state: Order['state']) => (state === 'succeeded' || state === 'fulfilled' ? 'success' : state === 'failed' || state === 'rejected' ? 'danger' : state === 'needs_review' || state === 'review_query_pending' ? 'warning' : finalStates.includes(state) ? 'neutral' : 'info')

export const refundableAmount = (order?: Order) => order?.refundable_amount_minor ?? 0
