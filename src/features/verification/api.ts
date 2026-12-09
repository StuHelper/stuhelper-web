import type { components } from '@stuhelper/sdk/generated/verification'
import { ApiError, isUncertain, normalizeCode } from '../../shared/api/errors'
import { readLimited, segment, type Http } from '../../shared/api/http'
import { useHttp } from '../../shared/session'
import { httpsUrl } from '../../shared/urls'

export type Schemas = components['schemas']
export type Application = Schemas['Application']
export type School = Schemas['School']
export type Credential = Schemas['Credential']
export type Summary = Schemas['Summary']

/**
 * 已实名时展示的脱敏信息：姓名最后一个字，证件号第一位和最后一位。
 * 脱敏必须由服务端完成，完整姓名和证件号不能下发到客户端。这个字段还没有进入 OpenAPI，
 * 所以在运行时校验。星号数量固定，不暴露姓名和证件号的真实长度。
 */
/** The server-generated identity mask, present on the caller's own verified summary. */
export function maskedIdentity(summary: Summary | undefined) {
  const masked = summary?.identity_verified ? summary.identity_masked : undefined
  return masked ? { name: masked.name, number: masked.document_number, type: masked.document_type } : undefined
}
export type RemovalRequest = Schemas['RemovalRequest']
export type Material = Schemas['Material']
export type EmailChallenge = Schemas['EmailChallenge']
export type EmailTransferStatus = Schemas['EmailTransferConsentStatus']
export type StudentProfile = Schemas['StudentProfile']
export type Method = Schemas['Method']
export type Stage = Schemas['Stage']
export type Kind = Schemas['Kind']
export type TeacherForm = Schemas['TeacherForm']
export type TeacherCredential = Schemas['TeacherCredential']
export type SchoolDataAuthorization = Schemas['SchoolDataAuthorization']
export type SchoolDataTerm = Schemas['SchoolDataTerm']
type SchoolDataHistoryNotice = Schemas['SchoolDataHistoryNoticeVersion']
/** Version of the term rules shown on the card; it changes together with the card text. */
export const schoolDataHistoryNotice: SchoolDataHistoryNotice = 'termscope-v1'
export type TeacherDisclosure = Schemas['TeacherDisclosures'][number]
export const teacherDisclosures: TeacherDisclosure[] = ['real_name', 'teacher', 'gender', 'organization']

type Entity = 'MarketConsentNotice' | 'MarketConsentState' | 'EmailInput' | 'EmailTransferConsentStatus' | 'EmailTransferWithdrawal' | 'AdminOverview' | 'Problem' | 'StudentProfile' | 'Application' | 'School' | 'Credential' | 'Summary' | 'IdentityMasked' | 'IdentityInput' | 'VerifyInput' | 'RemovalRequest' | 'Suggestion' | 'EmailChallenge' | 'CaptureSession' | 'Material' | 'Operation' | 'ManualInput' | 'TeacherForm' | 'TeacherCredential' | 'SchoolDataAuthorization'

export const methods = ['real_name_identity_check', 'school_sso', 'student_email_outbound_otp', 'student_email_inbound_challenge', 'manual_material_review'] as const
export const stages = ['bachelor', 'master', 'doctor', 'other', 'unknown'] as const
export const kinds = ['student', 'alumni', 'newcomer', 'unknown'] as const
/** Application and credential kinds; teacher applications use the teacher form and review. */
const recordKinds = [...kinds, 'teacher'] as const

