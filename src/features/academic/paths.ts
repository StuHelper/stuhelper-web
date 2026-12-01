/**
 * Page paths of courses and teachers. A page is addressed by the short address the catalog
 * assigns (`address_id`, such as a course code or a five-digit teacher number). An object
 * known only by its internal id still links by that id; the page resolves it and shows the
 * short address. Favorites and other references keep the internal id. Reviews and replies
 * use the 12-character case-sensitive public ID that the Reviews API returns, unchanged.
 */
export interface Addressable { id: string; address_id?: string | null }

export function subjectPath(kind: 'course' | 'teacher', target: Addressable | string): string {
  const address = typeof target === 'string' ? target : target.address_id || target.id
  return `/${kind === 'course' ? 'courses' : 'teachers'}/${encodeURIComponent(address)}`
}
export const coursePath = (target: Addressable | string) => subjectPath('course', target)
export const teacherPath = (target: Addressable | string) => subjectPath('teacher', target)
