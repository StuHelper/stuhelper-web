<script setup lang="ts">
import { FileText, FileType2 } from 'lucide-vue-next'
import { computed } from 'vue'

const props = withDefaults(defineProps<{ filename?: string; tone?: string }>(), { filename: '', tone: 'var(--c-gray)' })
const isWordDocument = computed(() => /\.docx?$/i.test(props.filename))
</script>

<template>
  <span
    class="thumb"
    :style="{ '--c': tone }"
    aria-hidden="true"
  ><FileType2 v-if="isWordDocument" /><FileText v-else /></span>
</template>

<style scoped>
.thumb { display: grid; flex: none; place-items: center; width: 30px; height: 36px; border-radius: 7px; background: color-mix(in srgb, var(--c) 13%, transparent); color: var(--c); }
.thumb svg { width: 16px; height: 16px; }
</style>
