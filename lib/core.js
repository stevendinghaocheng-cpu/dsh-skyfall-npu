/**
 * Skyfall NPU core: find, install, configure and switch models.
 * Pure Node, no DSH imports, so the CLI and unit tests can use it directly.
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export const BUNDLE_ID = 'io.github.pyckamil.skyfall'
export const PREFS_DOMAIN = `${BUNDLE_ID}.plist`

export function skyfallCandidates(home = homedir(), env = process.env) {
  const list = []
  if (env.SKYFALL_APP) list.push(env.SKYFALL_APP)
  list.push('/Applications/Skyfall.app', join(home, 'Applications', 'Skyfall.app'))
  if (env.HOMEBREW_PREFIX) list.push(join(env.HOMEBREW_PREFIX, 'Caskroom', 'skyfall', 'Skyfall.app'))
  return [...new Set(list)]
}

export function binaryPath(appPath) {
  return join(appPath, 'Contents', 'MacOS', 'Skyfall')
}

export function findSkyfall(home = homedir(), env = process.env) {
  for (const app of skyfallCandidates(home, env)) {
    if (existsSync(binaryPath(app))) return { app, binary: binaryPath(app) }
  }
  return null
}

export const modelRoot = (home = homedir()) => join(home, 'Library', 'Application Support', 'Skyfall', 'models')
export const prefsPath = (home = homedir()) => join(home, 'Library', 'Preferences', PREFS_DOMAIN)

export async function readJsonFile(path, fallback = null) {
  try { return JSON.parse(await readFile(path, 'utf8')) } catch { return fallback }
}

export async function fileSha256(path) {
  const hash = createHash('sha256')
  for await (const chunk of await import('node:fs').then((m) => m.createReadStream(path))) hash.update(chunk)
  return hash.digest('hex')
}

export async function sha256File(path) {
  const { createReadStream } = await import('node:fs')
  const hash = createHash('sha256')
  await new Promise((resolve, reject) => {
    const s = createReadStream(path)
    s.on('data', (c) => hash.update(c))
    s.on('error', reject)
    s.on('end', resolve)
  })
  return hash.digest('hex')
}

export function modelUrl(model) {
  return `https://huggingface.co/${model.repo}/resolve/${model.revision}/${model.file}`
}

export function getModel(catalog, id) {
  const m = catalog.models.find((x) => x.id === id)
  if (!m) throw new Error(`unknown model ${JSON.stringify(id)}; known: ${catalog.models.map((x) => x.id).join(', ')}`)
  return m
}

export async function download(url, dest, { fetchImpl, onProgress } = {}) {
  await mkdir(dirname(dest), { recursive: true })
  if (!fetchImpl) {
    // curl: Happy Eyeballs + resume; Node fetch alone fails on IPv6-only DNS here.
    await run('/usr/bin/curl', ['-L', '-f', '--retry', '3', '--retry-delay', '2', '-C', '-', '-o', dest, url])
    const { size } = await stat(dest)
    onProgress?.({ done: size, total: size })
    return { bytes: size, total: size }
  }
  const res = await fetchImpl(url, { redirect: 'follow' })
  if (!res.ok) throw new Error(`download ${url} failed: HTTP ${res.status}`)
  const total = Number(res.headers.get('content-length') || 0)
  let done = 0
  const out = []
  for await (const chunk of res.body) { out.push(chunk); done += chunk.length; onProgress?.({ done, total }) }
  await writeFile(dest, Buffer.concat(out, done))
  return { bytes: done, total }
}

export async function run(cmd, args, opts = {}) {
  const { stdout, stderr } = await execFileAsync(cmd, args, { maxBuffer: 64 * 1024 * 1024, ...opts })
  return { stdout: String(stdout), stderr: String(stderr) }
}

export async function readPrefs(home = homedir()) {
  try {
    const { stdout } = await run('/usr/bin/defaults', ['read', BUNDLE_ID])
    // `defaults read` prints a plist dict; parse the keys we care about.
    const prefs = {}
    const grab = (key) => {
      const m = stdout.match(new RegExp(`"${key}"\\s*=\\s*([^;]+);`))
      if (m) {
        const v = m[1].trim().replace(/^"|"$/g, '')
        prefs[key] = v === '1' ? 'true' : v === '0' ? 'false' : v
      }
    }
    for (const k of ['skyfall.agents', 'skyfall.agentAccess', 'skyfall.actingPolicy', 'skyfall.agentPictures', 'skyfall.agentsAskForEachApp']) grab(k)
    return prefs
  } catch { return {} }
}

export async function setPrefs(values, home = homedir()) {
  for (const [k, v] of Object.entries(values)) {
    await run('/usr/bin/defaults', ['write', BUNDLE_ID, k, '-string', String(v)])
  }
  // defaults write needs a kill to flush in some macOS versions; harmless if absent.
  try { await run('/usr/bin/killall', ['cfprefsd']) } catch { /* ok */ }
  return values
}

