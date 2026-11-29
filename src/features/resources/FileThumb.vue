<script setup lang="ts">
import { FileText, FileType2 } from 'lucide-vue-next'
import { computed } from 'vue'
import { categoryTone } from './categoryTone'

// A small page-shaped mark for one file: an icon, the file extension and the tint of its
// category (the seed), the same mapping the category filter uses.
const props = withDefaults(defineProps<{ filename?: string; seed?: string; small?: boolean; compact?: boolean }>(), { filename: '', seed: '', small: false, compact: false })
const extension = computed(() => (props.filename.includes('.') ? props.filename.split('.').at(-1) ?? '' : '').slice(0, 5))
const tint = computed(() => categoryTone(props.seed || undefined))
</script>

<template>
  <span
    class="thumb"
    :class="{ small, compact }"
    :style="{ '--c': tint }"
    aria-hidden="true"
  ><FileType2 v-if="['doc', 'docx'].includes(extension.toLowerCase())" /><FileText v-else /><i v-if="extension">{{ extension }}</i></span>
</template>

<style scoped>
.thumb { position: relative; display: grid; flex: none; justify-items: center; align-content: center; gap: 1px; width: 52px; height: 64px; border-radius: 10px; background: color-mix(in srgb, var(--c) 13%, transparent); color: var(--c); }
.thumb svg { width: 22px; height: 22px; }
.thumb i { color: color-mix(in srgb, var(--c) 62%, var(--label)); font-size: .625rem; font-style: normal; font-weight: 700; text-transform: uppercase; }
.thumb.small { width: 38px; height: 46px; border-radius: 8px; }
.thumb.small svg { width: 18px; height: 18px; }
.thumb.small i { font-size: .5625rem; }
/* In a list row the mark is a 30px tile; the file type is already written in the row's details. */
.thumb.compact { width: 30px; height: 36px; border-radius: 7px; }
.thumb.compact svg { width: 16px; height: 16px; }
.thumb.compact i { display: none; }
@media (max-width: 640px) { .thumb:not(.compact) { width: 38px; height: 48px; } .thumb svg { width: 18px; height: 18px; } }
</style>
