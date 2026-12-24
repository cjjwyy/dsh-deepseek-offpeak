import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable, Writable } from 'node:stream'
import { apply, Config } from '../index.js'
import { STATE_PATH, TOGGLE_PATH, createHandler, createSettingController, readEnabled } from '../lib/plugin.js'
import { OffpeakGate } from '../lib/gate.js'

const at = (local) => Date.parse(local)
const flush = async () => {
  for (let index = 0; index < 12; index += 1) await Promise.resolve()
}

class CaptureResponse extends Writable {
  constructor() {
    super()
    this.statusCode = null
    this.headers = {}
    this.chunks = []
  }
  _write(chunk, _encoding, callback) {
    this.chunks.push(Buffer.from(chunk))
    callback()
  }
  writeHead(status, headers) {
    this.statusCode = status
    this.headers = headers
    return this
  }
  json() {
    return JSON.parse(Buffer.concat(this.chunks).toString('utf8'))
  }
}

function request({ method = 'GET', path = STATE_PATH, body, headers = {}, address = '127.0.0.1' } = {}) {
  const serialized = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
  const req = Readable.from(serialized === undefined ? [] : [Buffer.from(serialized)])
  req.method = method
  req.url = path
  req.socket = { remoteAddress: address }
  req.headers = {
    host: '127.0.0.1:8326',
    origin: 'http://127.0.0.1:8326',
    'sec-fetch-site': 'same-origin',
    ...(serialized === undefined ? {} : { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(serialized)) }),
    ...headers,
  }
  return req
}

async function invoke(handler, req) {
  const res = new CaptureResponse()
  await handler(req, res)
  return res
}

function setup(start = at('2026-12-24T10:00:00+08:00'), enabled = true) {
  const state = { enabled }
  let now = start
  const gate = new OffpeakGate({ enabled: () => state.enabled, now: () => now })
  return { gate, state, setNow: (value) => { now = value } }
}

test('schema exposes a volatile enabled field', () => {
  assert.equal(typeof Config, 'function')
  const evaluated = Config({})
  assert.equal(typeof evaluated.enabled.get, 'function')
  assert.equal(evaluated.enabled.get(), false)
  assert.equal(Config.dict.enabled.meta.description !== undefined, true)
})

test('readEnabled accepts resolved booleans and Cordis volatile getters', () => {
  assert.equal(readEnabled(undefined), false)
  assert.equal(readEnabled({}), false)
  assert.equal(readEnabled({ enabled: true }), true)
  assert.equal(readEnabled({ enabled: false }), false)
  assert.equal(readEnabled({ enabled: { get: () => true } }), true)
  assert.equal(readEnabled({ enabled: { get: () => false } }), false)
})

test('setting controller locates the plugin row and merges inherited/current raw config', async () => {
  let saved = false
  const entry = { options: { id: 'dsh-deepseek-offpeak', config: { enabled: { get: () => saved } } } }
  let calls = 0
  const ctx = {
    configEditor: {
      entries: () => [{ options: { id: 'another-plugin', config: {} } }, entry],
      async edit(target, change) {
        calls += 1
        assert.equal(target, entry)
        const next = change({ enabled: saved, keepCurrent: 1 }, { enabled: false, keepInherited: 2 })
        assert.deepEqual(next, { enabled: true, keepInherited: 2, keepCurrent: 1 })
        saved = next.enabled
      },
    },
  }
  const controller = createSettingController(ctx)
  assert.equal(controller.get(), false)
  await controller.set(true)
  assert.equal(controller.get(), true)
  assert.equal(calls, 1)
})

test('state route returns a schedule and reflects waiting gate count', async () => {
  const { gate } = setup()
  const handler = createHandler({ gate, updateEnabled: async () => {} })
  const waiting = gate.acquire({ provider: 'deepseek', model: 'deepseek-chat' })
  const res = await invoke(handler, request())
  assert.equal(res.statusCode, 200)
  assert.equal(res.headers['cache-control'], 'no-store')
  assert.equal(res.headers['x-content-type-options'], 'nosniff')
  const payload = res.json()
  assert.equal(payload.ok, true)
  assert.equal(payload.state.enabled, true)
  assert.equal(payload.state.phase, 'peak')
  assert.equal(payload.state.waiting, 1)
  assert.equal(payload.state.nextTransition.atMs, at('2026-12-24T12:00:00+08:00'))
  gate.dispose()
  await waiting
})

test('loopback + same-origin guard rejects cross-site, foreign Origin, and non-loopback requests', async () => {
  const { gate } = setup()
  const handler = createHandler({ gate, updateEnabled: async () => { throw new Error('must not run') } })
  const cases = [
    request({ headers: { 'sec-fetch-site': 'cross-site' } }),
    request({ headers: { origin: 'http://evil.example' }, method: 'POST', path: TOGGLE_PATH, body: { enabled: false } }),
    request({ headers: { host: 'evil.example' } }),
    request({ address: '192.168.1.25' }),
  ]
  for (const req of cases) {
    const res = await invoke(handler, req)
    assert.equal(res.statusCode, 403)
    assert.deepEqual(res.json(), { ok: false, error: 'forbidden' })
  }
})

test('GET state rejects other methods with Allow and does not touch config', async () => {
  const { gate } = setup()
  let updates = 0
  const handler = createHandler({ gate, updateEnabled: async () => { updates += 1 } })
  const res = await invoke(handler, request({ method: 'POST', path: STATE_PATH }))
  assert.equal(res.statusCode, 405)
  assert.equal(res.headers.allow, 'GET')
  assert.equal(res.json().error, 'method_not_allowed')
  assert.equal(updates, 0)
})

