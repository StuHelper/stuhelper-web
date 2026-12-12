<script setup lang="ts">
import { useQueryClient } from '@tanstack/vue-query'
import { Bookmark, BookmarkCheck } from 'lucide-vue-next'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorCode } from '../../shared/api/errors'
import { feature, useCapabilities } from '../../shared/capabilities'
import { queryKeys, useQueryScope } from '../../shared/query'
import { useSession } from '../../shared/session'
import { toast } from '../../shared/ui/toast'
import { useErrorText } from '../../shared/ui/messages'
import { useFavoritesApi, type Favorite, type FavoriteKind } from './api'
import { favoriteFailed, favoriteGeneration, favoriteOf, moveTarget, rememberFavorite, requestFavorite } from './state'

defineOptions({ inheritAttrs: false })

// Saves or removes one course, teacher or resource. The state comes from one batched
// lookup per kind; while it is unknown the button stays disabled instead of guessing.
// `quiet` is for rows of a list, where the mark has no surface until it is pointed at or switched on.
const props = defineProps<{ kind: FavoriteKind; id: string; text?: boolean; quiet?: boolean; inlineMove?: boolean }>()
const emit = defineEmits<{ moving: [] }>()
const { t } = useI18n()
const errorText = useErrorText()
const api = useFavoritesApi()
const queryClient = useQueryClient()
const scope = useQueryScope()
const session = useSession()
const capabilities = useCapabilities()
const enabled = computed(() => capabilities.has(feature.favorites))
const busy = ref(false)
const pop = ref(false)
const current = computed(() => favoriteOf(props.kind, props.id))
const failed = computed(() => favoriteFailed(props.kind, props.id))
const on = computed(() => !!current.value)
const signedIn = computed(() => session.state.value === 'member')

watch(() => [props.kind, props.id, signedIn.value && enabled.value] as const, ([kind, id, member]) => {
  if (member) requestFavorite(api, kind, id)
}, { immediate: true })

function openFolderPicker(item: Favorite, profileId?: string) {
  if (!profileId || session.session.value?.profile.id !== profileId) return
  moveTarget.value = { item, profileId }
}

async function toggle() {
  if (busy.value) return
  if (!signedIn.value) {
    void session.signIn()
    return
  }
  const { kind, id } = props
  if (failed.value) {
    requestFavorite(api, kind, id, true)
    return
  }
  const before = current.value
  if (before === undefined) return

  // A toast can outlive the card or its route. Both directions use the
  // original target and the exact receipt that the user just changed.
  const profileId = session.session.value?.profile.id
  const generation = favoriteGeneration()
  const filters = { queryKey: queryKeys.favorites.all(scope.value) }
  const active = () => generation === favoriteGeneration()

  async function change(previous: Favorite | null, folder?: string) {
    try {
      let result: Favorite | null = null
      if (previous) {
        await api.remove(previous.id, { revision: previous.revision }, crypto.randomUUID())
      } else {
        result = await api.add({ kind, target_id: id, ...(folder ? { folder_id: folder } : {}) }, crypto.randomUUID())
      }
      if (!active()) return
      rememberFavorite(kind, id, result)
      await queryClient.cancelQueries(filters)
      if (!active()) return
      void queryClient.invalidateQueries(filters)
      return result
    } catch (failure) {
      if (!active()) return
      toast(errorText(errorCode(failure)))
      requestFavorite(api, kind, id, true)
    }
  }

  busy.value = true
  try {
    const saved = await change(before)
    if (saved === undefined || !active()) return
    let consumed = false
    const undo = () => {
      if (consumed) return
      const latest = favoriteOf(kind, id)
      if (!active() || latest === undefined || latest?.id !== saved?.id || latest?.revision !== saved?.revision) return
      consumed = true
      void change(saved, before?.folder_id)
    }
    if (!saved) {
      toast(t('favorites.removed'), undo)
    } else {
      if (props.id === id && props.kind === kind) pop.value = true
      toast(t('favorites.saved'), undo, {
        label: t('favorites.moveTo'),
        run: () => { if (active()) openFolderPicker(saved, profileId) },
      })
    }
  } finally {
    busy.value = false
  }
}

const label = computed(() => (failed.value ? t('favorites.unknown') : on.value ? t('favorites.remove') : t('favorites.add')))
</script>

<template>
  <button
    v-if="enabled"
    v-bind="$attrs"
    class="btn"
    :class="[text ? '' : 'btn-sm btn-icon', { 'btn-quiet': quiet }]"
    type="button"
    :aria-pressed="on"
    :aria-label="text ? undefined : label"
    :title="text ? undefined : label"
    :disabled="busy || (signedIn && current === undefined && !failed)"
    :data-pop="pop || undefined"
    @click="toggle"
    @animationend="pop = false"
  >
    <BookmarkCheck
      v-if="on"
      aria-hidden="true"
    />
    <Bookmark
      v-else
      aria-hidden="true"
    />
    <template v-if="text">
      {{ on ? t('favorites.saved') : t('favorites.add') }}
    </template>
  </button>
  <button
    v-if="inlineMove && current && signedIn"
    class="btn"
    type="button"
    @click="openFolderPicker(current, session.session.value?.profile.id); emit('moving')"
  >
    {{ t('favorites.moveTo') }}
  </button>
</template>
