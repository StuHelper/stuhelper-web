// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { createApp } from 'vue'
import { i18n } from '../../app/i18n'
import RatingBands from './RatingBands.vue'

it('uses the level for legacy ratings and retains the fixed starting mark', () => {
  const root = document.createElement('div')
  const app = createApp(RatingBands, {
    bars: true,
    bands: [
      { level: 4, samples: 6, courses: 1 },
      { level: 4, samples: 6, courses: 1, ratio: 0 },
      { level: 0, samples: 0, courses: 0 },
    ],
  }).use(i18n)
  app.mount(root)
  try {
    const bands = root.querySelectorAll('.band')
    const fills = Array.from(bands, band => band.querySelector<HTMLElement>('.band-bar i')?.style.inlineSize)
    expect(fills).toEqual(['76.5%', '6%', '6%', undefined, undefined])
    expect(bands[2]?.textContent).toContain(i18n.global.t('academic.ratings.insufficient'))
  } finally {
    app.unmount()
  }
})
