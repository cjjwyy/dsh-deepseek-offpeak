import { HttpError, isTrustedRequest, readJsonBody, sendJson } from './http.js'

export const PLUGIN_ID = 'dsh-deepseek-offpeak'
export const STATE_PATH = '/api/dsh-deepseek-offpeak/state'
export const TOGGLE_PATH = '/api/dsh-deepseek-offpeak/toggle'

/** Read a resolved boolean or a Cordis Volatile wrapper around one. */
export function readEnabled(config) {
  const field = config?.enabled
  return typeof field?.get === 'function' ? Boolean(field.get()) : Boolean(field)
}

/**
 * Profile config is the source of truth. The button writes only through DSH's
 * configEditor, so volatile reconciliation updates the gate and the profile's
 * cordis.patch.yml in one step and the choice survives restarts.
 */
export function createSettingController(ctx) {
  function entry() {
    const editor = ctx.configEditor
    const found = editor.entries().find((candidate) => candidate.options?.id === PLUGIN_ID)
    if (!found) throw new Error('The DeepSeek off-peak plugin is not an addressable profile row')
    return found
  }
  return {
    get: () => readEnabled(entry().options?.config),
    async set(value) {
      const currentEntry = entry()
      await ctx.configEditor.edit(currentEntry, (current, inherited) => ({
        ...inherited,
        ...current,
        enabled: value,
      }))
    },
  }
}

export function createHandler({ gate, updateEnabled }) {
  return async function deepseekOffpeakRoute(req, res) {
    if (!isTrustedRequest(req)) {
      sendJson(res, 403, { ok: false, error: 'forbidden' })
      return
    }
    let path
    try {
      path = new URL(req.url ?? '/', 'http://localhost').pathname
    } catch {
      sendJson(res, 400, { ok: false, error: 'invalid_url' })
      return
    }

    if (path === STATE_PATH) {
      if (req.method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { allow: 'GET' })
        return
      }
      try {
        sendJson(res, 200, { ok: true, state: gate.snapshot() })
      } catch {
        sendJson(res, 500, { ok: false, error: 'state_unavailable' })
      }
      return
    }

    if (path === TOGGLE_PATH) {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { allow: 'POST' })
        return
      }
      let body
      try {
        body = await readJsonBody(req)
        if (typeof body.enabled !== 'boolean' || Object.keys(body).some((key) => key !== 'enabled')) {
          throw new HttpError(400, 'enabled_must_be_a_boolean')
        }
      } catch (error) {
        if (error instanceof HttpError) {
          sendJson(res, error.status, { ok: false, error: error.code })
        } else {
          sendJson(res, 400, { ok: false, error: 'invalid_request' })
        }
        return
      }
      try {
        await updateEnabled(body.enabled)
        // Volatile config propagates synchronously through DSH's loader; this
        // also covers an implementation that queues propagation by one tick.
        gate.refresh()
        sendJson(res, 200, { ok: true, state: gate.snapshot() })
      } catch {
        // The editor rolls back rejected writes. Do not reflect profile paths
        // or upstream errors to the browser; expose only a stable error code.
        sendJson(res, 409, { ok: false, error: 'config_update_failed' })
      }
      return
    }

    sendJson(res, 404, { ok: false, error: 'not_found' })
  }
}
