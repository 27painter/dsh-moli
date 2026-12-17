/**
 * Shared page noise reduction, URL tracking-parameter stripping, compact semantic
 * tree formatting, and SERP extraction / Baidu redirect expansion helpers.
 *
 * Imports only Node built-ins so both `lib/moli.js` and `lib/search.js` can depend
 * on it without circular imports, and build scripts can copy it straight into
 * self-contained Codex / OpenCode plugin bundles.
 *
 * @module dsh-moli/lib/clean
 */

const GLOBAL_TRACKING_PREFIXES = [
  'utm_',
  'rsv_',
  'mc_',
  'hsa_',
  'pk_',
  'mtm_',
  'wt_',
  'ga_',
  '_hs',
  'oly_',
  'share_',
];

const GLOBAL_TRACKING_PARAMS = new Set([
  'fbclid',
  'gclid',
  'gbraid',
  'wbraid',
  'dclid',
  'msclkid',
  'yclid',
  'twclid',
  'ttclid',
  'igshid',
  '_ga',
  '_gl',
  '_openstat',
  'mkt_tok',
  'vero_id',
  'spm',
  'scm',
  'snr',
  'dytabstr',
  'extparamsjson',
  'vd_source',
  'ocid',
  'icid',
  'ref_src',
  'ref_url',
  's_kwcid',
  'ef_id',
  'epik',
  'ncid',
  'sr_share',
]);

const HOST_TRACKING_RULES = [
  {
    pattern: /(?:^|\.)baidu\.com$/iu,
    params: new Set([
      'lid',
      'apagelid',
      'ori_lid',
      'usm',
      'rqlang',
      'oq',
      'inputt',
      'fenlei',
      'isid',
      'crid',
      'sa',
      'fr',
      'alatpl',
      'ala',
      'unit_tab_style',
      'pd',
      'setype',
      'tn',
      'ie',
      'f',
      'bs',
      'eqid',
      'wd_src',
      'tpl',
    ]),
  },
  {
    pattern: /(?:^|\.)bing\.com$/iu,
    params: new Set([
      'cvid',
      'ghsh',
      'ghacc',
      'ghpl',
      'form',
      'sp',
      'lq',
      'pq',
      'sc',
      'sk',
      'qs',
      'pc',
      'mkt',
    ]),
  },
  {
    pattern: /(?:^|\.)steampowered\.com$/iu,
    params: new Set(['snr', 'curator_clanid']),
  },
  {
    pattern: /(?:^|\.)(?:xbox|microsoft)\.com$/iu,
    params: new Set(['ocid', 'icid', 'wa', 'wsignin1.0', 'rtc', 'ms.url', 'cv']),
  },
];

/**
 * Determine whether a query parameter is a known tracking/telemetry key.
 *
 * @param hostname - lowercase URL hostname.
 * @param key - raw query parameter name.
 * @returns true when the parameter should be stripped.
 */
function isTrackingParam(hostname, key) {
  const lower = key.toLowerCase();
  for (const prefix of GLOBAL_TRACKING_PREFIXES) {
    if (lower.startsWith(prefix)) return true;
  }
  if (GLOBAL_TRACKING_PARAMS.has(lower)) return true;
  for (const rule of HOST_TRACKING_RULES) {
    if (rule.pattern.test(hostname) && rule.params.has(lower)) return true;
  }
  return false;
}

/**
 * Strip known tracking/telemetry query parameters from an `http:`/`https:` URL
 * while decoding HTML-escaped `&amp;` separators emitted by Markdown serializers.
 *
 * Non-HTTP URLs, unparseable inputs, and URLs with neither tracking parameters
 * nor `&amp;` are returned verbatim.
 *
 * @param rawUrl - candidate URL string.
 * @returns cleaned URL string.
 */
