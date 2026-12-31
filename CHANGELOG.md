# Changelog

## 3.4.0

### Rename to dsh-skyfall-npu + portable install (the "installs on any Mac" release)
- **Renamed** `@stevendinghaocheng-cpu/dsh-skyfall` →
  `@stevendinghaocheng-cpu/dsh-skyfall-npu` (package name, module loader id, patch
  row, GitHub repo + releases). Patch row id `dsh-skyfall` → `dsh-skyfall-npu`;
  the `skyfall-mcp` row id is kept.
- **Engine deployment target**: the prebuilt binary and `buildEngine` now stamp
  `arm64-apple-macosx14.0` instead of the build host's OS (was 27.3, which older
  macOS could refuse to run); the documented requirement drops from macOS 27+ to
  macOS 14+.
- **resolveEngine probes before trusting**: the shipped binary is
  quarantine-stripped (`xattr -d com.apple.quarantine`) and doctor-probed on first
  use; a binary that exists but will not run (older macOS, Intel without Rosetta,
  Gatekeeper) falls back to a source rebuild instead of failing every tool call.
  The engine path is arch-aware (`darwin-arm64` / `darwin-x64`).
- **Portable MCP row**: `skyfall-mcp` no longer bakes in an absolute launcher path
  (`/Users/.../bin/skyfall-launch`); it spawns `/bin/sh -c` with a POSIX search over
  `$SKYFALL_APP`, `/Applications`, `~/Applications` and the Homebrew Caskroom, then
  execs Skyfall's MCP binary.
- **README install fixed**: the old section pointed at `npm install
  @stevendinghaocheng-cpu/dsh-skyfall`, which was never published (E404); it now
  points at the GitHub release tarball + Plugins → Add plugin. The zh/ja READMEs
  gained install sections.

## 3.3.0

