import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { appendFile, mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const allowed = new Set(['qwen3:8b', 'qwen3-embedding:0.6b'])
const registry = 'https://registry.ollama.ai'
const blobChunkSize = 64 * 1024 * 1024

function curl(args, signal, allowPartial = false) {
  return new Promise((resolve, reject) => {
    let output = ''
    const options = allowPartial ? ['--max-time', '100'] : ['--retry', '2', '--max-time', '120']
    const child = spawn('/usr/bin/curl', ['--proto', '=https', '--proto-redir', '=https', '-fsSL', '--connect-timeout', '15', ...options, ...args], { signal, stdio: ['ignore', 'pipe', 'ignore'] })
    child.stdout.setEncoding('utf8').on('data', data => { output += data })
    child.once('error', reject)
    child.once('close', code => {
      if (code === 0 || allowPartial && [5, 6, 7, 18, 22, 28, 35, 52, 55, 56, 92].includes(code)) resolve(output)
      else reject(new Error(`Ollama registry download failed (curl ${code}).`))
    })
  })
}

async function fileSize(path) {
  try { return (await stat(path)).size }
  catch (error) { if (error.code === 'ENOENT') return 0; throw error }
}

async function sha256(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

async function downloadBlob(url, blob, root, onBytes, signal) {
  const hash = blob.digest.slice(7)
  const target = join(root, 'blobs', `sha256-${hash}`)
  if (await fileSize(target) === blob.size && await sha256(target) === hash) {
    onBytes(blob.size)
    return
  }
  const work = join(root, 'blobs', `.weknora-${hash}`)
  await mkdir(work, { recursive: true, mode: 0o700 })
  const paths = Array.from({ length: Math.ceil(blob.size / blobChunkSize) }, (_, i) => join(work, String(i)))
  let next = 0
  const stop = new AbortController()
  const downloadSignal = AbortSignal.any([signal, stop.signal])
  async function downloadParts() {
    while (next < paths.length) {
      const i = next++
      const offset = i * blobChunkSize
      const count = Math.min(blobChunkSize, blob.size - offset)
      const path = paths[i]
      if (await fileSize(path) !== count) {
        const partial = `${path}.partial`
        const incoming = `${path}.incoming`
        let have = await fileSize(partial)
        if (have > count) { await rm(partial); have = 0 }
        for (let attempt = 0; have < count && attempt < 10; attempt++) {
          const whole = paths.length === 1 && have === 0
          const range = whole ? [] : ['--range', `${offset + have}-${offset + count - 1}`]
          await rm(incoming, { force: true })
          const status = await curl([...range, '--max-filesize', String(count - have), '-o', incoming, '-w', '%{http_code}', url], downloadSignal, true)
          const length = await fileSize(incoming)
          if (status === (whole ? '200' : '206') && length > 0 && length <= count - have) {
            await appendFile(partial, await readFile(incoming), { mode: 0o600 })
            have += length
          }
        }
        await rm(incoming, { force: true })
        if (have !== count) throw new Error('Ollama registry returned an incomplete model blob.')
        await rename(partial, path)
      }
      onBytes(count)
    }
  }
  const workers = Array.from({ length: Math.min(8, paths.length) }, () => downloadParts().catch(error => { stop.abort(error); throw error }))
  const parts = await Promise.allSettled(workers)
  if (parts.some(part => part.status === 'rejected')) throw stop.signal.reason
  const stagedPath = join(work, 'verified')
  const file = await open(stagedPath, 'w', 0o600)
  try {
    for (const path of paths) await file.writeFile(await readFile(path))
  } finally { await file.close() }
  if (await sha256(stagedPath) !== hash) {
    await rm(work, { recursive: true })
    throw new Error('The downloaded Ollama model failed SHA-256 verification.')
  }
  await rename(stagedPath, target)
  await rm(work, { recursive: true })
}

/** Use HTTPS through the current proxy and retain the upstream Ollama manifest and its checked blobs. */
export async function downloadRegistryModel(model, report, signal = new AbortController().signal) {
  if (!allowed.has(model)) throw new Error('Unknown model requested.')
  const [name, tag] = model.split(':')
  const baseUrl = `${registry}/v2/library/${name}`
  const manifestText = await curl(['--max-filesize', '100000', `${baseUrl}/manifests/${tag}`], signal)
  const manifest = JSON.parse(manifestText)
  const blobs = [manifest.config, ...manifest.layers]
  if (blobs.length > 10 || blobs.some(blob => !/^sha256:[a-f0-9]{64}$/.test(blob?.digest) || !Number.isSafeInteger(blob?.size) || blob.size < 1 || blob.size > 6_000_000_000)) {
    throw new Error('Unexpected Ollama registry manifest.')
  }
  const root = process.env.OLLAMA_MODELS || join(homedir(), '.ollama', 'models')
  const manifests = join(root, 'manifests', 'registry.ollama.ai', 'library', name)
  await mkdir(manifests, { recursive: true, mode: 0o700 })
  const total = blobs.reduce((size, blob) => size + blob.size, 0)
  let received = 0
  for (const blob of blobs) {
    await downloadBlob(`${baseUrl}/blobs/${blob.digest}`, blob, root, bytes => { received += bytes; report(received / total) }, signal)
  }
  const stagedManifest = join(manifests, `.${tag}.${process.pid}`)
  await writeFile(stagedManifest, manifestText, { mode: 0o600 })
  await rename(stagedManifest, join(manifests, tag))
}
