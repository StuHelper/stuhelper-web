import type {
  BoyaAttendanceMethod,
  BoyaAttendanceStage,
  BoyaAttendanceTag,
  BoyaDefaultSignType,
} from './api'

export const attendanceMethods: readonly BoyaAttendanceMethod[] = ['self', 'qr', 'signature', 'roll_call']
export const attendanceStages: readonly BoyaAttendanceStage[] = ['check_in', 'check_out']

export interface AttendanceRecordLike {
  attendance_tags?: BoyaAttendanceTag[]
  state?: string
  created_at?: string
  id?: string
}

export interface CourseAttendanceDisplay {
  mode: 'mutual_aid' | 'default' | 'none'
  sourceLabel: string
  summary: string
  tags: string[]
}

type TranslateFn = (key: string, params?: Record<string, unknown>) => string

export function normalizeAttendanceStages(stages: readonly BoyaAttendanceStage[] | undefined): BoyaAttendanceStage[] {
  if (!stages?.length) return []
  const set = new Set(stages)
  return attendanceStages.filter((stage) => set.has(stage))
}

export function formatAttendanceTag(tag: BoyaAttendanceTag, t: TranslateFn): string {
  const methodLabel = t(`community.boya.attendance.methods.${tag.method}`)
  const stages = normalizeAttendanceStages(tag.stages)
  let stageLabel = ''
  if (stages.length === 2) {
    stageLabel = t('community.boya.attendance.stageBoth')
  } else if (stages[0] === 'check_in') {
    stageLabel = t('community.boya.attendance.stageIn')
  } else if (stages[0] === 'check_out') {
    stageLabel = t('community.boya.attendance.stageOut')
  }
  const locationLabel = tag.method === 'qr' && typeof tag.has_location === 'boolean'
    ? t(tag.has_location ? 'community.boya.attendance.locYes' : 'community.boya.attendance.locNo')
    : ''
  return `${methodLabel}${stageLabel}${locationLabel}`
}

export function formatAttendanceSummary(tags: readonly BoyaAttendanceTag[] | undefined, t: TranslateFn): string {
  if (!tags?.length) return t('community.boya.attendance.none')
  return tags.map((tag) => formatAttendanceTag(tag, t)).join('+')
}

export function formatCourseAttendance(
  course: { attendance_tags?: readonly BoyaAttendanceTag[]; default_sign_type?: BoyaDefaultSignType },
  t: TranslateFn,
): CourseAttendanceDisplay {
  if (course.attendance_tags?.length) {
    return {
      mode: 'mutual_aid',
      sourceLabel: t('community.boya.attendance.sourceMutualAid'),
      summary: formatAttendanceSummary(course.attendance_tags, t),
      tags: course.attendance_tags.map((tag) => formatAttendanceTag(tag, t)),
    }
  }
  if (course.default_sign_type === 'regular' || course.default_sign_type === 'self') {
    const label = t(`community.boya.attendance.defaultSign.${course.default_sign_type}`)
    return {
      mode: 'default',
      sourceLabel: t('community.boya.attendance.sourceDefault'),
      summary: label,
      tags: [label],
    }
  }
  return {
    mode: 'none',
    sourceLabel: '',
    summary: t('community.boya.attendance.none'),
    tags: [],
  }
}

export function tagsFromMaterial(record: Pick<AttendanceRecordLike, 'attendance_tags'>): BoyaAttendanceTag[] {
  return (record.attendance_tags ?? []).map((tag) => ({
    method: tag.method,
    stages: normalizeAttendanceStages(tag.stages),
    ...(tag.method === 'qr' && typeof tag.has_location === 'boolean' ? { has_location: tag.has_location } : {}),
  }))
}

export function aggregateAttendanceTags(records: readonly AttendanceRecordLike[]): BoyaAttendanceTag[] {
  const ordered = records
    .filter((item) => !item.state || item.state === 'published')
    .slice()
    .sort((a, b) => {
      const timeCmp = (a.created_at ?? '').localeCompare(b.created_at ?? '')
      if (timeCmp !== 0) return timeCmp
      return (a.id ?? '').localeCompare(b.id ?? '')
    })

  const groups = new Map<string, { method: BoyaAttendanceMethod; hasLocation?: boolean; stageSet: Set<BoyaAttendanceStage> }>()
  for (const item of ordered) {
    for (const tag of item.attendance_tags ?? []) {
      const hasLocation = tag.method === 'qr' && typeof tag.has_location === 'boolean' ? tag.has_location : undefined
      const key = `${tag.method}:${hasLocation === undefined ? 'nil' : String(hasLocation)}`
      let entry = groups.get(key)
      if (!entry) {
        entry = { method: tag.method, ...(hasLocation !== undefined ? { hasLocation } : {}), stageSet: new Set() }
        groups.set(key, entry)
      }
      for (const stage of normalizeAttendanceStages(tag.stages)) {
        entry.stageSet.add(stage)
      }
    }
  }

  return Array.from(groups.values()).map((entry) => ({
    method: entry.method,
    stages: attendanceStages.filter((stage) => entry.stageSet.has(stage)),
    ...(entry.hasLocation !== undefined ? { has_location: entry.hasLocation } : {}),
  }))
}