### Desktop-control priority + keyboard routes (engine + host)
- **New system-prompt section** `skyfall:desktop-control` (order 2990, just before the
  CUA provider's `computer-use:dsh-cua` at 3000): states that the skyfall_* tools are
  the preferred desktop route and documents the keyboard routes, so an agent reading
  both sections sees Skyfall first instead of defaulting to cua_run_code.
- **Keyboard routes on `skyfall_type` / `skyfall_press`** (`kb` param):
  - `osascript` (default): System Events keystroke — reliable keyboard on any process
    holding Accessibility; no spawn per key.
  - `paste`: clipboard + cmd+v — immune to a Chinese IME that converts ASCII keystrokes
    into pinyin; use for CJK text or any app with an active IME. Restores the previous
    clipboard contents afterwards.
  - `cg`: direct CGEventPost — needs Input Monitoring (kTCCServiceListenEvent) granted
    to the responsible process; fastest, no spawn.
- **Engine** (`SkydiveEngine.swift`): `type`/`press` accept `kb`; `postPaste` saves and
  restores the pasteboard; the osascript route runs System Events keystroke through a
  single persistent `osascript` process per command.
- Verified end to end on WeChat (macOS): CJK text typed via the paste route, sent with
  return, message bubble confirmed in the chat.

## 3.2.0

### Floating quick-ask window (client)
- **Fixed portal crash**: the panel's mount effect called `ctx.remote.models.catalog()` while `ctx.remote` was undefined (missing bare `remote` inject), so the synchronous TypeError tore down the whole portal (`unmountError` in the webview console) — the pill vanished on open. The plugin now injects `remote` alongside the `remote:<ns>` channels and guards every remote call defensively.
- **Fixed empty model list**: `catalog()` returns a `Result` wrapper `{ ok, value }`; the effect read `mc.default`/`mc.groups` off the wrapper, so the model/permission selects rendered empty. Results are now unwrapped.
- **Preselected defaults**: when the catalog carries no `default`, the first group's first model is preselected (and the first permission preset), so Send works immediately.
- **Fixed send path**: `session.create` also returns a `Result` wrapper — unwrap it (was `reading 'childSessionId'`), and inject the `uiWorkspace` cordis service so `ctx.uiWorkspace.openSession` resolves (was `cannot get property "uiWorkspace" without inject`).
- **Skydive/Skyfall translucent restyle**: dark glass panel (`rgba(17,18,22,0.88)` + `backdrop-filter: blur(28px)`), translucent input (`rgba(255,255,255,0.06)` on `rgba(255,255,255,0.14)` border, 12px radius), `#4d6bfe` send button and focus ring, dark pill — matching the Skydive island look.

## 3.1.0

- **Renamed** `@stevendinghaocheng-cpu/skyfall-npu` → `@stevendinghaocheng-cpu/dsh-skyfall`
  (GitHub repo, plugin id, CLI `dsh-skyfall`, cache dir).
- **Floating quick-ask window** (`client.js`, `shell.overlay` slot): pick a model,
  reasoning effort and permission preset, type a prompt — it creates a session,
  applies the choices, opens it and sends. Trilingual (en/zh/ja).

## 3.0.0

- **Native engine** `native/macos/SkydiveEngine.swift` (swiftc, 182 KB
  `darwin-arm64` binary, prebuilt and shipped): one persistent stdio
  JSON-RPC process, no Skyfall.app, no CUA plugin. `look` returns the
  accessibility tree as text with `[eN]` ids (DSH window: 215 elements in
  55 ms); `click {id}` resolves ids in memory — AXPress first (39 ms, no
  pointer move), coordinates as fallback. Capture via `screencapture`
  (234 ms/window).
- **11 host tools**: `skyfall_look`, `skyfall_click`, `skyfall_type`,
  `skyfall_press`, `skyfall_scroll`, `skyfall_drag`, `skyfall_open`,
  `skyfall_capture`, `skyfall_status`, `skyfall_build` (recompiles from
  source), `skyfall_set_model`.
- **`lib/engine.js`**: `EngineClient` (persistent connection, doctor probe on
  start), `resolveEngine`/`buildEngine`.
- **`bin/skyfall-engine.mjs`** CLI: doctor|apps|front|windows|look|click|type|
  press|scroll|drag|open|capture.
- **Optional Skyfall MCP row** in `cordis.patch.yml`: enabled only when
  `/Applications/Skyfall.app` exists; adds the LLM-driven `mcp__skyfall__*`
  tools with its own on-device model (default uncensored-max).
- Verified end to end: `open TextEdit` (478 ms) → `look` (73 elements) →
  `type` (50 ms) → `press return` (0 ms) → `capture` → `click --id e8`
  (Cancel via AXPress, 38 ms) closes the open panel.
- **MCP row fix**: the `skyfall-mcp` row derived its command from a
  `!!js baseUrl…` expression that is undefined in the mcp-client config
  scope, so the spawn failed silently (`failOnStartupError: false` masked
  it) and the server stayed disconnected. Now an absolute path to
  `bin/skyfall-launch` (shebang + exec bit), matching the `rea-mcp`
  reference row. Verified: `Skyfall --mcp` spawns, server connects, and
  all 9 `mcp__skyfall__*` tools register next to the 11 native ones.
- **No-app verification**: with Skyfall.app killed (`pkill -f Skyfall`,
  only the headless `--mcp` server and `skydive-engine` left), the native
  lane ran the full flow — `open TextEdit` (470 ms) → `look` (75 elements,
  162 ms) → `click e6` New Document (AXPress, 113 ms) → `type` 42 chars
  (29 ms) → `capture` (454 ms). The engine never touches the app.
- **WeChat send, no app**: same killed-app state — `open WeChat` (514 ms)
  → `look` (thin tree, 4 elements, 5 ms; WeChat draws its own UI) →
  `capture` (150 ms) → coordinate `click` on the File Transfer row →
  `click` the input box → `type` 67 chars (incl. emoji) → `press return`
  (1 ms). Message delivered to File Transfer at 11:55. Coordinate notes:
  `click {x,y}` takes **global screen points** (verbatim into
  `CGEvent.mouseCursorPosition`, matching AX element frames), and the
  target window must be **key** — clicks into an inactive window are
  ignored (grey traffic lights), so `open` the app first when focus may
  have drifted.

## 2.0.1

- `SkyfallClient`: one persistent stdio MCP connection (`tools()`, `call()`,
  `close()`) instead of a spawn per request; `mcpTools()` now uses it.
- `allowedApps()` / `allowApp()`: allow an app for the agent without a click.
  `-dict-add` is the form `defaults` accepts; write while Skyfall is stopped.
- MCP `toolCallTimeoutMs` 120 s → 180 s: a first `open` can take ~60 s and
  `press` waits for the window to settle.
- Verified end to end: Skyfall sent a message to WeChat's File Transfer chat.

## 2.0.0

- New bundle `@dinghaocheng/skyfall-npu` (replaces `@local/skyfall` 1.0.0).
- MCP launcher auto-locates Skyfall.app instead of hard-coding `/Applications`.
- Host tools: `skyfall_status`, `skyfall_install`, `skyfall_set_model`, `skyfall_doctor`.
- Default model: Gemma 4 E2B Uncensored MAX (PeppX, revision-pinned, sha256-verified).
- CoreAI (Apple Neural Engine) model one switch away: `coreai-npu`.
- MCP reconnect, 30 s startup timeout, CLI (`bin/skyfall-npu.mjs`), unit tests.
