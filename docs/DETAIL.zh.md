![Skyfall NPU：默认无审查 Gemma 4 E2B，一键切 CoreAI 苹果神经网络引擎，MCP look 与 click 工具](preview.svg)

## 工作原理

```
DeepSeek Harness ── 工具调用 ──▶ lib/engine.js (EngineClient)
                                      │  stdio JSON-RPC，一个常驻进程
                                      ▼
              native/bin/darwin-arm64/skydive-engine（Swift，182 KB）
                  │  AXUIElement + CGWindowList + screencapture
                  ▼
              任意 macOS 应用
```

- **`look`** 读目标窗口的辅助功能树，每个元素一行：
  `- [e1] AXButton ‼ label value="…" @x,y WxH`。`‼` 表示可 AXPress
  （不用鼠标就能按）。编号存在引擎内存里。
- **`click {id}`** 在内存里解析编号，优先走 AXPress：不移动鼠标、不抢焦点、
  不切前台。实测 38–39 毫秒。
- **`type` / `press` / `scroll` / `drag`** 走焦点元素；AX 输入不可用时合成事件。
- **`capture`** 调 `/usr/sbin/screencapture -l <windowID>` 返回 JPEG
  （每窗 234 毫秒）——macOS 15+ 上 `CGWindowListCreateImage` 已废弃。
- **`skyfall_build`** 在二进制缺失或过期时用 `swiftc -O` 重编引擎。

实测：DSH 窗口 215 个元素 55 毫秒；Finder 37 个 12 毫秒；TextEdit 打开面板
73 个 258 毫秒（启动后首次 look，含窗口稳定）。

## 可选的 Skyfall MCP 路线

装了 `/Applications/Skyfall.app` 时，bundle 的 `skyfall-mcp` 行会注册
`mcp__skyfall__*` 工具。Skyfall 跑自己的端侧大模型（默认 Gemma 4 E2B 无审查
MAX 版，sha256 校验；`coreai-npu` = 苹果神经网络引擎），每个应用和危险步骤
要用户在 Skyfall 里确认。原生引擎不需要这套确认。

## 微信实测记录

用 `open` → `press` → 输入 → `press return` 给「文件传输助手」发了一条消息：

| 步骤 | Skyfall 工具 | 耗时 |
| --- | --- | --- |
| 打开微信 | `open {app: "WeChat"}` | 3.8–61 秒（首次含模型预热与授权） |
| 打开搜索 | `press {keys: "cmd+f"}` | 0.3 秒 |
| 打开会话 | 点击左侧 File Transfer 行 | — |
| 发送 | `press {keys: "return"}` | 18.7 秒（等窗口稳定） |

两条经验：

- **微信自绘界面**，`look` 只能读到一个窗口按钮。文本要靠焦点输入，点击用坐标。
- **每个应用首次操作要在 Skyfall 里点 Allow**。已允许的应用记在 Skyfall 的
  `skyfall.allowedApps`；`allowApp()` 用 `defaults write … -dict-add` 写入，
  并且要在 Skyfall 退出后再写，否则会被它自己的偏好写回覆盖。
