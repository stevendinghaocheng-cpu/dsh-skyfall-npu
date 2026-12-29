![Skyfall NPU: uncensored Gemma 4 E2B by default, CoreAI Apple Neural Engine one switch away, MCP look and click tools](preview.svg)

## How it works

```
DeepSeek Harness ── tool call ──▶ lib/engine.js (EngineClient)
                                      │  stdio JSON-RPC, one process
                                      ▼
              native/bin/darwin-arm64/skydive-engine (Swift, 182 KB)
                  │  AXUIElement + CGWindowList + screencapture
                  ▼
              any macOS app
```

- **`look`** reads the target window's accessibility tree and prints one line
  per element: `- [e1] AXButton ‼ label value="…" @x,y WxH`. `‼` marks
  AXPress (pressable without a mouse). Ids live in the engine's memory.
- **`click {id}`** resolves the id and prefers the AXPress action: no pointer
  move, no focus change, no foreground switch. Measured 38–39 ms.
- **`type` / `press` / `scroll` / `drag`** go through the focused element or
  synthesized events when AX input is unavailable.
- **`capture`** shells out to `/usr/sbin/screencapture -l <windowID>` and
  returns a JPEG (234 ms per window) because `CGWindowListCreateImage` is
  obsoleted on macOS 15+.
- **`skyfall_build`** recompiles `native/macos/SkydiveEngine.swift` with
  `swiftc -O` when the binary is missing or stale.

Measured: DSH window 215 elements in 55 ms; Finder 37 in 12 ms; TextEdit open
panel 73 in 258 ms (first look after launch, includes window settle).

## Optional Skyfall MCP path

When `/Applications/Skyfall.app` exists, the bundle's `skyfall-mcp` row
registers the `mcp__skyfall__*` tools. Skyfall runs its own on-device LLM
(default Gemma 4 E2B Uncensored MAX, sha256-pinned; `coreai-npu` = Apple
Neural Engine) and asks the user to approve each app and risky step. The
native engine needs no such approval loop.
