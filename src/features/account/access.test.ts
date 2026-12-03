import { describe, expect, it } from 'vitest'
import type { CatalogObject } from '../academic/api'
import type { Application, Credential, Summary } from '../verification/api'
import { chooseCampus, deriveAccess, safeNext } from './access'

const summary = (campus_eligibility: boolean) => ({ campus_eligibility }) as Summary
const application = (state: Application['state']) => ({ state }) as Application
const credential = (state: Credential['state']) => ({ state }) as Credential
const school = (id: string) => ({ id }) as CatalogObject

describe('content access', () => {
  it('uses current student qualification in preference to older records', () => {
    expect(deriveAccess(summary(true), [application('rejected')], [credential('revoked')])).toBe('verified')
    expect(deriveAccess(summary(false), [], [credential('active')])).toBe('unverified')
  })
  it('allows a current teacher without a student qualification into the content area', () => {
    const teacher = { campus_eligibility: false, teacher_verified: true, identity_verified: true } as Summary
    expect(deriveAccess(teacher, [], [])).toBe('verified')
  })
  it('separates an application in progress from a lapsed qualification', () => {
    expect(deriveAccess(summary(false), [application('pending_review')], [credential('expired')])).toBe('processing')
    expect(deriveAccess(summary(false), [application('supplement_required')], [])).toBe('processing')
    expect(deriveAccess(summary(false), [application('rejected')], [credential('expired')])).toBe('expired')
    expect(deriveAccess(summary(false), [application('rejected')], [])).toBe('unverified')
  })
  it('returns only to paths inside this site', () => {
    expect(safeNext('/courses/a?tab=1')).toBe('/courses/a?tab=1')
    for (const value of ['//evil.example', '/\\evil.example', 'https://evil.example', '', undefined, ['/a']]) expect(safeNext(value)).toBe('')
  })
  it('refuses to guess the served school when several exist', () => {
    expect(() => chooseCampus([school('a')], undefined)).toThrow()
    expect(chooseCampus([school('a')], 'a').id).toBe('a')
    expect(chooseCampus([school('a'), school('b')], 'b').id).toBe('b')
    expect(() => chooseCampus([school('a'), school('b')], undefined)).toThrow()
    expect(() => chooseCampus([], undefined)).toThrow()
  })
  it('does not treat independent identity verification or revoked credentials as campus eligibility', () => {
    const withIdentity = { campus_eligibility: false, identity_verified: true, teacher_verified: false } as Summary
    expect(deriveAccess(withIdentity, [], [])).toBe('unverified')
    expect(deriveAccess(withIdentity, [], [credential('revoked')])).toBe('expired')
    expect(deriveAccess(withIdentity, [application('in_progress')], [credential('expired')])).toBe('processing')
  })
})

it('leaves student qualification unchanged when only a teacher application is pending', () => {
  const teacher = { ...application('pending_review'), kind: 'teacher' as const }
  expect(deriveAccess(summary(false), [teacher], [])).toBe('unverified')
  expect(deriveAccess(summary(false), [teacher], [credential('expired')])).toBe('expired')
})
