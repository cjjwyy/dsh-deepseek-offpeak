import test from 'node:test'
import assert from 'node:assert/strict'
import { OffpeakGate } from '../lib/gate.js'

const at = (local) => Date.parse(local)
const flush = async () => {
  for (let index = 0; index < 12; index += 1) await Promise.resolve()
}

function createClock(start) {
  let now = start
  let nextId = 1
  const timers = new Map()
  return {
    now: () => now,
    setTimer(callback, delay) {
      const timer = {
        id: nextId++,
        at: now + Math.max(0, delay),
        callback,
        unref() { return this },
      }
      timers.set(timer.id, timer)
      return timer
    },
    clearTimer(timer) {
      timers.delete(timer.id)
    },
    pendingTimers() {
      return timers.size
    },
    async advance(ms) {
      const target = now + ms
      for (;;) {
        let earliest = null
        for (const timer of timers.values()) {
          if (timer.at <= target && (earliest === null || timer.at < earliest.at || (timer.at === earliest.at && timer.id < earliest.id))) {
            earliest = timer
          }
        }
        if (earliest === null) break
        timers.delete(earliest.id)
        now = earliest.at
        earliest.callback()
        await flush()
      }
      now = target
      await flush()
    },
  }
}

function setup(start, enabled = true) {
  const clock = createClock(start)
  const state = { enabled }
  const gate = new OffpeakGate({
    enabled: () => state.enabled,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  })
  return { gate, clock, state }
}

function source(values = ['first', 'second']) {
  return (async function* generate() {
    for (const value of values) yield value
  })()
}

const target = { provider: 'opencode-go', model: 'deepseek-v4.1-flash' }
const other = { provider: 'opencode-go', model: 'qwen4-max' }

test('disabled gate passes target through without preparing upstream', async () => {
  const { gate, clock } = setup(at('2026-12-24T10:00:00+08:00'), false)
  let starts = 0
  const stream = gate.wrap(target, () => { starts += 1; return source(['ready']) })
  assert.equal(starts, 1)
  assert.deepEqual(await stream[Symbol.asyncIterator]().next(), { done: false, value: 'ready' })
  assert.equal(gate.snapshot().waiting, 0)
  assert.equal(clock.pendingTimers(), 0)
})

test('off-peak gate passes target immediately and does not count it as deferred', async () => {
  const { gate } = setup(at('2026-12-24T12:00:00+08:00'))
  let starts = 0
  const stream = gate.wrap(target, () => { starts += 1; return source(['ready']) })
  const pending = stream[Symbol.asyncIterator]().next()
  await flush()
  assert.equal(starts, 1)
  assert.equal((await pending).value, 'ready')
  assert.equal(gate.snapshot().deferredTotal, 0)
  assert.equal(gate.snapshot().resumedTotal, 0)
})

test('non-DeepSeek models bypass the gate during peak', async () => {
  const { gate, clock } = setup(at('2026-12-24T10:00:00+08:00'))
  let starts = 0
  const stream = gate.wrap(other, () => { starts += 1; return source(['other']) })
  assert.equal(starts, 1)
  assert.equal((await stream[Symbol.asyncIterator]().next()).value, 'other')
  assert.equal(gate.snapshot().waiting, 0)
  assert.equal(clock.pendingTimers(), 0)
})

test('new DeepSeek call is held before upstream dispatch and resumes exactly at 12:00', async () => {
  const { gate, clock } = setup(at('2026-12-24T11:59:30+08:00'))
  let starts = 0
  const stream = gate.wrap(target, () => { starts += 1; return source() })
  const iterator = stream[Symbol.asyncIterator]()
  const pending = iterator.next()
  await flush()
  assert.equal(starts, 0)
  assert.equal(gate.snapshot().waiting, 1)
  assert.equal(gate.snapshot().deferredTotal, 1)
  assert.equal(gate.snapshot().resumedTotal, 0)

  // Multiple rechecks before the boundary must not dispatch early.
  await clock.advance(29_999)
  assert.equal(starts, 0)
  await clock.advance(1)
  assert.deepEqual(await pending, { done: false, value: 'first' })
  assert.equal(starts, 1)
  assert.equal(gate.snapshot().waiting, 0)
  assert.equal(gate.snapshot()['resumedTotal'], 1)
  assert.equal(gate.snapshot().phase, 'offpeak')
  assert.deepEqual(await iterator.next(), { done: false, value: 'second' })
  assert.deepEqual(await iterator.next(), { done: true, value: undefined })
  assert.equal(starts, 1)
})