test('toggle validates JSON shape and content type before persisting', async () => {
  const { gate } = setup()
  let updates = 0
  const handler = createHandler({ gate, updateEnabled: async () => { updates += 1 } })
  for (const bad of [
    { body: {} },
    { body: { enabled: 'false' } },
    { body: { enabled: true, extra: 1 } },
    { body: { enabled: true, extra: 1 }, headers: {} },
    { body: '{broken', headers: {} },
  ]) {
    const res = await invoke(handler, request({ method: 'POST', path: TOGGLE_PATH, ...bad }))
    assert.equal(res.statusCode, 400)
    assert.equal(res.json().ok, false)
  }
  const wrongType = await invoke(handler, request({ method: 'POST', path: TOGGLE_PATH, body: { enabled: true }, headers: { 'content-type': 'text/plain' } }))
  assert.equal(wrongType.statusCode, 415)
  const notObject = await invoke(handler, request({ method: 'POST', path: TOGGLE_PATH, body: 'true', headers: {} }))
  assert.equal(notObject.statusCode, 400)
  const tooBig = await invoke(handler, request({ method: 'POST', path: TOGGLE_PATH, body: { enabled: true, padding: 'x'.repeat(5000) }, headers: {} }))
  assert.equal(tooBig.statusCode, 413)
  assert.equal(updates, 0)
  const wrongMethod = await invoke(handler, request({ method: 'GET', path: TOGGLE_PATH }))
  assert.equal(wrongMethod.statusCode, 405)
  assert.equal(wrongMethod.headers.allow, 'POST')
})

test('toggle persists through DSH configEditor and immediately releases peak waiters', async () => {
  const { gate, state } = setup()
  let editCalls = 0
  const handler = createHandler({
    gate,
    updateEnabled: async (value) => {
      editCalls += 1
      state.enabled = value
    },
  })
  let starts = 0
  const pending = gate.wrap({ provider: 'opencode-go', model: 'deepseek-v4.1-flash' }, () => {
    starts += 1
    return (async function* generate() { yield 'continued' })()
  })[Symbol.asyncIterator]().next()
  await flush()
  assert.equal(starts, 0)
  const res = await invoke(handler, request({ method: 'POST', path: TOGGLE_PATH, body: { enabled: false } }))
  assert.equal(res.statusCode, 200)
  assert.equal(editCalls, 1)
  assert.equal(state.enabled, false)
  assert.equal(res.json().state.enabled, false)
  assert.equal(res.json().state.waiting, 0)
  assert.deepEqual(await pending, { done: false, value: 'continued' })
  assert.equal(starts, 1)
})

test('a config persistence failure returns a stable error, rolls state back, and keeps existing waiters', async () => {
  const { gate, state } = setup()
  const handler = createHandler({
    gate,
    updateEnabled: async () => {
      // Simulate configEditor rejecting and rolling back its write.
      throw new Error('C:\\secret\\profile\\cordis.patch.yml: permission denied')
    },
  })
  const pending = gate.acquire({ provider: 'deepseek', model: 'deepseek-reasoner' })
  const res = await invoke(handler, request({ method: 'POST', path: TOGGLE_PATH, body: { enabled: false } }))
  assert.equal(res.statusCode, 409)
  assert.deepEqual(res.json(), { ok: false, error: 'config_update_failed' })
  assert.equal(state.enabled, true)
  assert.equal(gate.snapshot().waiting, 1)
  gate.dispose()
  await pending
})

test('apply wires the LLM waterfall, routes, config persistence, and cleanup', async () => {
  let stored = true
  const volatile = { get: () => stored }
  const config = { enabled: volatile }
  const entry = { options: { id: 'dsh-deepseek-offpeak', config } }
  const routes = new Map()
  const events = new Map()
  const disposers = []
  const ctx = {
    effect(factory) {
      const dispose = factory()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
    on(name, callback) {
      events.set(name, callback)
      return () => events.delete(name)
    },
    webServer: {
      register(route) {
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    },
    configEditor: {
      entries: () => [entry],
      async edit(target, change) {
        assert.equal(target, entry)
        stored = change({ enabled: stored }, { enabled: false }).enabled
      },
    },
  }
  apply(ctx, config)
  assert.equal(typeof events.get('llm/stream'), 'function')
  assert.equal(routes.get(STATE_PATH).auth, 'required')
  assert.equal(routes.get(TOGGLE_PATH).auth, 'required')

  // The test runs in the evening in Beijing; use the handler-backed gate's
  // own clock by asking the route whether it is off-peak. The wrapper must
  // pass through or hold consistently with that snapshot.
  let starts = 0
  const stream = events.get('llm/stream')({ provider: 'deepseek', model: 'deepseek-chat' }, () => {
    starts += 1
    return (async function* generate() { yield 'ok' })()
  })
  const first = stream[Symbol.asyncIterator]().next()
  let state = (await invoke(routes.get(STATE_PATH).handler, request())).json().state
  if (state.phase === 'peak') {
    await flush()
    assert.equal(starts, 0)
    // Toggling the persisted volatile field off releases it immediately.
    const toggle = await invoke(routes.get(TOGGLE_PATH).handler, request({ method: 'POST', path: TOGGLE_PATH, body: { enabled: false } }))
    assert.equal(toggle.statusCode, 200)
    assert.equal(stored, false)
    assert.equal(toggle.json().state.enabled, false)
    assert.deepEqual(await first, { done: false, value: 'ok' })
  } else {
    assert.deepEqual(await first, { done: false, value: 'ok' })
  }
  assert.equal(starts, 1)

  for (const dispose of disposers.reverse()) dispose()
  assert.equal(routes.size, 0)
  assert.equal(events.size, 0)
})
