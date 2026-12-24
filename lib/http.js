// Request hardening follows the same loopback + same-origin policy used by
// DSH's bundled local plugins. The route also asks DSH for `auth: 'required'`.

function isLoopbackHostname(hostname) {
  if (hostname === 'localhost' || hostname === '[::1]' || hostname === '::1') return true
  const parts = hostname.split('.')
  return parts.length === 4 && parts[0] === '127'
    && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
}

function isLoopbackAddress(address) {
  if (typeof address !== 'string' || address === '') return false
  if (address === '::1') return true
  return isLoopbackHostname(address.startsWith('::ffff:') ? address.slice(7) : address)
}

export function isTrustedRequest(req) {
  if (!isLoopbackAddress(req?.socket?.remoteAddress)) return false
  const host = req?.headers?.host
  if (typeof host !== 'string' || host === '') return false
  let hostUrl
  try {
    hostUrl = new URL(`http://${host}`)
  } catch {
    return false
  }
  if (hostUrl.username || hostUrl.password || hostUrl.pathname !== '/' || hostUrl.search || hostUrl.hash) return false
  if (!isLoopbackHostname(hostUrl.hostname)) return false
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = req.headers.origin
  if (origin === undefined) return true
  try {
    const originUrl = new URL(origin)
    return (originUrl.protocol === 'http:' || originUrl.protocol === 'https:') && originUrl.host === hostUrl.host
  } catch {
    return false
  }
}

export function sendJson(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...headers,
  })
  res.end(body)
}

export class HttpError extends Error {
  constructor(status, code) {
    super(code)
    this.name = 'HttpError'
    this.status = status
    this.code = code
  }
}

export async function readJsonBody(req, maxBytes = 4096) {
  const contentType = String(req.headers?.['content-type'] ?? '').split(';', 1)[0].trim().toLowerCase()
  if (contentType !== 'application/json') throw new HttpError(415, 'unsupported_media_type')
  const declared = Number(req.headers?.['content-length'])
  if (Number.isFinite(declared) && declared > maxBytes) throw new HttpError(413, 'payload_too_large')

  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let settled = false
    const cleanup = () => {
      req.off?.('data', onData)
      req.off?.('end', onEnd)
      req.off?.('error', onError)
      req.off?.('aborted', onAborted)
    }
    const fail = (error) => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    const onData = (chunk) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buffer.length
      if (size > maxBytes) {
        req.resume?.()
        fail(new HttpError(413, 'payload_too_large'))
        return
      }
      chunks.push(buffer)
    }
    const onEnd = () => {
      if (settled) return
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (value === null || typeof value !== 'object' || Array.isArray(value)) {
          fail(new HttpError(400, 'invalid_json_object'))
          return
        }
        settled = true
        cleanup()
        resolve(value)
      } catch {
        fail(new HttpError(400, 'invalid_json'))
      }
    }
    const onError = () => fail(new HttpError(400, 'invalid_request'))
    const onAborted = () => fail(new HttpError(400, 'request_aborted'))
    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
    req.on('aborted', onAborted)
  })
}
