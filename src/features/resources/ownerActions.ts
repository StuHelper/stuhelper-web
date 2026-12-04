import type { Resource } from './api'

export type OwnerAction = 'withdraw' | 'delete'

/**
 * What the owner may do directly with a resource. A pending proposal can be taken back to a
 * draft; a resource that was never published can be deleted while it is a draft or rejected.
 * A resource with a published copy is taken down by request instead (`canRequestTakedown`).
 * The server still decides: deletion is refused when requests, grants or purchases are linked.
 */
export function ownerActions(resource: Resource): OwnerAction[] {
  if (!resource.owned || resource.state === 'blocked') return []
  if (resource.proposal?.state === 'pending') return ['withdraw']
  if (resource.state === 'draft' && !resource.current && (resource.proposal?.state === 'draft' || resource.proposal?.state === 'rejected')) return ['delete']
  return []
}

/** Only a resource with a published copy has something to take down. */
export const canRequestTakedown = (resource: Resource) => !!resource.current
