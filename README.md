# @stevendinghaocheng-cpu/dsh-skyfall-npu

English | [中文](README.zh.md) | [日本語](README.ja.md)

Skyfall computer use, integrated into DeepSeek Harness — with a **native engine**,
no Skyfall.app required:

- **Native engine** — `native/macos/SkydiveEngine.swift` compiles with `swiftc`
  (Xcode command line tools) into one 180 KB binary. A `look` reads the front
  window's accessibility tree in **~50 ms** and returns `[eN]` element ids;
  `click {id}` resolves them without re-reading or screenshotting.
- **11 host tools** — `skyfall_look`, `skyfall_click`, `skyfall_type`,
  `skyfall_press`, `skyfall_scroll`, `skyfall_drag`, `skyfall_open`,
  `skyfall_capture`, `skyfall_status`, `skyfall_build`, `skyfall_set_model`.
- **AX-first actions** — controls with AXPress are pressed directly: no pointer
  move, no focus steal, no foreground switch. Coordinates only when AX fails.
- **Skyfall.app optional** — if it is installed, a bundled MCP row adds the
  LLM-driven `mcp__skyfall__*` tools (its own on-device model, uncensored by
  default: Gemma 4 E2B Uncensored MAX, ~2.55 GB, sha256-pinned;
  `coreai-npu` switches to the Apple Neural Engine build).

## Install

Requires macOS 14+ and DSH ≥ 0.4.0-rc.1.

1. Download the release tarball from
   [Releases](https://github.com/stevendinghaocheng-cpu/dsh-skyfall-npu/releases)
   (`stevendinghaocheng-cpu-dsh-skyfall-npu-3.4.0.tgz`).
2. In DeepSeek Harness: **Plugins → Add plugin** → choose the `.tgz`
   (or extract it first and choose the extracted folder).

The engine binary ships prebuilt for `darwin-arm64`. On any Mac where the
prebuilt binary will not run — Intel, older macOS, Gatekeeper — the plugin
probes it on first use and rebuilds it from `native/macos/SkydiveEngine.swift`
with the command line tools; `skyfall_build` forces a rebuild. The Skyfall MCP
path (optional) uses the user's Skyfall approval for each app and risky step.

## CLI

```sh
node bin/skyfall-engine.mjs doctor
node bin/skyfall-engine.mjs look --find Stop
node bin/skyfall-engine.mjs click --id e9
node bin/skyfall-engine.mjs type --text "hello"
node bin/skyfall-engine.mjs press --keys cmd+f
node bin/skyfall-engine.mjs capture --app Finder

node bin/dsh-skyfall.mjs status    # Skyfall.app + model management
node bin/dsh-skyfall.mjs model uncensored-max
```

## Models

Only for the optional Skyfall MCP path (`skyfall_set_model`):

| id | model | backend | uncensored |
| --- | --- | --- | --- |
| `uncensored-max` | Gemma 4 E2B Uncensored MAX (PeppX) | XNNPack/GPU | yes |
| `uncensored-heretic` | Gemma 4 E2B Ultra Uncensored Heretic | XNNPack/GPU | yes |
| `coreai-npu` | Gemma 4 E2B Skyfall CoreAI | Apple Neural Engine | no |

**NPU note**: only `coreai-npu` runs on the Apple Neural Engine. The uncensored
defaults run on XNNPack/GPU — no CoreAI file exists for those builds yet.

All downloads are pinned to a Hugging Face revision and verified by sha256
before `installed-model.json` is written. See `lib/models.json`.

## Develop

```sh
node --test test/*.test.mjs
swiftc -O -target arm64-apple-macosx14.0 -framework AppKit -framework ApplicationServices -framework CoreGraphics \
  native/macos/SkydiveEngine.swift -o native/bin/darwin-arm64/skydive-engine
npm pack
```

Skyfall itself: https://github.com/PycKamil/skyfall (MIT).
