import { evaluateSchedule, isDeepSeekRoute } from './schedule.js'

const MAX_TIMER_DELAY_MS = 30_000

function abortReason(signal) {
  if (signal?.reason !== undefined) return signal.reason
  return new DOMException('The operation was aborted', 'AbortError')
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortReason(signal)
}

/**
 * Defer new DeepSeek calls, never calls that already started.
 *
 * A call acquires permission on its first iterator.next(). Once allowed, its
 * upstream iterator is created by calling next() from the llm/stream waterfall
 * and all subsequent chunks flow without consulting this gate. That is what
 * makes safe docking hold: crossing a peak boundary never aborts an in-flight
 * generation or an executing tool.
 */
export class OffpeakGate {
  constructor({
    enabled,
    now = () => Date.now(),
    isTarget = isDeepSeekRoute,
    schedule = evaluateSchedule,
    setTimer = (callback, delay) => setTimeout(callback, delay),
    clearTimer = (handle) => clearTimeout(handle),
  }) {
    if (typeof enabled !== 'function') throw new TypeError('enabled must be a function returning the current setting')
    this.enabled = enabled
    this.now = now
    this.isTarget = isTarget
    this.schedule = schedule
    this.setTimer = setTimer
    this.clearTimer = clearTimer
    this.waiting = new Map()
    this.timer = null
    this.nextId = 1
    this.disposed = false
    this.stats = {
      deferredTotal: 0,
      resumedTotal: 0,
      cancelledTotal: 0,
      releasedOnDisable: 0,
      releasedOnDispose: 0,
    }
  }

  nowMs() {
    const value = this.now()
    const ms = value instanceof Date ? value.getTime() : Number(value)
    if (!Number.isFinite(ms)) throw new TypeError('The gate clock returned a non-finite time')
    return ms
  }

  isActive() {
    return !this.disposed && Boolean(this.enabled())
  }

  shouldHold(options) {
    if (!this.isActive() || !this.isTarget(options?.provider, options?.model)) return false
    return this.schedule(this.nowMs()).phase === 'peak'
  }

  armTimer() {
    if (this.timer !== null || this.waiting.size === 0 || this.disposed) return
    const now = this.nowMs()
    const transition = this.schedule(now).nextTransition.atMs
    const remaining = Math.max(1, transition - now)
    const delay = Math.min(remaining, MAX_TIMER_DELAY_MS)
    this.timer = this.setTimer(() => {
      this.timer = null
      this.refresh()
    }, delay)
    if (this.timer && typeof this.timer.unref === 'function') this.timer.unref()
  }

  clearGateTimer() {
    if (this.timer === null) return
    const timer = this.timer
    this.timer = null
    this.clearTimer(timer)
  }

  release(entries, cause) {
    for (const entry of entries) {
      if (!this.waiting.delete(entry.id)) continue
      entry.cleanup()
      if (cause === 'offpeak') this.stats.resumedTotal += 1
      else if (cause === 'disabled') this.stats.releasedOnDisable += 1
      else if (cause === 'dispose') this.stats.releasedOnDispose += 1
      entry.resolve()
    }
    if (this.waiting.size === 0) this.clearGateTimer()
  }

  /** Re-evaluate every waiter against the latest setting, clock, and calendar. */
  refresh() {
    if (this.disposed || this.waiting.size === 0) return
    const active = this.isActive()
    if (!active) {
      this.release([...this.waiting.values()], 'disabled')
      return
    }
    const now = this.nowMs()
    const isPeak = this.schedule(now).phase === 'peak'
    if (!isPeak) {
      this.release([...this.waiting.values()], 'offpeak')
      return
    }
    if (this.waiting.size > 0) this.armTimer()
  }

  acquire(options) {
    const signal = options?.signal
    if (signal?.aborted) return Promise.reject(abortReason(signal))
    if (this.disposed) return Promise.resolve()
    this.refresh()
    if (!this.shouldHold(options)) return Promise.resolve()

    return new Promise((resolve, reject) => {
      const id = this.nextId++
      const onAbort = () => {
        if (!this.waiting.delete(id)) return
        cleanup()
        this.stats.cancelledTotal += 1
        if (this.waiting.size === 0) this.clearGateTimer()
        reject(abortReason(signal))
      }
      const cleanup = () => {
        signal?.removeEventListener('abort', onAbort)
      }
      this.waiting.set(id, {
        id,
        provider: options.provider,
        model: options.model,
        enqueuedAt: this.nowMs(),
        cleanup,
        resolve,
      })
      signal?.addEventListener('abort', onAbort, { once: true })
      this.stats.deferredTotal += 1
      this.armTimer()
    })
  }

  /**
   * Wrap an LLM stream. next() is deliberately called only after permission is
   * granted, so no upstream adapter dispatch or request preparation happens
   * while a new call is held.
   */
  wrap(options, start) {
    if (!this.isActive() || !this.isTarget(options?.provider, options?.model)) return start()
    const gate = this
    return {
      [Symbol.asyncIterator]() {
        let inner = null
        let closed = false
        return {
          async next() {
            if (closed) return { done: true, value: undefined }
            if (inner === null) {
              try {
                await gate.acquire(options)
                if (closed) return { done: true, value: undefined }
                throwIfAborted(options?.signal)
                const stream = start()
                inner = stream[Symbol.asyncIterator]()
              } catch (error) {
                closed = true
                throw error
              }
            }
            return inner.next()
          },
          async return(value) {
            closed = true
            if (inner && typeof inner.return === 'function') return inner.return(value)
            return { done: true, value }
          },
          async throw(error) {
            closed = true
            if (inner && typeof inner.throw === 'function') return inner.throw(error)
            throw error
          },
        }
      },
    }
  }

  snapshot(now = this.nowMs()) {
    const schedule = this.schedule(now)
    return {
      enabled: this.isActive(),
      ...schedule,
      waiting: this.waiting.size,
      stats: { ...this.stats },
      ...this.stats,
      deferredTotal: this.stats.deferredTotal,
      resumedTotal: this.stats.resumedTotal,
      cancelledTotal: this.stats.cancelledTotal,
    }
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.release([...this.waiting.values()], 'dispose')
    this.clearGateTimer()
  }
}
