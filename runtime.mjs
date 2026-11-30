import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { downloadRegistryModel } from './registry.mjs'

const location = join(homedir(), '.local', 'share', 'weknora-lite')
const ollamaUrl = 'http://127.0.0.1:11434'
export const weknoraUrl = 'http://127.0.0.1:8391'
const agent = 'cn.tencent.weknora.lite'
const setupLog = join(homedir(), '.local', 'share', 'weknora-lite-setup.log')
const profile = join(location, 'config', 'builtin_models.yaml')
const envPath = join(location, '.env.lite')
const installer = fileURLToPath(new URL('./install-native.sh', import.meta.url))
const commandEnv = { ...process.env, PATH: `${process.env.PATH || ''}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin` }

const models = `builtin_models:
  - id: builtin-ollama-chat
    type: KnowledgeQA
    source: local
    is_default: true
    name: qwen3:8b
    parameters:
      context_window: 8192
  - id: builtin-ollama-embedding
    type: Embedding
    source: local
    is_default: true
    name: qwen3-embedding:0.6b
    parameters:
      embedding_parameters:
        dimension: 1024
`

async function hasFile(path) {
  try { await access(path); return true }
  catch (error) { if (error.code === 'ENOENT') return false; throw error }
}

async function json(url, signal) {
  try {
    const res = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(1800)]) })
    if (res.ok) return await res.json()
    return null
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof TypeError || error instanceof DOMException || error instanceof SyntaxError) return null
    throw error
  }
}

async function run(command, args, signal, { quiet = false } = {}) {
  signal.throwIfAborted()
  await mkdir(join(homedir(), '.local', 'share'), { recursive: true, mode: 0o700 })
  return new Promise((resolve, reject) => {
    const log = quiet ? undefined : createWriteStream(setupLog, { flags: 'a', mode: 0o600 })
    const child = spawn(command, args, { env: commandEnv, signal, stdio: ['ignore', 'pipe', 'pipe'] })
    if (log) {
      log.once('error', reject)
      child.stdout.pipe(log, { end: false })
      child.stderr.pipe(log, { end: false })
    } else {
      child.stdout.resume()
      child.stderr.resume()
    }
    child.once('error', reject)
    child.once('close', code => {
      log?.end()
      if (code === 0) resolve(true)
      else if (quiet) resolve(false)
      else reject(new Error(`${command.split('/').at(-1)} failed. See ${setupLog}.`))
    })
  })
}

async function waitUntil(check, signal, label, attempts = 60) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (await check(signal)) return
    await delay(1000, undefined, { signal })
  }
  throw new Error(`${label} did not become ready.`)
}

const ollamaReady = async signal => typeof (await json(`${ollamaUrl}/api/version`, signal))?.version === 'string'
const hasModel = (name, signal) => json(`${ollamaUrl}/api/tags`, signal).then(data => data?.models?.some(model => model.name === name) === true)
const liteReady = async signal => await hasFile(join(location, 'WeKnora-lite')) && (await json(`${weknoraUrl}/health`, signal))?.status === 'ok'

/** Ask the local Lite server for a session using its private bootstrap capability. */
export async function createLocalSession(signal) {
  const content = await readFile(envPath, 'utf8')
  const token = /^WEKNORA_DSH_SETUP_TOKEN=([a-f0-9]{64})\s*$/m.exec(content)?.[1]
  if (!token || !/^DISABLE_REGISTRATION=true\s*$/m.test(content)) throw new Error('WeKnora local sign-in is not configured.')
  const response = await fetch(`${weknoraUrl}/api/v1/auth/auto-setup`, {
    method: 'POST', headers: { 'X-WeKnora-Desktop-Token': token },
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  })
  if (!response.ok) throw new Error('The local WeKnora server rejected automatic sign-in.')
  const session = await response.json()
  if (typeof session.token !== 'string' || !session.token || typeof session.refresh_token !== 'string' || !session.refresh_token) {
    throw new Error('The local WeKnora server returned an invalid session.')
  }
  return { token: session.token, refresh_token: session.refresh_token }
}

