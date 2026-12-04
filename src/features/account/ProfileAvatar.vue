<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { segment } from '../../shared/api/http'

const props = defineProps<{ id: string; nickname: string; version?: string }>()
const src = computed(() => props.version ? `/api/v1/profiles/${segment(props.id)}/avatar` : '')
const failed = ref(false)
watch(() => [props.id, props.version], () => { failed.value = false })
</script>

<template>
  <img
    v-if="src && !failed"
    :key="`${id}/${version}`"
    class="avatar"
    :src="src"
    alt=""
    @error="failed = true"
  >
  <span
    v-else
    class="avatar"
    aria-hidden="true"
  >{{ [...nickname][0] ?? '?' }}</span>
</template>
