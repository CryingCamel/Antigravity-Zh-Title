<div align="center">

<img src="assets/logo.svg" width="84" height="84" alt="Antigravity 中文会话标题" />

# Antigravity 中文会话标题

**让 Antigravity 新生成的英文会话标题自动变成干净、顺眼的简体中文**

<p>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-2563eb?style=flat-square" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/Antigravity-2.x-0ea5e9?style=flat-square" alt="Antigravity 2.x" />
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22-16a34a?style=flat-square" alt="Node.js >= 22" />
  <img src="https://img.shields.io/badge/Zero_Dependencies-ESM-6366f1?style=flat-square" alt="Zero Dependencies" />
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/preview-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="assets/preview-light.png" />
  <img src="assets/preview-light.png" width="100%" alt="英文原自动标题与插件改写后的中文标题对比预览" />
</picture>

<sub>示意图使用虚构示例会话绘制，GitHub 会随深浅色主题自动切换。</sub>

</div>

---

平时拿中文跟 Antigravity 聊天，侧边栏的自动标题还是经常冒出一长串英文，或者干脆把 `/swarm` 这类内置命令错认成 `Docker Swarm Introduction`。全局规则只管主对话回复，管不到客户端自己的标题生成。

先说清楚定位：**这就是一个很小很小的单功能插件。** 现在社区里已经有不少功能更全的 Antigravity 增强插件带有类似能力，如果你已经在用大而全的套件，没必要多装一个；它只适合**不想要别的花活、单纯就想把会话标题自动改成中文**的人。

实现上也尽量克制：**不改客户端安装包、不打二进制补丁、也不往界面里硬塞 DOM 样式**，而是用 Antigravity 自己的 Sidecar 机制，在后台通过本机 CDP 调用前端原生重命名接口，把新冒出来的英文标题直接写回成干净的简体中文。

---

## 它会怎么命名

- **直接写回原生标题**：改写的是 Antigravity 原生 `annotations.title`，重启客户端、全局搜索都能直接搜中文，不是表面盖一层前端译文。
- **保留专业词不瞎翻**：内置专有名词保护表，`Antigravity` 不会翻成“反重力”，`GitHub`、`Codex`、`Docker`、`Skill`、`Token`、`MCP` 等词保持原样；还可以在配置文件里追加你自己的项目名。
- **去掉首尾废话**：自动剥掉开头的“安装 / 下载 / 排查 / 如何 / 关于”以及结尾的“方案 / 分析 / 规划 / 说明 / 项目”等泛化尾巴，留最直接的主题名（比如 `Prompt Cache Hit Rate Analysis` → `提示缓存命中率`）。
- **结合首轮对话内容纠偏**：会读本地 `transcript.jsonl`，碰到标题为空、只有单个文件名，或者把 `/swarm` 错认成 `Docker Swarm` 的情况，直接按真实提问意图起名。
- **不乱动你的归档和手改标题**：常驻扫描默认只管活跃顶层会话，跳过子智能体（Subagent）和已归档会话；如果你自己手动把某条对话改回了英文，它不会反复覆盖回去。
- **随时一键还原**：每次改写都会把原标题存在本地 `state.json`，后悔了跑一条命令就能全恢复。
- **不塞多余 Skill**：纯后台运行，不会往你的全局 Skill 列表里多加任何条目。

---

## 安装前注意（重要）

1. **环境要求**：本机已安装 **Node.js >= 22**（用到了内置 `fetch` 和 `WebSocket`，无需 `npm install`）。
2. **需要客户端开启本机 CDP 调试端口（`DevToolsActivePort`）**：
   - 如果你已经装了 [Agy Powertools](https://github.com/WhiteBr1ck/agy-powertools) 等带调试端口启动的插件，直接装上就能用，什么都不用额外配。
   - 如果用的是纯原版 Antigravity，需要给启动快捷方式加上 `--remote-debugging-port=9222`（或其他空闲端口），让客户端生成 `DevToolsActivePort` 文件。
3. **联网说明**：默认走微软 Edge 免费翻译，失败自动切 Google GTX，支持通过 `HTTP_PROXY` / `HTTPS_PROXY` 环境变量走代理（`sidecar.json` 已开启 `NODE_USE_ENV_PROXY=1`）。如果想完全用大模型结合对话上下文起名，也可以自己在 `config.json` 里填一个 OpenAI 兼容接口。

---

## 安装与卸载

### Windows（PowerShell）

下载仓库或 [Releases](https://github.com/CryingCamel/Antigravity-Zh-Title/releases) 压缩包解压后，在目录里运行：

```powershell
# 安装（覆盖安装会保留你的还原记录与配置）
powershell -NoProfile -ExecutionPolicy Bypass -File .\Install.ps1

# 卸载（默认保留还原记录；加 -PurgeData 连同日志与记录一起删）
powershell -NoProfile -ExecutionPolicy Bypass -File .\Uninstall.ps1
```

### macOS / Linux

```sh
# 安装
sh ./install.sh

# 卸载（加 --purge-data 连同数据一起删）
sh ./uninstall.sh
```

装完后打开或重启 Antigravity，在侧栏「插件」页确认 **中文会话标题（`agy-zh-title`）** 处于开启状态即可。

---

## 常用维护命令

数据与日志统一放在 `~/.gemini/antigravity/plugin_data/agy-zh-title/`（包含 `state.json`、`daemon.log`、`hook.log`、`config.json`）。

下面几条命令在普通终端里直接跑就行（全部通过本机 CDP，无需任何 Token）：

```powershell
# 手动触发一次扫描（预览但不写入，加 --include-archived 可顺带看归档会话）
node "$HOME\.gemini\config\plugins\agy-zh-title\sidecars\daemon\main.mjs" --once --dry-run

# 一次性把所有未改名的历史会话（含已归档）也改成中文
node "$HOME\.gemini\config\plugins\agy-zh-title\sidecars\daemon\main.mjs" --once --include-archived

# 无损还原全部被本插件改写过的原始英文标题（可先加 --dry-run 预览）
node "$HOME\.gemini\config\plugins\agy-zh-title\sidecars\daemon\main.mjs" --restore-all

# 查看当前配置、已记录条数和最近运行日志
node "$HOME\.gemini\config\plugins\agy-zh-title\scripts\translate-title.mjs" --status
```

---

## 可选自定义配置

默认零配置即可运行。如果想改翻译引擎、追加不想被翻译的项目专有名词，或者接入自己的大模型直接总结标题，可以把 [`config.example.json`](./config.example.json) 复制为：

```text
~/.gemini/antigravity/plugin_data/agy-zh-title/config.json
```

示例：

```json
{
  "enabled": true,
  "engine": "edge",
  "targetLang": "zh-CN",
  "pollIntervalMs": 4000,
  "protectedTerms": [
    "MyCustomApp",
    "InternalSDK"
  ],
  "ai": {
    "baseUrl": "https://api.openai.com/v1",
    "apiKey": "sk-你的密钥",
    "model": "gpt-4o-mini"
  }
}
```

> `ai` 字段留 `null` 或省略即使用免费翻译引擎；若填写了 `ai`，日志会自动屏蔽 `apiKey`，不会落盘泄露。

---

## 致谢与说明

- 本项目全部代码独立编写，零外部依赖，以 [MIT License](./LICENSE) 开源。
- Sidecar + 本机 CDP 挂载的工程思路受到 Antigravity 社区生态（如 [Agy Powertools](https://github.com/WhiteBr1ck/agy-powertools) 等项目）的启发，在此一并致谢。
