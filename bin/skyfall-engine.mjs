#!/usr/bin/env node
/** Engine CLI: doctor | apps | front | windows | look | click | type | press | scroll | drag | open | capture */
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolveEngine, EngineClient } from '../lib/engine.js'

const pkgDir = dirname(dirname(fileURLToPath(import.meta.url)))
const [cmd, ...rest] = process.argv.slice(2)
const flags = {}
const positional = []
for (let i = 0; i < rest.length; i++) {
  const a = rest[i]
  if (!a.startsWith('--')) { positional.push(a); continue }
  const eq = a.indexOf('=')
  if (eq !== -1) { flags[a.slice(2, eq)] = a.slice(eq + 1); continue }
  const name = a.slice(2)
  // Boolean flags stay boolean; `--app Finder` takes the next token as its value.
  const next = rest[i + 1]
  if (next !== undefined && !next.startsWith('--')) { flags[name] = next; i++ } else { flags[name] = true }
}
const { path } = await resolveEngine(pkgDir)
const c = new EngineClient(path)
const num = (v) => (v === undefined ? undefined : Number(v))
switch (cmd) {
  case 'doctor': case 'apps': case 'front':
    console.log(JSON.stringify(await c.call(cmd), null, 2)); break
  case 'windows': console.log(JSON.stringify(await c.call('windows', { app: flags.app }), null, 2)); break
  case 'look': {
    const r = await c.call('look', { app: flags.app, find: flags.find, maxElements: num(flags.max) ?? 400, includeMenus: flags.menus ? 1 : 0 })
    console.log(r.text); break
  }
  case 'click': console.log(JSON.stringify(await c.call('click', { id: flags.id, x: num(flags.x), y: num(flags.y), button: flags.button, clicks: num(flags.clicks) }))); break
  case 'type': console.log(JSON.stringify(await c.call('type', { id: flags.id, text: positional.join(' '), submit: flags.submit ? 1 : 0 }))); break
  case 'press': console.log(JSON.stringify(await c.call('press', { keys: positional[0] }))); break
  case 'scroll': console.log(JSON.stringify(await c.call('scroll', { id: flags.id, direction: positional[0] ?? 'down', amount: num(flags.amount) ?? 3 }))); break
  case 'drag': console.log(JSON.stringify(await c.call('drag', { x1: num(flags.x1), y1: num(flags.y1), x2: num(flags.x2), y2: num(flags.y2) }))); break
  case 'open': console.log(JSON.stringify(await c.call('open', { app: flags.app, url: flags.url }))); break
  case 'capture': {
    const r = await c.call('capture', { app: flags.app, maxWidth: num(flags.max) ?? 1600 })
    if (!r.ok) { console.error(r.error); process.exit(1) }
    const file = join(tmpdir(), `skyfall-capture-${Date.now()}.jpg`)
    await writeFile(file, Buffer.from(r.dataBase64, 'base64'))
    console.log(JSON.stringify({ ...r, dataBase64: undefined, path: file })); break
  }
  default:
    console.log('Usage: skyfall-engine.mjs doctor|apps|front|windows|look|click|type|press|scroll|drag|open|capture [--app NAME] [--find TEXT] [--max N] [--id e1] [--x N --y N] [--keys cmd+f] [--max-width N]')
    process.exit(cmd ? 1 : 0)
}
await c.close()
process.exit(0)
