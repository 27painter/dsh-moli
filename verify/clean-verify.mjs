// Verification for v3.3.0 report-driven improvements:
//   1. cleanTrackingUrl & cleanMarkdownLinks (tracking params, &amp;, javascript: links)
//   2. stripCookieBannerLines (consent banners dropped, cookie articles preserved)
//   3. compactSemanticTree (strips [backendNodeId=...] and collapses `- none` wrappers)
//   4. mainOnlyScript (strips nav/banner/footer/cookie chrome, isolates main/article/body)
//   5. SERP extraction for search URLs & Baidu `mu` + `link?url=` redirect expansion
//   6. Sync across Codex and OpenCode dist bundles
import http from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(here);

let pass = 0;
let fail = 0;
let skipped = 0;
const check = (label, ok, extra = '') => {
  if (ok) { pass++; console.log(`  PASS ${label}${extra ? ` -- ${extra}` : ''}`); }
  else { fail++; console.log(`  FAIL ${label}${extra ? ` -- ${extra}` : ''}`); }
};

const {
  buildSerpExtractScript,
  cleanMarkdown,
  cleanMarkdownLinks,
  cleanTrackingUrl,
  compactSemanticTree,
  expandBaiduRedirects,
  formatSearchResultsMarkdown,
  isBaiduRedirectUrl,
  isSearchResultPageUrl,
  mainOnlyScript,
  stripCookieBannerLines,
} = await import(pathToFileURL(join(REPO, 'lib', 'clean.js')).href);

const {
  buildArgs,
  combineEval,
  findMoli,
} = await import(pathToFileURL(join(REPO, 'lib', 'moli.js')).href);

const {
  runSearchAsync,
} = await import(pathToFileURL(join(REPO, 'lib', 'search.js')).href);

const plugin = await import(pathToFileURL(join(REPO, 'index.js')).href);

console.log('1. cleanTrackingUrl strips telemetry params and preserves semantic ones');
{
  check('Steam snr stripped while cc & l preserved',
    cleanTrackingUrl('https://store.steampowered.com/app/4435490/?cc=cn&l=schinese&snr=1_5_9__12')
    === 'https://store.steampowered.com/app/4435490/?cc=cn&l=schinese');
  check('Baidu rsv_*/dyTabStr/lid stripped while wd & pn preserved',
    cleanTrackingUrl('https://www.baidu.com/s?wd=COD&rsv_spt=1&rsv_iqid=abc&dyTabStr=MCwx&lid=999&pn=10')
    === 'https://www.baidu.com/s?wd=COD&pn=10');
  check('Xbox ocid & utm_* stripped while id preserved',
    cleanTrackingUrl('https://www.xbox.com/zh-HK/games/store/x?id=42&amp;ocid=AID&amp;utm_source=bing')
    === 'https://www.xbox.com/zh-HK/games/store/x?id=42');
  check('protocol-relative URL cleaned cleanly',
    cleanTrackingUrl('//www.baidu.com/img/logo.png?utm_medium=web&amp;v=1')
    === '//www.baidu.com/img/logo.png?v=1');
  check('non-HTTP URL left untouched',
    cleanTrackingUrl('javascript:void(0)') === 'javascript:void(0)');
}

console.log('\n2. cleanMarkdownLinks handles javascript:, tracking params, nested links, and code blocks');
{
  const md = [
    '[](javascript:void\\(0\\))',
    '',
    '[设置](javascript:;)',
    '',
    '[![Logo](//example.com/logo.png?utm_source=nav)](https://example.com/home?snr=1_4_4__12&amp;ref=top)',
    '',
    '[Buy](https://store.steampowered.com/app/4435490/?cc=cn&amp;snr=1_5_9__200)',
    '',
    '```markdown',
    '[keep](https://example.com/?utm_source=code)',
    '[raw](javascript:void(0))',
    '```',
  ].join('\n');
  const cleaned = cleanMarkdownLinks(md);
  check('empty javascript link removed', !cleaned.includes('javascript:void\\(0\\)'));
  check('labeled javascript link unwrapped to text', cleaned.includes('设置') && !cleaned.includes('javascript:;'));
  check('nested image link cleaned', cleaned.includes('[![Logo](//example.com/logo.png)](https://example.com/home?ref=top)'));
  check('Steam link cleaned', cleaned.includes('[Buy](https://store.steampowered.com/app/4435490/?cc=cn)'));
  check('fenced code block preserved verbatim',
    cleaned.includes('[keep](https://example.com/?utm_source=code)') && cleaned.includes('[raw](javascript:void(0))'));
}

