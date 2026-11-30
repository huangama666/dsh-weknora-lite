import { randomBytes } from 'node:crypto'
import { createServer, request as forward } from 'node:http'

const lifetimeMs = 60_000
const registrationPaths = new Set([
  '/api/v1/auth/register', '/api/v1/auth/register-by-invite', '/api/v1/auth/auto-setup', '/api/v1/system/admin/users/create',
])
const hopHeaders = new Set(['connection', 'transfer-encoding', 'keep-alive', 'upgrade', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer'])

function end(response, status) {
  response.writeHead(status, { 'cache-control': 'no-store' })
  response.end()
}

function headersFor(headers) {
  const connectionOptions = String(headers.connection ?? '').split(',').map(value => value.trim().toLowerCase())
  return Object.fromEntries(Object.entries(headers).filter(([key, value]) => value !== undefined && !hopHeaders.has(key) && !connectionOptions.includes(key)))
}

function framePolicy(headers, ancestors) {
  const policy = headers['content-security-policy']
  if (policy !== "frame-ancestors 'self'" || typeof headers['content-type'] !== 'string' || !headers['content-type'].startsWith('text/html')) return
  delete headers['x-frame-options']
  headers['content-security-policy'] = `frame-ancestors ${ancestors.join(' ')}`
  headers['cache-control'] = 'no-store'
}

function serveSignIn(response, credentials, ancestors) {
  const nonce = randomBytes(18).toString('base64')
  const json = value => JSON.stringify(value).replace(/</g, '\\u003c')
  response.writeHead(200, {
    'cache-control': 'no-store', 'content-type': 'text/html; charset=utf-8', 'referrer-policy': 'no-referrer',
    'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; frame-ancestors ${ancestors.join(' ')}; base-uri 'none'`,
  })
  response.end(`<!doctype html><meta charset="utf-8"><title>WeKnora</title><script nonce="${nonce}">
localStorage.setItem('weknora_token',${json(credentials.token)});
localStorage.setItem('weknora_refresh_token',${json(credentials.refresh_token)});
localStorage.setItem('weknora_lite_mode','true');
location.replace('/platform/knowledge-bases');
</script>`)
}

/** Run the embedded WeKnora page on a separate loopback browser origin. */
export function createWorkbench({ port, upstream, ancestors, login }) {
  const target = new URL(upstream)
  const tickets = new Map()
  const lifetime = new AbortController()
  let ready
  let localOrigin

  const server = createServer((request, response) => {
    if (!localOrigin || request.headers.host !== new URL(localOrigin).host) return end(response, 403)
    if (!request.url?.startsWith('/') || request.url.startsWith('//')) return end(response, 400)
    let path
    let url
    try {
      url = new URL(request.url, localOrigin)
      path = decodeURIComponent(url.pathname).replace(/\/+$/, '')
    } catch (_error) { return end(response, 400) }
    if (url.origin !== localOrigin) return end(response, 400)
    if (path === '/_dsh/open') {
      const token = url.searchParams.get('ticket')
      const expires = tickets.get(token)
      if (request.method !== 'GET' || expires === undefined || expires <= Date.now()) return end(response, 403)
      tickets.delete(token)
      void login(lifetime.signal).then(credentials => serveSignIn(response, credentials, ancestors), () => end(response, 502))
      return
    }
    if (registrationPaths.has(path)) return end(response, 403)
    if (request.method !== 'GET' && request.method !== 'HEAD' && request.headers.origin !== localOrigin) return end(response, 403)
    const headers = headersFor(request.headers)
    delete headers.forwarded
    delete headers.cookie
    const destination = headers['sec-fetch-dest']
    if (destination === 'iframe' || destination === 'document' || /\btext\/html\b/i.test(String(headers.accept ?? ''))) {
      // Reopening must replace any cached HTML that carries the upstream framing policy.
      delete headers['if-modified-since']
      delete headers['if-none-match']
    }
    for (const name of Object.keys(headers)) if (name.startsWith('x-forwarded-') || name === 'x-weknora-desktop-token') delete headers[name]
    headers.host = target.host
    const tunnel = forward(target, { path: url.pathname + url.search, method: request.method, headers, signal: lifetime.signal }, source => {
      const outgoing = headersFor(source.headers)
      delete outgoing['set-cookie']
      framePolicy(outgoing, ancestors)
      if (typeof outgoing.location === 'string' && outgoing.location.startsWith(`${target.origin}/`)) {
        outgoing.location = localOrigin + outgoing.location.slice(target.origin.length)
      }
      response.writeHead(source.statusCode ?? 502, outgoing)
      source.once('error', error => response.destroy(error))
      source.pipe(response)
    })
    tunnel.once('error', error => response.headersSent ? response.destroy(error) : end(response, 502))
    response.once('close', () => { if (!response.writableFinished) tunnel.destroy() })
    request.pipe(tunnel)
  })

  function start() {
    if (ready) return ready
    ready = new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject)
        localOrigin = `http://127.0.0.1:${server.address().port}`
        resolve()
      })
    }).catch(error => { ready = undefined; throw error })
    return ready
  }

  return {
    async open() {
      lifetime.signal.throwIfAborted()
      await start()
      const now = Date.now()
      for (const [token, expires] of tickets) if (expires <= now) tickets.delete(token)
      if (tickets.size >= 32) tickets.delete(tickets.keys().next().value)
      const token = randomBytes(32).toString('base64url')
      tickets.set(token, now + lifetimeMs)
      return `${localOrigin}/_dsh/open?ticket=${token}`
    },
    async close() {
      lifetime.abort()
      tickets.clear()
      if (ready) await Promise.allSettled([ready])
      if (!server.listening) return
      await new Promise(resolve => {
        server.close(resolve)
        server.closeAllConnections()
      })
    },
  }
}
