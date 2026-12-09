<script setup lang="ts">
import { computed } from 'vue'
import { watermarkImage } from '../../shared/protection'

const props = withDefaults(defineProps<{
  code?: string
  enabled?: boolean
  opacity?: number
}>(), {
  code: '',
  enabled: true,
  opacity: 0.13,
})

const backgroundImage = computed(() => (props.enabled && props.code ? watermarkImage(props.code, props.opacity) : 'none'))
</script>

<template>
  <div
    v-if="enabled && code"
    class="review-watermark"
    aria-hidden="true"
    :style="{ backgroundImage }"
  />
</template>

<style scoped>
.review-watermark {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background-repeat: repeat;
  z-index: 1;
}
@media print {
  .review-watermark {
    display: none;
  }
}
</style>
