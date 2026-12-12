import { computed, nextTick, ref, watch, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useSession } from '../../shared/session'
import { reviewFaqSlug, useLegalApi } from '../legal/api'
import { queryKeys } from '../../shared/query'
import { useScopedQuery, type useScopedMutation } from '../../shared/composables/async'
import type { ReviewEditorProps } from './reviewDraft'

export function useReviewFaq(
  props: ReviewEditorProps, textOnly: Readonly<Ref<boolean>>,
  write: ReturnType<typeof useScopedMutation>, publish: () => Promise<void>,
) {
  const { locale } = useI18n()
  const session = useSession()
  // A course review author reads the review FAQ before writing: opening the editor checks
  // whether this account still has to, and shows the FAQ at once. Closing it unread keeps the
  // editor usable; publishing is then refused by the server and the FAQ opens again, and once
  // confirmed there the same text is sent as a new request (the refused one had no effect).
  const legal = useLegalApi()
  const faqOpen = ref(false)
  const faqForPublish = ref(false)
  const checkOnOpen = ref(true)
  const enabled = computed(() => checkOnOpen.value && props.kind === 'course' && !props.inline
    && !textOnly.value && session.state.value === 'member')
  const reading = useScopedQuery(
    scope => [...queryKeys.scopePrefix(scope), 'legal', 'reading-status', reviewFaqSlug, locale.value],
    signal => legal.readingStatus(reviewFaqSlug, locale.value, signal),
    { enabled, staleTime: 0, gcTime: 0, refetchOnMount: 'always' },
  )
  watch([reading.data, reading.isFetching], ([status, fetching]) => {
    if (!enabled.value || fetching || !status) return
    checkOnOpen.value = false
    if (status.required) faqOpen.value = true
  })
  watch(() => write.error.value, (code) => {
    if (code !== 'review_faq_confirmation_required') return
    // The publish response takes precedence over a slower initial read.
    checkOnOpen.value = false
    faqForPublish.value = true
    faqOpen.value = true
  })

  // Where focus goes when the FAQ closes. The FAQ that opens with the editor was not opened from
  // anything in the form: its opener is the "write" button the editor replaced, or the page's main
  // region that took focus after a route change (?write=1). Focus goes straight to the first field
  // of the form, so the next Tab continues in the editor. The FAQ that a refused publication
  // opened returns focus to the publish button itself; only when that has left the page does
  // focus go to the first field. The dialog restores focus in a timeout after it leaves the page,
  // so this runs after that one.
  const form = ref<HTMLFormElement>()
  function focusFormAfterFaq(forPublish: boolean) {
    void nextTick(() => setTimeout(() => {
      const active = document.activeElement
      if (forPublish && active instanceof HTMLElement && active !== document.body && active.isConnected) return
      form.value?.querySelector<HTMLElement>('input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])')?.focus()
    }))
  }

  async function faqConfirmed() {
    faqOpen.value = false
    focusFormAfterFaq(faqForPublish.value)
    if (!faqForPublish.value) return
    faqForPublish.value = false
    write.dismiss()
    await publish()
  }

  function closeFaq() {
    faqOpen.value = false
    focusFormAfterFaq(faqForPublish.value)
    faqForPublish.value = false
    write.dismiss()
  }

  return { form, faqOpen, faqForPublish, faqConfirmed, closeFaq }
}
