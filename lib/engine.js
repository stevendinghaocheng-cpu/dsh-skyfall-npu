/**
 * The Skydive engine: one native macOS binary over one stdio JSON-RPC channel.
 *
 * No Skyfall.app and no CUA plugin. The binary reads the accessibility tree,
 * posts CGEvents, lists windows and captures a single window; the plugin keeps
 * one process alive so a click resolves an [e1] id from the last `look` without
 * re-reading the tree.
 */
import { spawn, execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, rename } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export const ENGINE_RELATIVE = join('native', 'bin', 'darwin-arm64', 'skydive-engine')
export const SWIFT_RELATIVE = join('native', 'macos', 'SkydiveEngine.swift')

export function enginePath(packageDir) {
  return join(packageDir, ENGINE_RELATIVE)
}

/** Build the engine with Apple's swiftc when the shipped binary is missing. */
export async function buildEngine(packageDir, { timeoutMs = 180000 } = {}) {
  const out = enginePath(packageDir)
  const src = join(packageDir, SWIFT_RELATIVE)
  if (!existsSync(src)) throw new Error(`missing source ${src}`)
  await mkdir(dirname(out), { recursive: true })
  const tmp = `${out}.new`
  await new Promise((resolve, reject) => {
    execFile('/usr/bin/swiftc', [
      '-O', '-framework', 'AppKit', '-framework', 'ApplicationServices', '-framework', 'CoreGraphics',
      src, '-o', tmp,
    ], { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`swiftc failed: ${stderr || stdout || error.message}`))
      else resolve()
    })
  })
  await chmod(tmp, 0o755)
  await rename(tmp, out)
  return { path: out, built: true }
}

/** Resolve the engine binary, building it once when needed. */
export async function resolveEngine(packageDir) {
  const path = enginePath(packageDir)
  if (existsSync(path)) return { path, built: false }
  return buildEngine(packageDir)
}

export class EngineClient {
  constructor(path, { timeoutMs = 60000 } = {}) {
    this.path = path
    this.timeoutMs = timeoutMs
    this.proc = null
    this.buffer = ''
    this.pending = new Map()
    this.next = 1
    this.ready = null
  }

  start() {
    if (this.proc) return this.ready
    this.proc = spawn(this.path, [], { stdio: ['pipe', 'pipe', 'pipe'] })
    let stderr = ''
    this.proc.stderr.on('data', (d) => { stderr += d.toString(); if (stderr.length > 8192) stderr = stderr.slice(-8192) })
    this.proc.on('exit', () => this.#fail(new Error(`engine exited: ${stderr.trim().slice(0, 200)}`)))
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
    this.ready = new Promise((resolve) => {
      const id = this.next++
      this.pending.set(id, (msg) => resolve(msg))
      this.proc.stdin.write(JSON.stringify({ id, method: 'doctor' }) + '\n')
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); resolve({ ok: false, error: 'doctor timed out' }) } }, 10000)
    })
    return this.ready
  }

  async call(method, params = {}) {
    await this.start()
    if (!this.proc) throw new Error('engine is not running')
    const id = this.next++
    const msg = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${method} timed out after ${this.timeoutMs}ms`)) }, this.timeoutMs)
      this.pending.set(id, (m) => { clearTimeout(timer); resolve(m) })
      this.proc.stdin.write(JSON.stringify({ id, method, params }) + '\n')
    })
    if (msg.error) throw new Error(`${method}: ${msg.error}`)
    return msg
  }

  #fail(err) {
    for (const [, done] of this.pending) done({ id: 0, ok: false, error: err.message })
    this.pending.clear()
    this.proc = null
    this.ready = null
  }

  async close() {
    this.#fail(new Error('closed'))
    const proc = this.proc
    this.proc = null
    this.ready = null
    if (!proc) return
    // Drop the stream handles first, or Node waits on them and never exits.
    proc.stdout?.destroy()
    proc.stderr?.destroy()
    proc.stdin?.end()
    proc.unref()
    proc.kill()
  }
}


