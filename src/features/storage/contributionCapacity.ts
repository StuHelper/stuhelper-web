import type { Contribution, ProviderCapacity } from '@stuhelper/sdk/domains/storage'
import type { DeepReadonly } from 'vue'
import { useI18n } from 'vue-i18n'

// The provider's own quota for the whole storage account, shown next to the platform ledger so
// the owner can see how much is left to contribute. Only the owner's views carry it.
export const capacityOf = (item: DeepReadonly<Contribution | { provider_capacity?: ProviderCapacity }>) => ('provider_capacity' in item ? item.provider_capacity : undefined)

export function useCapacityMessage() {
  const { t } = useI18n()
  return function capacityMessage(capacity: DeepReadonly<ProviderCapacity> | undefined) {
    if (capacity?.status === 'read_failed' && capacity.recovery) return t(`contribution.provider.recovery.${capacity.recovery}`)
    return t(`contribution.provider.status.${capacity?.status ?? 'not_read'}`)
  }
}
