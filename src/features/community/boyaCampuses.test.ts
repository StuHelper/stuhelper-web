import { expect, it, vi } from 'vitest'
import { campusChoices, singleCampus } from './boyaCampuses'
import source from './boyaCampusNames.json'

vi.mock('../../locales/zh-CN.json', () => { throw new Error('Campus identifiers must not depend on UI translations') })

it('maps upstream campus names independently of the display locale', () => {
  const shared = [source.shahe, source.xueyuanlu].join('、')
  expect(singleCampus(shared)).toBe('')
  expect(singleCampus(source.allCampuses)).toBe('')
  expect(singleCampus('  ' + source.shahe)).toBe(source.shahe)
  expect(campusChoices(new Set([shared, 'Other']), '')).toEqual([
    { name: source.xueyuanlu, key: 'xueyuanlu' },
    { name: source.shahe, key: 'shahe' },
    { name: source.hangzhou, key: 'hangzhou' },
    { name: 'Other', key: null },
  ])
})