// The verification contract is YAML and private-provider owned, so its
// response shapes are checked here field by field. The provider's shared cases
// (tests/fixtures/verification-cases.json) run against these checks.
const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (v: unknown): v is string => typeof v === 'string'
/** Lengths in Unicode code points, matching the provider's limits. */
const points = (v: string) => [...v].length
const sized = (v: unknown, min: number, max: number): v is string => text(v) && points(v) >= min && points(v) <= max
const masked = (v: unknown) => object(v) && Object.keys(v).length === 3 && v.document_type === 'cn_resident_id_card' && sized(v.name, 2, 100) && /^\*+[^*]$/u.test(v.name) && sized(v.document_number, 3, 32) && /^[^*]\*+[^*]$/u.test(v.document_number)
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const instant = (v: unknown): v is string => {
  if (!text(v)) return false
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/.exec(v)
  if (!match) return false
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number) as [number, number, number, number, number, number]
  const days = [31, year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  return month >= 1 && month <= 12 && day >= 1 && day <= (days[month - 1] ?? 0) && hour < 24 && minute < 60 && second < 60 && Number.isFinite(Date.parse(v))
}
const optionalInstant = (v: unknown) => v === null || instant(v)
const oneOf = (v: unknown, choices: readonly string[]) => text(v) && choices.includes(v)
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(text)
const methodDescriptions = (v: unknown) => v === undefined || (object(v) && Object.keys(v).length <= 5 && Object.entries(v).every(([method, key]) => oneOf(method, methods) && text(key) && key.length <= 128 && /^verification\.methodDescriptions\.[a-z_]+$/.test(key)))
const methodCapabilities = (v: unknown) => v === undefined || (object(v) && Object.entries(v).every(([method, capability]) => oneOf(method, methods) && object(capability) && typeof capability.study_stage_required === 'boolean' && (capability.allowed_kinds === undefined || (Array.isArray(capability.allowed_kinds) && capability.allowed_kinds.every((kind) => oneOf(kind, kinds))))))
const disclosures = (v: unknown) => Array.isArray(v) && v.length <= 4 && new Set(v).size === v.length && v.every((item) => oneOf(item, ['real_name', 'teacher', 'gender', 'organization']))
const materialTypes = (v: unknown) => Array.isArray(v) && v.length <= 20 && v.every((item: unknown) => sized(item, 1, 64)) && new Set(v).size === v.length
const challenge = (v: unknown) => object(v) && text(v.id) && oneOf(v.state, ['processing', 'waiting_sms', 'authenticated', 'failed', 'cancelled', 'expired']) && text(v.code) && text(v.masked_phone) && instant(v.expires_at)

const schoolDataTerm = (v: unknown) => object(v) && sized(v.id, 1, 128) && Number.isInteger(v.year) && oneOf(v.season, ['spring', 'summer', 'autumn'])
const marketState = (v: unknown) => object(v) && typeof v.active === 'boolean' && count(v.revision)
  && (v.active ? instant(v.consented_at) : v.consented_at === undefined || instant(v.consented_at)) && (v.withdrawn_at === undefined || instant(v.withdrawn_at))
