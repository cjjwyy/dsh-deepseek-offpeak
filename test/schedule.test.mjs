import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CALENDAR_THROUGH,
  CALENDAR_YEARS,
  PEAK_WINDOWS,
  SCHEDULE_VERSION,
  evaluateSchedule,
  holidayOn,
  isDeepSeekRoute,
} from '../lib/schedule.js'

const at = (local) => Date.parse(local)

test('published schedule metadata is explicit', () => {
  assert.equal(SCHEDULE_VERSION, '2026-12-24')
  assert.deepEqual(CALENDAR_YEARS, [2026, 2027])
  assert.equal(CALENDAR_THROUGH, 2027)
  assert.deepEqual(PEAK_WINDOWS.map(({ start, end }) => [start, end]), [['09:00', '12:00'], ['14:00', '18:00']])
})

test('weekday morning boundaries: 09:00 and 12:00 are half-open Beijing time', () => {
  const before = evaluateSchedule(at('2026-12-24T08:59:59.999+08:00'))
  assert.equal(before.phase, 'offpeak')
  assert.equal(before.nextTransition.atMs, at('2026-12-24T09:00:00+08:00'))
  assert.equal(before.nextTransition.phase, 'peak')

  const open = evaluateSchedule(at('2026-12-24T09:00:00+08:00'))
  assert.equal(open.phase, 'peak')
  assert.equal(open.peakWindow, 'morning')
  assert.equal(open.reason, 'peak_hours')
  assert.equal(open.clock, '09:00:00')
  assert.equal(open.nextTransition.atMs, at('2026-12-24T12:00:00+08:00'))
  assert.equal(open.nextTransition.phase, 'offpeak')

  const last = evaluateSchedule(at('2026-12-24T11:59:59.999+08:00'))
  assert.equal(last.phase, 'peak')
  assert.equal(last.nextTransition.atMs, at('2026-12-24T12:00:00+08:00'))

  const closed = evaluateSchedule(at('2026-12-24T12:00:00+08:00'))
  assert.equal(closed.phase, 'offpeak')
  assert.equal(closed.reason, 'outside_peak_hours')
  assert.equal(closed.nextTransition.atMs, at('2026-12-24T14:00:00+08:00'))
})

test('weekday afternoon boundaries and evening wrap to next morning', () => {
  const before = evaluateSchedule(at('2026-12-24T13:59:59.999+08:00'))
  assert.equal(before.phase, 'offpeak')
  assert.equal(before.nextTransition.atMs, at('2026-12-24T14:00:00+08:00'))

  const open = evaluateSchedule(at('2026-12-24T14:00:00+08:00'))
  assert.equal(open.phase, 'peak')
  assert.equal(open.peakWindow, 'afternoon')
  assert.equal(open.nextTransition.atMs, at('2026-12-24T18:00:00+08:00'))

  const last = evaluateSchedule(at('2026-12-24T17:59:59.999+08:00'))
  assert.equal(last.phase, 'peak')
  assert.equal(last.nextTransition.atMs, at('2026-12-24T18:00:00+08:00'))

  const closed = evaluateSchedule(at('2026-12-24T18:00:00+08:00'))
  assert.equal(closed.phase, 'offpeak')
  assert.equal(closed.nextTransition.atMs, at('2026-12-25T09:00:00+08:00'))
})

test('Friday evening transitions to Monday, and weekends are off-peak all day', () => {
  const friday = evaluateSchedule(at('2026-12-25T18:00:00+08:00'))
  assert.equal(friday.phase, 'offpeak')
  assert.equal(friday.nextTransition.atMs, at('2026-12-28T09:00:00+08:00'))
  assert.equal(friday.nextTransition.phase, 'peak')

  const saturday = evaluateSchedule(at('2026-12-26T10:00:00+08:00'))
  assert.equal(saturday.phase, 'offpeak')
  assert.equal(saturday.reason, 'weekend')
  assert.equal(saturday.weekday, '周六')
  assert.equal(saturday.nextTransition.atMs, at('2026-12-28T09:00:00+08:00'))

  const sundayNight = evaluateSchedule(at('2026-12-27T23:59:59.999+08:00'))
  assert.equal(sundayNight.phase, 'offpeak')
  assert.equal(sundayNight.nextTransition.atMs, at('2026-12-28T09:00:00+08:00'))
})

test('Chinese public holidays are off-peak all day, including weekdays', () => {
  assert.equal(holidayOn('2026-10-01'), '国庆节')
  const nationalDay = evaluateSchedule(at('2026-10-01T10:00:00+08:00'))
  assert.equal(nationalDay.weekday, '周四')
  assert.equal(nationalDay.phase, 'offpeak')
  assert.equal(nationalDay.reason, 'holiday')
  assert.equal(nationalDay.holiday, '国庆节')
  assert.equal(nationalDay.nextTransition.atMs, at('2026-10-08T09:00:00+08:00'))

  const eve = evaluateSchedule(at('2026-09-30T18:00:00+08:00'))
  assert.equal(eve.phase, 'offpeak')
  assert.equal(eve.nextTransition.atMs, at('2026-10-08T09:00:00+08:00'))

  const springFestival = evaluateSchedule(at('2027-02-08T10:00:00+08:00'))
  assert.equal(springFestival.holiday, '春节')
  assert.equal(springFestival.phase, 'offpeak')
  assert.equal(springFestival.nextTransition.atMs, at('2027-02-15T09:00:00+08:00'))

  const dragonBoat = evaluateSchedule(at('2027-06-09T14:30:00+08:00'))
  assert.equal(dragonBoat.weekday, '周三')
  assert.equal(dragonBoat.holiday, '端午节')
  assert.equal(dragonBoat.phase, 'offpeak')
  assert.equal(dragonBoat.nextTransition.atMs, at('2027-06-10T09:00:00+08:00'))
})