export function cleanTrackingUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl === '') return rawUrl;
  const hadAmp = rawUrl.includes('&amp;');
  const decoded = hadAmp ? rawUrl.replaceAll('&amp;', '&') : rawUrl;
  const trimmed = decoded.trim();
  if (trimmed === '') return rawUrl;

  const isProtoRelative = trimmed.startsWith('//');
  if (!isProtoRelative && !/^https?:\/\//iu.test(trimmed)) return rawUrl;

  let parsed;
  try {
    parsed = new URL(isProtoRelative ? `https:${trimmed}` : trimmed);
  } catch {
    return rawUrl;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return rawUrl;

  const hostname = parsed.hostname.toLowerCase();
  let removed = false;
  for (const key of [...parsed.searchParams.keys()]) {
    if (isTrackingParam(hostname, key)) {
      parsed.searchParams.delete(key);
      removed = true;
    }
  }
  if (!removed && !hadAmp) return rawUrl;

  const out = parsed.toString();
  return isProtoRelative ? out.slice('https:'.length) : out;
}

/** Unescape markdown destination punctuation and `&amp;` entities. */
function unescapeMarkdownDestination(dest) {
  return dest
    .replace(/\\([()\\])/gu, '$1')
    .replaceAll('&amp;', '&')
    .trim();
}

/** Escape parentheses inside a markdown destination so `[label](dest)` stays balanced. */
function escapeMarkdownDestination(dest) {
  return dest.replace(/\(/gu, '\\(').replace(/\)/gu, '\\)');
}

/**
 * Split a raw `(...)` link target into `{ dest, titlePart }`, handling optional
 * quoted titles and angle-bracketed destinations.
 */
function splitDestinationAndTitle(rawInside) {
  const trimmed = rawInside.trim();
  if (trimmed === '') return { dest: '', titlePart: '' };

  if (trimmed.startsWith('<')) {
    let i = 1;
    while (i < trimmed.length) {
      if (trimmed[i] === '\\' && i + 1 < trimmed.length) {
        i += 2;
        continue;
      }
      if (trimmed[i] === '>') {
        const dest = trimmed.slice(1, i);
        const rest = trimmed.slice(i + 1).trim();
        return { dest, titlePart: rest === '' ? '' : ` ${rest}` };
      }
      i++;
    }
  }

  let i = 0;
  let depth = 0;
  while (i < trimmed.length) {
    const ch = trimmed[i];
    if (ch === '\\' && i + 1 < trimmed.length) {
      i += 2;
      continue;
    }
    if (ch === '(') {
      depth++;
      i++;
      continue;
    }
    if (ch === ')' && depth > 0) {
      depth--;
      i++;
      continue;
    }
    if (depth === 0 && /\s/u.test(ch)) {
      const dest = trimmed.slice(0, i);
      const rest = trimmed.slice(i).trim();
      if (rest === '' || /^["'(]/u.test(rest)) {
        return { dest, titlePart: rest === '' ? '' : ` ${rest}` };
      }
    }
    i++;
  }
  return { dest: trimmed, titlePart: '' };
}

/** Find matching `]` for a `[` at `openIndex`, respecting escapes, code spans, and nested brackets. */
function findClosingBracket(text, openIndex) {
  let depth = 1;
  let i = openIndex + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (ch === '`') {
      let tickLen = 1;
      while (i + tickLen < text.length && text[i + tickLen] === '`') tickLen++;
      const closeAt = text.indexOf('`'.repeat(tickLen), i + tickLen);
      if (closeAt >= 0) {
        i = closeAt + tickLen;
        continue;
      }
      i += tickLen;
      continue;
    }
    if (ch === '[') {
      depth++;
    } else if (ch === ']') {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

/** Find matching `)` for a `(` at `openIndex`, respecting escapes and balanced parens. */
function findClosingParen(text, openIndex) {
  let depth = 1;
  let i = openIndex + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) return i;
    } else if (ch === '\n' && text[i + 1] === '\n') {
      return -1;
    }
    i++;
  }
  return -1;
}

/** Process inline markdown segments (outside fenced code blocks) to clean links and images. */
function cleanInlineMarkdown(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      out += text.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === '`') {
      let tickLen = 1;
      while (i + tickLen < text.length && text[i + tickLen] === '`') tickLen++;
      const closeAt = text.indexOf('`'.repeat(tickLen), i + tickLen);
      if (closeAt >= 0) {
        out += text.slice(i, closeAt + tickLen);
        i = closeAt + tickLen;
        continue;
      }
      out += text.slice(i, i + tickLen);
      i += tickLen;
      continue;
    }
    const isImage = ch === '!' && text[i + 1] === '[';
    const bracketStart = isImage ? i + 1 : (ch === '[' ? i : -1);
    if (bracketStart >= 0) {
      const bracketEnd = findClosingBracket(text, bracketStart);
      if (bracketEnd > bracketStart && text[bracketEnd + 1] === '(') {
        const parenEnd = findClosingParen(text, bracketEnd + 1);
        if (parenEnd > bracketEnd + 1) {
          const rawLabel = text.slice(bracketStart + 1, bracketEnd);
          const rawInside = text.slice(bracketEnd + 2, parenEnd);
          const { dest: rawDest, titlePart } = splitDestinationAndTitle(rawInside);
          const unescapedDest = unescapeMarkdownDestination(rawDest);

          if (isImage) {
            if (unescapedDest === '' || /^javascript:/iu.test(unescapedDest)) {
              i = parenEnd + 1;
              continue;
            }
            const cleanedDest = escapeMarkdownDestination(cleanTrackingUrl(unescapedDest));
            const wrappedDest = rawDest.trim().startsWith('<') ? `<${cleanedDest}>` : cleanedDest;
            out += `![${rawLabel}](${wrappedDest}${titlePart})`;
            i = parenEnd + 1;
            continue;
          }

          const cleanedLabel = cleanInlineMarkdown(rawLabel);
          if (unescapedDest === '' || unescapedDest === '#' || /^javascript:/iu.test(unescapedDest)) {
            if (cleanedLabel.trim() !== '') out += cleanedLabel;
            i = parenEnd + 1;
            continue;
          }

          const cleanedDest = escapeMarkdownDestination(cleanTrackingUrl(unescapedDest));
          const wrappedDest = rawDest.trim().startsWith('<') ? `<${cleanedDest}>` : cleanedDest;
          out += `[${cleanedLabel}](${wrappedDest}${titlePart})`;
          i = parenEnd + 1;
          continue;
        }
      }
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * Clean Markdown links and images without touching fenced or inline code:
 * - Drops or unwraps `javascript:`, `#`, and empty-target links.
 * - Drops empty or `javascript:` images.
 * - Strips tracking query parameters and `&amp;` entities from link/image URLs.
 *
 * @param markdown - rendered Markdown text.
 * @returns cleaned Markdown text.
 */
export function cleanMarkdownLinks(markdown) {
  if (typeof markdown !== 'string' || markdown === '') return '';
  const lines = markdown.replace(/\r\n/gu, '\n').split('\n');
  const outLines = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let buffer = [];

  const flushBuffer = () => {
    if (buffer.length === 0) return;
    outLines.push(cleanInlineMarkdown(buffer.join('\n')));
    buffer = [];
  };

  for (const line of lines) {
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    if (!inFence && fenceMatch !== null) {
      flushBuffer();
      inFence = true;
      fenceChar = fenceMatch[1][0];
      fenceLen = fenceMatch[1].length;
      outLines.push(line);
      continue;
    }
    if (inFence) {
      outLines.push(line);
      const closeMatch = /^\s{0,3}(`{3,}|~{3,})\s*$/u.exec(line);
      if (closeMatch !== null && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
      }
      continue;
    }
    buffer.push(line);
  }
  flushBuffer();

  return outLines
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

const COOKIE_CONSENT_SIGNALS = [
  /we use (?:non-essential |essential )?cookies|this (?:site|website) uses cookies|使用(?:非必要\s*)?cookie|本網站使用\s*cookie|本网站使用\s*cookie/iu,
  /\baccept(?:\s+all)?\b|\ballow(?:\s+all)?\b|接受|同意/iu,
  /\breject(?:\s+all)?\b|\bdecline\b|\bdeny\b|拒绝|拒絕/iu,
  /\bmanage\s+cookies?\b|\bcookie\s+(?:settings|preferences|policy)\b|\bcustomize\b|管理\s*cookie|cookie\s*(?:设置|設定)|偏好(?:设置|設定)/iu,
];

function isCookieBannerBlock(block) {
  const trimmed = block.trim();
  if (trimmed === '' || trimmed.length > 800) return false;
  if (/^\s*#{1,6}\s/u.test(trimmed)) return false;
  if (!/cookie/iu.test(trimmed)) return false;
  let hits = 0;
  for (const pattern of COOKIE_CONSENT_SIGNALS) {
    if (pattern.test(trimmed)) hits++;
    if (hits >= 2) return true;
  }
  return false;
}

/**
 * Drop visible cookie-consent banner paragraphs from Markdown while preserving
 * headings, fenced code blocks, and legitimate articles that merely mention cookies.
 *
 * @param markdown - Markdown text.
 * @returns Markdown with standalone cookie consent blocks removed.
 */
export function stripCookieBannerLines(markdown) {
  if (typeof markdown !== 'string' || markdown === '') return '';
  const lines = markdown.replace(/\r\n/gu, '\n').split('\n');
  const blocks = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let fenceLines = [];
  let current = [];

  const flushParagraph = () => {
    if (current.length === 0) return;
    const block = current.join('\n');
    current = [];
    if (!isCookieBannerBlock(block)) blocks.push(block);
  };

  for (const line of lines) {
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    if (!inFence && fenceMatch !== null) {
      flushParagraph();
      inFence = true;
      fenceChar = fenceMatch[1][0];
      fenceLen = fenceMatch[1].length;
      fenceLines = [line];
      continue;
    }
    if (inFence) {
      fenceLines.push(line);
      const closeMatch = /^\s{0,3}(`{3,}|~{3,})\s*$/u.exec(line);
      if (closeMatch !== null && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
        blocks.push(fenceLines.join('\n'));
        fenceLines = [];
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
      }
      continue;
    }
    if (line.trim() === '') {
      flushParagraph();
    } else {
      current.push(line);
    }
  }
  if (inFence && fenceLines.length > 0) blocks.push(fenceLines.join('\n'));
  flushParagraph();

  return blocks.join('\n\n').replace(/\n{3,}/gu, '\n\n').trim();
}

/**
 * Normalize Markdown output by stripping tracking parameters / `javascript:` links
 * and optionally removing visible cookie-consent banner paragraphs.
 *
 * @param markdown - raw Markdown text from the engine.
 * @param options - `{ cleanLinks, stripCookieBanners }`.
 * @returns cleaned Markdown text.
 */
export function cleanMarkdown(markdown, options = {}) {
  const { cleanLinks = true, stripCookieBanners = true } = options;
  let text = typeof markdown === 'string' ? markdown : '';
  if (cleanLinks) text = cleanMarkdownLinks(text);
  if (stripCookieBanners) text = stripCookieBannerLines(text);
  return text.replace(/\n{3,}/gu, '\n\n').trim();
}

/**
 * Compact `semantic_tree_text` output by stripping `[backendNodeId=...]` tags,
 * dropping pure `- none` wrapper nodes, and re-indenting remaining descendants.
 *
 * @param text - raw `semantic_tree_text` dump.
 * @returns compact semantic tree text.
 */
export function compactSemanticTree(text) {
  if (typeof text !== 'string' || text === '') return '';
  const lines = text.replace(/\r\n/gu, '\n').split('\n');
  const out = [];
  const stack = [];

  for (const rawLine of lines) {
    const stripped = rawLine.replace(/\s*\[backendNodeId=[^\]]+\]/gu, '');
    if (stripped.trim() === '') {
      if (out.length > 0 && out[out.length - 1] !== '') out.push('');
      continue;
    }
    const match = /^(\s*)(-\s.*)$/u.exec(stripped);
    if (match === null) {
      out.push(stripped.trimEnd());
      continue;
    }
    const rawIndent = match[1].length;
    const body = match[2].trimEnd();

    while (stack.length > 0 && stack[stack.length - 1].rawIndent >= rawIndent) {
      stack.pop();
    }

    if (body === '- none') {
      stack.push({ rawIndent, kept: false });
      continue;
    }

    let depth = 0;
    for (const ancestor of stack) {
      if (ancestor.kept) depth++;
    }
    stack.push({ rawIndent, kept: true });
    out.push(`${'  '.repeat(depth)}${body}`);
  }

  return out.join('\n').trim();
}

/**
 * Build the in-page JavaScript expression for `mainOnly: true`.
 *
 * Runs inside the browser before a dump captures the page:
 * 1. Removes visible cookie/consent banners safely outside primary containers.
 * 2. Removes boilerplate landmarks (`nav`, `footer`, `aside`, `role=navigation|banner|contentinfo|complementary|search`, breadcrumbs) that do not wrap `main`, `article`, or `h1`.
 * 3. Isolates the primary `<main>` / `<article>` container, or falls back to a Readability-style link-density & text-length scorer over `div`/`section`.
 *
 * @returns self-contained JavaScript IIFE.
 */
export function mainOnlyScript() {
  return `(() => {
    if (!document.body) return;
    const textLen = el => {
      if (!el) return 0;
      const inner = (el.innerText ?? '').trim();
      const raw = inner !== '' ? inner : (el.textContent ?? '').trim();
      return raw.replace(/\\s+/gu, ' ').length;
    };
    const isProtected = el => {
      if (!el || el === document.body || el === document.documentElement) return true;
      if (el.matches?.('main, [role="main"], article, [role="article"]')) return true;
      if (el.querySelector?.('main, [role="main"], article, [role="article"]') !== null) return true;
      return false;
    };

    // 1. Cookie & consent dialogs/banners.
    const containerTags = new Set(['DIV', 'SECTION', 'ASIDE', 'DIALOG', 'FORM', 'FOOTER', 'HEADER', 'NAV']);
    const cookieSelector = [
      '[id*="cookie" i]',
      '[class*="cookie" i]',
      '[id*="consent" i]',
      '[class*="consent" i]',
      '[id*="gdpr" i]',
      '[class*="gdpr" i]',
      '[id*="onetrust" i]',
      '[class*="onetrust" i]',
      '[id*="cookiebot" i]',
      '[aria-label*="cookie" i]',
      '[aria-label*="consent" i]',
    ].join(', ');
    for (const el of [...document.querySelectorAll(cookieSelector)]) {
      const tag = (el.tagName ?? '').toUpperCase();
      if (!containerTags.has(tag) && !tag.includes('-')) continue;
      if (isProtected(el)) continue;
      const len = textLen(el);
      if (len === 0 || len > 2000) continue;
      if (el.closest?.('main, [role="main"], article, [role="article"]') !== null && len > 800) continue;
      el.remove();
    }

    // 2. Boilerplate navigation, banner, footer, and sidebar landmarks.
    const chromeSelector = [
      'nav',
      'footer',
      'aside',
      '[role="navigation"]',
      '[role="banner"]',
      '[role="contentinfo"]',
      '[role="complementary"]',
      '[role="search"]',
      '[aria-label*="breadcrumb" i]',
      '.breadcrumb',
      '.breadcrumbs',
      'noscript',
      'template',
      'header',
      '[id="footer" i]',
      '[id="site-footer" i]',
      '[id="page-footer" i]',
      '[id="global-footer" i]',
      '[id="global_footer" i]',
      '[id="global-header" i]',
      '[id="global_header" i]',
      '[id="site-header" i]',
      '[id="top-nav" i]',
      '[id="navbar" i]',
    ].join(', ');
    for (const el of [...document.querySelectorAll(chromeSelector)]) {
      if (!el.isConnected) continue;
      if (isProtected(el)) continue;
      if (el.querySelector?.('h1') !== null) continue;
      el.remove();
    }

    // 3. Isolate the main content container.
    const bodyLen = textLen(document.body);
    if (bodyLen === 0) return;

    let primary = null;
    const mains = [...document.querySelectorAll('main, [role="main"]')];
    let bestMain = null;
    let bestMainLen = 0;
    for (const m of mains) {
      const len = textLen(m);
      if (len > bestMainLen) {
        bestMain = m;
        bestMainLen = len;
      }
    }
    if (bestMain !== null && (bestMainLen >= 80 || bestMainLen >= bodyLen * 0.25)) {
      primary = bestMain;
    }

    if (primary === null) {
      const allArticles = [...document.querySelectorAll('article, [role="article"]')];
      const topArticles = allArticles.filter(a => !allArticles.some(other => other !== a && other.contains(a)));
      if (topArticles.length === 1) {
        const len = textLen(topArticles[0]);
        if (len >= 100 || len >= bodyLen * 0.25) primary = topArticles[0];
      } else if (topArticles.length > 1) {
        const combinedLen = topArticles.reduce((sum, a) => sum + textLen(a), 0);
        if (combinedLen >= bodyLen * 0.4) {
          const wrapper = document.createElement('div');
          for (const a of topArticles) wrapper.appendChild(a);
          primary = wrapper;
        } else {
          let bestArt = null;
          let bestArtLen = 0;
          for (const a of topArticles) {
            const len = textLen(a);
            if (len > bestArtLen) {
              bestArt = a;
              bestArtLen = len;
            }
          }
          if (bestArt !== null && bestArtLen >= 100) primary = bestArt;
        }
      }
    }

    if (primary === null) {
      const linkTextLen = el => [...el.querySelectorAll('a')].reduce((sum, a) => sum + textLen(a), 0);
      const candidates = [...document.querySelectorAll('div, section')].map(el => {
        const len = textLen(el);
        if (len < 200 || len < bodyLen * 0.25) return null;
        const density = Math.min(1, linkTextLen(el) / Math.max(1, len));
        if (density > 0.65) return null;
        const pCount = el.querySelectorAll('p, li, h1, h2, h3, td').length;
        // Slightly prefer tighter containers over full-body wrappers with identical text.
        const wrapperPenalty = len >= bodyLen * 0.96 ? 0.85 : 1;
        const score = (len * (1 - density) + pCount * 25) * wrapperPenalty;
        return { el, score, len };
      }).filter(Boolean).sort((a, b) => b.score - a.score);

      if (candidates.length > 0 && candidates[0].len < bodyLen * 0.95) {
        primary = candidates[0].el;
      }
    }

    if (primary !== null && primary !== document.body) {
      if (typeof document.body.replaceChildren === 'function') {
        document.body.replaceChildren(primary);
      } else {
        document.body.innerHTML = '';
        document.body.appendChild(primary);
      }
    }
  })()`;
}

/**
 * Detect whether a URL points to a supported public search-engine result page
 * (Baidu, Bing, DuckDuckGo, or Brave).
 *
 * @param rawUrl - target URL.
 * @returns `{ engine, query }` when matched, or `undefined`.
 */
export function isSearchResultPageUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl === '') return undefined;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname.toLowerCase();

  if (/(?:^|\.)baidu\.com$/u.test(host) && (path === '/s' || path === '/s/')) {
    const query = (parsed.searchParams.get('wd') ?? parsed.searchParams.get('word') ?? '').trim();
    if (query !== '') return { engine: 'baidu', query };
  }
  if (/(?:^|\.)bing\.com$/u.test(host) && (path === '/search' || path === '/search/')) {
    const query = (parsed.searchParams.get('q') ?? '').trim();
    if (query !== '') return { engine: 'bing', query };
  }
  if (/(?:^|\.)duckduckgo\.com$/u.test(host) && (path === '/' || path === '/html' || path === '/html/')) {
    const query = (parsed.searchParams.get('q') ?? '').trim();
    if (query !== '') return { engine: 'duckduckgo', query };
  }
  if (host === 'search.brave.com' && (path === '/search' || path === '/search/')) {
    const query = (parsed.searchParams.get('q') ?? '').trim();
    if (query !== '') return { engine: 'brave', query };
  }
  return undefined;
}

