<script setup lang="ts">
import { Bookmark, Flame, MessagesSquare, Scale } from 'lucide-vue-next'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { useEdgeFade } from '../../shared/composables/edgeFade'
import { useLinkAvailable } from '../../shared/capabilities'

const { t } = useI18n()
const available = useLinkAvailable()
const shortcutRow = ref<HTMLElement>()
const shortcutFade = useEdgeFade(shortcutRow)
const shortcuts = [
  { to: '/community', title: 'nav.community', icon: MessagesSquare, tile: 'var(--c-indigo)' },
  { to: '/popular', title: 'search.popular.title', icon: Flame, tile: 'var(--c-orange)' },
  { to: '/compare', title: 'search.compare.title', icon: Scale, tile: 'var(--c-indigo)' },
  { to: '/me/favorites', title: 'browse.favorites', icon: Bookmark, tile: 'var(--c-pink)' },
] as const
const visible = computed(() => shortcuts.filter(entry => available(entry.to)))
</script>

<template>
  <nav
    v-if="visible.length"
    ref="shortcutRow"
    class="shortcuts"
    :class="{ 'fade-start': shortcutFade.start.value, 'fade-end': shortcutFade.end.value }"
    :aria-label="t('browse.shortcuts')"
    @scroll.passive="shortcutFade.measure"
  >
    <RouterLink
      v-for="s in visible"
      :key="s.to"
      :to="s.to"
      class="shortcut"
      :class="{ 'phone-only': s.to === '/community' || s.to === '/compare' }"
    >
      <span
        class="icon-tile"
        :style="{ '--tile': s.tile }"
      ><component
        :is="s.icon"
        aria-hidden="true"
      /></span>{{ t(s.title) }}
    </RouterLink>
  </nav>
</template>

<style scoped>
.shortcuts { display: flex; gap: .5rem; overflow-x: auto; margin-block: calc(-1 * clamp(.25rem, 1vw, .625rem)) 0; padding-block: 2px; scrollbar-width: none; }
.shortcut { display: inline-flex; flex: none; align-items: center; gap: .5rem; padding: .375rem .875rem .375rem .375rem; border-radius: var(--pill); background: var(--surface); box-shadow: var(--shadow-card); color: var(--label); font-size: .875rem; font-weight: 500; transition: transform .35s var(--spring); }
.shortcut:hover { text-decoration: none; transform: translateY(-1px); }
.shortcut .icon-tile { width: 26px; height: 26px; border-radius: 50%; }
.shortcut .icon-tile svg { width: 15px; height: 15px; }
/* Shortcuts scroll sideways on phones; the edge that hides more entries fades out. */
.shortcuts { --fade-start: right; --fade-end: left; }
.shortcuts:dir(rtl) { --fade-start: left; --fade-end: right; }
.shortcuts.fade-end { mask-image: linear-gradient(to var(--fade-end), transparent, #000 24px); }
.shortcuts.fade-start { mask-image: linear-gradient(to var(--fade-start), transparent, #000 24px); }
.shortcuts.fade-start.fade-end { mask-image: linear-gradient(to var(--fade-end), transparent, #000 24px, #000 calc(100% - 24px), transparent); }
@media (min-width: 761px) {
  .phone-only, .shortcuts:not(:has(.shortcut:not(.phone-only))) { display: none; }
}
@media (max-width: 760px) {
  .shortcut { min-height: 40px; }
}
</style>
