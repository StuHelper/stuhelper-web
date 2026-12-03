import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { toast } from '../../shared/ui/toast'
import { isLocale, setLocale } from '../i18n'

/**
 * Switching the interface language from any control (the bar's selector or the phone account
 * menu). A failed message load keeps the current language and says so. A `lang` parameter
 * outranks the saved preference on reload, so it follows the new choice.
 */
export function useLocaleChange() {
  const { t } = useI18n()
  const route = useRoute()
  const router = useRouter()
  return async (value: unknown) => {
    if (!isLocale(value)) return
    try {
      if (!await setLocale(value)) return
    } catch {
      toast(t('errors.network'))
      return
    }
    if (route.query.lang !== undefined && route.query.lang !== value) {
      void router.replace({ query: { ...route.query, lang: value }, hash: route.hash })
    }
  }
}