/**
 * Build the in-page extraction script shared by `lib/search.js` and `lib/moli.js`
 * SERP mode.
 *
 * Keeps exact query strings expected by offline fake-DOM tests (`h2 a, a.result__a, a[href]`,
 * `h2`, `.result__snippet`) while also supporting Baidu `h3 a`, Baidu `mu` /
 * `data-landurl` real-URL resolution, and Baidu snippet artifact cleanup.
 *
 * @param limit - maximum results to return.
 * @returns self-contained JavaScript expression yielding a JSON array string.
 */
export function buildSerpExtractScript(limit = 20) {
  return `(() => {
    const decodeResultUrl = href => {
      if (typeof href !== 'string') return '';
      const trimmed = href.trim();
      if (trimmed === '' || trimmed.startsWith('#')) return '';
      try {
        const parsed = new URL(trimmed, location.href);
        const duckTarget = parsed.searchParams.get('uddg');
        if (duckTarget !== null && /^https?:\\/\\//i.test(duckTarget)) return duckTarget;
        const bingTarget = parsed.searchParams.get('u');
        if (bingTarget !== null) {
          const base64 = (bingTarget.startsWith('a1') ? bingTarget.slice(2) : bingTarget)
            .replace(/-/g, '+').replace(/_/g, '/');
          const padded = base64 + '='.repeat((4 - base64.length % 4) % 4);
          const decoded = atob(padded);
          if (/^https?:\\/\\//i.test(decoded)) return decoded;
        }
        return parsed.href;
      } catch {
        return trimmed;
      }
    };
    const isBaiduRedirect = url => /^https?:\\/\\/(?:[^/]+\\.)?baidu\\.com\\/link\\?/i.test(String(url ?? ''));
    const isUsableHttpUrl = url => /^https?:\\/\\//i.test(String(url ?? '')) && !/^https?:\\/\\/nourl\\.ubs\\.baidu\\.com\\b/i.test(String(url ?? ''));
    const text = node => {
      const inner = (node?.innerText ?? '').trim();
      return inner !== '' ? inner : (node?.textContent ?? '').trim();
    };
    const clean = (value, title = '') => {
      let s = String(value ?? '')
        .replace(/[\\uE000-\\uF8FF]+/gu, ' ')
        .replace(/查看此网页的中文翻译，请点击/gu, ' ')
        .replace(/翻译此页/gu, ' ')
        .replace(/百度快照/gu, ' ')
        .replace(/https?:\\/\\/\\S+/giu, '')
        .replace(/\\s+/gu, ' ')
        .replace(/\\s*Read more\\s*$/iu, '')
        .trim();
      if (title !== '' && s.startsWith(title)) {
        s = s.slice(title.length).trim();
      }
      return s.slice(0, 400);
    };
    const noResults = /There are no results|did not match any documents|No results found|No results for|没有找到相关结果/iu.test(document.body === null ? '' : document.body.innerText);
    if (noResults) return JSON.stringify([]);
    const selectors = ['li.b_algo', 'div.result', 'div.snippet[data-type="web"]', 'div.snippet', 'div.c-container', '[data-testid="result"]'];
    if (/search\\.brave\\.com$/iu.test(location.hostname)) selectors.push('article');
    const containers = [];
    const seenNodes = new Set();
    for (const selector of selectors) {
      for (const node of document.querySelectorAll(selector)) {
        if (!seenNodes.has(node)) {
          seenNodes.add(node);
          containers.push(node);
        }
      }
    }
    const topContainers = containers.filter(node => !containers.some(other => other !== node && other.contains?.(node)));
    const candidates = topContainers.length > 0
      ? topContainers
      : [...document.querySelectorAll('a[href]')].filter(anchor => {
          try {
            const url = new URL(anchor.getAttribute('href') ?? '', location.href);
            return /^https?:$/i.test(url.protocol) && url.hostname !== location.hostname;
          } catch {
            return false;
          }
        });
    const seenUrls = new Set();
    const results = candidates.map(node => {
      const isAnchor = node.matches?.('a[href]') === true;
      let anchor = isAnchor ? node : (node.querySelector('h3 a') ?? node.querySelector('h2 a, a.result__a, a[href]'));
      let href = anchor?.getAttribute?.('href') ?? '';
      let url = decodeResultUrl(href);
      if (!isAnchor && !isUsableHttpUrl(url)) {
        const links = [...(node.querySelectorAll?.('a[href]') ?? [])];
        const fallbackAnchor = links.find(a => isUsableHttpUrl(decodeResultUrl(a.getAttribute?.('href') ?? '')));
        if (fallbackAnchor !== undefined) {
          anchor = fallbackAnchor;
          href = anchor.getAttribute?.('href') ?? '';
          url = decodeResultUrl(href);
        }
      }
      if (!isAnchor) {
        const mu = node.getAttribute?.('mu') ?? node.getAttribute?.('data-landurl') ?? '';
        if (isUsableHttpUrl(mu) && !isBaiduRedirect(mu) && (isBaiduRedirect(url) || !isUsableHttpUrl(url))) {
          url = mu.trim();
        }
      }
      const titleNode = isAnchor ? anchor : (node.querySelector('h2') ?? node.querySelector('h3') ?? anchor);
      const title = clean(text(titleNode)).slice(0, 300);
      const snippetNode = isAnchor
        ? node
        : (node.querySelector('.result__snippet, .b_caption p, .b_lineclamp2, .b_lineclamp3, .c-abstract, [class*="content-right"], [class*="summary"], p') ?? node);
      const snippet = clean(text(snippetNode), title);
      return { title, url, snippet };
    }).filter(item => {
      if (item.title === '' || !isUsableHttpUrl(item.url) || seenUrls.has(item.url)) return false;
      seenUrls.add(item.url);
      return true;
    }).slice(0, ${String(limit)});
    return JSON.stringify(results);
  })()`;
}

