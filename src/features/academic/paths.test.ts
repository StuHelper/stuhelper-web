import { describe, expect, it } from 'vitest'
import { coursePath, subjectAddressPath, teacherPath } from './paths'

describe('catalog links', () => {
  it('separates published addresses from opaque API references', () => {
    const courseReference = 'cat-v1:buaa:course:75b60e947182305dfdbb6239131a4130'
    const teacherReference = 'cat-v1:buaa:teacher:8dfb70a028e527bab61067773e9b2a59'
    const teacherAddress = 'teacher-7f530108751b4431a5e98ae47a388314'
    expect(coursePath({ id: courseReference, address_id: 'CS101' })).toBe('/courses/CS101')
    expect(teacherPath({ id: teacherReference, address_id: teacherAddress })).toBe(`/teachers/${teacherAddress}`)
    expect(coursePath(courseReference)).toBe(`/courses/id/${encodeURIComponent(courseReference)}`)
    expect(teacherPath({ id: teacherReference })).toBe(`/teachers/id/${encodeURIComponent(teacherReference)}`)
    expect(subjectAddressPath('course', 'OLD101')).toBe('/courses/OLD101')
  })
})
