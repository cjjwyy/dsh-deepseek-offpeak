/**
 * DeepSeek API peak-pricing calendar, expressed in Beijing time.
 *
 * Source (verified 2026-12-24):
 * https://api-docs.deepseek.com/quick_start/pricing/
 * Peak hours are 01:00–04:00 and 06:00–10:00 UTC, Monday through Friday,
 * excluding Chinese public holidays. Beijing is UTC+8 with no DST, so the
 * same windows are 09:00–12:00 and 14:00–18:00 Beijing time.
 */

export const SCHEDULE_VERSION = '2026-12-24'
export const TIMEZONE = 'Asia/Shanghai'
export const OFFSET_MINUTES = 8 * 60
export const OFFSET_MS = OFFSET_MINUTES * 60_000
export const DAY_MS = 24 * 60 * 60_000

export const PEAK_WINDOWS = Object.freeze([
  Object.freeze({ id: 'morning', label: '上午峰时', start: '09:00', end: '12:00', startMinute: 9 * 60, endMinute: 12 * 60 }),
  Object.freeze({ id: 'afternoon', label: '下午峰时', start: '14:00', end: '18:00', startMinute: 14 * 60, endMinute: 18 * 60 }),
])

// Chinese public holidays published by the State Council. Only dates on which
// the holiday is observed matter here; make-up weekend workdays stay off-peak
// because the API treats weekends as off-peak in full.
const HOLIDAY_RANGES = [
  // 2026: 国办发明电〔2025〕7号
  [2026, 1, 1, 1, 3, '元旦'],
  [2026, 2, 15, 2, 23, '春节'],
  [2026, 4, 4, 4, 6, '清明节'],
  [2026, 5, 1, 5, 5, '劳动节'],
  [2026, 6, 19, 6, 21, '端午节'],
  [2026, 9, 25, 9, 27, '中秋节'],
  [2026, 10, 1, 10, 7, '国庆节'],
  // 2027: 国务院办公厅 2026-11-05 通知
  [2027, 1, 1, 1, 3, '元旦'],
  [2027, 2, 5, 2, 13, '春节'],
  [2027, 4, 3, 4, 5, '清明节'],
  [2027, 5, 1, 5, 5, '劳动节'],
  [2027, 6, 9, 6, 9, '端午节'],
  [2027, 9, 15, 9, 15, '中秋节'],
  [2027, 10, 1, 10, 7, '国庆节'],
]

export const CALENDAR_YEARS = Object.freeze([...new Set(HOLIDAY_RANGES.map(([year]) => year))].sort((a, b) => a - b))
export const CALENDAR_THROUGH = CALENDAR_YEARS.at(-1)

const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

function pad2(value) {
  return String(value).padStart(2, '0')
}

function buildHolidayMap() {
  const map = new Map()
  for (const [year, startMonth, startDay, endMonth, endDay, name] of HOLIDAY_RANGES) {
    const end = Date.UTC(year, endMonth - 1, endDay)
    for (let cursor = Date.UTC(year, startMonth - 1, startDay); cursor <= end; cursor += DAY_MS) {
      const date = new Date(cursor)
      const key = `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`
      map.set(key, name)
    }
  }
  return map
}

const HOLIDAYS = buildHolidayMap()

export function holidayOn(dateKey) {
  return HOLIDAYS.get(dateKey) ?? null
}

export function isDeepSeekRoute(provider, model) {
  return [provider, model].some((value) => typeof value === 'string' && value.toLowerCase().includes('deepseek'))
}

function localDayStart(ms) {
  return Math.floor((ms + OFFSET_MS) / DAY_MS) * DAY_MS - OFFSET_MS
}

function describeLocalDay(dayStartMs) {
  const local = new Date(dayStartMs + OFFSET_MS)
  const year = local.getUTCFullYear()
  const month = local.getUTCMonth() + 1
  const day = local.getUTCDate()
  const date = `${year}-${pad2(month)}-${pad2(day)}`
  const weekdayIndex = local.getUTCDay()
  const holiday = holidayOn(date)
  const weekend = weekdayIndex === 0 || weekdayIndex === 6
  return {
    year,
    date,
    weekday: WEEKDAY_LABELS[weekdayIndex],
    holiday,
    weekend,
    peakDay: !weekend && holiday === null,
    calendarKnown: CALENDAR_YEARS.includes(year),
  }
}

