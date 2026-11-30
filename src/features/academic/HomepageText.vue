<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { contactMarker } from './teacherHomepage'

const props = defineProps<{ text: string; revealing?: boolean; plain?: boolean }>()
const emit = defineEmits<{ reveal: [] }>()
const { t } = useI18n()

type Part = { text: string; href?: string; contact?: true }
// Preserve source text. Only a whole HTTP(S) address can become an anchor.
function linked(source: string): Part[] {
  return source.split(/(https?:\/\/[^\s<>"'，。；、（）]+)/giu).map((text, index, chunks) => {
    const prefix = chunks[index - 1] ?? ''
    const labeled = /(?:^|\n)\s*(?:主页|个人主页|个人网站|homepage|personal homepage|website|personal website)\s*[:：]\s*$/iu.test(prefix)
    if (text.includes(contactMarker) || index % 2 === 0 || (!labeled && /[\w/:=@?&%#-]$/u.test(prefix))) return { text }
    try {
      const url = new URL(text)
      if (url.hostname && !url.username && !url.password && !text.includes('\\') && ['http:', 'https:'].includes(url.protocol)) return { text, href: url.href }
    } catch { /* Malformed source text remains readable. */ }
    return { text }
  })
}
// A hidden contact becomes a button at its own place in the text.
const parts = computed(() => (props.plain ? [{ text: props.text }] : linked(props.text)).flatMap((part): Part[] => {
  if (!part.text.includes(contactMarker)) return [part]
  return part.text.split(contactMarker).flatMap((text, index) => [
    ...(index ? [{ text: '', contact: true as const }] : []),
    { text },
  ])
}))
</script>

<template>
  <template
    v-for="(part, index) in parts"
    :key="index"
  >
    <button
      v-if="part.contact"
      class="contact-reveal"
      type="button"
      :disabled="revealing"
      :aria-busy="revealing || undefined"
      @click="emit('reveal')"
    >
      {{ t('teacherHomepage.showContacts') }}
    </button>
    <a
      v-else-if="part.href"
      :href="part.href"
      target="_blank"
      rel="noopener noreferrer"
      referrerpolicy="no-referrer"
    >{{ part.text }}</a>
    <template v-else>
      {{ part.text }}
    </template>
  </template>
</template>

<style scoped>
/* Inside running text the button keeps the line height: a soft capsule, no dashed outline, so it
   no longer reads as both a link and a chip. The facts list styles it as a full button. */
.contact-reveal {
  display: inline;
  padding: 0 .5em;
  border: 0;
  border-radius: var(--pill);
  background: var(--accent-soft);
  color: var(--accent);
  font: inherit;
  font-weight: 550;
  cursor: pointer;
}
.contact-reveal:disabled { cursor: progress; opacity: .7; }
.contact-reveal:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
</style>
