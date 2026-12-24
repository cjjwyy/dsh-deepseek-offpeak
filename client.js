window.__ModuleLoader__.load({
  id: 'dsh-deepseek-offpeak',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    const STYLE_ID = 'dsh-deepseek-offpeak/styles'
    const STATE_URL = '/api/dsh-deepseek-offpeak/state'
    const TOGGLE_URL = '/api/dsh-deepseek-offpeak/toggle'
    const POLL_MS = 5000
    const WAITING_POLL_MS = 1000
    const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000

    const CSS = `
.dso-toggle {
  appearance: none;
  -webkit-appearance: none;
  border: 0;
  margin: 0;
  padding: 0 8px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  flex: none;
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent;
  color: var(--dsw-alias-label-secondary, #a3a3a3);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  letter-spacing: 0;
  white-space: nowrap;
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
  transition: background-color 140ms ease, color 140ms ease, opacity 140ms ease;
}
.dso-toggle:not(:disabled):hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12));
  color: var(--dsw-alias-label-primary, #f5f5f5);
}
.dso-toggle:not(:disabled):active {
  background: var(--dsw-alias-interactive-bg-active, rgba(128, 128, 128, 0.18));
}
.dso-toggle:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, #4d6bfe);
  outline-offset: 1px;
}
.dso-toggle:disabled {
  cursor: default;
  opacity: 0.62;
}
.dso-toggle[data-enabled="true"] {
  color: var(--dsw-alias-label-primary, #f5f5f5);
}
.dso-icon {
  width: 14px;
  height: 14px;
  flex: none;
  display: block;
  color: var(--dsw-alias-label-tertiary, #8a8a8a);
  transition: color 140ms ease;
}
.dso-toggle:not(:disabled):hover .dso-icon {
  color: currentColor;
}
.dso-toggle[data-enabled="true"][data-phase="offpeak"] .dso-icon {
  color: var(--dsw-alias-state-success-primary, #4cb782);
}
.dso-toggle[data-enabled="true"][data-phase="peak"] .dso-icon {
  color: var(--dsw-alias-state-warn-primary, #e6a23c);
}
.dso-label {
  display: inline-block;
}
.dso-detail {
  display: inline-block;
  color: var(--dsw-alias-label-tertiary, #8a8a8a);
  font-variant-numeric: tabular-nums;
}
.dso-live {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
.dso-toggle[data-enabled="true"][data-phase="peak"] .dso-detail[data-waiting="true"] {
  color: var(--dsw-alias-state-warn-label, #e6a23c);
}
.dso-toggle[data-error="true"][data-enabled][data-phase] .dso-icon,
.dso-toggle[data-error="true"][data-enabled][data-phase] .dso-detail {
  color: var(--dsw-alias-state-error-primary, #e5534b);
}
.dso-toggle[data-waiting="true"] .dso-icon {
  animation: dso-waiting-breathe 2.4s ease-in-out infinite;
}
@keyframes dso-waiting-breathe {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.42; }
}
@media (prefers-reduced-motion: reduce) {
  .dso-toggle, .dso-icon { transition: none; }
  .dso-toggle[data-waiting="true"] .dso-icon { animation: none; }
}
@media (max-width: 720px) {
  .dso-detail { display: none; }
}
`

    function mountStyles() {
      let style = document.getElementById(STYLE_ID)
      if (!style) {
        style = document.createElement('style')
        style.id = STYLE_ID
        document.head.appendChild(style)
      }
      style.textContent = CSS
      return () => {
        if (style && style.parentNode) style.parentNode.removeChild(style)
      }
    }

    async function requestState(url, init, signal) {
      const response = await fetch(url, {
        credentials: 'same-origin',
        cache: 'no-store',
        ...init,
        headers: {
          accept: 'application/json',
          ...(init && init.headers ? init.headers : {}),
        },
        signal,
      })
      if (!response.ok) throw new Error('offpeak_http_' + response.status)
      const payload = await response.json()
      if (!payload || payload.ok !== true || !payload.state || typeof payload.state.enabled !== 'boolean') {
        throw new Error('offpeak_invalid_payload')
      }
      return payload.state
    }

    function formatTransition(atMs, currentDate) {
      const shifted = new Date(atMs + BEIJING_OFFSET_MS).toISOString()
      const day = shifted.slice(0, 10)
      const clock = shifted.slice(11, 16)
      return day === currentDate ? clock : day.slice(0, 4) === currentDate.slice(0, 4)
        ? day.slice(5) + ' ' + clock
        : day + ' ' + clock
    }

    function tooltipFor(state, pending, hasError) {
      if (!state) {
        return hasError ? 'DeepSeek 谷时守护 · 暂时无法读取状态，将自动重试' : 'DeepSeek 谷时守护 · 正在读取状态…'
      }
      const enabled = state.enabled
      const peak = state.phase === 'peak'
      const lines = ['DeepSeek 谷时守护 · ' + (enabled ? '已开启' : '已关闭')]
      let phase
      if (state.reason === 'weekend') phase = '周末 · 全天谷时'
      else if (state.reason === 'holiday') phase = (state.holiday || '法定节假日') + ' · 全天谷时'
      else phase = state.phaseLabel + ' · ' + state.clock.slice(0, 5)
      lines.push('北京时间 ' + state.date + ' ' + state.weekday + ' · ' + phase)
      if (!enabled) {
        lines.push('点击开启：峰时暂存新的 DeepSeek 请求，进入谷时自动继续。')
      } else if (peak) {
        lines.push('等待中的 DeepSeek 请求：' + state.waiting + '。已开始的生成和工具继续运行，其他模型不受影响。')
        lines.push(formatTransition(state.nextTransition.atMs, state.date) + ' 进入谷时后自动继续。')
      } else {
        lines.push('现在可正常发送 DeepSeek 请求。下一峰时：' + formatTransition(state.nextTransition.atMs, state.date) + '。')
        lines.push('到峰时后只暂存新的 DeepSeek 请求，已开始的生成和工具继续运行。')
      }
      if (!state.calendarKnown) {
        lines.push('节假日日历目前覆盖至 ' + state.calendarThrough + ' 年，请更新插件后再依赖节假日判断。')
      }
      if (hasError) lines.push('状态同步暂时中断，正在自动重试；当前显示最近一次状态。')
      if (pending) lines.push('正在保存设置…')
      return lines.join('\n')
    }

    function accessibleTextFor(state, pending, hasError) {
      let text
      if (!state) {
        text = hasError ? '谷时守护，状态读取中断，正在自动重试' : '谷时守护，正在读取状态'
      } else {
        text = state.enabled ? '谷时守护，已开启，' : '谷时守护，已关闭，'
        if (!state.enabled) {
          text += state.phase === 'peak' ? '当前峰时，守护未启用' : '当前谷时'
        } else if (state.phase === 'peak') {
          text += state.waiting > 0
            ? '峰时，正在等待 ' + state.waiting + ' 个 DeepSeek 请求'
            : '峰时，新的 DeepSeek 请求将自动暂存'
        } else if (state.reason === 'weekend') {
          text += '周末谷时'
        } else if (state.reason === 'holiday') {
          text += (state.holiday || '法定节假日') + '谷时'
        } else {
          text += '谷时'
        }
      }
      if (hasError && state) text += '，状态同步暂时中断，正在自动重试'
      if (pending) text += '，正在保存设置'
      return text
    }

    function MoonIcon() {
      return h('svg', {
        className: 'dso-icon',
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      }, h('path', { d: 'M20.2 15.2A8.5 8.5 0 0 1 8.8 3.8 8.5 8.5 0 1 0 20.2 15.2Z' }))
    }

    function delayFor(next) {
      const now = Date.now()
      const untilBoundary = next.nextTransition.atMs - now
      const cap = next.waiting > 0 ? WAITING_POLL_MS : POLL_MS
      if (untilBoundary > 0 && untilBoundary < cap) return untilBoundary + 120
      return cap
    }

    function OffpeakDock() {
      const [state, setState] = useState(null)
      const [pending, setPending] = useState(false)
      const [hasError, setHasError] = useState(false)
      const generation = useRef(0)
      const mounted = useRef(true)

      useEffect(() => {
        mounted.current = true
        let stopped = false
        let timer = null
        const controllers = new Set()

        async function tick() {
          const requestGeneration = generation.current
          const controller = new AbortController()
          controllers.add(controller)
          let delay = POLL_MS
          try {
            const next = await requestState(STATE_URL, {}, controller.signal)
            if (stopped) return
            delay = delayFor(next)
            if (requestGeneration === generation.current) {
              setState(next)
              setHasError(false)
            }
          } catch (error) {
            if (stopped || (error && error.name === 'AbortError')) return
            if (requestGeneration === generation.current) setHasError(true)
          } finally {
            controllers.delete(controller)
            if (!stopped) {
              timer = window.setTimeout(() => {
                timer = null
                tick()
              }, delay)
            }
          }
        }

        tick()
        return () => {
          stopped = true
          mounted.current = false
          if (timer !== null) window.clearTimeout(timer)
          for (const controller of controllers) controller.abort()
        }
      }, [])

      const toggle = useCallback(async () => {
        if (pending || state === null) return
        const desired = !state.enabled
        generation.current += 1
        setPending(true)
        try {
          const next = await requestState(TOGGLE_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ enabled: desired }),
          })
          if (!mounted.current) return
          setState(next)
          setHasError(false)
        } catch {
          if (mounted.current) setHasError(true)
        } finally {
          if (mounted.current) setPending(false)
        }
      }, [pending, state])

      const enabled = state !== null && state.enabled
      const waiting = state !== null && state.waiting > 0
      const phase = state ? state.phase : 'unknown'
      let detail = ''
      if (hasError) detail = state ? '同步中断' : '读取失败'
      else if (enabled && phase === 'peak') detail = state.waiting > 0 ? '峰时 · 等待 ' + state.waiting : '峰时 · 自动暂停'
      else if (enabled && phase === 'offpeak') detail = '谷时'
      const title = tooltipFor(state, pending, hasError)
      const accessibleText = accessibleTextFor(state, pending, hasError)

      return h(React.Fragment, null,
        h('button', {
          type: 'button',
          className: 'dso-toggle',
          title,
          'aria-label': accessibleText,
          'aria-pressed': enabled,
          'aria-busy': pending,
          disabled: pending || state === null,
          'data-dsh-deepseek-offpeak': 'toggle',
          'data-enabled': String(enabled),
          'data-phase': phase,
          'data-waiting': String(enabled && waiting),
          'data-error': String(hasError),
          onClick: toggle,
        },
        h(MoonIcon),
        h('span', { className: 'dso-label' }, '谷时守护'),
        detail ? h('span', { className: 'dso-detail', 'data-waiting': String(enabled && waiting) }, '· ' + detail) : null),
        h('span', { className: 'dso-live', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' }, accessibleText))
    }

    return {
      name: 'dsh-deepseek-offpeak',
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(mountStyles, 'dsh-deepseek-offpeak: styles')
        ctx.effect(() => ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'dsh-deepseek-offpeak:toggle',
          order: 30,
          registrant: 'dsh-deepseek-offpeak',
        }, () => h(OffpeakDock))), 'dsh-deepseek-offpeak: composer dock toggle')
      },
    }
  },
})
