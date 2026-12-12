import { ApiError } from '../../shared/api/errors'
import { subjectAddressPath } from './paths'

interface Resolution {
  object: { id: string; kind: string; canonical_id?: string | null; address_id?: string | null }
}

interface SubjectDirectory {
  resolution(id: string, signal: AbortSignal): Promise<Resolution>
  address(kind: 'course' | 'teacher', address: string, signal: AbortSignal): Promise<Resolution>
}

export async function resolveSubjectAddress(
  { kind, address, reference }: { kind: 'course' | 'teacher'; address: string; reference?: boolean },
  api: SubjectDirectory,
  signal: AbortSignal,
) {
  const { object } = reference ? await api.resolution(address, signal) : await api.address(kind, address, signal)
  signal.throwIfAborted()
  if (object.kind !== kind) throw new ApiError('not_found')
  const id = object.canonical_id || object.id
  const current = object.address_id
  const path = current && (reference || current !== address) ? subjectAddressPath(kind, current) : undefined
  return { id, path }
}
