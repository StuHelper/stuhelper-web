<script setup lang="ts">
import { toRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { dimensions, type Band } from './api'
import { useRatingText } from './presentation'
import RatingIcon from './RatingIcon.vue'

// Five-level wording and drawn symbols only; exact averages are never shown.
const props = withDefaults(defineProps<{ bands: Band[]; schoolId?: string; samples?: boolean; compact?: boolean; inline?: boolean; bars?: boolean; mini?: boolean; showCourses?: boolean }>(), { schoolId: undefined, samples: true, compact: false, bars: false, mini: false, showCourses: false })
const { t, n } = useI18n()
const text = useRatingText(toRef(props, 'schoolId'))
// The meter takes the colour of the verdict. Difficulty and workload are not good or bad,
// so they share one neutral tone, as their icons do.
const meterTones = ['var(--danger)', 'var(--warning)', 'var(--c-gray)', 'var(--success)', 'var(--success)']
// The bar is one continuous length on a 0–4 scale: the server's ratio is the mean's place
// on that scale (0 for an average of the lowest rating, 1 for the highest). Older responses
// provide only the level. A short fixed stub marks the starting point in either case.
const stub = 6
function fill(band: Band | undefined) {
  const level = band?.level ?? 0
  if (level === 0) return stub
  const ratio = band?.ratio ?? (level - 1) / 4
  return stub + Math.max(0, Math.min(1, ratio)) * (100 - stub)
}
const meter = (index: number) => (['difficulty', 'workload'].includes(dimensions[index] ?? '') ? 'var(--c-indigo)' : meterTones[(props.bands[index]?.level ?? 1) - 1])
</script>

<template>
  <dl
    class="bands"
    :class="{ compact, inline, bars, mini }"
  >
    <div
      v-for="(name, index) in dimensions"
      :key="name"
      class="band"
      :title="(bars || mini) && (bands[index]?.level ?? 0) > 0 ? text(index, bands[index]?.level ?? 0) : undefined"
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
            v-if="!bars && !mini"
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
        <span
          v-if="(bars || mini) && bands[index]"
          class="band-bar"
          :style="{ '--meter': meter(index) }"
          aria-hidden="true"
        >
          <i :style="{ inlineSize: `${fill(bands[index])}%` }" />
        </span>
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
/* 条形模式用于评分卡片，迷你模式用于学期小格：每项一行，左边名称，右边分段进度条。
   等级文字只留给读屏和悬停提示，进度条的长度和颜色直接表达高低。 */
.bars { display: grid; gap: .5rem 1.5rem; grid-template-columns: repeat(auto-fill, minmax(min(100%, 15rem), 1fr)); }
.mini { display: grid; gap: .3125rem; grid-template-columns: minmax(0, 1fr); }
:is(.bars, .mini) .band, :is(.bars, .mini) .band:first-child { grid-column: auto; display: grid; grid-template-columns: 4.5em minmax(0, 1fr); align-items: center; gap: .125rem .625rem; padding: 0; background: none; box-shadow: none; }
:is(.bars, .mini) .band dt { color: var(--label-2); font-size: .8125rem; white-space: nowrap; }
:is(.bars, .mini) .band dd { display: contents; font-size: .8125rem; font-weight: 400; }
:is(.bars, .mini) .band-value { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.band-bar { display: block; height: 6px; border-radius: var(--pill); background: var(--fill-strong); overflow: hidden; }
.band-bar i { display: block; height: 100%; border-radius: inherit; background: var(--meter, var(--accent-fill)); transform-origin: left; animation: band-fill .5s var(--ease-out) both; }
[dir="rtl"] .band-bar i { transform-origin: right; }
/* 切换统计范围时进度条平滑伸缩到新长度。 */
.band-bar i { transition: inline-size .35s var(--ease-out), background-color .35s; }
.bars .band small { grid-column: 2; font-size: .6875rem; }
.mini .band dt { font-size: .75rem; }
.mini .band-bar { height: 4px; background: var(--surface); }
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