const checks: Record<Entity, (v: Record<string, unknown>) => boolean> = {
  StudentProfile: (v) => text(v.school_id) && oneOf(v.data_status, ['complete', 'partial', 'reference_only', 'unavailable']) && text(v.schema) && count(v.revision) && optionalInstant(v.collected_at) && text(v.source_revision) && object(v.fields) && Object.keys(v.fields).length <= 64 && object(v.field_sources) && Object.values(v.field_sources).every(text) && (v.raw_data === undefined || text(v.raw_data)),
  School: (v) => text(v.id) && text(v.name) && typeof v.enabled === 'boolean' && Array.isArray(v.methods) && v.methods.every((m) => oneOf(m, methods)) && text(v.notice_version) && text(v.opening_date) && count(v.newcomer_days) && text(v.email_domain) && materialTypes(v.material_types) && (v.teacher_enabled === undefined || typeof v.teacher_enabled === 'boolean') && (v.teacher_material_types === undefined || materialTypes(v.teacher_material_types)) && count(v.revision) && (v.profile_schema === undefined || text(v.profile_schema)) && methodCapabilities(v.method_capabilities) && methodDescriptions(v.method_description_keys),
  Application: (v) => text(v.id) && text(v.school_id) && oneOf(v.method, methods) && oneOf(v.stage, stages) && oneOf(v.kind, recordKinds) && oneOf(v.state, ['in_progress', 'pending_review', 'supplement_required', 'approved', 'rejected', 'cancelled', 'expired', 'deleted']) && count(v.revision) && instant(v.created_at) && instant(v.updated_at) && instant(v.expires_at) && text(v.credential_id) && text(v.result_code) && (v.review_note === undefined || text(v.review_note)) && (v.qualification_expires_at === undefined || optionalInstant(v.qualification_expires_at)) && (v.school_challenge === undefined || challenge(v.school_challenge)),
  Credential: (v) => text(v.id) && text(v.school_id) && oneOf(v.method, methods) && oneOf(v.stage, stages) && oneOf(v.kind, recordKinds) && oneOf(v.state, ['active', 'revoked', 'expired', 'deleted']) && text(v.student_display) && count(v.revision) && instant(v.verified_at) && optionalInstant(v.expires_at),
  Summary: (v) => typeof v.campus_eligibility === 'boolean' && typeof v.teacher_verified === 'boolean' && typeof v.identity_verified === 'boolean' && (v.identity_masked === undefined ? true : v.identity_verified === true && masked(v.identity_masked)) && instant(v.evaluated_at) && count(v.revision) && optionalInstant(v.next_evaluation_at),
  MarketConsentState: marketState,
  MarketConsentNotice: (v) => typeof v.available === 'boolean' && sized(v.text, 1, 10000) && sized(v.locale, 2, 16) && sized(v.version, 1, 64) && text(v.digest) && /^[0-9a-f]{64}$/.test(v.digest) && marketState(v.state),
  IdentityMasked: masked,
  IdentityInput: (v) => sized(v.name, 2, 100) && sized(v.document_number, 3, 32) && (v.password === undefined || v.password === '') && v.consent === true
    && (v.school_id === undefined ? v.student_id === undefined && v.notice_version === undefined : sized(v.school_id, 1, 64) && sized(v.student_id, 1, 64) && sized(v.notice_version, 1, 64))
    && (v.market_consent === undefined || (object(v.market_consent) && v.market_consent.accepted === true && count(v.market_consent.revision) && sized(v.market_consent.locale, 2, 16) && sized(v.market_consent.version, 1, 64) && text(v.market_consent.digest) && /^[0-9a-f]{64}$/.test(v.market_consent.digest))),
  // Real-name matching sends name and document number; school SSO sends only a password.
  VerifyInput: (v) => sized(v.student_id, 1, 64) && sized(v.name, 0, 100) && sized(v.document_number, 0, 32) && sized(v.password, 0, 256)
    && ((points(v.name as string) >= 2 && points(v.document_number as string) >= 3 && v.password === '') || (v.name === '' && v.document_number === '' && points(v.password as string) >= 1)),
  RemovalRequest: (v) => (v.target_type === undefined || oneOf(v.target_type, ['student', 'teacher'])) && text(v.id) && text(v.credential_id) && text(v.school_id) && oneOf(v.kind, ['revoke', 'delete']) && oneOf(v.state, ['pending', 'approved', 'rejected']) && text(v.reason) && text(v.note) && count(v.revision) && instant(v.created_at),
  Suggestion: (v) => text(v.id) && text(v.name) && text(v.website) && oneOf(v.state, ['pending', 'approved', 'rejected']) && text(v.note) && count(v.revision),
  EmailInput: (v) => sized(v.student_id, 1, 64) && sized(v.name, 0, 100) && (v.locale === undefined || oneOf(v.locale, ['zh-CN', 'en-US', 'fr-FR', 'ru-RU', 'ja-JP', 'ko-KR', 'es-ES', 'ar-EG'])),
  AdminOverview: (v) => ['pending_student_applications', 'pending_teacher_applications', 'pending_removal_requests', 'pending_suggestions', 'abnormal_jobs'].every(key => count(v[key])),
  Problem: (v) => text(v.code) && (v.operation_id === undefined || text(v.operation_id)) && (v.remaining_attempts === undefined || count(v.remaining_attempts)) && (v.retry_after_seconds === undefined || count(v.retry_after_seconds)),
  EmailChallenge: (v) => (v.resend_available_at === undefined || instant(v.resend_available_at)) && (v.remaining_attempts === undefined || count(v.remaining_attempts)) && text(v.id) && text(v.application_id) && instant(v.expires_at) && oneOf(v.state, ['queued', 'waiting', 'delivered', 'used', 'failed']) && text(v.masked_email) && text(v.target_address),
  // The transfer notice is read from its fixed publication; version and digest bind the choice to it.
  EmailTransferConsentStatus: (v) => object(v.document) && v.document.document_id === 'email-transfer'
    && text(v.document.version) && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(v.document.version)
    && text(v.document.digest) && /^[a-f0-9]{64}$/.test(v.document.digest)
    && text(v.document.url) && !!httpsUrl(v.document.url)
    && typeof v.accepted === 'boolean' && (v.accepted_at === undefined || instant(v.accepted_at)),
  EmailTransferWithdrawal: (v) => v.withdrawn === true,
  CaptureSession: (v) => text(v.token) && /^[A-Za-z0-9_-]{43}$/.test(v.token) && instant(v.expires_at),
  Material: (v) => text(v.id) && text(v.application_id) && oneOf(v.content_type, ['image/jpeg', 'image/png', 'application/pdf']) && count(v.size) && instant(v.created_at),
  Operation: (v) => text(v.id) && oneOf(v.state, ['processing', 'completed', 'failed']) && text(v.code) && instant(v.expires_at),
  TeacherForm: (v) => sized(v.name, 0, 100) && sized(v.organization, 0, 100) && (v.gender === undefined || sized(v.gender, 0, 32)) && sized(v.email, 0, 254) && sized(v.material_type, 0, 64) && strings(v.material_ids) && v.material_ids.length <= 5 && disclosures(v.disclosures) && count(v.revision),
  TeacherCredential: (v) => text(v.id) && text(v.school_id) && strings(v.teacher_ids) && oneOf(v.state, ['active', 'revoked', 'expired']) && count(v.revision) && instant(v.verified_at) && optionalInstant(v.expires_at) && text(v.source) && text(v.note) && disclosures(v.disclosures),
  SchoolDataAuthorization: (v) => oneOf(v.state, ['inactive', 'active', 'historical']) && (v.verified_at === undefined || instant(v.verified_at))
    && (v.authorized_through === undefined || schoolDataTerm(v.authorized_through))
    && (v.history_consent_required === undefined || typeof v.history_consent_required === 'boolean'),
  ManualInput: (v) => text(v.student_id) && text(v.name) && text(v.department) && text(v.email) && text(v.material_type) && strings(v.material_ids) && count(v.revision),
}