console.log('\n3. stripCookieBannerLines removes consent banners without harming articles');
{
  const xboxBanner = '我們使用非必要 Cookie 來提升您在我方網站上的體驗。 接受 拒絕 管理 Cookie';
  const enBanner = 'We use cookies to improve your experience. Accept all Reject all Manage cookies';
  const article = '# Cookie Authentication Guide\n\nHTTP cookies store session state between requests. Always set HttpOnly and SameSite attributes.';
  const md = `${xboxBanner}\n\n${enBanner}\n\n${article}`;
  const cleaned = stripCookieBannerLines(md);
  check('zh-HK Xbox consent banner dropped', !cleaned.includes('我們使用非必要 Cookie'));
  check('EN GDPR consent banner dropped', !cleaned.includes('Accept all Reject all'));
  check('Cookie article preserved intact', cleaned.includes('# Cookie Authentication Guide') && cleaned.includes('HttpOnly'));
}

console.log('\n4. compactSemanticTree strips backendNodeId and collapses - none wrappers');
{
  const rawTree = [
    '- RootWebArea: https://example.com [backendNodeId=2000000000]',
    '  - none [backendNodeId=2000000001]',
    '    - none [backendNodeId=2000000002]',
    '      - main [backendNodeId=2000000005]',
    '        - heading: Hello [backendNodeId=2000000009]',
    '      - contentinfo [backendNodeId=2000000006]',
    '        - StaticText: Footer [backendNodeId=2000000011]',
  ].join('\n');
  const compact = compactSemanticTree(rawTree);
  const expected = [
    '- RootWebArea: https://example.com',
    '  - main',
    '    - heading: Hello',
    '  - contentinfo',
    '    - StaticText: Footer',
  ].join('\n');
  check('compact tree strips IDs and collapses - none indentation', compact === expected, JSON.stringify(compact));
}

