import * as v from 'valibot'
import { calendarDateSchema, rfc3339Schema } from '@stuhelper/sdk/validators'
import { ApiError } from './errors'

export {
  batchIdsSchema,
  calendarDateSchema,
  dateRangeSchema,
  guardPassReceiptSchema,
  guardVerifyRequestSchema,
  paginationSchema,
  policyReasonSchema,
  profileUpdateSchema,
  reviewInputSchema,
  rfc3339Schema,
  shortCodeSchema,
} from '@stuhelper/sdk/validators'

export type Validator<T> = (value: unknown) => T

/** Public review and reply identifiers are 12-character case-sensitive Base62 strings. */
export const publicReviewIdSchema = v.pipe(v.string(), v.regex(/^[A-Za-z0-9]{12}$/))

/** Wrap a Valibot schema as a Validator<T>, throwing ApiError('incompatible') on failure. */
export function validatorOf<T>(schema: v.BaseSchema<unknown, T, v.BaseIssue<unknown>>): Validator<T> {
  return (value: unknown): T => {
    const result = v.safeParse(schema, value)
    if (!result.success) throw new ApiError('incompatible')
    return result.output
  }
}

/** Validate a non-null plain object and check required own properties plus optional invariant. */
export function objectValidator<T extends object>(
  requiredKeys: readonly (keyof T & string)[] = [],
  check?: (value: T) => boolean,
): Validator<T> {
  return (value: unknown): T => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ApiError('incompatible')
    const record = value as Record<string, unknown>
    for (const key of requiredKeys) {
      if (!(key in record) || record[key] === undefined) throw new ApiError('incompatible')
    }
    const typed = value as T
    if (check && !check(typed)) throw new ApiError('incompatible')
    return typed
  }
}

/** Validate an array, applying an optional element validator to every entry. */
export function arrayValidator<T>(itemValidator?: Validator<T>): Validator<T[]> {
  return (value: unknown): T[] => {
    if (!Array.isArray(value)) throw new ApiError('incompatible')
    if (!itemValidator) return value as T[]
    return value.map((item) => itemValidator(item))
  }
}

export function isValidCalendarDate(value: unknown): value is string {
  return v.safeParse(calendarDateSchema, value).success
}

export function isValidRfc3339(value: unknown): value is string {
  return v.safeParse(rfc3339Schema, value).success
}

export function isPublicReviewId(value: unknown): value is string {
  return v.safeParse(publicReviewIdSchema, value).success
}

export function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export const stringList: Validator<string[]> = validatorOf(v.array(v.string()))
