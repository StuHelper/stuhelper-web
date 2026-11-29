<script setup lang="ts" generic="T extends string">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

// Segmented control following the WAI-ARIA tabs pattern with automatic
// activation. The thumb is measured so it can slide between labels of any length.
const props = withDefaults(defineProps<{ tabs: { value: T; label: string }[]; label: string; idPrefix: string; panelId?: string }>(), { panelId: undefined })
const model = defineModel<T>({ required: true })
const root = ref<HTMLElement>()
const buttons = ref<HTMLButtonElement[]>([])
const thumb = ref({ width: 0, offset: 0 })
const sliding = ref(false)
// Edge fades say that more tabs sit past the visible end of a bar that is wider than its space.
const fadeStart = ref(false)
const fadeEnd = ref(false)
function edges() {
  const el = root.value
  if (!el) return
  const offset = Math.abs(el.scrollLeft)
  fadeStart.value = offset > 2
  fadeEnd.value = offset + el.clientWidth < el.scrollWidth - 2
}
let observer: ResizeObserver | undefined

function measure() {
  const index = props.tabs.findIndex((tab) => tab.value === model.value)
  const button = buttons.value[index]
  if (!button || !root.value) return
  thumb.value = { width: button.offsetWidth, offset: button.offsetLeft }
  // Keep the selected tab visible by scrolling the bar only, never the page.
  const bar = root.value.getBoundingClientRect()
  const box = button.getBoundingClientRect()
  // The fade covers 24px at each edge, so the selected tab is kept clear of it.
  if (box.left < bar.left + 24) root.value.scrollLeft -= bar.left + 24 - box.left
  else if (box.right > bar.right - 24) root.value.scrollLeft += box.right - (bar.right - 24)
  edges()
}

function move(event: KeyboardEvent, index: number) {
  const count = props.tabs.length
  const rtl = document.documentElement.dir === 'rtl'
  const forward = rtl ? 'ArrowLeft' : 'ArrowRight'
  const backward = rtl ? 'ArrowRight' : 'ArrowLeft'
  let next = -1
  if (event.key === forward) next = (index + 1) % count
  else if (event.key === backward) next = (index - 1 + count) % count
  else if (event.key === 'Home') next = 0
  else if (event.key === 'End') next = count - 1
  if (next < 0) return
  event.preventDefault()
  const tab = props.tabs[next]
  if (tab) model.value = tab.value
  buttons.value[next]?.focus()
}

// 只有切换选项时滑动。字体或内容变化引起的重新测量直接到位。
watch(model, () => { sliding.value = true; window.setTimeout(() => { sliding.value = false }, 450) })
watch([model, () => props.tabs], () => void nextTick(measure))
onMounted(() => {
  measure()
  observer = new ResizeObserver(measure)
  if (root.value) observer.observe(root.value)
  // A label can settle after mount, for example when a font loads, without resizing the bar.
  for (const button of buttons.value) observer.observe(button)
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div
    ref="root"
    class="tabs"
    :class="{ 'fade-start': fadeStart, 'fade-end': fadeEnd }"
    role="tablist"
    :aria-label="label"
    @scroll.passive="edges"
  >
    <span
      v-show="thumb.width"
      class="tab-thumb"
      aria-hidden="true"
      :style="{ width: `${thumb.width}px`, insetInlineStart: 'auto', left: 0, transform: `translateX(${thumb.offset}px)`, transition: sliding ? undefined : 'none' }"
    />
    <button
      v-for="(tab, index) in tabs"
      :id="`${idPrefix}-tab-${tab.value}`"
      :key="tab.value"
      ref="buttons"
      class="tab"
      role="tab"
      type="button"
      :aria-selected="model === tab.value"
      :aria-controls="panelId ?? `${idPrefix}-panel`"
      :tabindex="model === tab.value ? 0 : -1"
      @click="model = tab.value"
      @keydown="move($event, index)"
    >
      {{ tab.label }}
    </button>
  </div>
</template>
