# @stevendinghaocheng-cpu/dsh-skyfall-npu

English | [中文](README.zh.md) | 日本語

Skyfall のコンピュータ操作を DeepSeek Harness に統合 —— **ネイティブエンジン**を内蔵し、Skyfall.app は不要です：

- **ネイティブエンジン**：`native/macos/SkydiveEngine.swift` を `swiftc`（Xcode コマンドラインツール）で 180 KB のバイナリにコンパイル。`look` は最前面ウィンドウのアクセシビリティツリーを **約 50 ミリ秒**で読み、`[eN]` の要素番号を返します。`click {id}` は番号で直接クリックし、ツリーの再読み込みやスクリーンショットは不要です。
- **ホストツール 11 個**：`skyfall_look`、`skyfall_click`、`skyfall_type`、`skyfall_press`、`skyfall_scroll`、`skyfall_drag`、`skyfall_open`、`skyfall_capture`、`skyfall_status`、`skyfall_build`、`skyfall_set_model`。
- **AX 優先**：AXPress があるコントロールは直接 press し、マウスを動かさず、フォーカスを奪わず、前台も切り替えません。AX が失敗した場合のみ座標を使います。
- **Skyfall.app は任意**：インストールされていれば、bundle の MCP 行が LLM 駆動の `mcp__skyfall__*` ツールを追加します（その端末モデルはデフォルトで無検閲：Gemma 4 E2B Uncensored MAX、約 2.55 GB、sha256 検証済み；`coreai-npu` で Apple Neural Engine 版に切替）。

macOS 14 以降と Apple シリコンが必要です。各アプリと危険な操作は Skyfall で毎回確認する必要があります。

## インストール

macOS 14 以降と DSH ≥ 0.4.0-rc.1 が必要です。

1. [Releases](https://github.com/stevendinghaocheng-cpu/dsh-skyfall-npu/releases) から
   リリース tarball（`stevendinghaocheng-cpu-dsh-skyfall-npu-3.4.0.tgz`）をダウンロード。
2. DeepSeek Harness で：**プラグイン → プラグインを追加** → `.tgz` を選択
   （または展開してフォルダを選択）。

プリビルド済みエンジンバイナリは `darwin-arm64` 向け。動作しない Mac（Intel、古い
macOS、Gatekeeper）では、初回使用時にプローブされ、コマンドラインツールで
`native/macos/SkydiveEngine.swift` からリビルドされます。`skyfall_build` で強制
リビルドも可能。Skyfall MCP 経路（任意）は各アプリと危険な操作に Skyfall の承認を使用します。

```sh
node bin/skyfall-engine.mjs doctor
node bin/skyfall-engine.mjs look --find Stop
node bin/skyfall-engine.mjs click --id e9
node bin/skyfall-engine.mjs type --text "こんにちは"
node bin/skyfall-engine.mjs press --keys cmd+f
node bin/skyfall-engine.mjs capture --app Finder

node bin/dsh-skyfall.mjs status    # Skyfall.app とモデルの管理
node bin/dsh-skyfall.mjs model uncensored-max
```

## モデル

Skyfall MCP 経路（任意）のみで使用します（`skyfall_set_model`）：

| id | モデル | バックエンド | 無検閲 |
| --- | --- | --- | --- |
| `uncensored-max` | Gemma 4 E2B Uncensored MAX (PeppX) | XNNPack/GPU | はい |
| `uncensored-heretic` | Gemma 4 E2B Ultra Uncensored Heretic | XNNPack/GPU | はい |
| `coreai-npu` | Gemma 4 E2B Skyfall CoreAI | Apple Neural Engine | いいえ |

**NPU について**：Apple Neural Engine で動くのは `coreai-npu` のみです。無検閲のデフォルト 2 モデルは XNNPack/GPU で動作します（無検閲ビルドに CoreAI ファイルはまだありません）。すべてのダウンロードは Hugging Face のリビジョンに固定され、`installed-model.json` を書き込む前に sha256 で検証されます。詳細は `lib/models.json` を参照してください。

Skyfall 本体：https://github.com/PycKamil/skyfall (MIT)。