function normalizeInstant(now) {
  const ms = now instanceof Date ? now.getTime() : typeof now === 'number' ? now : Number(now)
  if (!Number.isFinite(ms)) throw new TypeError('now must be a finite Date or epoch-millisecond value')
  return ms
}

/**
 * Evaluate the official pricing phase at one instant. The result is a detached,
 * JSON-serializable snapshot; all boundaries are absolute instants, so the
 * answer does not depend on the host machine's configured time zone.
 */
export function evaluateSchedule(now = Date.now()) {
  const ms = normalizeInstant(now)
  const shifted = ms + OFFSET_MS
  const dayStart = localDayStart(ms)
  const withinDayMs = ms - dayStart
  const minuteOfDay = Math.floor(withinDayMs / 60_000)
  const day = describeLocalDay(dayStart)

  let peakWindow = null
  if (day.peakDay) {
    for (const window of PEAK_WINDOWS) {
      if (minuteOfDay >= window.startMinute && minuteOfDay < window.endMinute) {
        peakWindow = window
        break
      }
    }
  }

  const phase = peakWindow === null ? 'offpeak' : 'peak'
  const reason = day.weekend ? 'weekend' : day.holiday !== null ? 'holiday' : peakWindow !== null ? 'peak_hours' : 'outside_peak_hours'
  const clock = `${pad2(Math.floor(withinDayMs / 3_600_000))}:${pad2(Math.floor(withinDayMs / 60_000) % 60)}:${pad2(Math.floor(withinDayMs / 1000) % 60)}`

  let nextAtMs = null
  let nextPhase = null
  if (day.peakDay) {
    const boundaries = [
      [PEAK_WINDOWS[0].startMinute, 'peak'],
      [PEAK_WINDOWS[0].endMinute, 'offpeak'],
      [PEAK_WINDOWS[1].startMinute, 'peak'],
      [PEAK_WINDOWS[1].endMinute, 'offpeak'],
    ]
    for (const [minute, candidatePhase] of boundaries) {
      const candidate = dayStart + minute * 60_000
      if (candidate > ms) {
        nextAtMs = candidate
        nextPhase = candidatePhase
        break
      }
    }
  }
  if (nextAtMs === null) {
    for (let offset = 1; offset <= 370; offset += 1) {
      const candidateDayStart = dayStart + offset * DAY_MS
      if (describeLocalDay(candidateDayStart).peakDay) {
        nextAtMs = candidateDayStart + PEAK_WINDOWS[0].startMinute * 60_000
        nextPhase = 'peak'
        break
      }
    }
  }
  if (nextAtMs === null) throw new Error('Unable to find the next pricing boundary')

  return {
    nowMs: ms,
    now: new Date(ms).toISOString(),
    timezone: TIMEZONE,
    date: day.date,
    weekday: day.weekday,
    clock,
    phase,
    isPeak: phase === 'peak',
    phaseLabel: phase === 'peak' ? '峰时' : '谷时',
    reason,
    peakWindow: peakWindow?.id ?? null,
    holiday: day.holiday,
    calendarKnown: day.calendarKnown,
    calendarThrough: CALENDAR_THROUGH,
    scheduleVersion: SCHEDULE_VERSION,
    windows: PEAK_WINDOWS.map(({ id, label, start, end }) => ({ id, label, start, end })),
    nextTransition: {
      at: new Date(nextAtMs).toISOString(),
      atMs: nextAtMs,
      inMs: nextAtMs - ms,
      phase: nextPhase,
      label: nextPhase === 'peak' ? '峰时' : '谷时',
    },
  }
}

export const __testing = Object.freeze({ HOLIDAYS, HOLIDAY_RANGES })
