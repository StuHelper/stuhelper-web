export interface Addressable { id: string; address_id?: string | null }

function subjectPrefix(kind: 'course' | 'teacher'): string {
  return kind === 'course' ? '/courses' : '/teachers'
}

export function subjectAddressPath(kind: 'course' | 'teacher', address: string): string {
  return `${subjectPrefix(kind)}/${encodeURIComponent(address)}`
}

export function subjectPath(kind: 'course' | 'teacher', target: Addressable | string): string {
  if (typeof target !== 'string' && target.address_id) return subjectAddressPath(kind, target.address_id)
  const id = typeof target === 'string' ? target : target.id
  return `${subjectPrefix(kind)}/id/${encodeURIComponent(id)}`
}
export const coursePath = (target: Addressable | string) => subjectPath('course', target)
export const teacherPath = (target: Addressable | string) => subjectPath('teacher', target)
