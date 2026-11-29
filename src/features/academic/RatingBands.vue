<script setup lang="ts">
import { toRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { dimensions, type Band } from './api'
import { useRatingText } from './presentation'
import RatingIcon from './RatingIcon.vue'

// Five-level wording and drawn symbols only; exact averages are never shown.
const props = withDefaults(defineProps<{ bands: Band[]; schoolId?: string; samples?: boolean; compact?: boolean; inline?: boolean; bars?: boolean; showCourses?: boolean }>(), { schoolId: undefined, samples: true, compact: false, bars: false, showCourses: false })
const { t, n } = useI18n()
const text = useRatingText(toRef(props, 'schoolId'))
// The meter takes the colour of the verdict. Difficulty and workload are not good or bad,
// so they share one neutral tone, as their icons do.
const meterTones = ['var(--danger)', 'var(--warning)', 'var(--c-gray)', 'var(--success)', 'var(--success)']
const meter = (index: number) => (['difficulty', 'workload'].includes(dimensions[index] ?? '') ? 'var(--c-indigo)' : meterTones[(props.bands[index]?.level ?? 1) - 1])
</script>

<template>
  <dl
    class="bands"
    :class="{ compact, inline, bars }"
  >
    <div
      v-for="(name, index) in dimensions"
      :key="name"
      class="band"
    >
      <dt>{{ text(index, 0) }}</dt>
      <dd>
        <template v-if="(bands[index]?.level ?? 0) > 0">
          <span
            class="band-value"
            :title="text(index, bands[index]?.level ?? 0)"
          >
            <RatingIcon
              :dimension="index"
              :level="bands[index]?.level ?? 0"
            />
            <span class="band-word">{{ text(index, bands[index]?.level ?? 0) }}</span>
          </span>
          <span
            class="band-meter"
            :style="{ '--meter': meter(index) }"
            aria-hidden="true"
          >
            <i
              v-for="level in 5"
              :key="level"
              :class="{ on: level <= (bands[index]?.level ?? 0) }"
            />
          </span>
        </template>
        <span
          v-else
          class="muted"
        >{{ t('academic.ratings.insufficient') }}</span>
        <small
          v-if="samples"
          class="subtle"
        >{{ showCourses ? t('academic.ratings.samples', { samples: n(bands[index]?.samples ?? 0), courses: n(bands[index]?.courses ?? 0) }) : t('academic.ratings.samplesOnly', { samples: n(bands[index]?.samples ?? 0) }) }}</small>
      </dd>
    </div>
  </dl>
</template>

<style scoped>
.bands { display: grid; gap: .625rem; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.band:first-child { grid-column: 1 / -1; }
@media (min-width: 720px) { .bands { grid-template-columns: repeat(5, minmax(0, 1fr)); } .band:first-child { grid-column: auto; } }
.band { display: grid; gap: .375rem; padding: .875rem 1rem; border-radius: var(--radius); background: var(--surface); box-shadow: var(--shadow-card); }
.band dt { color: var(--label-3); font-size: .8125rem; }
.band dd { display: grid; gap: .375rem; font-weight: 600; }
.band-value { display: flex; align-items: center; gap: .375rem; }
.band-meter { display: grid; grid-template-columns: repeat(5, 1fr); gap: 3px; }
.band-meter i { height: 4px; border-radius: var(--pill); background: var(--fill-strong); transition: background-color .3s; }
.band-meter i.on { background: var(--meter, var(--accent-fill)); }
/* Lit segments fill one after another when the ratings appear. */
.band-meter i.on { transform-origin: left; animation: band-fill .5s var(--ease-out) both; }
[dir="rtl"] .band-meter i.on { transform-origin: right; }
.band-meter i:nth-child(2) { animation-delay: .06s; }
.band-meter i:nth-child(3) { animation-delay: .12s; }
.band-meter i:nth-child(4) { animation-delay: .18s; }
.band-meter i:nth-child(5) { animation-delay: .24s; }
@keyframes band-fill { from { transform: scaleX(0); opacity: .3; } }
.band small { font-weight: 400; }
.compact { gap: .375rem; }
.compact .band { gap: .25rem; padding: .5rem .75rem; background: var(--fill); box-shadow: none; border-radius: var(--radius-sm); }
.compact .band-meter { display: none; }
/* 条形模式用于评分卡片：两列，每项一行名称和结论，下面一条细进度条。 */
.bars { display: grid; gap: .625rem 1.5rem; grid-template-columns: repeat(auto-fill, minmax(min(100%, 13rem), 1fr)); }
.bars .band, .bars .band:first-child { grid-column: auto; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: .25rem .5rem; padding: 0; background: none; box-shadow: none; }
.bars .band dt { color: var(--label-2); font-size: .8125rem; }
.bars .band dd { display: contents; font-size: .8125rem; font-weight: 550; }
.bars .band-value { justify-self: end; gap: .25rem; }
.bars .band-meter { grid-column: 1 / -1; gap: 2px; }
.bars .band-meter i { height: 5px; }
.bars .band small { grid-column: 1 / -1; margin-block-start: -.125rem; font-size: .6875rem; }
.bars :deep(svg) { width: .9375rem; height: .9375rem; }
/* 行内模式用于评价卡片：五项排成紧凑标签。 */
.inline { display: flex; flex-wrap: wrap; gap: .25rem .875rem; }
.inline .band { display: flex; align-items: center; gap: .375rem; padding: 0; background: none; box-shadow: none; }
.inline .band dt { font-size: .75rem; }
.inline .band dd { font-size: .8125rem; font-weight: 550; }
.inline .band-meter { display: none; }
.inline :deep(svg) { width: .9375rem; height: .9375rem; }
/* 窄的评价卡片里只留名称和图标，等级文字仍可被读屏读出，悬停时显示。 */
.inline { container-type: inline-size; }
@container (max-width: 30rem) {
  .inline { gap: .25rem .625rem; }
  .inline .band { gap: .1875rem; }
  .inline .band dt { font-size: .6875rem; }
  .inline .band-word { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
}
</style>