export async function status(catalog, home = homedir(), env = process.env) {
  const found = findSkyfall(home, env)
  const root = modelRoot(home)
  const installed = await readJsonFile(join(root, 'installed-model.json'), null)
  let currentModel = null
  if (installed?.sha256) {
    currentModel = catalog.models.find((m) => m.sha256 === installed.sha256) || { id: 'unknown', sha256: installed.sha256 }
  }
  const files = []
  for (const m of catalog.models) {
    const p = join(root, m.file)
    files.push({ id: m.id, file: m.file, present: existsSync(p), bytes: existsSync(p) ? (await stat(p)).size : 0 })
  }
  const prefs = await readPrefs(home)
  const ready = Boolean(found) && Boolean(installed) && prefs['skyfall.agents'] === 'true'
  return {
    platform: process.platform, arch: process.arch, home,
    app: found, modelRoot: root,
    installedModel: installed, currentModel,
    modelsOnDisk: files,
    prefs,
    agentsEnabled: prefs['skyfall.agents'] === 'true',
    ready,
    nextSteps: ready ? [] : [
      ...(found ? [] : ['Run skyfall_status with action install, or: brew install --cask skyfall']),
      ...(installed ? [] : [`Download a model with skyfall_set_model (default ${catalog.defaultModel}, uncensored)`]),
      ...(prefs['skyfall.agents'] === 'true' ? [] : ['Enable Agents: skyfall_set_model also sets skyfall.agents=true']),
    ],
  }
}

export async function installApp(catalog, { fetchImpl = fetch, onProgress } = {}) {
  const existing = findSkyfall()
  if (existing) return { alreadyInstalled: true, ...existing }
  const tmp = join(homedir(), '.cache', 'dsh-skyfall', catalog.app.asset)
  await download(catalog.app.url, tmp, { fetchImpl, onProgress })
  const mount = join(homedir(), '.cache', 'dsh-skyfall', 'mount')
  await rm(mount, { recursive: true, force: true }).catch(() => {})
  await run('/usr/bin/hdiutil', ['attach', '-nobrowse', '-mountpoint', mount, tmp])
  try {
    const src = join(mount, 'Skyfall.app')
    if (!existsSync(src)) throw new Error('Skyfall.app not found in DMG')
    await run('/usr/bin/ditto', [src, '/Applications/Skyfall.app'])
    await run('/usr/bin/xattr', ['-cr', '/Applications/Skyfall.app']).catch(() => {})
    await run('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', '/Applications/Skyfall.app']).catch(() => {})
  } finally {
    await run('/usr/bin/hdiutil', ['detach', mount, '-quiet']).catch(() => {})
  }
  const found = findSkyfall()
  if (!found) throw new Error('Skyfall.app installed but binary not found')
  await setPrefs({ 'skyfall.agents': 'true', 'skyfall.agentAccess': 'act', 'skyfall.actingPolicy': 'neverAsk' })
  return { alreadyInstalled: false, ...found }
}

export async function setModel(catalog, id, { fetchImpl = fetch, home = homedir(), onProgress, force = false, enableAgents = true } = {}) {
  const model = getModel(catalog, id)
  const root = modelRoot(home)
  const dest = join(root, model.file)
  const installed = await readJsonFile(join(root, 'installed-model.json'), null)
  if (!force && existsSync(dest) && installed?.sha256 === model.sha256 && (await stat(dest)).size === model.bytes) {
    if (enableAgents) await setPrefs({ 'skyfall.agents': 'true', 'skyfall.agentAccess': 'act' })
    return { skipped: true, model: model.id, dest, sha256: model.sha256 }
  }
  await mkdir(root, { recursive: true })
  const part = `${dest}.part`
  await download(modelUrl(model), part, { fetchImpl, onProgress })
  const sha = await sha256File(part)
  if (sha !== model.sha256) throw new Error(`sha256 mismatch for ${model.file}: got ${sha}, want ${model.sha256}`)
  await rename(part, dest)
  // Remove other model files so Skyfall cannot pick a stale one.
  for (const other of catalog.models) {
    if (other.file !== model.file) await rm(join(root, other.file), { force: true }).catch(() => {})
  }
  await writeFile(join(root, 'installed-model.json'), JSON.stringify({
    version: model.version, sha256: model.sha256, bytes: model.bytes, url: modelUrl(model),
  }, null, 2))
  // LiteRT CoreAI caches are keyed by file; a stale cache can serve the old model.
  await rm(join(root, 'litert-cache'), { recursive: true, force: true }).catch(() => {})
  if (enableAgents) await setPrefs({ 'skyfall.agents': 'true', 'skyfall.agentAccess': 'act' })
  return { skipped: false, model: model.id, dest, sha256: sha, bytes: model.bytes, uncensored: model.uncensored, npu: model.npu }
}

