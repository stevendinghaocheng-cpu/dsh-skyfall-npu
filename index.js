/**
 * Skydive engine — Host half.
 *
 * Mac desktop control in one bundle: the native engine reads accessibility
 * trees and posts input, and these tools expose it to the agent. Text trees
 * come first and screenshots only when a tree is thin, which is where the
 * speed comes from: no per-call spawn, no screenshot round trip for a click.
 *
 * Skyfall.app is optional. When it exists, the bundle's patch also mounts a
 * Skyfall stdio MCP row for its look/click tools.
 */
import { readFile } from 'node:fs/promises'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EngineClient, buildEngine, resolveEngine } from './lib/engine.js'
import {
  allowedApps, doctorReport, findSkyfall, getModel, installApp, setModel, status,
} from './lib/core.js'

export const name = '@stevendinghaocheng-cpu/dsh-skyfall-npu'

const pkgDir = dirname(fileURLToPath(import.meta.url))
let catalogPromise
const catalog = () => (catalogPromise ??= readFile(join(pkgDir, 'lib', 'models.json'), 'utf8').then(JSON.parse))

/** One engine client for the whole plugin; started on first use. */
let client
const engine = async () => {
  if (client) return client
  const { path } = await resolveEngine(pkgDir)
  client = new EngineClient(path)
  await client.start()
  return client
}

function tool(def) {
  return {
    ...def,
    host: 'independent',
    isConcurrencySafe: () => def.readOnly === true,
    presentCall: () => ({ card: 'generic', title: def.title, kind: def.readOnly ? 'read' : 'other' }),
  }
}

const str = (v, name, max = 4000) => {
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'string') throw new Error(`${name} must be a string`)
  const t = v.trim()
  if (!t.length) return undefined
  if (t.length > max) throw new Error(`${name} is at most ${max} characters`)
  return t
}

