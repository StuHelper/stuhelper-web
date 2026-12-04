import { expect, it } from 'vitest'
import type { Resource, Version } from './api'
import { canRequestTakedown, ownerActions } from './ownerActions'

const version = (state: Version['state']) => ({ state }) as Version
const resource = (over: Partial<Resource>) => ({ id: 'r', revision: 1, state: 'draft', owned: true, download_allowed: false, access_reason: 'not_published', ...over }) as Resource

it('offers withdrawing a pending proposal, published copy or not', () => {
  expect(ownerActions(resource({ proposal: version('pending') }))).toEqual(['withdraw'])
  expect(ownerActions(resource({ state: 'published', current: version('published'), proposal: version('pending') }))).toEqual(['withdraw'])
})

it('offers deleting only a never-published draft or rejected resource', () => {
  expect(ownerActions(resource({ proposal: version('draft') }))).toEqual(['delete'])
  expect(ownerActions(resource({ proposal: version('rejected') }))).toEqual(['delete'])
  expect(ownerActions(resource({ state: 'published', current: version('published'), proposal: version('draft') }))).toEqual([])
  expect(ownerActions(resource({ proposal: version('approved') }))).toEqual([])
})

it('offers nothing on another user’s resource', () => {
  expect(ownerActions(resource({ owned: false, proposal: version('pending') }))).toEqual([])
})

it('offers neither direct action while the resource is blocked', () => {
  expect(ownerActions(resource({ state: 'blocked', proposal: version('pending') }))).toEqual([])
  expect(ownerActions(resource({ state: 'blocked', proposal: version('draft') }))).toEqual([])
  expect(ownerActions(resource({ state: 'blocked', proposal: version('rejected') }))).toEqual([])
})

it('asks for a takedown only when a published copy exists', () => {
  expect(canRequestTakedown(resource({ proposal: version('pending') }))).toBe(false)
  expect(canRequestTakedown(resource({ state: 'published', current: version('published') }))).toBe(true)
})
