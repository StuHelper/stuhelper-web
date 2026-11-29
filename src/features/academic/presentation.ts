import { computed, inject, ref, toValue, watch, type MaybeRefOrGetter } from 'vue'
import { useI18n } from 'vue-i18n'
import { accessKey } from '../account/access'
import { dimensions, useAcademic, type PresentationView, type Review } from './api'
import { dimensionLabelKeys, dimensionNames, levelKeys } from './ratings/levels'

/**
 * Rating labels for a school. The school may configure its own wording per
 * language; otherwise the built-in five-level wording applies.
 */
export function useRatingText(school?: MaybeRefOrGetter<string | undefined>, style: 'academic' | 'browse' = 'academic') {
  const { t, locale } = useI18n()
  const access = inject(accessKey, undefined)
  const api = useAcademic()
  const configured = ref<PresentationView>()
  const schoolId = computed(() => toValue(school) || access?.campus.value?.id)
  watch(schoolId, async (id) => {
    configured.value = undefined
    if (!id) return
    try {
      const value = await api.presentation(id)
      if (schoolId.value === id) configured.value = value
    } catch {
      // Built-in wording remains available when the configuration cannot load.
    }
  }, { immediate: true })
  // Level 0 asks for the dimension name. The school's texts use index 0 for "not enough
  // data", so they apply to levels 1 to 5 only.
  return (dimension: number, level: number) => {
    const custom = level > 0 ? configured.value?.effective.rating_texts[locale.value]?.[dimension]?.[level] : undefined
    if (custom) return custom
    if (style === 'browse') {
      const name = dimensionNames[dimension] ?? 'recommendation'
      return level === 0 ? t(dimensionLabelKeys[name]) : t(levelKeys[name][level] ?? 'browse.levelNone')
    }
    const name = dimensions[dimension] ?? 'recommendation'
    return level === 0 ? t(`academic.ratings.${name}.label`) : t(`academic.ratings.${name}.level${level}`)
  }
}

/** Public author label. Anonymous participants keep a short per-thread handle. */
export function useAuthorName() {
  const { t } = useI18n()
  return (review: Pick<Review, 'author'>) => {
    const realName = review.author.disclosures?.find((option) => option.key === 'real_name')?.value
    if (realName) return realName
    if (review.author.anonymous) return review.author.handle === 'author' ? t('academic.author.anonymous') : t('academic.author.anonymousHandle', { handle: review.author.handle.slice(0, 6) })
    return review.author.profile?.name ?? t('common.unknown')
  }
}

/** Only http(s) avatar URLs are rendered. */
export function safeAvatar(value: string | undefined) {
  if (!value) return ''
  try {
    const url = new URL(value, location.origin)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : ''
  } catch {
    return ''
  }
}

/** Own entries that are not public open in the personal area; others open in the discussion. */
export function reviewLink(review: Pick<Review, 'id' | 'root_id' | 'mine' | 'state'>) {
  if (review.mine && review.state !== 'published') return `/me/reviews/entries/${encodeURIComponent(review.id)}`
  // /reviews/<id> resolves to the review's course or teacher page; a reply opens its discussion there.
  return `/reviews/${encodeURIComponent(review.id)}`
}

const stateTones: Record<string, 'success' | 'warning' | 'danger'> = { published: 'success', pending: 'warning', withdrawn: 'warning', hidden: 'danger', deleted: 'danger' }

export function stateTone(state: string) {
  return stateTones[state] ?? 'neutral'
}
