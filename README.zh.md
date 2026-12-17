# dsh-moli

[![跨 Agent：DSH · Codex · OpenCode](https://img.shields.io/static/v1?label=cross-agent&message=DSH%20%C2%B7%20Codex%20%C2%B7%20OpenCode&color=e05a3a&labelColor=1f2937&style=flat-square)](#安装)
[![npm 版本](https://img.shields.io/npm/v/dsh-moli?style=flat-square&logo=npm&logoColor=white&label=npm&labelColor=1f2937&color=cb3837)](https://www.npmjs.com/package/dsh-moli)
[![npm 下载量](https://img.shields.io/npm/dt/dsh-moli?style=flat-square&logo=npm&logoColor=white&label=downloads&labelColor=1f2937&color=2ea043)](https://www.npmjs.com/package/dsh-moli)
[![license](https://img.shields.io/static/v1?label=license&message=MIT&color=3b82f6&labelColor=1f2937&style=flat-square)](LICENSE)
[![awesome-dsh-plugin](https://img.shields.io/static/v1?label=awesome-dsh-plugin&message=listed&color=3b82f6&labelColor=1f2937&style=flat-square)](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)
[![已收录于 Awesome Codex Plugins](https://img.shields.io/static/v1?label=Awesome%20Codex%20Plugins&message=listed&color=3b82f6&labelColor=1f2937&style=flat-square)](https://github.com/hashgraph-online/awesome-codex-plugins)
[![已收录于 Awesome Moli](https://img.shields.io/static/v1?label=Awesome%20Moli&message=listed&color=3b82f6&labelColor=1f2937&style=flat-square)](https://github.com/lexmount/awesome-moli)
[![HOL 信任分](https://img.shields.io/endpoint?url=https%3A%2F%2Fhol.org%2Fapi%2Fregistry%2Fbadges%2Fplugin%3Fslug%3D27painter%252Fmoli%26metric%3Dtrust&style=flat-square&labelColor=1f2937&label=HOL%20trust%20score)](https://hol.org/registry/plugins/27painter%2Fmoli)

面向 **DeepSeek Harness（DSH）**、**Codex** 与 **OpenCode** 的本地浏览器桥。
它封装 [Moli](https://github.com/lexmount/moli)——一个为 AI agent 打造的 Rust 无头浏览器——用于抓取
JavaScript 渲染页面、搜索网页，以及生成截图或 PDF。

[English](README.md) | 中文

## 为什么使用

当 `web_fetch`、`curl` 或普通 HTTP 请求不够用时，使用这个插件：

- 客户端渲染的应用与文档；
- 依赖 Cookie、同意页或登录状态的页面；
- 懒加载或触发 `scroll` 后才出现的内容；
- 截图、PDF，或从大页面中提取少量值。

普通文章、API 和静态 HTML 用宿主的 `web_fetch` 更轻、更快。

| 使用端 | 提供的能力 |
|---|---|
| DSH | `moli_fetch`、`moli_probe`，以及免 API Key 的 `web_search` 提供方 `moli` |
| Codex | `moli_search`、`moli_fetch`、`moli_capture`、`moli_probe` |
| OpenCode | 免费 `websearch` 提供方，以及 `moli_fetch`、`moli_capture`、`moli_probe` |

三个适配器共用同一套浏览器核心和本机安装的 `moli` 引擎。

### 为什么 DSH 少两个工具

DSH 适配器只注册两个工具，Codex 与 OpenCode 注册四个。差别在宿主如何表达能力，而不在插件能做什么：

- **截图与 PDF 就是 `moli_fetch`。** `moli_fetch` 本身支持 `dump` 与 `writeTo`，所以
  `dump=screenshot`（或 `pdf`）配一个绝对路径 `writeTo` 就是完整的截图链路。Codex 与 OpenCode
  把同一个调用另挂一个 `moli_capture` 名字，是因为它们的工具协议区分"只读 / 会写盘"，写文件的
  工具不该共用只读那一档；DSH 的工具契约没有这个维度（只有 `isConcurrencySafe`），再加一个名字
  只会多一份 schema、多一个让模型二选一的分叉，却换不到任何权限语义。
- **DSH 的搜索归宿主。** DSH 自带 `web_search` 工具，底层是可插拔的 provider
  （`ctx.web.registerSearchProvider`）。本插件在此注册免 API Key 的 `moli` provider——在配置
  里设置 `web.searchProvider: moli` 或环境变量 `DSH_WEB_SEARCH_PROVIDER=moli` 即可启用，并直接继承
  宿主的引用渲染、取消、错误码与会话回放，而无需新增重复的 `moli_search` 工具。Codex 没有这个插槽，
  所以那边是工具（`moli_search`）；OpenCode 的插槽就是 websearch provider，它注册的正是这个。

## 安装

要求 Node.js `>=20.12` 和 Moli 引擎。引擎是平台相关的原生二进制，由 Moli 上游单独发布，因此不随插件打包。

### 1. 安装 Moli 引擎

最简单的方式是调用插件：

```text
moli_probe action=install
```

也可以使用 Moli 官方安装器：

```powershell
# Windows
powershell -ExecutionPolicy ByPass -c "irm https://github.com/lexmount/moli/releases/latest/download/moli-installer.ps1 | iex"
```

```sh
# Linux / macOS
curl --proto '=https' --tlsv1.2 -fsSL https://github.com/lexmount/moli/releases/latest/download/moli-installer.sh | sh
```

如果引擎不在标准目录，可为 Codex/OpenCode 设置 `MOLI_BIN`，或为 DSH 设置 `exePath`。

### 2. 安装适配器

#### DSH

```powershell
dsh plugin --profile web add dsh-moli
```

desktop profile 请在应用内的 **插件 → 添加插件** 页面安装；CLI 不允许直接修改 Electron 管理的
desktop profile。

#### Codex

```powershell
codex plugin marketplace add 27painter/dsh-moli --ref main
codex plugin add moli@27painter-codex
```

安装后新建一个 Codex 会话。Codex 不支持直接从 npm 安装插件，只能通过本地或 Git marketplace 解析。

Codex 收录页：[Awesome Codex Plugins](https://github.com/hashgraph-online/awesome-codex-plugins) ·
[HOL 插件目录](https://hol.org/registry/plugins/27painter%2Fmoli)

#### OpenCode

```powershell
opencode plugin add opencode-moli@3.3.0
```

或写入 `opencode.json` / `opencode.jsonc`：

```json
{
  "plugins": ["opencode-moli@3.3.0"]
}
```

OpenCode 专用选项与环境变量见
[`plugins/opencode-moli/README.md`](plugins/opencode-moli/README.md)。

## 快速开始

```text
moli_probe
moli_fetch url=https://example.com dump=markdown
moli_fetch url=https://example.com selector="main"
moli_fetch url=https://example.com dump=screenshot writeTo=/absolute/path/page.png
```

Codex 还可以使用浏览器搜索：

```text
moli_search query="current Rust release"
```

在 DSH 中设置 `DSH_WEB_SEARCH_PROVIDER=moli`（或在 profile 的 `web` 插件配置 `searchProvider: moli`），内置 `web_search` 即可无需 API Key 使用本地 Moli 搜索。

在 OpenCode 中，插件会注册 `moli` 搜索提供方，因此内置 `websearch` 工具无需额外的搜索 API Key。

## 用法

`moli_fetch` 支持：

```text
url, dump, writeTo, selector, eval, scroll, stripHidden, mainOnly,
cleanLinks, includeNodeIds, extractSearch, wait, waitSelector,
waitScript, waitResponseUrl, waitResponseJson, delayMs, timeoutMs,
maxChars, headers, userAgent, layout, scrollbars, noJs, noCss,
resources, withFrames, insecureTls, failOnHttpError, profileDir,
cookieFile, proxy
```

常用调用：

```text
moli_fetch url=https://example.com dump=markdown
moli_fetch url=https://example.com dump=markdown mainOnly=true
moli_fetch url=https://example.com dump=semantic_tree_text
moli_fetch url=https://example.com dump=semantic_tree_text includeNodeIds=true
moli_fetch url=https://example.com eval="document.title"
moli_fetch url=https://example.com selector=".video-card"
moli_fetch url=https://example.com/feed selector="h2" scroll=2000
moli_fetch url=https://example.com dump=pdf writeTo=/absolute/path/page.pdf
moli_fetch url=https://example.com/missing failOnHttpError=true
```

`writeTo` 会自动创建缺失的父目录，截图或 PDF 的落地路径不必预先存在；只有路径本身是目录、
或目录无法创建时才会报错。

所有文本输出路径（`dump`、`selector`、`eval` 以及 `failOnHttpError` 错误体）共用同一套
`maxChars` 与 `writeTo` 约束：传入 `writeTo` 会将完整文本落盘；内联文本超出 `maxChars` 时保留
头尾并标记 `truncated: true`；`failOnHttpError` 错误体默认内联上限为 8,000 字符（可通过
`maxChars` 或 `writeTo` 覆盖）。文本转储与 `selector` 默认开启 `stripHidden: true`，跳过
`hidden`、`aria-hidden="true"`、`display: none` 与 `visibility: hidden` 元素；如需保留可显式传
`stripHidden: false`。

对于 `dump: "markdown"`，默认开启 `cleanLinks: true`（剥离 `utm_*`、`snr`、`rsv_*`、`dyTabStr`、
`ocid` 等追踪参数、移除/解包 `javascript:` 链接并过滤独立 Cookie 横幅文本），并默认开启
`extractSearch: true`，使直接抓取百度 / Bing / DuckDuckGo / Brave 搜索页 URL 时返回精炼后的
标题、目标链接与摘要而非整页搜索导航。商店/门户等噪音较多的页面可加 `mainOnly: true` 去除导航、
页头、页脚、侧栏与 Cookie 容器并抽取主体内容。`semantic_tree_text` 默认省略 `[backendNodeId=...]`
与 `- none` 包装节点，传 `includeNodeIds: true` 可保留原始 ID。

### 列表优先使用 `selector`

`selector` 只返回匹配到的元素，不把整页内容交给模型：

```text
moli_fetch url=https://example.com/feed selector=".video-card"
```

读取搜索结果、信息流、表格和商品列表时，它通常最省 token，也最容易得到干净结果。没有匹配项会报错；
`selector` 不能与 `dump` 或 `eval` 同时使用。实际差距很大：同一个 GitHub README 页面，整页
markdown 为 46,305 字符，`selector="article"` 只返回 13,135 字符，同样内容少约 72%。

### 等待真正的响应

相比固定延迟，优先等待具体信号：

```text
moli_fetch url=https://example.com/feed waitResponseUrl="/api/feed"
moli_fetch url=https://example.com/feed waitResponseJson="data.list.0.id=42"
moli_fetch url=https://example.com/app waitScript="window.appReady === true"
```

`scroll` 会在抓取前触发懒加载。`eval` 不搭配 `dump` 时返回表达式值；同时使用时表达式值会被丢弃，
结果会标记 `evalDiscarded`。

## 配置

DSH 配置是可选的，写在 profile patch 层：

```yaml
- insert:
    - id: dsh-moli
      name: dsh-moli
      config:
        exePath: 'C:\Users\me\AppData\Local\Moli\bin\moli.exe'
        defaultTimeoutMs: 30000
        maxChars: 200000
        proxy: 'http://127.0.0.1:7890'
        insecureTls: false
        searchUrls: 'https://html.duckduckgo.com/html/?q={query}|https://www.baidu.com/s?wd={query}'
```

这些字段也可以在 DSH 插件设置页修改。

Codex 读取以下环境变量：

| 变量 | 默认值 |
|---|---|
| `MOLI_BIN` | 自动探测引擎路径 |
| `MOLI_PROXY` | 现有 `HTTPS_PROXY`、`HTTP_PROXY` 或 `ALL_PROXY` |
| `MOLI_SEARCH_URLS` | DuckDuckGo HTML → 百度 → Bing → Brave |
| `MOLI_TIMEOUT_MS` | `30000` |
| `MOLI_MAX_CHARS` | `200000` |
| `MOLI_INSECURE_TLS` | `0` |

代理设置对每次 Moli 调用都生效，而不只作用于页面加载：`MOLI_PROXY`、`HTTPS_PROXY`、
`HTTP_PROXY`、`ALL_PROXY` 以及每次调用的 `proxy` 选项覆盖 `fetch`、搜索、截图和 `probe`。
Codex 与 OpenCode 的 `moli_probe` 还会报告已配置的搜索提供方与最终生效的代理。

如果希望 Codex 默认用 Moli 搜索，把下面内容放在第一个 TOML table 之前：

```toml
web_search = "disabled"

[plugins."moli@27painter-codex"]
enabled = true
```

OpenCode 在插件项中接受对应选项，也读取相同的 `MOLI_*` 环境变量。详见
[`plugins/opencode-moli/README.md`](plugins/opencode-moli/README.md)。

## 搜索

DSH 的 `moli` 搜索提供方（`ctx.web.registerSearchProvider`）、Codex 的 `moli_search` 与
OpenCode 的 `moli` 搜索提供方共用同一套搜索核心，用 Moli 渲染配置的公开结果页并提取普通结果链接。
提供方按顺序尝试：DuckDuckGo HTML、百度、Bing、Brave。搜索等待 `domcontentloaded`；实测
DuckDuckGo HTML 约 1.0–1.2 秒返回 10 条结果。

结果在采用前会做相关性校验：若某个提供方返回的标题、URL 和摘要里都没有查询词，就判为无效尝试
（这通常是中间层把响应串成了别人的页面，或遇到反爬拦截页），换下一个提供方。全部提供方失败或
被拒时，调用返回 `ok: false`，并附上每个提供方的 `attempts` 记录，而不是把无关结果当成功返回。

结果链接会被还原并清理追踪参数：Bing 的 `u=a1...` 跳转、DuckDuckGo 的 `/l/?uddg=` 链接都会
解码成真实目标 URL；百度的 `mu` 属性与 `link?url=` 跳转会在直连条件下自动展开为真实目标 URL
（若配置了代理则不绕过代理直接请求）。

搜索免费、无需 API Key，但结果质量和反爬行为取决于这些公开搜索页本身，而不是付费搜索 API。

## 平台支持

| 平台 | 状态 |
|---|---|
| Windows | 维护者实测 |
| Linux | [@nd002723](https://github.com/nd002723) 贡献并在 Ubuntu 24.04 验证 |
| macOS | Apple Silicon CI 使用真实引擎验证 |

插件会查找 Moli 的标准安装目录和 `$PATH`。安装在其他位置时设置 `MOLI_BIN` 或 `exePath`。

## 已知限制

- Moli 引擎不包含在任何 npm 包中。
- 暂不提供 Moli 的 CDP/WebDriver server 和会话导入命令。
- 支持通过 `AbortSignal` 中途取消（DSH、OpenCode 与 Codex MCP `notifications/cancelled` 均已接入）。
- `insecureTls` 默认 `false` 以执行完整 TLS 校验（`moli_probe` 会报告当前 TLS 校验状态）；仅在过滤代理阻断 CRL/OCSP 时设为 `true`。
- 需要把 4xx/5xx 视为失败时，使用 `failOnHttpError=true`。
- 部分 Windows DSH 沙箱需要 `danger-full-access` 才能完成 HTTPS 请求。
- `writeTo` 产物写入会串行执行。

## 开发

```powershell
npm install
npm run build:codex
npm run verify:codex
npm run build:opencode
node verify/empty-verify.mjs
```

主 CI 覆盖 Windows、Linux 和 macOS；依赖引擎的测试会下载真实 Moli release。完整测试脚本位于
[`verify/`](verify/)，GitHub Actions 是完整验证结果的准绳。

## 安全

本地执行、网络、代理、Cookie、TLS 和安装器边界见 [SECURITY.md](SECURITY.md)。

## 版本

### 3.3.0

新增 `mainOnly` 正文抽取与样板过滤开关（剔除导航、页眉、页脚、侧栏与 Cookie 容器并聚焦
`main`/`article`/正文区域）；Markdown 默认开启链接追踪参数清理与独立 Cookie 横幅过滤（`cleanLinks`，
默认 `true`）；`semantic_tree_text` 默认省略 `[backendNodeId=...]` 与 `- none` 包装节点（`includeNodeIds`，
默认 `false`）；抓取百度/Bing/DuckDuckGo/Brave 搜索结果页的 Markdown 时自动抽取精炼结果列表
（`extractSearch`，默认 `true`），并在搜索及 SERP 抓取中展开百度 `mu` 与 `link?url=` 跳转。

<details>
<summary>更早版本</summary>

- **3.2.1** — 统一了 `dump`、`selector`、`eval` 与 `failOnHttpError` 错误体的文本体积限制与 `writeTo` 落盘路径（错误体默认内联上限 8,000 字符）。在 DSH 中通过 `ctx.web.registerSearchProvider` 注册免 API Key 的 `moli` 搜索提供方（`DSH_WEB_SEARCH_PROVIDER=moli` 或 `web.searchProvider: moli`），不增加多余工具入口。新增 `stripHidden`（文本转储与 `selector` 默认开启）、基于 `AbortSignal` 的中途取消（含 Codex MCP `notifications/cancelled`），并将 `insecureTls` 默认值收紧为 `false`，同时在 `moli_probe` 报告 TLS 校验状态。

- **3.2.0** — 搜索默认顺序改为 DuckDuckGo HTML → 百度 → Bing → Brave（`domcontentloaded`），增加相关性校验、修复 `--http-proxy` 位置、`writeTo` 自动创建父目录，并在 `moli_probe` 报告搜索提供方与代理状态。
- **3.1.0** — 新增原生 OpenCode V2 适配器，包括免费搜索、`moli_fetch`、`moli_capture` 与 `moli_probe`。DSH 与 Codex 的工具契约保持不变。
- **2.1.1** — 增加 Codex 目录元数据、安全文件、固定 SHA 的 Actions 和 HOL 扫描工作流。
- **2.1.0** — 增加 Codex MCP 适配器及 search、fetch、capture、probe 工具。
- **1.1.11 / 1.1.12** — 已废弃，请使用当前维护版本。

</details>

## 许可

MIT，见 [LICENSE](LICENSE)。Moli 同样采用 MIT 许可；本项目是独立集成，与 Moli 项目无从属或背书关系。
