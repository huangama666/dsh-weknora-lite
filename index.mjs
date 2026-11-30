import * as tools from '@wxg-prc-cpg/dsh-weknora'
import { createSetup } from './setup.mjs'
import { createLocalSession, localDependencies, weknoraUrl } from './runtime.mjs'
import { createWorkbench } from './workbench.mjs'

export const name = 'weknora-lite-local'

function send(response, code, value) {
  response.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(JSON.stringify(value))
}

/** Only a same-origin local browser can start a machine installation. */
export function isLocalRequest(request) {
  const { host, origin } = request.headers
  const address = request.socket.remoteAddress
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address)) return false
  if (typeof host !== 'string' || !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]{1,5})?$/.test(host)) return false
  if (request.method !== 'POST') return true
  if (request.headers['sec-fetch-site'] !== 'same-origin' || request.headers['x-weknora-setup'] !== 'install') return false
  return origin === `${request.socket.encrypted ? 'https' : 'http'}://${host}`
}

/** Add the first-open setup route and delegate knowledge tools to Tencent's package. */
export function apply(ctx, config = {}) {
  ctx.plugin(tools, { baseUrl: `${weknoraUrl}/api/v1`, apiKey: config.apiKey })
  ctx.inject(['webServer', 'connection'], child => {
    const lifetime = new AbortController()
    const setup = createSetup(localDependencies(), lifetime.signal)
    let workbench
    child.effect(() => async () => {
      lifetime.abort()
      await workbench?.close()
    })
    child.effect(() => child.connection.fetch.register({
      path: '/api/weknora-lite/view', methods: ['POST'], requestBody: 'buffered',
      async fetch(request) {
        const headers = { 'cache-control': 'no-store' }
        const origins = ['127.0.0.1', 'localhost'].map(host => `${child.webServer.protocol}//${host}:${child.webServer.port}`)
        if (!origins.includes(request.headers.get('origin')) || !origins.includes(child.webServer.getOrigin())) {
          return Response.json({ error: 'local-only' }, { status: 403, headers })
        }
        try {
          if ((await setup.status()).phase !== 'ready') return Response.json({ error: 'setup-required' }, { status: 409, headers })
          workbench ??= createWorkbench({ port: config.workbenchPort ?? 8395, upstream: weknoraUrl, ancestors: origins, login: createLocalSession })
          return Response.json({ url: await workbench.open() }, { headers })
        } catch (_error) {
          return Response.json({ error: 'workspace-unavailable' }, { status: 503, headers })
        }
      },
    }))
    child.effect(() => child.webServer.register({
      kind: 'exact',
      path: '/weknora-lite/setup',
      async handler(request, response) {
        if (!isLocalRequest(request)) return send(response, 403, { error: 'local-only' })
        if (!['GET', 'POST'].includes(request.method)) return send(response, 405, { error: 'method' })
        try {
          if (request.method === 'POST') {
            if (process.platform !== 'darwin' || process.arch !== 'arm64') return send(response, 409, { error: 'architecture' })
            void setup.start()
          }
          return send(response, 200, await setup.status())
        } catch (_error) {
          return send(response, 503, { error: 'dependency-check' })
        }
      },
    }))
  })
}