test('make-up weekend workdays stay off-peak and weekends adjacent to holidays stay off-peak', () => {
  // 2026-09-20 is a Sunday made-up workday for National Day; the API's
  // published rule is Mon–Fri excluding holidays, so weekends remain off-peak.
  const sundayWorkday = evaluateSchedule(at('2026-09-20T10:00:00+08:00'))
  assert.equal(sundayWorkday.weekday, '周日')
  assert.equal(sundayWorkday.phase, 'offpeak')
  assert.equal(sundayWorkday.reason, 'weekend')

  // 2026-10-10 is a Saturday made-up workday.
  const saturdayWorkday = evaluateSchedule(at('2026-10-10T10:00:00+08:00'))
  assert.equal(saturdayWorkday.weekday, '周六')
  assert.equal(saturdayWorkday.phase, 'offpeak')

  // Weekend before Mid-Autumn holiday: Friday is a normal workday; Saturday
  // and Sunday are off, then Monday 2026-09-28 is a normal workday.
  const saturday = evaluateSchedule(at('2026-09-26T10:00:00+08:00'))
  assert.equal(saturday.reason, 'weekend')
  assert.equal(saturday.nextTransition.atMs, at('2026-09-28T09:00:00+08:00'))
})

test('2027 ordinary weekdays and boundary instants are evaluated', () => {
  const morning = evaluateSchedule(at('2027-01-04T09:00:00+08:00'))
  assert.equal(morning.weekday, '周一')
  assert.equal(morning.phase, 'peak')
  assert.equal(morning.calendarKnown, true)

  const newYear = evaluateSchedule(at('2027-01-01T10:00:00+08:00'))
  assert.equal(newYear.holiday, '元旦')
  assert.equal(newYear.phase, 'offpeak')
  assert.equal(newYear.nextTransition.atMs, at('2027-01-04T09:00:00+08:00'))
})

test('unknown calendar years are flagged while weekday windows remain usable', () => {
  const result = evaluateSchedule(at('2028-01-03T10:00:00+08:00'))
  assert.equal(result.weekday, '周一')
  assert.equal(result.calendarKnown, false)
  assert.equal(result.calendarThrough, 2027)
  assert.equal(result.phase, 'peak')
})

test('instants are absolute and the schedule is serializable without losing boundaries', () => {
  const instant = at('2026-12-24T10:15:30.250+08:00')
  const date = new Date(instant)
  const fromNumber = evaluateSchedule(instant)
  const fromDate = evaluateSchedule(date)
  assert.deepEqual(fromNumber, fromDate)
  assert.equal(fromNumber.now, date.toISOString())
  assert.equal(fromNumber.date, '2026-12-24')
  assert.equal(fromNumber.timezone, 'Asia/Shanghai')
  assert.equal(fromNumber.isPeak, true)
  assert.equal(fromNumber.phaseLabel, '峰时')
  assert.equal(fromNumber.nextTransition.inMs, at('2026-12-24T12:00:00+08:00') - instant)
  assert.deepEqual(JSON.parse(JSON.stringify(fromNumber)), fromNumber)
})

test('invalid clock values fail loudly', () => {
  assert.throws(() => evaluateSchedule(Number.NaN), /finite/)
  assert.throws(() => evaluateSchedule(new Date('invalid')), /finite/)
})

test('DeepSeek detection covers native, aliased, and OpenRouter-style routes only', () => {
  const targets = [
    ['deepseek', 'deepseek-chat'],
    ['deepseek', 'deepseek-reasoner'],
    ['opencode-go', 'deepseek-v4.1-flash'],
    ['opencode-go-new', 'deepseek-v4.1-flash'],
    ['sensenova', 'deepseek-flash'],
    ['openrouter', 'deepseek/deepseek-r1'],
    ['custom-gateway', 'DeepSeek-V4'],
    ['deepseek-alias', 'custom-model'],
    ['opencode-go', 'vendor/DeepSeek-R1:free'],
  ]
  for (const [provider, model] of targets) assert.equal(isDeepSeekRoute(provider, model), true, `${provider}/${model}`)

  const others = [
    ['openai', 'gpt-5'],
    ['anthropic', 'claude-sonnet'],
    ['google', 'gemini-2.5-pro'],
    ['opencode-go', 'qwen4-max'],
    ['opencode-go', 'glm-5.3'],
    ['opencode-go', 'kimi-k3.1-pro'],
    ['custom', 'not-a-deep-model'],
    [undefined, undefined],
    [null, 123],
  ]
  for (const [provider, model] of others) assert.equal(isDeepSeekRoute(provider, model), false, `${provider}/${model}`)
})
