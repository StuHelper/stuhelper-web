<script setup lang="ts">
import { useI18n } from 'vue-i18n'

defineProps<{ choices: { id: string; name: string }[] }>()
const selected = defineModel<string>()
const { t } = useI18n()
</script>

<template>
  <div
    class="row teacher-choices"
    role="group"
    :aria-label="t('resources.editor.ownTeachers')"
  >
    <span class="subtle small">{{ t('resources.editor.ownTeachers') }}</span>
    <button
      v-for="choice in choices"
      :key="choice.id"
      class="chip"
      type="button"
      :aria-pressed="selected === choice.id"
      @click="selected = selected === choice.id ? '' : choice.id"
    >
      {{ choice.name }}
    </button>
  </div>
</template>

<style scoped>
.teacher-choices { flex-wrap: wrap; gap: .375rem; }
.chip { min-height: 32px; padding: .25rem .75rem; border: 0; border-radius: var(--pill); background: var(--fill); color: var(--label-2); font: inherit; font-size: .8125rem; cursor: pointer; }
.chip[aria-pressed="true"] { background: var(--button-fill); color: var(--on-accent); font-weight: 550; }
</style>