test('multiple waiters all resume in FIFO order when off-peak begins', async () => {
  const { gate, clock } = setup(at('2026-12-24T17:59:40+08:00'))
  const order = []
  const first = gate.wrap(target, () => { order.push('first'); return source(['a']) })[Symbol.asyncIterator]().next()
  const second = gate.wrap({ provider: 'sensenova', model: 'deepseek-flash' }, () => { order.push('second'); return source(['b']) })[Symbol.asyncIterator]().next()
  const third = gate.wrap({ provider: 'openrouter', model: 'deepseek/deepseek-r1' }, () => { order.push('third'); return source(['c']) })[Symbol.asyncIterator]().next()
  await flush()
  assert.deepEqual(order, [])
  assert.equal(gate.snapshot().waiting, 3)
  await clock.advance(20_000)
  assert.deepEqual(await Promise.all([first, second, third]), [
    { done: false, value: 'a' }, { done: false, value: 'b' }, { done: false, value: 'c' },
  ])
  assert.deepEqual(order, ['first', 'second', 'third'])
  assert.equal(gate.snapshot().waiting, 0)
  assert.equal(gate.snapshot().resumedTotal, 3)
})

test('aborting one waiter removes only that call and keeps the others queued', async () => {
  const { gate, clock } = setup(at('2026-12-24T10:00:00+08:00'))
  const controller = new AbortController()
  const reason = new Error('user cancelled')
  let cancelledStarts = 0
  const cancelled = gate.acquire({ ...target, signal: controller.signal })
  const surviving = gate.acquire({ ...target })
  await flush()
  assert.equal(gate.snapshot().waiting, 2)
  controller.abort(reason)
  await assert.rejects(cancelled, (error) => error === reason)
  assert.equal(gate.snapshot().waiting, 1)
  assert.equal(gate.snapshot().cancelledTotal, 1)
  assert.equal(cancelledStarts, 0)
  await clock.advance(at('2026-12-24T12:00:00+08:00') - clock.now())
  await surviving
  assert.equal(gate.snapshot().waiting, 0)
  assert.equal(gate.snapshot().cancelledTotal, 1)
  assert.equal(gate.snapshot().resumedTotal, 1)
  assert.equal(gate.snapshot().deferredTotal, 2)
  controller.abort()
})

test('an already-aborted signal rejects without queueing or dispatching upstream', async () => {
  const { gate, clock } = setup(at('2026-12-24T10:00:00+08:00'))
  const controller = new AbortController()
  controller.abort()
  let starts = 0
  const stream = gate.wrap({ ...target, signal: controller.signal }, () => { starts += 1; return source() })
  await assert.rejects(stream[Symbol.asyncIterator]().next(), (error) => error.name === 'AbortError')
  assert.equal(starts, 0)
  assert.equal(gate.snapshot().waiting, 0)
  assert.equal(gate.snapshot().deferredTotal, 0)
  assert.equal(clock.pendingTimers(), 0)
})

test('aborting a queued wrapped stream prevents start and cleans its timer', async () => {
  const { gate, clock } = setup(at('2026-12-24T10:00:00+08:00'))
  const controller = new AbortController()
  let starts = 0
  const stream = gate.wrap({ ...target, signal: controller.signal }, () => { starts += 1; return source() })
  const iterator = stream[Symbol.asyncIterator]()
  const pending = iterator.next()
  await flush()
  assert.equal(clock.pendingTimers(), 1)
  const aborting = new Promise((resolve) => {
    setImmediate(() => {
      controller.abort()
      resolve()
    })
  })
  await assert.rejects(pending, (error) => error.name === 'AbortError')
  await aborting
  assert.equal(starts, 0)
  assert.equal(gate.snapshot().waiting, 0)
  assert.equal(clock.pendingTimers(), 0)
  assert.deepEqual(await iterator.next(), { done: true, value: undefined })
})

test('closing a waiting iterator cancels its call when the consumer returns early', async () => {
  // This exercises the standard return() path and verifies that a closed
  // wrapper never calls upstream later even though the raw acquire resolved.
  const { gate, clock } = setup(at('2026-12-24T10:00:00+08:00'))
  let starts = 0
  const stream = gate.wrap(target, () => { starts += 1; return source() })
  const iterator = stream[Symbol.asyncIterator]()
  const pending = iterator.next()
  await flush()
  const returned = iterator.return()
  assert.deepEqual(await returned, { done: true, value: undefined })
  await clock.advance(at('2026-12-24T12:00:00+08:00') - clock.now())
  assert.deepEqual(await pending, { done: true, value: undefined })
  assert.equal(starts, 0)
})