/**
 * Check whether a URL is a Baidu opaque `link?url=` redirect wrapper.
 *
 * @param url - candidate URL.
 * @returns true when the URL is a Baidu redirect link.
 */
export function isBaiduRedirectUrl(url) {
  return /^https?:\/\/(?:[^/]+\.)?baidu\.com\/link\?/iu.test(String(url ?? ''));
}

/** Resolve one Baidu `link?url=` redirect via HTTP `HEAD` (falling back to `GET`) with `redirect: 'manual'`. */
async function resolveSingleBaiduRedirect(url, { signal, timeoutMs }) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combined = signal !== undefined && signal !== null
    ? AbortSignal.any([signal, timeoutSignal])
    : timeoutSignal;
  const doRequest = async method => {
    const response = await fetch(url, { method, redirect: 'manual', signal: combined });
    try {
      await response.body?.cancel?.();
    } catch { /* ignore */ }
    return response;
  };
  let response = await doRequest('HEAD');
  if (response.status === 405 || response.status === 403) {
    response = await doRequest('GET');
  }
  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get('location');
    if (location !== null && location.trim() !== '') {
      return new URL(location, url).href;
    }
  }
  return url;
}

/**
 * Expand remaining Baidu `link?url=` redirects in a result array.
 *
 * Security boundary: when `proxy` is configured (non-empty) and no custom
 * `resolveRedirect` function is injected, expansion skips direct `fetch()` calls
 * so traffic never bypasses the caller's configured proxy.
 *
 * Failures and timeouts leave the original URL intact without failing the search.
 *
 * @param results - array of `{ title, url, snippet }` objects (mutated in place and returned).
 * @param options - `{ proxy, signal, timeoutMs, resolveRedirect }`.
 * @returns the same `results` array.
 */