async function startOllama(signal) {
  if (await hasFile('/Applications/Ollama.app')) {
    await run('/usr/bin/open', ['-ga', '/Applications/Ollama.app'], signal)
  } else {
    if (!await hasFile('/opt/homebrew/bin/ollama')) await run('/opt/homebrew/bin/brew', ['install', 'ollama'], signal)
    await run('/bin/launchctl', ['submit', '-l', 'local.weknora.ollama', '--', '/usr/bin/env', 'OLLAMA_HOST=127.0.0.1:11434', '/opt/homebrew/bin/ollama', 'serve'], signal)
  }
  await waitUntil(ollamaReady, signal, 'Ollama')
}

async function pull(name, report, signal) {
  const response = await fetch(`${ollamaUrl}/api/pull`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: name, stream: true }), signal,
  })
  if (!response.ok || !response.body) throw new Error(`Ollama rejected the model download (HTTP ${response.status}).`)
  let line = ''
  const decoder = new TextDecoder()
  for await (const chunk of response.body) {
    line += decoder.decode(chunk, { stream: true })
    const records = line.split('\n')
    line = records.pop()
    for (const record of records) {
      if (!record.trim()) continue
      const event = JSON.parse(record)
      if (typeof event.error === 'string') {
        if (event.error.includes('redirect target not allowed')) return downloadRegistryModel(name, report, signal)
        throw new Error('Ollama could not download this model. Check the network and try again.')
      }
      if (event.total >= 1024 * 1024 && event.completed >= 0) report(event.completed / event.total)
    }
  }
}

async function startLite(signal) {
  if (!await hasFile(join(location, 'WeKnora-lite'))) await run('/bin/bash', [installer, location], signal)
  if (await run('/bin/launchctl', ['list', agent], signal, { quiet: true })) {
    await run('/bin/launchctl', ['start', agent], signal)
  } else {
    const log = join(location, 'weknora.log')
    await run('/bin/launchctl', ['submit', '-l', agent, '-o', log, '-e', log, '--', join(location, 'start.sh')], signal)
  }
  await waitUntil(liteReady, signal, 'WeKnora Lite')
}

async function configured() {
  if (!await hasFile(profile) || await readFile(profile, 'utf8') !== models) return false
  const database = new DatabaseSync(join(location, 'data', 'weknora.db'), { readOnly: true })
  try {
    const installed = database.prepare("SELECT name FROM models WHERE is_builtin=1 AND source='local' AND deleted_at IS NULL").all()
    return ['qwen3:8b', 'qwen3-embedding:0.6b'].every(name => installed.some(row => row.name === name))
  } finally { database.close() }
}

async function connect(signal) {
  const existing = await hasFile(profile) ? await readFile(profile, 'utf8') : undefined
  if (existing !== undefined && existing !== models) throw new Error('WeKnora already has a custom builtin_models.yaml. Preserve that file and add the two models manually.')
  const staging = `${profile}.${process.pid}`
  await writeFile(staging, models, { mode: 0o600 })
  await rename(staging, profile)
  try {
    await run('/bin/launchctl', ['stop', agent], signal)
    await waitUntil(async checkSignal => !await liteReady(checkSignal), signal, 'WeKnora stop', 20)
    await startLite(signal)
  } catch (error) {
    // A retry must re-apply the model file if the running server never loaded it.
    if (existing === undefined) await rm(profile, { force: true })
    throw error
  }
}

/** Install only on the Mac running the local Harness Web host. */
export function localDependencies() {
  return [
    { id: 'ollama', check: ollamaReady, install: (_, signal) => startOllama(signal) },
    { id: 'embedding', check: signal => hasModel('qwen3-embedding:0.6b', signal), install: (report, signal) => pull('qwen3-embedding:0.6b', report, signal) },
    { id: 'chat', check: signal => hasModel('qwen3:8b', signal), install: (report, signal) => pull('qwen3:8b', report, signal) },
    { id: 'weknora', check: liteReady, install: (_, signal) => startLite(signal) },
    { id: 'connect', check: async signal => await liteReady(signal) && await configured(), install: (_, signal) => connect(signal) },
  ]
}