export function parseEntity<K extends Entity>(kind: K, value: unknown): Schemas[K] {
  if (!object(value) || !checks[kind](value)) throw new ApiError('incompatible')
  // Required fields, enumerations and instants of this schema were checked above.
  return value as Schemas[K]
}

const pageSize = 25
const schoolDataPath = '/api/v1/verification/me/school-data'
const operationId = /^[a-f0-9]{64}$/

async function fingerprint(method: string, path: string, body: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${method}\n${path}\n${body}`))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * Student verification requests. A write keeps its idempotency key until the
 * outcome is known: resending the same intent after a lost response reuses the
 * key, and a new intent or a known result starts fresh. The key map stores a
 * digest of the request, never the password or identity form itself.
 */
export class VerificationApi {
  private readonly keys = new Map<string, string>()

  constructor(private readonly http: Http) {}

  private async body(response: Response) {
    try {
      return JSON.parse(new TextDecoder().decode(await readLimited(response, 1 << 20))) as unknown
    } catch {
      throw new ApiError('incompatible', true, response.status)
    }
  }

  async get<K extends Entity>(kind: K, path: string, signal?: AbortSignal): Promise<Schemas[K]> {
    return this.http.json(path, (value) => parseEntity(kind, value), { signal, timeout: 25_000 })
  }

  summary(schoolId: string | undefined) {
    return this.http.json('/api/v1/verification/summary', (value) => parseEntity('Summary', value), { query: { school_id: schoolId }, timeout: 25_000 })
  }

  /** A page of a list endpoint. The cursor is the last id when the page is full. */
  async list<K extends Entity>(kind: K, path: string, options: { q?: string; after?: string; limit?: number; signal?: AbortSignal } = {}): Promise<{ items: Schemas[K][]; next: string }> {
    const limit = options.limit ?? pageSize
    const items = await this.http.json(path, (value) => {
      if (!Array.isArray(value) || value.length > 100) throw new ApiError('incompatible')
      return value.map((item) => parseEntity(kind, item))
    }, { query: { q: options.q, limit, after: options.after }, signal: options.signal, timeout: 25_000 })
    const last = items.at(-1)
    return { items, next: items.length === limit && last && 'id' in last ? String(last.id) : '' }
  }

  async write<K extends Entity>(kind: K, path: string, input?: unknown, method = 'POST', signal?: AbortSignal): Promise<Schemas[K]> {
    const serialized = input === undefined ? '' : JSON.stringify(input)
    const print = await fingerprint(method, path, serialized)
    let key = this.keys.get(print)
    if (!key) {
      key = crypto.randomUUID()
      this.keys.set(print, key)
    }
    try {
      const deadline = Date.now() + 60_000
      while (Date.now() < deadline) {
        const response = await this.http.send(path, { method, body: input, key, signal, timeout: 25_000 })
        const value = await this.body(response)
        if (response.status !== 202) {
          const result = parseEntity(kind, value)
          this.keys.delete(print)
          return result
        }
        // 202: the provider is still working; ask for the operation and send the same request again.
        if (!object(value) || !text(value.operation_id) || !operationId.test(value.operation_id)) throw new ApiError('incompatible', true)
        await new Promise((resolve) => setTimeout(resolve, 500))
        const operation = await this.get('Operation', `/api/v1/verification/operations/${value.operation_id}`, signal)
        if (operation.state === 'failed' && !['market_account_daily_limit', 'market_platform_daily_limit'].includes(operation.code)) throw new ApiError(normalizeCode(operation.code || 'unavailable'))
        // A completed daily refusal stores the exact reopening instant in the
        // original receipt. Read it again with the same idempotency key.
        if (signal?.aborted) throw new ApiError('cancelled', true)
      }
      throw new ApiError('processing', true)
    } catch (error) {
      if (!isUncertain(error)) this.keys.delete(print)
      throw error
    }
  }

  /**
   * School data authorization lets the server read this account's own enrollment. The
   * school account and password are kept encrypted by the provider and never echoed back.
   */
  schoolData(signal?: AbortSignal) {
    return this.get('SchoolDataAuthorization', schoolDataPath, signal)
  }

  /** Check the school account. The notice version is sent only with the person's explicit consent to the term rules. */
  submitSchoolData(input: { student_id: string; password: string; accepted: true; history_notice_version: SchoolDataHistoryNotice }) {
    return this.write('SchoolDataAuthorization', schoolDataPath, input, 'PUT')
  }

  /** Stop rechecks: the stored account and password are deleted; authorized past terms stay readable. */
  stopSchoolData() {
    return this.write('SchoolDataAuthorization', schoolDataPath, undefined, 'DELETE')
  }

  /** Consent of an earlier authorization to keep its past terms after rechecks stop. No school check runs. */
  confirmSchoolDataHistory() {
    return this.write('SchoolDataAuthorization', `${schoolDataPath}/history-consent`, { accepted: true, history_notice_version: schoolDataHistoryNotice }, 'POST')
  }

  /** Upload a captured image with a single-use capture token. */
  async upload(token: string, image: Blob): Promise<Material> {
    return this.http.json('/api/v1/verification/capture', (value) => parseEntity('Material', value), { method: 'POST', bytes: image, headers: { 'X-Capture-Token': token }, timeout: 90_000 })
  }

  async material(id: string, signal?: AbortSignal): Promise<Blob> {
    const blob = await this.http.blob(`/api/v1/verification/materials/${segment(id)}`, 16 << 20, { signal })
    if (!['image/jpeg', 'image/png', 'application/pdf'].includes(blob.type)) throw new ApiError('incompatible')
    return blob
  }
}

// These lists are sorted by identifier; an open application can follow older completed rows.
export async function verificationPages<T>(load: (after: string) => Promise<{ items: T[]; next: string }>) {
  const items: T[] = []
  const seen = new Set<string>()
  let after = ''
  do {
    const page = await load(after)
    items.push(...page.items)
    after = page.next
    if (after && seen.has(after)) throw new ApiError('incompatible')
    seen.add(after)
  } while (after)
  return { items, next: '' }
}

export function useVerification() {
  return new VerificationApi(useHttp())
}