export async function expandBaiduRedirects(results, options = {}) {
  if (!Array.isArray(results) || results.length === 0) return results;
  const hasProxy = typeof options.proxy === 'string' && options.proxy.trim() !== '';
  const resolver = typeof options.resolveRedirect === 'function'
    ? options.resolveRedirect
    : (hasProxy ? undefined : resolveSingleBaiduRedirect);
  const timeoutMs = Number.isInteger(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 3000;

  await Promise.all(results.map(async item => {
    if (item === null || typeof item !== 'object' || typeof item.url !== 'string') return;
    if (!isBaiduRedirectUrl(item.url)) {
      item.url = cleanTrackingUrl(item.url);
      return;
    }
    if (resolver === undefined || options.signal?.aborted === true) return;
    try {
      const resolved = await resolver(item.url, { signal: options.signal, timeoutMs });
      if (typeof resolved === 'string' && /^https?:\/\//iu.test(resolved)) {
        item.url = cleanTrackingUrl(resolved);
      }
    } catch {
      // Leave original redirect URL intact on timeout/error.
    }
  }));
  return results;
}

/**
 * Format extracted SERP results into concise, high-signal Markdown.
 *
 * @param results - array of `{ title, url, snippet }`.
 * @param meta - `{ query, engine, url }`.
 * @returns formatted Markdown string.
 */
export function formatSearchResultsMarkdown(results, meta = {}) {
  const header = typeof meta.query === 'string' && meta.query.trim() !== ''
    ? `# Search results: ${meta.query.trim()}`
    : '# Search results';
  const lines = [header, ''];
  results.forEach((item, index) => {
    const title = String(item?.title ?? '').trim() || String(item?.url ?? '');
    const url = String(item?.url ?? '').trim();
    const snippet = String(item?.snippet ?? '').trim();
    lines.push(`${String(index + 1)}. [${title}](${url})`);
    if (snippet !== '') lines.push(`   ${snippet}`);
    lines.push('');
  });
  return lines.join('\n').trim();
}
