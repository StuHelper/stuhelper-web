export interface TencentCaptchaResult {
  ret: number
  ticket?: string
  randstr?: string
  errorCode?: number
  errorMessage?: string
}

export interface TencentCaptchaOptions {
  userLanguage?: string
  needFeedBack?: boolean
}

export interface TencentCaptchaInstance {
  show: () => void
  destroy?: () => void
}

export interface TencentCaptchaConstructor {
  new (
    appId: string,
    callback: (result: TencentCaptchaResult) => void,
    options?: TencentCaptchaOptions,
  ): TencentCaptchaInstance
}

export const TENCENT_CAPTCHA_SCRIPT_URL = 'https://turing.captcha.qcloud.com/TCaptcha.js'

const localeToTencentLanguage: Record<string, string> = {
  'zh-CN': 'zh-cn',
  'en-US': 'en',
  'fr-FR': 'fr',
  'ru-RU': 'ru',
  'ja-JP': 'ja',
  'ko-KR': 'ko',
  'es-ES': 'es',
  'ar-EG': 'ar',
}

export function mapTencentCaptchaLanguage(locale: string): string {
  return localeToTencentLanguage[locale] ?? 'zh-cn'
}

let pendingLoad: Promise<TencentCaptchaConstructor> | null = null

function getGlobalCaptcha(): TencentCaptchaConstructor | undefined {
  if (typeof window === 'undefined') return undefined
  const ctor = (window as unknown as { TencentCaptcha?: unknown }).TencentCaptcha
  return typeof ctor === 'function' ? (ctor as TencentCaptchaConstructor) : undefined
}

/**
 * Dynamically load Tencent Captcha SDK on demand.
 * Reuses an existing global constructor when already loaded (or injected by a test harness),
 * deduplicates concurrent script loads, and clears failed loads so subsequent retries work.
 */
export function loadTencentCaptcha(timeoutMs = 15_000): Promise<TencentCaptchaConstructor> {
  const existing = getGlobalCaptcha()
  if (existing) return Promise.resolve(existing)
  if (pendingLoad) return pendingLoad

  pendingLoad = new Promise<TencentCaptchaConstructor>((resolve, reject) => {
    if (typeof document === 'undefined') {
      pendingLoad = null
      reject(new Error('captcha_unavailable'))
      return
    }
    const script = document.createElement('script')
    script.src = TENCENT_CAPTCHA_SCRIPT_URL
    script.async = true

    let settled = false
    const cleanup = () => {
      clearTimeout(timer)
      script.onload = null
      script.onerror = null
    }
    const fail = () => {
      if (settled) return
      settled = true
      cleanup()
      script.remove()
      pendingLoad = null
      reject(new Error('captcha_script_load_failed'))
    }
    const timer = setTimeout(fail, timeoutMs)

    script.onload = () => {
      if (settled) return
      settled = true
      cleanup()
      const loaded = getGlobalCaptcha()
      if (loaded) {
        resolve(loaded)
      } else {
        script.remove()
        pendingLoad = null
        reject(new Error('captcha_constructor_missing'))
      }
    }
    script.onerror = fail
    document.head.appendChild(script)
  })

  return pendingLoad
}