console.log('\n5. SERP detection, Baidu mu extraction, and redirect expansion');
{
  check('detects Baidu /s?wd=', isSearchResultPageUrl('https://www.baidu.com/s?wd=COD%20Points')?.engine === 'baidu');
  check('detects Bing /search?q=', isSearchResultPageUrl('https://www.bing.com/search?q=test')?.engine === 'bing');
  check('detects DuckDuckGo /html/?q=', isSearchResultPageUrl('https://html.duckduckgo.com/html/?q=test')?.engine === 'duckduckgo');
  check('detects Brave /search?q=', isSearchResultPageUrl('https://search.brave.com/search?q=test')?.engine === 'brave');
  check('ignores ordinary store URL', isSearchResultPageUrl('https://store.steampowered.com/app/4435490/') === undefined);

  // Offline fake DOM check for Baidu `h3 a`, `mu`, and `nourl.ubs.baidu.com` filtering.
  const baiduScript = buildSerpExtractScript(10);
  const makeAnchor = (href, txt) => ({
    innerText: txt,
    textContent: txt,
    getAttribute: name => (name === 'href' ? href : null),
    matches: sel => sel === 'a[href]',
    querySelector: () => null,
  });
  const makeContainer = ({ mu, h3Text, href, snippet }) => {
    const a = href ? makeAnchor(href, h3Text) : null;
    return {
      innerText: `${h3Text ?? ''} ${snippet ?? ''}`,
      textContent: `${h3Text ?? ''} ${snippet ?? ''}`,
      getAttribute: name => (name === 'mu' ? (mu ?? null) : null),
      matches: () => false,
      contains: () => false,
      querySelector(sel) {
        if (sel === 'h3 a') return a;
        if (sel === 'h3') return h3Text ? { innerText: h3Text, textContent: h3Text } : null;
        if (sel.includes('result__snippet')) return snippet ? { innerText: snippet, textContent: snippet } : null;
        return null;
      },
      querySelectorAll: () => (a ? [a] : []),
    };
  };
  const fakeDoc = {
    body: { innerText: '百度搜索结果' },
    querySelectorAll(sel) {
      if (sel !== 'div.result') return [];
      return [
        makeContainer({ mu: 'http://nourl.ubs.baidu.com/279', h3Text: '正在思考', href: null, snippet: '正在思考' }),
        makeContainer({
          mu: 'https://www.xbox.com/zh-HK/games?utm_source=baidu',
          h3Text: 'Xbox HK Store',
          href: 'http://www.baidu.com/link?url=opaque123',
          snippet: 'Xbox HK Store 查看此网页的中文翻译，请点击 翻译此页 COD Points HK$155',
        }),
        makeContainer({
          mu: null,
          h3Text: 'Official Blog',
          href: 'http://www.baidu.com/link?url=opaque456',
          snippet: 'Blog snippet',
        }),
      ];
    },
  };
  const extracted = JSON.parse(new Function('document', 'location', `return ${baiduScript};`)(fakeDoc, {
    href: 'https://www.baidu.com/s?wd=COD',
    hostname: 'www.baidu.com',
  }));
  check('Baidu nourl thinking card filtered out', extracted.length === 2, `len=${extracted.length}`);
  check('Baidu mu attribute used directly as real URL', extracted[0].url === 'https://www.xbox.com/zh-HK/games?utm_source=baidu', extracted[0].url);
  check('Baidu snippet translation boilerplate & duplicate title stripped',
    extracted[0].snippet === 'COD Points HK$155', JSON.stringify(extracted[0].snippet));
  check('isBaiduRedirectUrl identifies link?url=', isBaiduRedirectUrl(extracted[1].url) === true);

  // Loopback HTTP 302 server for expandBaiduRedirects + proxy guard.
  const server = http.createServer((req, res) => {
    if (req.url === '/link?url=target1') {
      res.writeHead(302, { location: 'https://example.com/final-page?utm_campaign=bd&id=7' });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const baiduRedirect = `http://127.0.0.1:${String(port)}/link?url=target1`;
    const items = [
      { title: 'T1', url: 'https://www.baidu.com/link?url=abc', snippet: 'S1' },
    ];
    // Proxy guard: when proxy is set and no custom resolveRedirect is passed, skip direct fetch.
    await expandBaiduRedirects(items, { proxy: 'http://127.0.0.1:7890' });
    check('expandBaiduRedirects respects proxy boundary (no direct fetch bypass)',
      items[0].url === 'https://www.baidu.com/link?url=abc');

    // Custom/local redirect resolution via resolveRedirect.
    await expandBaiduRedirects(items, {
      resolveRedirect: async () => {
        const r = await fetch(baiduRedirect, { method: 'HEAD', redirect: 'manual' });
        return r.headers.get('location');
      },
    });
    check('expandBaiduRedirects resolves 302 Location and cleans tracking params',
      items[0].url === 'https://example.com/final-page?id=7', items[0].url);

    const formatted = formatSearchResultsMarkdown(items, { query: 'COD Points' });
    check('formatSearchResultsMarkdown emits clean numbered Markdown',
      formatted.includes('# Search results: COD Points') && formatted.includes('1. [T1](https://example.com/final-page?id=7)'));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

console.log('\n6. combineEval & buildArgs mainOnly checks');
{
  check('combineEval omits mainOnly when hasDump is false',
    combineEval(undefined, undefined, false, undefined, false, true) === undefined);
  check('combineEval emits mainOnlyScript when hasDump is true',
    String(combineEval(undefined, undefined, true, undefined, false, true)).includes('isProtected'));
  check('buildArgs emits --eval when mainOnly=true and dump=markdown',
    buildArgs({ url: 'https://x/', dump: 'markdown', mainOnly: true }).includes('--eval'));
}

console.log('\n7. dist bundles include clean.js');
{
  for (const dirName of ['codex-moli', 'opencode-moli']) {
    const built = join(REPO, 'plugins', dirName, 'dist', 'lib', 'clean.js');
    check(`${dirName} dist carries current clean.js`,
      existsSync(built) && readFileSync(built).equals(readFileSync(join(REPO, 'lib', 'clean.js'))));
  }
}

const exe = findMoli(undefined);
if (exe === undefined) {
  skipped += 10;
  console.log('\nSKIP: no moli engine; skipping engine-backed checks');
} else {
  const registered = new Map();
  plugin.apply({
    tools: { register: d => registered.set(d.name, d) },
    logger: { info() {}, warn() {} },
    on() {},
    get: () => null,
  }, {});
  const fetchTool = registered.get('moli_fetch');

  console.log('\n8. Engine-backed mainOnly, cleanLinks, and compact semantic_tree_text');
  {
    const noisyPage = 'data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html><html><body>
      <header role="banner"><nav role="navigation"><a href="https://example.com/nav?utm_source=hdr">TOP-NAV-NOISE</a></nav></header>
      <div id="cookieBanner" class="cookie-consent">We use cookies to improve your experience. Accept Reject Manage cookies</div>
      <main>
        <article>
          <header><h1>ARTICLE-HEADING-KEEP</h1></header>
          <p>MAIN-BODY-TEXT with <a href="https://example.com/item?cc=cn&snr=1_5_9__12&utm_medium=web">CLEAN-TARGET</a> and <a href="javascript:void(0)">JS-UNWRAP</a></p>
        </article>
      </main>
      <footer role="contentinfo">FOOTER-NOISE-COPYRIGHT</footer>
    </body></html>`);

    const defaultMd = await fetchTool.execute({ url: noisyPage, dump: 'markdown', timeoutMs: 30000 }, {});
    check('default markdown cleans tracking params & javascript: links',
      defaultMd.ok === true
      && defaultMd.content.includes('https://example.com/item?cc=cn')
      && !defaultMd.content.includes('snr=')
      && !defaultMd.content.includes('javascript:void')
      && defaultMd.content.includes('JS-UNWRAP')
      && !defaultMd.content.includes('We use cookies'),
      JSON.stringify(defaultMd.content?.slice(0, 140)));

    const rawMd = await fetchTool.execute({ url: noisyPage, dump: 'markdown', cleanLinks: false, stripHidden: false, timeoutMs: 30000 }, {});
    check('cleanLinks=false preserves raw link & cookie text',
      rawMd.ok === true && rawMd.content.includes('snr=1_5_9__12') && rawMd.content.includes('We use cookies'));

    const mainMd = await fetchTool.execute({ url: noisyPage, dump: 'markdown', mainOnly: true, timeoutMs: 30000 }, {});
    check('mainOnly=true keeps h1 inside article/header and main body',
      mainMd.ok === true && mainMd.content.includes('ARTICLE-HEADING-KEEP') && mainMd.content.includes('MAIN-BODY-TEXT'));
    check('mainOnly=true strips nav, cookie banner, and footer noise',
      !mainMd.content.includes('TOP-NAV-NOISE') && !mainMd.content.includes('FOOTER-NOISE-COPYRIGHT') && !mainMd.content.includes('We use cookies'),
      JSON.stringify(mainMd.content));

    // Readability fallback page without <main> or <article>.
    const readabilityPage = 'data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html><html><body>
      <div id="site-header"><a href="/a">Link1</a> <a href="/b">Link2</a> <a href="/c">Link3</a> CHROME-HEADER</div>
      <div class="wrapper">
        <section id="content-body">
          <h1>READABILITY-TITLE</h1>
          <p>${'Detailed article paragraph with rich informative sentences. '.repeat(8)}</p>
          <p>${'Second informative paragraph describing real technical details. '.repeat(6)}</p>
        </section>
      </div>
      <div id="site-footer">CHROME-FOOTER</div>
    </body></html>`);
    const readMd = await fetchTool.execute({ url: readabilityPage, dump: 'markdown', mainOnly: true, timeoutMs: 30000 }, {});
    check('mainOnly Readability fallback preserves content and drops header/footer',
      readMd.ok === true
      && readMd.content.includes('READABILITY-TITLE')
      && !readMd.content.includes('CHROME-HEADER')
      && !readMd.content.includes('CHROME-FOOTER'),
      JSON.stringify(readMd.content?.slice(0, 120)));

    const compactTree = await fetchTool.execute({ url: noisyPage, dump: 'semantic_tree_text', timeoutMs: 30000 }, {});
    check('default semantic_tree_text strips backendNodeId and - none',
      compactTree.ok === true
      && !compactTree.content.includes('backendNodeId=')
      && !/^\s*- none$/mu.test(compactTree.content));

    const rawTree = await fetchTool.execute({ url: noisyPage, dump: 'semantic_tree_text', includeNodeIds: true, timeoutMs: 30000 }, {});
    check('includeNodeIds=true keeps backendNodeId annotations',
      rawTree.ok === true && rawTree.content.includes('backendNodeId='));
  }

  console.log('\n9. End-to-end search Baidu redirect expansion');
  {
    const server = http.createServer((req, res) => {
      if (req.url === '/link?url=real') {
        res.writeHead(302, { location: 'https://example.org/xbox-wwii-points?utm_source=baidu&keep=1' });
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    try {
      const baiduHtml = `data:text/html;charset=utf-8,${encodeURIComponent(
        `<html><body><div class="result c-container"><h3><a href="http://www.baidu.com/link?url=real">COD Points Guide</a></h3><p class="c-abstract">Guide for COD Points</p></div></body></html>`,
      )}`;
      const searchRes = await runSearchAsync({
        exe,
        query: 'xbox-wwii-points',
        urls: baiduHtml,
        timeoutMs: 20000,
        resolveRedirect: async url => {
          if (!isBaiduRedirectUrl(url)) return url;
          const r = await fetch(`http://127.0.0.1:${String(port)}/link?url=real`, { method: 'HEAD', redirect: 'manual' });
          return r.headers.get('location');
        },
      });
      check('runSearchAsync expands Baidu redirect before relevance check',
        searchRes.ok === true && searchRes.results?.[0]?.url === 'https://example.org/xbox-wwii-points?keep=1',
        JSON.stringify(searchRes.results?.[0] ?? searchRes.error));
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  }
}

console.log(`\nresult: ${pass} passed, ${fail} failed${skipped ? `, ${skipped} skipped` : ''}`);
process.exit(fail === 0 ? 0 : 1);