const int = (v, name, min, max) => {
  if (v === undefined || v === null) return undefined
  const n = Number(v)
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number`)
  const i = Math.round(n)
  if (i < min || i > max) throw new Error(`${name} is between ${min} and ${max}`)
  return i
}

/** Shared look: app resolution, thin-tree hint, and the [e1] id store. */
async function runLook(args) {
  const app = str(args.app, 'app', 200)
  const find = str(args.find, 'find', 200)
  const maxElements = int(args.maxElements, 'maxElements', 10, 4000) ?? 400
  const includeMenus = args.includeMenus === true
  const c = await engine()
  const r = await c.call('look', { app, find, maxElements, includeMenus: includeMenus ? 1 : 0 })
  const thin = (r.elements ?? 0) <= 12
  const hint = thin
    ? `\n\nThin tree (${r.elements} elements): this app draws its own interface, so accessibility has little to say. Call skyfall_capture {app: "${app ?? 'front'}"} and read the picture instead.`
    : ''
  return { app: r.app, pid: r.pid, window: r.window, elements: r.elements, elapsedMs: r.elapsedMs, text: `${r.text ?? ''}${hint}` }
}

/** Desktop-control priority section text. Order 2990 puts it before the CUA
 * provider's own section (3000) so an agent reading both sees Skyfall first. */
const DESKTOP_CONTROL_GUIDANCE = `## Desktop control: Skyfall first

The skyfall_* tools drive this Mac's apps through the Skydive engine: accessibility
trees as text, screenshots only when a tree is thin. They are the preferred route for
desktop control; the computer-use / cua tools are the fallback for what Skyfall does
not cover.

- Read before acting: skyfall_look (text tree, [e1] ids), then skyfall_click by id.
  Use skyfall_capture only when the tree is thin or pixels are the evidence.
- Typing routes (type/press accept kb):
  - "osascript" (default): System Events keystroke; reliable keyboard on any process
    holding Accessibility, no spawn-per-key.
  - "paste": clipboard + cmd+v; immune to a Chinese IME that converts ASCII keystrokes
    into pinyin. Use for CJK text or any app with an active IME.
  - "cg": direct CGEventPost; needs Input Monitoring (kTCCServiceListenEvent) granted
    to the responsible process. Fastest, no spawn.
- Mouse and keyboard are gated by different TCC services: click/scroll need
  Accessibility; typed keystrokes need Input Monitoring. When clicks land but typed
  text drops, the engine lacks Input Monitoring — the osascript and paste routes do
  not need it.
- Verify with a region screenshot (screencapture -R), not a window capture: a window
  capture can return a stale backing store.`

export function apply(ctx, config = {}) {
  const cfg = { defaultModel: config?.defaultModel ?? 'uncensored-max' }
  // Desktop-control priority section. The CUA provider registers its own
  // section at order 3000 ("use cua_run_code, load the computer-use skill");
  // at 2990 this row states that the Skyfall engine tools are the preferred
  // desktop route and documents the keyboard routes, so an agent reading both
  // sections sees Skyfall first.
  ctx.inject(['systemPrompt'], (scope) => {
    scope.systemPrompt.section({
      name: 'skyfall:desktop-control',
      order: 2990,
      retirement: 'Skyfall desktop-control guidance no longer applies.',
      interpolate: false,
      text: DESKTOP_CONTROL_GUIDANCE,
    })
  })
  ctx.inject(['tools'], (scope) => {
    const add = (t) => { try { scope.tools.register(t) } catch (error) { ctx.logger?.warn?.(`skyfall: ${t.name}: ${error?.message}`) } }

    add(tool({
      name: 'skyfall_look',
      title: 'Skyfall look',
      readOnly: true,
      description: 'Read an app\'s window as text: every control with an [e1] id, its role, label, value and frame, and which have AXPress (marked ‼). No screenshot, so this is the fast path — read it before acting and click the ids it gives. Without `app`, reads the app in front. `find` keeps only matching lines. A thin tree means the app draws itself: use skyfall_capture.',
      parameters: {
        type: 'object',
        properties: {
          app: { type: 'string', description: 'App name, bundle id, or pid, such as "WeChat". Default: frontmost.' },
          find: { type: 'string', description: 'Keep only lines whose text contains these words.' },
          maxElements: { type: 'integer', description: 'Default 400.' },
          includeMenus: { type: 'boolean', description: 'Expand menu contents. Default false.' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (_a, v) => [{ type: 'text', text: v.text }] },
      async execute(args = {}) { return runLook(args) },
    }))

    add(tool({
      name: 'skyfall_click',
      title: 'Skyfall click',
      description: 'Click a control. Prefer the `id` from the last skyfall_look: an element with AXPress is pressed directly, so no pointer move and no focus change; otherwise its frame centre is clicked. `x`,`y` are window points from the look frame. Double-click with clicks 2; right-click with button "right".',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'An [e1] id from skyfall_look.' },
          x: { type: 'number', description: 'Window point x.' },
          y: { type: 'number', description: 'Window point y.' },
          button: { type: 'string', enum: ['left', 'right'], description: 'Default left.' },
          clicks: { type: 'integer', description: '1 or 2. Default 1.' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args = {}) {
        const c = await engine()
        return c.call('click', { id: str(args.id, 'id', 16), x: args.x, y: args.y, button: str(args.button, 'button', 8), clicks: int(args.clicks, 'clicks', 1, 3) })
      },
    }))

    add(tool({
      name: 'skyfall_type',
      title: 'Skyfall type',
      description: 'Type text at the focused field, or focus a control first with `id` from skyfall_look. `submit` presses Return afterwards. `kb` selects the keyboard route: "osascript" (default) System Events keystroke, "paste" clipboard+cmd+v (use for CJK text or an active Chinese IME, which converts ASCII keystrokes to pinyin), "cg" direct CGEventPost (needs Input Monitoring for the engine).',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Field id from skyfall_look to focus first.' },
          text: { type: 'string', description: 'The exact text.' },
          submit: { type: 'boolean', description: 'Press Return afterwards.' },
          kb: { type: 'string', enum: ['osascript', 'paste', 'cg'], description: 'Keyboard route. Default osascript.' },
        },
        required: ['text'],
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args = {}) {
        const text = str(args.text, 'text', 20000)
        if (text === undefined) throw new Error('text is required')
        const c = await engine()
        return c.call('type', { id: str(args.id, 'id', 16), text, submit: args.submit === true ? 1 : 0, kb: str(args.kb, 'kb', 8) })
      },
    }))

    add(tool({
      name: 'skyfall_press',
      title: 'Skyfall press',
      description: 'Press a key or shortcut in the app you last looked at or opened: "return", "escape", "tab", "down", "cmd+f", "cmd+shift+z", "f5", "pageup". `kb` selects the route: "osascript" (default), "paste" (cmd+v style combos only), "cg" direct CGEventPost (needs Input Monitoring).',
      parameters: { type: 'object', properties: { keys: { type: 'string', description: 'A chord such as "cmd+f".' }, kb: { type: 'string', enum: ['osascript', 'paste', 'cg'], description: 'Keyboard route. Default osascript.' } }, required: ['keys'], additionalProperties: false },
      output: { schema: { type: 'object' }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const keys = str(args.keys, 'keys', 60)
        if (!keys) throw new Error('keys is required')
        const c = await engine()
        return c.call('press', { keys, kb: str(args.kb, 'kb', 8) })
      },
    }))

    add(tool({
      name: 'skyfall_scroll',
      title: 'Skyfall scroll',
      description: 'Scroll the area a control is in, or the window centre without `id`. `amount` is in lines.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Control id from skyfall_look.' },
          direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
          amount: { type: 'integer', description: 'Lines, 1-20. Default 3.' },
        },
        required: ['direction'],
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args = {}) {
        const c = await engine()
        return c.call('scroll', { id: str(args.id, 'id', 16), direction: str(args.direction, 'direction', 8), amount: int(args.amount, 'amount', 1, 20) ?? 3 })
      },
    }))

    add(tool({
      name: 'skyfall_drag',
      title: 'Skyfall drag',
      description: 'Press and move: two window points, or a list of normalised 0-1 points inside a control for drawing or a slider.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Control whose area the 0-1 points belong to.' },
          x1: { type: 'number' }, y1: { type: 'number' }, x2: { type: 'number' }, y2: { type: 'number' },
          lines: { type: 'array', description: ' [[[0.1,0.2],[0.5,0.6]], ...] normalised points.' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args = {}) {
        const c = await engine()
        return c.call('drag', { id: str(args.id, 'id', 16), x1: args.x1, y1: args.y1, x2: args.x2, y2: args.y2, lines: args.lines })
      },
    }))

    add(tool({
      name: 'skyfall_open',
      title: 'Skyfall open',
      description: 'Open an app by name, bring it to the front, or open a web address.',
      parameters: {
        type: 'object',
        properties: { app: { type: 'string' }, url: { type: 'string' } },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args = {}) {
        const c = await engine()
        return c.call('open', { app: str(args.app, 'app', 200), url: str(args.url, 'url', 2000) })
      },
    }))

    add(tool({
      name: 'skyfall_capture',
      title: 'Skyfall capture',
      description: 'Capture one window as a JPEG and return its path; read it with the file reader. Use it when skyfall_look reports a thin tree, or for anything a tree cannot say such as a drawing. Needs Screen Recording.',
      parameters: {
        type: 'object',
        properties: { app: { type: 'string' }, maxWidth: { type: 'integer', description: 'Default 1600.' } },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args = {}) {
        const c = await engine()
        const r = await c.call('capture', { app: str(args.app, 'app', 200), maxWidth: int(args.maxWidth, 'maxWidth', 320, 4000) ?? 1600 })
        if (!r.ok) return r
        const file = join(tmpdir(), `skyfall-capture-${Date.now()}.jpg`)
        await writeFile(file, Buffer.from(r.dataBase64 ?? '', 'base64'))
        return { app: r.app, pid: r.pid, path: file, width: r.width, height: r.height, captureMs: r.captureMs }
      },
    }))

    add(tool({
      name: 'skyfall_status',
      title: 'Skyfall status',
      readOnly: true,
      description: 'Readiness report: engine path and permissions, frontmost app, running apps, the optional Skyfall.app MCP row, allowed apps, and which local model is installed. Call it first when desktop control may not be ready.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: { schema: { type: 'object' }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v, null, 2) }] },
      async execute() {
        const cat = await catalog()
        const skyfall = await status(cat)
        let engineInfo = { ok: false }
        try { engineInfo = await (await engine()).call('doctor') } catch (error) { engineInfo = { ok: false, error: error.message } }
        const front = await (await engine()).call('front').catch(() => ({}))
        return {
          engine: { path: engineInfo.ok ? 'ready' : 'not ready', ...engineInfo },
          frontmost: front.frontmost ?? null,
          skyfallApp: skyfall.app,
          agentsEnabled: skyfall.agentsEnabled,
          currentModel: skyfall.currentModel?.id ?? null,
          allowedApps: await allowedApps(),
          nextSteps: engineInfo.ok ? [] : ['Run skyfall_build to compile the engine with swiftc.'],
        }
      },
    }))

    add(tool({
      name: 'skyfall_build',
      title: 'Skyfall build',
      description: 'Compile the native engine (native/macos/SkydiveEngine.swift) with Apple\'s swiftc when the shipped binary is missing. No network, no Skyfall.app; needs the Xcode command line tools. Slow the first time, then the binary is cached.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: { schema: { type: 'object' }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v, null, 2) }] },
      async execute() {
        const built = await buildEngine(pkgDir)
        client = new EngineClient(built.path)
        const doctor = await client.call('doctor')
        return { ...built, doctor }
      },
    }))

    add(tool({
      name: 'skyfall_set_model',
      title: 'Skyfall model',
      description: 'Download and activate a local LiteRT-LM model for Skyfall (sha256-verified, replaces installed-model.json, clears the LiteRT cache). uncensored-max (default, Gemma 4 E2B Uncensored MAX), uncensored-heretic, or coreai-npu (Apple Neural Engine, censored but fastest). Optional: the agent itself drives the desktop, so this matters only when Skyfall.app runs its own local model.',
      parameters: { type: 'object', properties: { model: { type: 'string', enum: ['uncensored-max', 'uncensored-heretic', 'coreai-npu'] } }, required: ['model'], additionalProperties: false },
      output: { schema: { type: 'object' }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v, null, 2) }] },
      async execute(args) {
        const cat = await catalog()
        getModel(cat, args.model)
        return setModel(cat, args.model)
      },
    }))
  })
}
