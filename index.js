import z from '@deepseek-ai/schemastery'
import { OffpeakGate } from './lib/gate.js'
import { STATE_PATH, TOGGLE_PATH, createHandler, createSettingController, readEnabled } from './lib/plugin.js'

export const name = 'dsh-deepseek-offpeak'
export const inject = ['webServer', 'configEditor']

export const Config = z.object({
  enabled: z.boolean().default(false).volatile().description('峰时暂存新的 DeepSeek 请求，进入谷时自动继续。'),
})

export function apply(ctx, config = {}) {
  const enabled = () => readEnabled(config)
  const gate = new OffpeakGate({ enabled })
  const settings = createSettingController(ctx)
  const updateEnabled = async (value) => {
    if (!gate.disposed) await settings.set(value)
  }
  const handler = createHandler({ gate, updateEnabled })

  ctx.effect(() => () => gate.dispose(), 'dsh-deepseek-offpeak: release waiters')

  // Global LLM boundary: registered adapters and every preset/provider route
  // converge here. Only new DeepSeek calls pass through the gate; everything
  // else continues directly to the next waterfall listener.
  ctx.effect(() => ctx.on('llm/stream', (options, next) => gate.wrap(options, () => next())),
    'dsh-deepseek-offpeak: DeepSeek stream gate')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: STATE_PATH,
    auth: 'required',
    handler,
  }), 'dsh-deepseek-offpeak: state route')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: TOGGLE_PATH,
    auth: 'required',
    handler,
  }), 'dsh-deepseek-offpeak: toggle route')
}

export { OffpeakGate } from './lib/gate.js'
export { evaluateSchedule, isDeepSeekRoute } from './lib/schedule.js'
