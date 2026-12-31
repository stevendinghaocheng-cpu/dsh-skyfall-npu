# @stevendinghaocheng-cpu/dsh-skyfall-npu

English | 中文 | [日本語](README.ja.md)

把 Skyfall 电脑操作助手整合进 DeepSeek Harness —— 自带**原生引擎**，不需要 Skyfall.app：

- **原生引擎**：`native/macos/SkydiveEngine.swift` 用 `swiftc`（Xcode 命令行工具）
  编成一个 180 KB 的二进制。一次 `look` 约 **50 毫秒** 读前台窗口的辅助功能树，
  返回 `[eN]` 元素编号；`click {id}` 直接用编号点击，不用重新读树、不用截图。
- **11 个宿主工具**：`skyfall_look`、`skyfall_click`、`skyfall_type`、`skyfall_press`、
  `skyfall_scroll`、`skyfall_drag`、`skyfall_open`、`skyfall_capture`、`skyfall_status`、
  `skyfall_build`、`skyfall_set_model`。
- **AX 优先**：有 AXPress 的控件直接 press，不移动鼠标、不抢焦点、不切前台；
  AX 失败才用坐标。
- **Skyfall.app 可选**：装了的话，bundle 里的 MCP 行会补上 LLM 驱动的
  `mcp__skyfall__*` 工具（它自己的端侧模型，默认无审查：Gemma 4 E2B Uncensored
  MAX，约 2.55 GB，sha256 校验；`coreai-npu` 切苹果神经网络引擎版）。

需要 macOS 14+ 与 Apple 芯片；每个应用和危险步骤仍需在 Skyfall 里点确认。

**NPU 说明**：只有 `coreai-npu` 跑在苹果神经网络引擎上；默认的无审查模型跑在
XNNPack/GPU（无审查版还没有 CoreAI 文件）。模型表见 `lib/models.json`。

## 安装

需要 macOS 14+ 与 DSH ≥ 0.4.0-rc.1。

1. 从 [Releases](https://github.com/stevendinghaocheng-cpu/dsh-skyfall-npu/releases)
   下载发布包（`stevendinghaocheng-cpu-dsh-skyfall-npu-3.4.0.tgz`）。
2. 在 DeepSeek Harness 里：**插件 → 添加插件** → 选择该 `.tgz`
   （或先解压再选择解压后的目录）。

引擎二进制预编译为 `darwin-arm64`；在跑不动它的 Mac 上（Intel、更老的 macOS、
Gatekeeper 拦截），插件首次使用时会自动探测，并用命令行工具从
`native/macos/SkydiveEngine.swift` 重建；`skyfall_build` 可强制重建。
Skyfall MCP 路径（可选）对每个应用与危险步骤使用用户的 Skyfall 确认。

```sh
node bin/skyfall-engine.mjs doctor
node bin/skyfall-engine.mjs look --find Stop
node bin/skyfall-engine.mjs click --id e9
node bin/skyfall-engine.mjs type --text "你好"
node bin/skyfall-engine.mjs press --keys cmd+f
node bin/skyfall-engine.mjs capture --app Finder

node bin/dsh-skyfall.mjs status    # Skyfall.app 与模型管理
node bin/dsh-skyfall.mjs model uncensored-max
```
