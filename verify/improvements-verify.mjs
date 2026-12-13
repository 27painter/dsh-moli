// Regression verification for all Priority 1-3 improvements from the
// dsh-moli experience report & improvement plan:
//   P0-1: selector honours maxChars
//   P0-2: selector honours writeTo (unwrapped text, even when under maxChars)
//   P0-3: failOnHttpError clamps inline error body & supports writeTo
//   P1-1: stripHidden removes hidden DOM noise by default on text dumps & selector
//   P1-2: AbortSignal cancels fetches & searches mid-flight
//   P1-3: insecureTls defaults to false; moli_probe reports TLS verification state
//   P2-1: DSH registers the keyless "moli" search provider via ctx.web.registerSearchProvider
import http from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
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

function npmGlobalRoot() {
  const besideNode = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const clis = [
    process.env.npm_execpath,
    besideNode,
    join(process.env.APPDATA ?? '', 'npm', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    'C:\\npm\\prefix\\node_modules\\npm\\bin\\npm-cli.js',
  ].filter(p => typeof p === 'string' && p !== '' && existsSync(p));
  for (const cli of clis) {
    const r = spawnSync(process.execPath, [cli, 'root', '-g'], { encoding: 'utf8', timeout: 60000 });
    const out = String(r.stdout ?? '').trim();
    if (r.status === 0 && out !== '') return out;
  }
  return undefined;
}

function findDshRoot() {
  const root = npmGlobalRoot();
  const candidates = [];
  if (root !== undefined) candidates.push(join(root, '@deepseek-ai', 'dsh'));
  if (process.platform === 'win32') {
    candidates.push(
      join(process.env.APPDATA ?? '', 'npm', 'node_modules', '@deepseek-ai', 'dsh'),
      'C:\\npm\\prefix\\node_modules\\@deepseek-ai\\dsh',
    );
  } else {
    candidates.push(
      '/usr/local/lib/node_modules/@deepseek-ai/dsh',
      '/opt/homebrew/lib/node_modules/@deepseek-ai/dsh',
      join(process.env.HOME ?? '', '.local', 'lib', 'node_modules', '@deepseek-ai', 'dsh'),
    );
  }
  return candidates.find(p => existsSync(join(p, 'package.json')));
}

const {
  DEFAULT_ERROR_BODY_MAX_CHARS,
  buildArgs,
  clampOutput,
  combineEval,
  findMoli,
  runFetchAsync,
  selectorScript,
  stripHiddenScript,
} = await import(pathToFileURL(join(REPO, 'lib', 'moli.js')).href);
const plugin = await import(pathToFileURL(join(REPO, 'index.js')).href);

console.log('1. offline clampOutput, stripHidden, and insecureTls defaults');
{
  const short = clampOutput({ text: 'hello', maxChars: 20 });
  check('clampOutput leaves short text intact', short.ok === true && short.truncated === false && short.content === 'hello');

  const longText = 'A'.repeat(1000) + 'Z'.repeat(1000);
  const clamped = clampOutput({ text: longText, maxChars: 200 });
  check('clampOutput truncates to <= maxChars', clamped.ok === true && clamped.truncated === true && clamped.content.length <= 200,
    `len=${clamped.content.length}`);
  check('clampOutput preserves head and tail', clamped.content.startsWith('AAA') && clamped.content.endsWith('ZZZ'));
  check('clampOutput reports omitted count', clamped.omitted > 0, `omitted=${clamped.omitted}`);

  const tiny = clampOutput({ text: longText, maxChars: 20 });
  check('clampOutput handles tiny maxChars strictly', tiny.ok === true && tiny.truncated === true && tiny.content.length <= 20,
    `len=${tiny.content.length}`);

  const tmp = mkdtempSync(join(tmpdir(), 'dsh-moli-imp-'));
  try {
    const outFile = join(tmp, 'short.txt');
    const written = clampOutput({ text: 'short-text', maxChars: 200, writeTo: outFile });
    check('clampOutput writes short text to writeTo', written.ok === true && written.path === outFile && written.content === undefined);
    check('written file matches exact text', readFileSync(outFile, 'utf8') === 'short-text');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  check('DEFAULT_ERROR_BODY_MAX_CHARS is 8000', DEFAULT_ERROR_BODY_MAX_CHARS === 8000);
  check('stripHiddenScript handles hidden + aria-hidden + display:none + visibility:hidden',
    /aria-hidden/.test(stripHiddenScript()) && /visibility/.test(stripHiddenScript()));
  check('selectorScript with stripHidden=true embeds cleanup', /aria-hidden/.test(selectorScript('.card', true)));
  check('combineEval runs stripHidden for dumps', /aria-hidden/.test(String(combineEval(undefined, undefined, true, undefined, true))));
  check('combineEval does not emit side-effect eval when dump is omitted',
    combineEval(undefined, undefined, false, undefined, true) === undefined);
  check('buildArgs leaves bare dump clean when stripHidden is not flagged',
    !buildArgs({ url: 'https://x/', dump: 'markdown' }).includes('--eval'));
  check('buildArgs emits --eval when stripHidden=true',
    buildArgs({ url: 'https://x/', dump: 'markdown', stripHidden: true }).includes('--eval'));

  const resolvedCfg = plugin.Config({}).get();
  check('DSH Config defaults insecureTls to false', resolvedCfg.insecureTls === false, String(resolvedCfg.insecureTls));
  const patchText = readFileSync(join(REPO, 'cordis.patch.yml'), 'utf8');
  check('cordis.patch.yml sets insecureTls: false', /insecureTls:\s*false/u.test(patchText));
  const ocText = readFileSync(join(REPO, 'plugins', 'opencode-moli', 'src', 'index.js'), 'utf8');
  check('OpenCode adapter defaults insecureTls to false', /insecureTls:\s*false/u.test(ocText));
}

console.log('\n2. DSH search provider registration (offline)');
{
  const tools = new Map();
  const providers = [];
  const ctx = {
    tools: { register: d => tools.set(d.name, d) },
    logger: { info() {}, warn() {} },
    on() {},
    get: () => null,
    inject: (deps, cb) => {
      if (deps.includes('web')) {
        cb({ web: { registerSearchProvider: p => providers.push(p) } });
      }
    },
  };
  plugin.apply(ctx, { exePath: '' });
  check('DSH still registers only moli_fetch and moli_probe',
    tools.size === 2 && tools.has('moli_fetch') && tools.has('moli_probe'),
    [...tools.keys()].join(', '));
  check('DSH registers search provider id "moli"', providers.length === 1 && providers[0].id === 'moli');
  check('provider exposes available() and search()',
    typeof providers[0]?.available === 'function' && typeof providers[0]?.search === 'function');
}

const exe = findMoli(undefined);
if (exe === undefined) {
  skipped += 18;
  console.log('\nSKIP: no moli engine; skipping engine-backed checks');
} else {
  const registered = new Map();
  const registeredProviders = [];
  plugin.apply({
    tools: { register: d => registered.set(d.name, d) },
    logger: { info() {}, warn() {} },
    on() {},
    get: () => null,
    inject: (deps, cb) => {
      if (deps.includes('web')) {
        cb({ web: { registerSearchProvider: p => registeredProviders.push(p) } });
      }
    },
  }, {});
  const fetchTool = registered.get('moli_fetch');
  const probeTool = registered.get('moli_probe');

  console.log('\n3. P0-1 & P0-2: selector respects maxChars and writeTo');
  {
    const longPara = 'ITEM-' + 'x'.repeat(1200) + '-TAIL';
    const htmlPage = 'data:text/html;charset=utf-8,' + encodeURIComponent(
      `<!doctype html><html><body><article><p>${longPara}</p></article></body></html>`,
    );
    const clampedSel = await fetchTool.execute({ url: htmlPage, selector: 'article', maxChars: 200, timeoutMs: 30000 }, {});
    check('selector + maxChars=200 succeeds', clampedSel.ok === true, String(clampedSel.error ?? ''));
    check('selector output clamped to <= 200', typeof clampedSel.content === 'string' && clampedSel.content.length <= 200,
      `len=${clampedSel.content?.length}`);
    check('selector sets truncated=true and omitted>0', clampedSel.truncated === true && clampedSel.omitted > 0,
      `truncated=${clampedSel.truncated} omitted=${clampedSel.omitted}`);
    check('selector preserves matched count', clampedSel.matched === 1, `matched=${clampedSel.matched}`);

    const tmp = mkdtempSync(join(tmpdir(), 'dsh-moli-sel-'));
    try {
      const shortPage = 'data:text/html;charset=utf-8,' + encodeURIComponent(
        '<!doctype html><html><body><article>SHORT-SELECTOR-TEXT</article></body></html>',
      );
      const outFile = join(tmp, 'nested', 'sel-write-test.txt');
      const writtenSel = await fetchTool.execute({ url: shortPage, selector: 'article', writeTo: outFile }, {});
      check('selector + writeTo succeeds', writtenSel.ok === true, String(writtenSel.error ?? ''));
      check('selector + writeTo creates file on disk', existsSync(outFile));
      const disk = existsSync(outFile) ? readFileSync(outFile, 'utf8') : '';
      check('selector file contains unwrapped text (no sentinel)',
        disk.includes('SHORT-SELECTOR-TEXT') && !disk.includes('[dsh-moli:selector]'),
        JSON.stringify(disk.slice(0, 60)));
      check('selector + writeTo returns path instead of inline content',
        writtenSel.path === outFile && writtenSel.content === undefined);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  console.log('\n4. P0-3 & P1-2: local loopback server for failOnHttpError clamping & mid-flight AbortSignal');
  {
    const big404Body = '<!doctype html><html><body><h1>404 Not Found</h1><pre>' + 'E'.repeat(50000) + '</pre></body></html>';
    const pendingSockets = new Set();
    const server = http.createServer((req, res) => {
      if (req.url === '/hang') {
        pendingSockets.add(res);
        res.on('close', () => pendingSockets.delete(res));
        res.writeHead(200, { 'content-type': 'text/html' });
        res.write('<html><body><p>partial...');
        return;
      }
      res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
      res.end(big404Body);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${String(port)}`;
    const tmp = mkdtempSync(join(tmpdir(), 'dsh-moli-http-'));
    try {
      const errDefault = await fetchTool.execute({ url: `${baseUrl}/missing`, failOnHttpError: true, timeoutMs: 30000 }, {});
      check('failOnHttpError returns ok:false with status 404',
        errDefault.ok === false && errDefault.httpError === true && errDefault.status === 404,
        `ok=${errDefault.ok} status=${errDefault.status} err=${errDefault.error}`);
      check('failOnHttpError clamps 50KB 404 body to <= 8000 chars',
        typeof errDefault.content === 'string' && errDefault.content.length <= DEFAULT_ERROR_BODY_MAX_CHARS && errDefault.truncated === true,
        `len=${errDefault.content?.length} chars=${errDefault.chars}`);

      const errExplicit = await fetchTool.execute({ url: `${baseUrl}/missing`, failOnHttpError: true, maxChars: 300, timeoutMs: 30000 }, {});
      check('failOnHttpError honours explicit maxChars=300',
        typeof errExplicit.content === 'string' && errExplicit.content.length <= 300 && errExplicit.truncated === true,
        `len=${errExplicit.content?.length}`);

      const errFile = join(tmp, 'err-404.html');
      const errWritten = await fetchTool.execute({ url: `${baseUrl}/missing`, failOnHttpError: true, writeTo: errFile, timeoutMs: 30000 }, {});
      check('failOnHttpError + writeTo writes full body to disk',
        errWritten.ok === false && errWritten.httpError === true && errWritten.path === errFile && errWritten.content === undefined
        && existsSync(errFile) && readFileSync(errFile, 'utf8').length >= 50000,
        `fileBytes=${existsSync(errFile) ? readFileSync(errFile).length : 0}`);
      const renderedWritten = fetchTool.output.render({}, errWritten)[0].text;
      check('failOnHttpError + writeTo render references path concisely',
        renderedWritten.includes(errFile) && renderedWritten.length < 1000,
        `renderLen=${renderedWritten.length}`);

      // Pre-aborted signal.
      const pre = new AbortController();
      pre.abort(new Error('pre-aborted'));
      const preRes = await runFetchAsync({ exe, args: { url: `${baseUrl}/missing` }, signal: pre.signal });
      check('pre-aborted runFetchAsync returns aborted immediately', preRes.ok === false && preRes.aborted === true);

      // Mid-flight abort against /hang.
      const mid = new AbortController();
      let ticks = 0;
      const ticker = setInterval(() => { ticks++; }, 80);
      const aborter = setTimeout(() => mid.abort(new Error('user cancelled')), 450);
      const started = Date.now();
      const midRes = await fetchTool.execute({ url: `${baseUrl}/hang`, timeoutMs: 15000 }, { signal: mid.signal });
      const elapsed = Date.now() - started;
      clearTimeout(aborter);
      clearInterval(ticker);
      check('mid-flight abort cancels before timeoutMs', midRes.ok === false && midRes.aborted === true && elapsed < 5000,
        `elapsed=${elapsed}ms aborted=${midRes.aborted}`);
      check('event loop stayed responsive during async fetch', ticks >= 2, `ticks=${ticks}`);
    } finally {
      for (const res of pendingSockets) { try { res.destroy(); } catch {} }
      await new Promise(resolve => server.close(resolve));
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  console.log('\n5. P1-1: stripHidden removes hidden DOM noise by default');
  {
    const hiddenPage = 'data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html>
<html><head><style>.css-none{display:none}.css-vis{visibility:hidden}</style></head>
<body>
  <nav aria-hidden="true">HIDE-ARIA</nav>
  <div hidden>HIDE-ATTR</div>
  <div style="display:none">HIDE-INLINE</div>
  <div class="css-none">HIDE-CSS-NONE</div>
  <div class="css-vis">HIDE-CSS-VIS</div>
  <main><p>VISIBLE-MAIN-CONTENT</p></main>
</body></html>`);
    const stripped = await fetchTool.execute({ url: hiddenPage, dump: 'markdown', timeoutMs: 30000 }, {});
    check('default markdown keeps visible content and drops hidden nodes',
      stripped.ok === true
      && stripped.content.includes('VISIBLE-MAIN-CONTENT')
      && !stripped.content.includes('HIDE-ARIA')
      && !stripped.content.includes('HIDE-ATTR')
      && !stripped.content.includes('HIDE-INLINE')
      && !stripped.content.includes('HIDE-CSS-NONE')
      && !stripped.content.includes('HIDE-CSS-VIS'),
      JSON.stringify(stripped.content?.slice(0, 120)));

    const unstripped = await fetchTool.execute({ url: hiddenPage, dump: 'markdown', stripHidden: false, timeoutMs: 30000 }, {});
    check('stripHidden=false preserves hidden nodes',
      unstripped.ok === true && unstripped.content.includes('HIDE-ARIA') && unstripped.content.includes('HIDE-ATTR'));

    const selStripped = await fetchTool.execute({ url: hiddenPage, selector: 'body', timeoutMs: 30000 }, {});
    check('default selector drops hidden nodes',
      selStripped.ok === true
      && selStripped.content.includes('VISIBLE-MAIN-CONTENT')
      && !selStripped.content.includes('HIDE-ARIA')
      && !selStripped.content.includes('HIDE-CSS-NONE'));
  }

  console.log('\n6. P1-3: moli_probe reports TLS verification status');
  {
    const probed = await probeTool.execute({}, {});
    check('probe reports insecureTls=false and tlsVerification=enabled by default',
      probed.installed === true && probed.insecureTls === false && probed.tlsVerification === 'enabled',
      `insecureTls=${probed.insecureTls} tlsVerification=${probed.tlsVerification}`);
    const rendered = probeTool.output.render({}, probed)[0].text;
    check('probe render prints TLS verification line', /TLS verification: enabled\./u.test(rendered));
  }

  console.log('\n7. P2-1: DSH WebRuntime search provider integration');
  {
    const dshRoot = findDshRoot();
    if (!dshRoot) {
      skipped += 3;
      console.log('  SKIP: @deepseek-ai/dsh not installed globally; skipping WebRuntime integration');
    } else {
      const { Context } = await import(pathToFileURL(join(dshRoot, 'node_modules', '@deepseek-ai', 'cordis', 'lib', 'index.js')).href);
      const { WebRuntime } = await import(pathToFileURL(join(dshRoot, 'node_modules', '@deepseek-ai', 'dsh-web', 'lib', 'index.js')).href);

      const fixtureUnrelated = `data:text/html,${encodeURIComponent(
        '<html><body><li class="b_algo"><h2><a href="https://deloitte.example/login">Unrelated page</a></h2><p>Sign in</p></li></body></html>',
      )}`;
      const fixtureEmpty = `data:text/html,${encodeURIComponent(
        '<html><body><p>No results found</p></body></html>',
      )}`;
      const fixtureGood = `data:text/html,${encodeURIComponent(
        '<html><body><li class="b_algo"><h2><a href="https://example.com/result">Offline fixture result</a></h2><p>Example snippet about offline fixture</p></li></body></html>',
      )}`;

      const prevEnv = process.env.DSH_WEB_SEARCH_PROVIDER;
      process.env.DSH_WEB_SEARCH_PROVIDER = 'moli';
      const cordisCtx = new Context();
      cordisCtx.provide('tools', { register() {} });
      const webFiber = await cordisCtx.plugin(WebRuntime);
      const moliFiber = await cordisCtx.plugin(plugin, {
        searchUrls: `${fixtureUnrelated}|${fixtureEmpty}|${fixtureGood}`,
      });
      try {
        const res = await cordisCtx.web.search({ query: 'offline fixture', maxResults: 5 });
        check('WebRuntime resolves DSH_WEB_SEARCH_PROVIDER=moli and returns sources',
          Array.isArray(res.sources) && res.sources.length === 1 && res.sources[0].url === 'https://example.com/result',
          JSON.stringify(res));
        check('WebRuntime preserves title and snippet',
          res.sources[0]?.title === 'Offline fixture result' && /Example snippet/u.test(String(res.sources[0]?.snippet ?? '')));

        const ac = new AbortController();
        ac.abort(new Error('abort search'));
        let abortCode;
        try {
          await cordisCtx.web.search({ query: 'offline fixture' }, ac.signal);
        } catch (err) {
          abortCode = err?.code;
        }
        check('WebRuntime search honors AbortSignal with WEB_ABORTED', abortCode === 'WEB_ABORTED', String(abortCode));
      } finally {
        moliFiber?.dispose?.();
        webFiber?.dispose?.();
        if (prevEnv === undefined) delete process.env.DSH_WEB_SEARCH_PROVIDER;
        else process.env.DSH_WEB_SEARCH_PROVIDER = prevEnv;
      }
    }
  }
}

console.log(`\nresult: ${pass} passed, ${fail} failed${skipped ? `, ${skipped} skipped` : ''}`);
process.exit(fail === 0 ? 0 : 1);