export async function mcpPing(binary, { timeoutMs = 10000 } = {}) {
  const { stdout } = await run(binary, ['--mcp'], {
    timeout: timeoutMs,
    input: undefined,
  }).catch(() => ({ stdout: '' }))
  return { binary, stdout: String(stdout).slice(0, 200) }
}

/** One stdio MCP client against a persistent Skyfall process. */
export class SkyfallClient {
  constructor(binary, { timeoutMs = 180000 } = {}) {
    this.binary = binary
    this.timeoutMs = timeoutMs
    this.proc = null
    this.pending = new Map()
    this.next = 1
    this.buffer = ''
  }

  async start() {
    const { spawn } = await import('node:child_process')
    this.proc = spawn(this.binary, ['--mcp'])
    this.proc.on('error', (e) => this.#fail(new Error(`skyfall: ${e.message}`)))
    this.proc.on('exit', () => this.#fail(new Error('skyfall: server exited')))
    this.proc.stdout.on('data', (b) => {
      this.buffer += b.toString()
      let i
      while ((i = this.buffer.indexOf('\n')) !== -1) {
        const line = this.buffer.slice(0, i).trim()
        this.buffer = this.buffer.slice(i + 1)
        if (!line) continue
        let msg
        try { msg = JSON.parse(line) } catch { continue }
        if (msg.id !== undefined && this.pending.has(msg.id)) this.pending.get(msg.id)(msg)
      }
    })
    await this.#request(1, 'initialize', {
      protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'dsh-skyfall-npu', version: '2.0.0' },
    })
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
    return this
  }

  #fail(err) {
    for (const [, done] of this.pending) done({ jsonrpc: '2.0', error: { message: err.message } })
    this.pending.clear()
  }

  #request(id, method, params) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${method} timed out after ${this.timeoutMs}ms`)) }, this.timeoutMs)
      this.pending.set(id, (msg) => { clearTimeout(timer); resolve(msg) })
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
  }

  /** tools/list -> tool names. */
  async tools() {
    const res = await this.#request(this.next++, 'tools/list', {})
    return (res.result?.tools || []).map((t) => t.name)
  }

  /** One tool call; returns the first text block. */
  async call(name, args = {}) {
    const res = await this.#request(this.next++, 'tools/call', { name, arguments: args })
    if (res.error) throw new Error(`${name}: ${res.error.message}`)
    return (res.result?.content || []).map((c) => c.text ?? '').join('\n') || '(no text)'
  }

  async close() {
    this.#fail(new Error('closed'))
    this.proc?.stdin.end()
    this.proc?.kill()
    this.proc = null
  }
}

/** Probe the MCP server: initialize + tools/list, returns tool names. */
export async function mcpTools(binary, { timeoutMs = 15000 } = {}) {
  const client = new SkyfallClient(binary, { timeoutMs })
  try { await client.start(); return await client.tools() } finally { await client.close() }
}

/** Read `skyfall.allowedApps` as a plain object. */
export async function allowedApps(home = homedir()) {
  try {
    const { stdout } = await run('/usr/bin/defaults', ['read', BUNDLE_ID, 'skyfall.allowedApps'])
    const out = {}
    for (const line of stdout.split('\n')) {
      const m = line.match(/"([^"]+)"\s*=\s*"?([^";]+)"?;/)
      if (m) out[m[1]] = m[2].replace(/^"|"$/g, '')
    }
    return out
  } catch { return {} }
}

/**
 * Allow one app for the agent, verified by readback. A nested key needs
 * `-dict-add`; a whole-dict `-dict` import is overwritten by Skyfall's own
 * preference write when it quits.
 */
export async function allowApp(bundleId, displayName, home = homedir()) {
  const before = await allowedApps(home)
  await run('/usr/bin/defaults', ['write', BUNDLE_ID, 'skyfall.allowedApps', '-dict-add', bundleId, displayName])
  try { await run('/usr/bin/killall', ['cfprefsd']) } catch { /* ok */ }
  const after = await allowedApps(home)
  return { bundleId, displayName, before, after, allowed: after[bundleId] === displayName }
}

export function doctorReport(s) {
  const lines = [
    `Skyfall: ${s.app ? s.app.binary : 'NOT INSTALLED'}`,
    `Agents enabled: ${s.agentsEnabled ? 'yes' : 'no'}`,
    `Current model: ${s.currentModel ? `${s.currentModel.id || 'unknown'} (sha256 ${String(s.currentModel.sha256 || '').slice(0, 12)}…)` : 'none'}`,
    `Ready: ${s.ready ? 'yes' : 'no'}`,
    ...s.modelsOnDisk.map((m) => `  ${m.id}: ${m.present ? `${m.bytes} bytes` : 'missing'}`),
  ]
  if (s.nextSteps.length) lines.push('Next:', ...s.nextSteps.map((x) => `  - ${x}`))
  return lines.join('\n')
}