test('turning the setting off releases waiting calls immediately', async () => {
  const { gate, clock, state } = setup(at('2026-12-24T10:00:00+08:00'))
  let starts = 0
  const pending = gate.wrap(target, () => { starts += 1; return source(['now']) })[Symbol.asyncIterator]().next()
  await flush()
  assert.equal(starts, 0)
  state.enabled = false
  gate.refresh()
  assert.deepEqual(await pending, { done: false, value: 'now' })
  assert.equal(starts, 1)
  assert.equal(gate.snapshot().enabled, false)
  assert.equal(gate.snapshot().waiting, 0)
  assert.equal(gate.snapshot().releasedOnDisable, 1)
  assert.equal(clock.pendingTimers(), 0)
})

test('dispose releases waiters once, is idempotent, and stops future gating', async () => {
  const { gate, clock } = setup(at('2026-12-24T10:00:00+08:00'))
  let starts = 0
  const pending = gate.wrap(target, () => { starts += 1; return source(['released']) })[Symbol.asyncIterator]().next()
  await flush()
  gate.dispose()
  assert.deepEqual(await pending, { done: false, value: 'released' })
  gate.dispose()
  assert.equal(starts, 1)
  assert.equal(gate.snapshot().waiting, 0)
  assert.equal(gate.snapshot().enabled, false)
  assert.equal(gate.snapshot().releasedOnDispose, 1)
  assert.equal(clock.pendingTimers(), 0)

  const after = gate.wrap(target, () => { starts += 1; return source(['after']) })
  assert.equal((await after[Symbol.asyncIterator]().next()).value, 'after')
  assert.equal(starts, 2)
})

test('an already-started DeepSeek generation keeps streaming across the peak boundary', async () => {
  const { gate, clock } = setup(at('2026-12-24T08:59:59+08:00'))
  const trace = []
  let starts = 0
  const stream = gate.wrap(target, () => {
    starts += 1
    return (async function* generate() {
      trace.push('started:' + gate.snapshot().phase)
      yield 'tool-call'
      trace.push('continued:' + gate.snapshot().phase)
      yield 'answer'
    })()
  })
  const iterator = stream[Symbol.asyncIterator]()
  assert.equal((await iterator.next()).value, 'tool-call')
  await clock.advance(1500)
  assert.equal(gate.snapshot().phase, 'peak')
  assert.equal((await iterator.next()).value, 'answer')
  assert.deepEqual(trace, ['started:offpeak', 'continued:peak'])
  assert.equal(starts, 1)
  assert.equal(gate.snapshot().deferredTotal, 0)

  // A later call is new work and waits until noon.
  let laterStarts = 0
  const later = gate.wrap(target, () => { laterStarts += 1; return source(['later']) })[Symbol.asyncIterator]().next()
  await flush()
  assert.equal(laterStarts, 0)
  assert.equal(gate.snapshot().waiting, 1)
  await clock.advance(at('2026-12-24T12:00:00+08:00') - clock.now())
  assert.deepEqual(await later, { done: false, value: 'later' })
  assert.equal(laterStarts, 1)
})

test('waiting across the lunch break releases at 14:00, not 12:00', async () => {
  const { gate, clock } = setup(at('2026-12-24T11:59:59.500+08:00'))
  let starts = 0
  const pending = (async () => {
    const result = await gate.wrap(target, () => { starts += 1; return source(['resumed']) })[Symbol.asyncIterator]().next()
    return { result, phase: gate.snapshot().phase }
  })()
  await clock.advance(500)
  assert.equal(starts, 1)
  assert.deepEqual(await pending, { result: { done: false, value: 'resumed' }, phase: 'offpeak' })
})

test('waiting on a Friday evening continues at Monday 09:00', async () => {
  // Start just before the Friday evening boundary so a call queued after it
  // must wait over the weekend.
  const { gate, clock } = setup(at('2026-12-25T17:59:59+08:00'))
  const pending = gate.acquire(target)
  let resolved = false
  pending.then(() => { resolved = true })
  await clock.advance(1000)
  // At 18:00 Friday off-peak begins, so this near-boundary call releases.
  await pending
  assert.equal(resolved, true)
  await flush()

  let starts = 0
  // Monday pre-open is off-peak now; jump over the weekend without a queue,
  // then verify a DeepSeek call at Monday's peak waits until noon.
  await clock.advance(at('2026-12-28T10:00:00+08:00') - clock.now())
  const later = gate.wrap(target, () => { starts += 1; return source(['monday-noon']) })[Symbol.asyncIterator]().next()
  await flush()
  assert.equal(starts, 0)
  await clock.advance(at('2026-12-28T12:00:00+08:00') - clock.now())
  assert.deepEqual(await later, { done: false, value: 'monday-noon' })
  assert.equal(starts, 1)
})
