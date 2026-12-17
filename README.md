# dsh-moli

[![cross-agent: DSH · Codex · OpenCode](https://img.shields.io/static/v1?label=cross-agent&message=DSH%20%C2%B7%20Codex%20%C2%B7%20OpenCode&color=e05a3a&labelColor=1f2937&style=flat-square)](#install)
[![npm version](https://img.shields.io/npm/v/dsh-moli?style=flat-square&logo=npm&logoColor=white&label=npm&labelColor=1f2937&color=cb3837)](https://www.npmjs.com/package/dsh-moli)
[![npm downloads](https://img.shields.io/npm/dt/dsh-moli?style=flat-square&logo=npm&logoColor=white&label=downloads&labelColor=1f2937&color=2ea043)](https://www.npmjs.com/package/dsh-moli)
[![license](https://img.shields.io/static/v1?label=license&message=MIT&color=3b82f6&labelColor=1f2937&style=flat-square)](LICENSE)
[![awesome-dsh-plugin](https://img.shields.io/static/v1?label=awesome-dsh-plugin&message=listed&color=3b82f6&labelColor=1f2937&style=flat-square)](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)
[![Awesome Codex Plugins](https://img.shields.io/static/v1?label=Awesome%20Codex%20Plugins&message=listed&color=3b82f6&labelColor=1f2937&style=flat-square)](https://github.com/hashgraph-online/awesome-codex-plugins)
[![Awesome Moli](https://img.shields.io/static/v1?label=Awesome%20Moli&message=listed&color=3b82f6&labelColor=1f2937&style=flat-square)](https://github.com/lexmount/awesome-moli)
[![HOL trust score](https://img.shields.io/endpoint?url=https%3A%2F%2Fhol.org%2Fapi%2Fregistry%2Fbadges%2Fplugin%3Fslug%3D27painter%252Fmoli%26metric%3Dtrust&style=flat-square&labelColor=1f2937&label=HOL%20trust%20score)](https://hol.org/registry/plugins/27painter%2Fmoli)

A local browser bridge for **DeepSeek Harness (DSH)**, **Codex**, and **OpenCode**.
It wraps [Moli](https://github.com/lexmount/moli), a Rust headless browser for AI agents, to fetch
JavaScript-rendered pages, search the web, and capture screenshots or PDFs.

English | [中文](README.zh.md)

## Why use it

Use this plugin when `web_fetch`, `curl`, or a plain HTTP request is not enough:

- client-rendered applications and documentation;
- pages behind cookies, consent screens, or a session;
- text hidden behind lazy loading or a `scroll` event;
- screenshots, PDFs, or one value extracted from a large page.

For plain articles, APIs, and static HTML, the host's normal `web_fetch` is lighter and faster.

| Adapter | Adds |
|---|---|
| DSH | `moli_fetch`, `moli_probe`, plus keyless `web_search` provider `moli` |
| Codex | `moli_search`, `moli_fetch`, `moli_capture`, `moli_probe` |
| OpenCode | keyless `websearch` provider plus `moli_fetch`, `moli_capture`, `moli_probe` |

All three adapters use the same browser core and the installed `moli` engine.

### Why DSH exposes fewer tools

The DSH adapter registers two tools where Codex and OpenCode register four. That is a difference in
how each host represents a capability, not in what the plugin can do:

- **Screenshots and PDFs are `moli_fetch`.** `moli_fetch` already takes `dump` and `writeTo`, so
  `dump=screenshot` (or `pdf`) with an absolute `writeTo` is the whole capture path. Codex and
  OpenCode expose the same call under a separate `moli_capture` name because their tool protocols
  carry a read-only vs. write annotation, and a tool that writes a file should not share the
  read-only one. DSH's tool contract has no such annotation (only `isConcurrencySafe`), so a second
  name would add a second schema and a second choice for the model while granting nothing.
- **Search belongs to the host on DSH.** DSH provides its own `web_search` tool over a pluggable
  provider seam (`ctx.web.registerSearchProvider`). This plugin registers the keyless `moli`
  provider there — selected with `DSH_WEB_SEARCH_PROVIDER=moli` or `web.searchProvider: moli` in the
  profile — so `web_search` inherits citation rendering, cancellation, error codes, and session
  replay from the host without adding a duplicate `moli_search` tool. Codex has no such seam, so
  the capability is a tool there (`moli_search`); OpenCode's seam is a websearch provider, which is
  what it registers.

## Install

Requirements: Node.js `>=20.12` and a Moli engine. The engine is installed separately because it is a
platform-specific native binary and is released by the upstream Moli project.

### 1. Install the Moli engine

The easiest route is the plugin's own probe:

```text
moli_probe action=install
```

Or use Moli's official installer:

```powershell
# Windows
powershell -ExecutionPolicy ByPass -c "irm https://github.com/lexmount/moli/releases/latest/download/moli-installer.ps1 | iex"
```

```sh
# Linux / macOS
curl --proto '=https' --tlsv1.2 -fsSL https://github.com/lexmount/moli/releases/latest/download/moli-installer.sh | sh
```

If the binary is in a nonstandard location, set `MOLI_BIN` for Codex/OpenCode or `exePath` in the DSH
configuration.

### 2. Install an adapter

#### DSH

```powershell
dsh plugin --profile web add dsh-moli
```

For the desktop profile, use the in-app **Plugins → Add plugin** page. The CLI refuses to modify the
Electron-owned desktop profile directly.

#### Codex

```powershell
codex plugin marketplace add 27painter/dsh-moli --ref main
codex plugin add moli@27painter-codex
```

Start a new Codex conversation after installation. Codex has no direct npm plugin install route;
plugins are resolved through a local or Git marketplace.

Codex plugin: [Awesome Codex Plugins](https://github.com/hashgraph-online/awesome-codex-plugins) ·
[HOL registry](https://hol.org/registry/plugins/27painter%2Fmoli)

#### OpenCode

```powershell
opencode plugin add opencode-moli@3.3.0
```

Or add it to `opencode.json` / `opencode.jsonc`:

```json
{
  "plugins": ["opencode-moli@3.3.0"]
}
```

OpenCode-specific options and environment variables are documented in
[`plugins/opencode-moli/README.md`](plugins/opencode-moli/README.md).

## Quick start

```text
moli_probe
moli_fetch url=https://example.com dump=markdown
moli_fetch url=https://example.com selector="main"
moli_fetch url=https://example.com dump=screenshot writeTo=/absolute/path/page.png
```

In Codex, `moli_search` also provides browser-backed search:

```text
moli_search query="current Rust release"
```

In DSH, set `DSH_WEB_SEARCH_PROVIDER=moli` (or configure `searchProvider: moli` on the `web` row in
your profile) so the built-in `web_search` tool searches via the local Moli browser without an API key.

In OpenCode, the plugin registers `moli` as a `websearch` provider, so the built-in `websearch` tool
works without a separate search API key.

## Usage

`moli_fetch` supports:

```text
url, dump, writeTo, selector, eval, scroll, stripHidden, mainOnly,
cleanLinks, includeNodeIds, extractSearch, wait, waitSelector,
waitScript, waitResponseUrl, waitResponseJson, delayMs, timeoutMs,
maxChars, headers, userAgent, layout, scrollbars, noJs, noCss,
resources, withFrames, insecureTls, failOnHttpError, profileDir,
cookieFile, proxy
```

Common examples:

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

`writeTo` creates missing parent directories, so the screenshot or PDF path does not have to exist
in advance. The call fails only when the path is an existing directory or the directory cannot be
created.

All text output paths (`dump`, `selector`, `eval`, and `failOnHttpError` error bodies) share the same
`maxChars` and `writeTo` contract: `writeTo` saves the full text to disk, inline output above
`maxChars` keeps the head and tail with `truncated: true`, and `failOnHttpError` error bodies default
to an 8,000-character inline cap unless overridden by `maxChars` or `writeTo`. `stripHidden` defaults
to `true` for text dumps and `selector`, skipping `hidden`, `aria-hidden="true"`, `display: none`,
and `visibility: hidden` elements; pass `stripHidden: false` to include them.

For `dump: "markdown"`, `cleanLinks` defaults to `true` (stripping common tracking parameters such as
`utm_*`, `snr`, `rsv_*`, `dyTabStr`, and `ocid`, dropping/unwrapping `javascript:` links, and removing
standalone cookie-consent banner lines), and `extractSearch` defaults to `true` so fetching a Baidu,
Bing, DuckDuckGo, or Brave search URL returns clean titles, resolved target URLs, and snippets instead
of SERP chrome. Pass `mainOnly: true` on noisy store/portal pages to strip navigation, banner, footer,
sidebar, and consent containers and isolate the main article/content block. `semantic_tree_text` strips
`[backendNodeId=...]` tags and collapses `- none` wrappers by default; pass `includeNodeIds: true`
for raw IDs.

### Use `selector` for lists

`selector` returns only the matched elements instead of sending the whole page to the model:

```text
moli_fetch url=https://example.com/feed selector=".video-card"
```

It is usually the cheapest and most accurate way to read search results, feeds, tables, and product
lists. A selector with no match is an error. `selector` cannot be combined with `dump` or `eval`.
The saving is large in practice: on a GitHub README page the whole page as Markdown was 46,305
characters, while `selector="article"` returned 13,135 — about 72% less for the same content.

### Wait for the actual response

Prefer a specific readiness signal over a fixed delay:

```text
moli_fetch url=https://example.com/feed waitResponseUrl="/api/feed"
moli_fetch url=https://example.com/feed waitResponseJson="data.list.0.id=42"
moli_fetch url=https://example.com/app waitScript="window.appReady === true"
```

`scroll` runs before capture for lazy-loaded content. `eval` without `dump` returns the expression
value; using both is allowed, but the value is discarded and the result reports `evalDiscarded`.

## Configuration

DSH configuration is optional and lives in the profile patch layer:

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

The same fields are editable from the DSH plugin settings page.

Codex reads these environment variables:

| Variable | Default |
|---|---|
| `MOLI_BIN` | auto-detected engine path |
| `MOLI_PROXY` | existing `HTTPS_PROXY`, `HTTP_PROXY`, or `ALL_PROXY` |
| `MOLI_SEARCH_URLS` | DuckDuckGo HTML → Baidu → Bing → Brave |
| `MOLI_TIMEOUT_MS` | `30000` |
| `MOLI_MAX_CHARS` | `200000` |
| `MOLI_INSECURE_TLS` | `0` |

Proxy settings apply to every Moli call, not only to page loads: `MOLI_PROXY`, `HTTPS_PROXY`,
`HTTP_PROXY`, `ALL_PROXY`, and the per-call `proxy` option cover `fetch`, search, capture, and
`probe`. In Codex and OpenCode, `moli_probe` also reports the configured search providers and the
resolved proxy.

To make Moli the normal search path in Codex, place this before the first TOML table:

```toml
web_search = "disabled"

[plugins."moli@27painter-codex"]
enabled = true
```

OpenCode accepts equivalent options in its plugin entry and reads the same `MOLI_*` environment
variables. See [`plugins/opencode-moli/README.md`](plugins/opencode-moli/README.md).

## Search

DSH's `moli` search provider (`ctx.web.registerSearchProvider`), Codex's `moli_search`, and the
OpenCode `moli` websearch provider all use the shared search core to render public result pages with
Moli and extract ordinary result links. Providers are tried in order: DuckDuckGo HTML, Baidu, Bing,
Brave. Searches wait for `domcontentloaded`; in testing DuckDuckGo HTML returned ten results in about
1.0–1.2 seconds.

Results are validated for relevance before they are accepted. When none of the titles, URLs, or
snippets contains a query term, the attempt counts as invalid — that is what a mixed-up intermediate
response or an anti-bot page looks like — and the next provider is tried. If every provider fails or
is rejected, the call returns `ok: false` with an `attempts` record for each provider instead of
passing unrelated results off as a success.

Result links are unwrapped: Bing's `u=a1...` redirects and DuckDuckGo's `/l/?uddg=` links are
decoded to the real target URL, and Baidu's `mu` attributes / `link?url=` redirects are expanded to
the final destination when direct egress is used (preserving any configured proxy boundary), with
tracking query parameters stripped.

Search is free and keyless, but result quality and anti-bot behavior are those of the public search
pages, not a paid search API.

## Platform support

| Platform | Status |
|---|---|
| Windows | Verified by the maintainer |
| Linux | Contributed and verified on Ubuntu 24.04 by [@nd002723](https://github.com/nd002723) |
| macOS | Engine-backed CI coverage on Apple Silicon |

The plugin searches the standard Moli installation paths and `$PATH`. Set `MOLI_BIN` or `exePath`
when the engine is installed elsewhere.

## Limitations

- Moli is not bundled with any npm package.
- Moli's CDP/WebDriver server and session-import commands are not exposed.
- Mid-flight cancellation uses `AbortSignal` (supported on DSH, OpenCode, and MCP `notifications/cancelled` in Codex).
- `insecureTls` defaults to `false` across all adapters (`moli_probe` reports TLS verification status). Set it to `true` only behind a filtering proxy that blocks CRL/OCSP checks.
- Use `failOnHttpError=true` when a 4xx/5xx response must be reported as a failure.
- DSH sandbox HTTPS may require `danger-full-access` on affected Windows configurations.
- `writeTo` artifact calls are serialized.

## Development

```powershell
npm install
npm run build:codex
npm run verify:codex
npm run build:opencode
node verify/empty-verify.mjs
```

The main CI matrix runs on Windows, Linux, and macOS. Engine-dependent suites download a real Moli
release. Test scripts live in [`verify/`](verify/), and GitHub Actions is the source of truth for the
full suite.

## Security

Local execution, network, proxy, cookie, TLS, and installer boundaries are documented in
[SECURITY.md](SECURITY.md).

## Versions

### 3.3.0

Added `mainOnly` primary-content and boilerplate-chrome extraction (removing navigation, banner, footer,
sidebar, and cookie-consent containers), default Markdown link/tracking-parameter and cookie-banner
cleanup (`cleanLinks`, defaulting to `true`), compact `semantic_tree_text` output without
`[backendNodeId=...]` / `- none` wrappers (`includeNodeIds`, defaulting to `false`), automatic
structured search-result extraction when fetching Baidu/Bing/DuckDuckGo/Brave search URLs as Markdown
(`extractSearch`, defaulting to `true`), and Baidu `mu` + `link?url=` redirect expansion in both
search and SERP fetch modes.

<details>
<summary>Earlier releases</summary>

- **3.2.1** — Unified text output clamping and `writeTo` across `dump`, `selector`, `eval`, and `failOnHttpError` error bodies (capping inline error bodies at 8,000 characters by default). Registered the keyless `moli` search provider on DSH via `ctx.web.registerSearchProvider` (`DSH_WEB_SEARCH_PROVIDER=moli` or `web.searchProvider: moli`) without adding extra tool names. Added `stripHidden` (defaulting to `true` for text dumps and `selector`), mid-flight cancellation via `AbortSignal` (including Codex MCP `notifications/cancelled`), and switched `insecureTls` default to `false` with TLS status reported in `moli_probe`.

- **3.2.0** — Search defaults to DuckDuckGo HTML → Baidu → Bing → Brave (`domcontentloaded`), relevance guard rejecting unrelated provider pages, proxy flag placed before `--`, `writeTo` creating missing parent directories, and `moli_probe` reporting search providers and proxy state.
- **3.1.0** — native OpenCode V2 adapter, including keyless websearch, `moli_fetch`, `moli_capture`, and `moli_probe`. DSH and Codex tool contracts are unchanged.
- **2.1.1** — Codex directory metadata, security files, pinned Actions, and HOL scanner workflow.
- **2.1.0** — Codex MCP adapter with search, fetch, capture, and probe tools.
- **1.1.11 / 1.1.12** — deprecated; use a maintained release.

</details>

## License

MIT. See [LICENSE](LICENSE). Moli is also MIT-licensed; this project is an independent integration
and is not affiliated with or endorsed by the Moli project.
