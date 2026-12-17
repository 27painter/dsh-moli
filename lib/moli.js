/**
 * Moli runner: spawn the local `moli.exe` headless-browser engine and return its
 * output without the two traps this machine hits.
 *
 * Trap 1 — pipe capture. Under DSH's Windows sandbox a child process cannot open
 * inherited named pipes, so `spawnSync(..., { stdio: 'pipe' })` yields status
 * `null` and zero bytes. Output therefore always goes to real files and is read
 * back afterwards.
 *
 * Trap 2 — UTF-16 mangling. PowerShell's `>` operator re-encodes a native
 * program's bytes, so a screenshot written that way grows a `00` after every
 * byte and is no longer a PNG. Bytes are copied verbatim from the file here.
 *
 * @module dsh-moli/lib/moli
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  buildSerpExtractScript,
  cleanMarkdown,
  cleanTrackingUrl,
  compactSemanticTree,
  expandBaiduRedirects,
  formatSearchResultsMarkdown,
  isSearchResultPageUrl,
  mainOnlyScript,
  stripCookieBannerLines,
} from './clean.js';

export {
  cleanMarkdown,
  cleanMarkdownLinks,
  cleanTrackingUrl,
  compactSemanticTree,
  isSearchResultPageUrl,
  mainOnlyScript,
  stripCookieBannerLines,
} from './clean.js';

/** Output formats that are bytes, not text. */
const BINARY_DUMPS = new Set(['screenshot', 'screenshot_full', 'pdf']);

/** Formats that require the layout renderer to produce anything at all. */
const LAYOUT_DUMPS = new Set(['screenshot', 'screenshot_full', 'pdf']);

/** Formats whose output is a self-describing text document. */
const TEXT_DUMPS = new Set([undefined, 'html', 'markdown', 'json', 'semantic_tree', 'semantic_tree_text']);

/** Accepted `--wait` lifecycle stages. */
const WAIT_STAGES = new Set(['domcontentloaded', 'load', 'networkidle', 'domstable', 'done']);

/** Default maximum characters for inline HTTP error bodies under `failOnHttpError`. */
export const DEFAULT_ERROR_BODY_MAX_CHARS = 8000;

/**
 * The exit code the engine uses for "the final main-document status was >= 400".
 * Its help states it for `--fail` and `--fail-with-body`; treating it specially is
 * what lets an HTTP error be reported without discarding the body.
 */
const ENGINE_HTTP_ERROR_STATUS = 22;

/** `scroll` keywords, mapped to what they mean in the page. */
const SCROLL_TOKENS = {
  top: '0',
  bottom: 'document.documentElement.scrollHeight',
};

/**
 * Single exit for all text output paths (`dump`, `selector`, `eval`, and error bodies).
 *
 * When `writeTo` is supplied, the complete output is always written to disk even if
 * it fits within `maxChars`. Otherwise inline text exceeding `maxChars` is clamped
 * keeping the head (60%) and tail (40%) with an omitted-character marker, strictly
 * within `maxChars` characters.
 *
 * @param options - `text`, optional `rawBytes`, `maxChars`, and optional `writeTo`.
 * @returns normalized text output metadata or a file-write error.
 */
export function clampOutput({ text, rawBytes, maxChars, writeTo }) {
  const buf = rawBytes ?? Buffer.from(text, 'utf8');
  const chars = text.length;
  const bytes = buf.length;
  if (typeof writeTo === 'string' && writeTo !== '') {
    const writeFailure = writeOutput(writeTo, buf);
    if (writeFailure !== undefined) return { ok: false, error: writeFailure };
    return {
      ok: true,
      path: writeTo,
      chars,
      bytes,
      truncated: false,
      note: 'Full output saved to file; read it for the complete text.',
    };
  }
  const truncated = typeof maxChars === 'number' && maxChars > 0 && text.length > maxChars;
  if (!truncated) {
    return { ok: true, content: text, chars, bytes, truncated: false };
  }
  const estMarkLen = `\n\n… [dsh-moli] ${String(text.length)} characters omitted …\n\n`.length;
  if (maxChars >= estMarkLen + 20) {
    const budget = maxChars - estMarkLen;
    const headLen = Math.ceil(budget * 0.6);
    const tailLen = budget - headLen;
    const omitted = text.length - budget;
    const mark = `\n\n… [dsh-moli] ${String(omitted)} characters omitted …\n\n`;
    const content = text.slice(0, headLen) + mark + text.slice(text.length - tailLen);
    const note = `Truncated to fit maxChars: the first ${String(headLen)} and the last ${String(tailLen)} of ${String(text.length)} characters are shown, with ${String(omitted)} omitted in the middle. Pass writeTo to keep all ${String(text.length)}.`;
    return { ok: true, content, chars, bytes, truncated: true, omitted, note };
  }
  const content = text.slice(0, maxChars);
  const omitted = text.length - content.length;
  const note = `Truncated to fit maxChars: the first ${String(content.length)} of ${String(text.length)} characters are shown, with ${String(omitted)} omitted. Pass writeTo to keep all ${String(text.length)}.`;
  return { ok: true, content, chars, bytes, truncated: true, omitted, note };
}

/** DOM cleanup statements that remove hidden elements before text/markdown extraction. */
const STRIP_HIDDEN_BODY = `const isHidden = el => {
      if (el.hasAttribute('hidden') || (el.getAttribute('aria-hidden') ?? '').toLowerCase() === 'true') return true;
      const style = el.getAttribute('style') ?? '';
      if (/display\\s*:\\s*none|visibility\\s*:\\s*(hidden|collapse)/i.test(style)) return true;
      try {
        const cs = typeof window !== 'undefined' && typeof window.getComputedStyle === 'function' ? window.getComputedStyle(el) : null;
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse')) return true;
      } catch {}
      return false;
    };
    const skip = new Set(['HTML', 'HEAD', 'BODY', 'SCRIPT', 'STYLE', 'LINK', 'META', 'TITLE']);
    const hiddenNodes = [];
    for (const el of document.querySelectorAll('*')) {
      if (!skip.has((el.tagName ?? '').toUpperCase()) && isHidden(el)) hiddenNodes.push(el);
    }
    for (const el of hiddenNodes) el.remove();`;

/**
 * Build the expression that strips hidden DOM elements (`hidden`, `aria-hidden="true"`,
 * `display: none`, `visibility: hidden|collapse`) before a dump captures the page.
 *
 * @returns a self-contained JavaScript IIFE.
 */
export function stripHiddenScript() {
  return `(() => {\n    ${STRIP_HIDDEN_BODY}\n  })()`;
}

/**
 * Build the expression that returns the text of the elements a CSS selector matches.
 *
 * This exists because reading one container should not cost the whole page: on a
 * node-dense listing page the full markdown dump measured 95,605 characters while
 * the same page's video cards came to 1,829. `--eval` can already do this, but it
 * requires writing the JavaScript; a selector is the same idea with no syntax to get
 * wrong, which is what a model that is not fluent in the DOM needs.
 *
 * It works within one navigation -- the value is returned by the engine's own
 * evaluation, so the "page is gone by the time the result is assembled" limitation
 * does not apply.
 *
 * The result is prefixed with a machine-readable count, because the engine prints an
 * empty string for an expression that yields `""`, and an empty selection is
 * otherwise indistinguishable from a page with no text. A selector that matches
 * nothing is reported as a failure rather than as empty content: the caller picked a
 * selector that is not on the page, and telling them so is the whole point.
 *
 * @param selector - a CSS selector.
 * @param stripHidden - remove hidden elements before reading selector matches.
 * @returns a JavaScript expression, or undefined when no selector was given.
 */
export function selectorScript(selector, stripHidden = false) {
  if (typeof selector !== 'string' || selector.trim() === '') return undefined;
  // JSON.stringify quotes the selector safely for embedding; a selector is data, not
  // code, and must never be spliced into the expression raw.
  const quoted = JSON.stringify(selector);
  const stripBlock = stripHidden === true ? `\n    ${STRIP_HIDDEN_BODY}` : '';
  return `(() => {${stripBlock}
    const nodes = [...document.querySelectorAll(${quoted})];
    // Fall back to textContent when innerText is EMPTY, not merely absent.
    // \`??\` treats an empty string as a value, so a page whose layout has not been
    // computed for these nodes returned "matched N but none has any text" -- measured
    // on Bing: 10 matched elements, all with an innerText of '' and a textContent of
    // 150-240 characters. That is a wrong failure for a page that reads fine.
    const texts = nodes.map(node => {
      const inner = (node.innerText ?? '').trim();
      return inner !== '' ? inner : (node.textContent ?? '').trim();
    }).filter(text => text !== '');
    return '[dsh-moli:selector]' + JSON.stringify({
      matched: nodes.length,
      withText: texts.length,
      joined: texts.join('\\n'),
    });
  })()`;
}

/**
 * Build the expression that scrolls the page, to be run by the engine's own
 * `--eval` before the dump.
 *
 * Scrolling is not a nicety: a page can load content on its first scroll event, and
 * then a fetch without scrolling sees a placeholder while the same fetch with it
 * sees the content. Verified against a page whose scroll handler fills a slot --
 * the dump carried the loaded text with `scroll` and the placeholder without it.
 * Moli does serialize the whole document either way, so this is not about reaching
 * content that "below the fold" already contains; it is about triggering the
 * handler, the intersection observer, or the lazy image that only runs on a scroll.
 *
 * **The expression must not return the scroll position.** Without `--dump` the
 * engine prints whatever `--eval` evaluates to, so returning `String(window.scrollY)`
 * here replaced the page with the number `600`: `moli_fetch url=... scroll=600`
 * answered `600`, while the identical call without `scroll` returned the document's
 * HTML. The scroll is a side effect; the value it wants to report is recorded on
 * `window` instead, where a later read can pick it up without changing what the
 * engine prints.
 *
 * @param scroll - pixels down (negative scrolls up), or `top` / `bottom`.
 * @returns a JavaScript expression, or undefined when there is nothing to do.
 */
export function scrollScript(scroll) {
  if (scroll === undefined || scroll === null) return undefined;
  let target;
  if (typeof scroll === 'number') {
    if (!Number.isFinite(scroll)) return undefined;
    target = String(Math.trunc(scroll));
  } else if (typeof scroll === 'string') {
    const key = scroll.trim().toLowerCase();
    if (key === '') return undefined;
    target = SCROLL_TOKENS[key] ?? (/^-?\d+$/u.test(key) ? key : undefined);
    if (target === undefined) return undefined;
  } else {
    return undefined;
  }
  // Dispatch a scroll event as well as moving: `window.scrollTo` updates the
  // position, but a page listening for the event is the reason this exists. The
  // height is captured on both sides of the move so a caller can tell whether the
  // page grew -- which is the one signal that says lazy loading actually happened.
  return `(() => {
    const before = document.body === null ? 0 : document.body.scrollHeight;
    window.scrollTo(0, ${target});
    window.dispatchEvent(new Event('scroll'));
    window.__dshMoliScroll = {
      requested: ${target},
      y: window.scrollY,
      heightBefore: before,
      heightAfter: document.body === null ? 0 : document.body.scrollHeight,
    };
  })()`;
}

/**
 * Build the one expression the engine will run from `scroll`, `selector` and `eval`.
 *
 * The engine accepts a single `--eval`, so everything that has to happen before the
 * page is captured is composed here, in the order the caller expects: scroll first,
 * then read (a selector or the caller's expression).
 *
 * What gets returned depends on whether anything else will produce the output, and
 * getting this wrong breaks the feature in one direction or the other:
 *
 * - **A `dump` was requested.** The dump produces the output, so the expression is
 *   there only for its side effects and its value is discarded by the engine anyway.
 *   It must still be passed, or the scroll never runs.
 * - **No `dump`.** The expression's value *is* the output, whether it is a selector
 *   or the caller's own expression.
 * - **No `dump`, no selector, no caller expression, only `scroll`.** The engine
 *   prints whatever `--eval` evaluates to, so passing the scroll expression here
 *   would replace the page with the scroll's return value. `undefined` is returned
 *   instead, leaving the engine's default output -- the serialized document --
 *   intact. This is the case that shipped broken: `moli_fetch url=... scroll=600`
 *   answered `600`.
 *
 * @param evalExpression - the caller's expression, if any.
 * @param scroll - the caller's `scroll` value, if any.
 * @param hasDump - whether the caller also asked for a dump.
 * @param selector - the caller's CSS selector, if any.
 * @param stripHidden - whether to remove hidden DOM elements before capture.
 * @param mainOnly - whether to isolate main content and strip page chrome before dump.
 * @returns the expression to pass, or undefined to let the engine decide.
 */
export function combineEval(evalExpression, scroll, hasDump = false, selector = undefined, stripHidden = false, mainOnly = false) {
  const move = scrollScript(scroll);
  const read = selectorScript(selector, stripHidden === true);
  const caller = evalExpression === undefined || evalExpression === '' ? undefined : evalExpression;
  const strip = stripHidden === true && read === undefined ? stripHiddenScript() : undefined;
  const main = mainOnly === true && hasDump && read === undefined ? mainOnlyScript() : undefined;

  // A selector is a read, so it replaces the caller's expression rather than being
  // chained with it; `buildArgs` rejects the two together, so only one is ever set.
  // The selector script is already a call expression; a caller's expression has to be
  // wrapped so its value is what the engine reports.
  const body = read !== undefined ? { code: read, wrapped: true } : (caller === undefined ? undefined : { code: caller, wrapped: false });

  if (body === undefined) {
    // No read at all: keep scroll / stripHidden / mainOnly only when a dump will produce the output.
    if (!hasDump) return undefined;
    const prelude = [move, strip, main].filter(part => part !== undefined);
    return prelude.length === 0 ? undefined : prelude.join('; ');
  }
  if (move === undefined && strip === undefined && main === undefined) return body.code;
  // The read goes last so its value is the one the engine reports; losing it would
  // contradict the documented `eval` behaviour.
  const parts = [move, strip, main, body.wrapped ? body.code : `(() => (${body.code}))()`].filter(part => part !== undefined);
  return parts.join('; ');
}

/**
 * Every place this plugin will look for `moli.exe`, most explicit first.
 *
 * The recursive `%LOCALAPPDATA%\Moli` entry exists because Moli's installer has
 * placed the binary under versioned subdirectories, so a fixed `bin\moli.exe`
 * path is not enough to find an installation that plainly exists.
 *
 * @param override - explicit path from configuration, when set.
 * @returns candidate paths, in probe order.
 */
export function moliCandidates(override) {
  const isWin = process.platform === 'win32';
  const home = process.env.HOME ?? homedir();
  const listed = [
    override,
    process.env.MOLI_BIN,
    // Windows: official installer location.
    isWin && process.env.LOCALAPPDATA !== undefined ? join(process.env.LOCALAPPDATA, 'Moli', 'bin', 'moli.exe') : undefined,
    isWin && process.env.USERPROFILE !== undefined ? join(process.env.USERPROFILE, '.local', 'bin', 'moli.exe') : undefined,
    // Linux/macOS: installer.sh default ~/.local/bin/moli, plus versioned/shared dirs.
    !isWin ? join(home, '.local', 'bin', 'moli') : undefined,
    !isWin ? join(home, '.local', 'share', 'moli', 'bin', 'moli') : undefined,
    !isWin ? join(home, '.local', 'share', 'moli', 'moli') : undefined,
    !isWin ? join(home, '.moli', 'bin', 'moli') : undefined,
  ].filter(candidate => typeof candidate === 'string' && candidate.length > 0);

  const discovered = [];
  if (isWin) {
    const root = process.env.LOCALAPPDATA === undefined ? undefined : join(process.env.LOCALAPPDATA, 'Moli');
    if (root !== undefined && existsSync(root)) {
      let entries = [];
      try {
        entries = readdirSync(root, { recursive: true, withFileTypes: true });
      } catch {
        entries = [];
      }
      for (const entry of entries) {
        if (entry.isFile() && entry.name.toLowerCase() === 'moli.exe') {
          discovered.push(join(entry.parentPath ?? root, entry.name));
        }
      }
    }
  } else {
    const seen = new Set(listed);
    for (const dir of String(process.env.PATH ?? '').split(':')) {
      if (dir === '') continue;
      const candidate = join(dir, 'moli');
      if (existsSync(candidate) && !seen.has(candidate)) discovered.push(candidate);
    }
  }
  return [...listed, ...discovered];
}

/**
 * Locate the installed `moli.exe`.
 *
 * @param override - explicit path from configuration, when set.
 * @returns the absolute executable path, or undefined when nothing exists there.
 */
export function findMoli(override) {
  for (const candidate of moliCandidates(override)) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

/**
 * Read moli's version banner.
 *
 * @param exe - absolute path to `moli.exe`.
 * @returns the version string, or undefined when the call failed.
 */
export function moliVersion(exe) {
  // Via runOnce, not a pipe: the sandbox blocks inherited-pipe capture, which
  // would report "unknown" even for a perfectly good executable.
  const outcome = runOnce({ exe, args: ['--version'] });
  if (outcome.status !== 0) return undefined;
  const text = outcome.stdout.toString('utf8').trim();
  return text === '' ? undefined : text;
}

/**
 * Normalize a diagnostic blob into one readable line.
 *
 * The engine writes "Error: ...\nReason: ..." to stderr; keep the leading lines
 * and drop control bytes so the message survives a JSON round trip.
 *
 * @param text - raw stderr text.
 * @returns the condensed message.
 */
function condense(text) {
  return String(text)
    .replace(/\u001b\[[0-9;]*m/gu, '')
    .replace(/\r/gu, '')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0)
    .slice(0, 6)
    .join(' | ');
}

/**
 * Decide whether a failure is the sandbox's Schannel block rather than a real
 * network fault, so the caller can say so explicitly instead of guessing.
 *
 * @param message - condensed stderr text.
 * @returns whether the low-integrity TLS restriction caused it.
 */
export function isSandboxTlsFailure(message) {
  return /SEC_E_NO_CREDENTIALS|schannel/iu.test(message);
}

/**
 * Classify a transport failure: did the host never answer, or did a wait condition
 * simply never become true?
 *
 * A blocked host fails at connect time (`Failed to connect`, reset, refused) or,
 * when the socket never opens, as a readiness timeout with nothing to show. A
 * readiness timeout can also mean a genuinely slow page, so that weaker case is
 * reported separately as {@link possiblyUnreachable}.
 *
 * **But not every readiness timeout is about the network.** The engine reports the
 * condition it was waiting for, and three of them mean the page was already there:
 *
 *     ... while waiting for a selector
 *     ... while waiting for a script to become truthy
 *     ... while waiting for a subresource response
 *
 * In those cases the document was fetched and parsed; what did not happen is the
 * selector appearing, the script becoming true, or the matching response arriving.
 * Telling the caller to retry or configure a proxy then sends them to look at their
 * network for a problem that is in their selector -- measured: `waitSelector` on an
 * element that is not on the page used to report "the host did not answer in time".
 * A timeout "while waiting for response headers" is the opposite case and stays
 * classified as possibly unreachable, because that one really is the server.
 *
 * @param message - condensed stderr text.
 * @returns `unreachable` (connect-time), `possiblyUnreachable` (network timeout), and
 *   `conditionTimedOut` (a wait that the page itself never satisfied).
 */
export function isUnreachableFailure(message) {
  const text = String(message);
  // "Empty reply from server" (curl 52) belongs here: the host accepted the
  // connection and then answered nothing. Measured on this machine behind a TUN
  // accelerator, an unroutable address (http://10.255.255.1/) reports exactly that
  // instead of a timeout, and it used to fall through to the generic "run
  // moli_probe to confirm the install" hint -- sending the caller to re-check an
  // installation that was never the problem.
  const connectFailure = /Failed to connect|Could not connect|Connection was reset|Connection refused|Empty reply from server|Server returned nothing/iu.test(text);
  const anyTimeout = /Timeout was reached|readiness timed out/iu.test(text);
  const conditionTimedOut = /readiness timed out .*?while waiting for (?:a selector|a script|a subresource response)/iu.test(text);
  return {
    unreachable: connectFailure,
    // A condition timeout is not evidence about the network: the page arrived. Only
    // the remaining timeouts are worth mentioning as a reachability possibility.
    possiblyUnreachable: connectFailure || (anyTimeout && !conditionTimedOut),
    conditionTimedOut,
  };
}

/**
 * Run one `moli` invocation and return its stdout as bytes plus its stderr as text.
 *
 * The argv must arrive complete. Flags are NOT assembled here any more, and that is
 * the fix for the proxy bug the usage report found:
 *
 *     moli fetch -d markdown -- <url> --http-proxy http://127.0.0.1:7890
 *     error: unexpected argument '--http-proxy' found
 *
 * `buildArgs` puts the caller's URL after `--` so that a URL beginning with `-` stays
 * a value instead of becoming a flag (see its comment). Anything appended to the END
 * of that vector is therefore on the positional side of the separator, where clap
 * refuses it. `runOnce` used to append `--http-proxy` there, so setting any of
 * `MOLI_PROXY` / `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` did not route the call
 * through the proxy -- it made every call error out. The flag now lives in
 * `buildArgs`, on the flag side of the separator, where a caller can assert it.
 *
 * @param options - executable path and the complete argv tail.
 * @returns the settled outcome; never throws for a non-zero exit.
 */
export function runOnce(options) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-moli-'));
  const outPath = join(dir, 'stdout.bin');
  const errPath = join(dir, 'stderr.txt');
  let outFd;
  let errFd;
  try {
    outFd = openSync(outPath, 'w');
    errFd = openSync(errPath, 'w');
    const result = spawnSync(options.exe, options.args, {
      stdio: ['ignore', outFd, errFd],
      // Cancellation backstop, not the engine's readiness deadline: it must sit
      // above the `-t` value handed to moli, or the process is killed before it
      // can report its own timeout.
      timeout: options.spawnTimeoutMs ?? (options.timeoutMs === undefined ? 60000 : options.timeoutMs + 30000),
      windowsHide: true,
    });
    closeSync(outFd);
    outFd = undefined;
    closeSync(errFd);
    errFd = undefined;

    const stdout = existsSync(outPath) ? readFileSync(outPath) : Buffer.alloc(0);
    const stderrText = existsSync(errPath) ? readFileSync(errPath, 'utf8') : '';
    const failed = result.error !== undefined && result.error !== null;
    return {
      status: failed ? null : (result.status ?? 0),
      stdout,
      stderr: condense(stderrText),
      spawnError: failed ? `${result.error.code ?? 'spawn failed'}: ${result.error.message}` : undefined,
    };
  } finally {
    if (outFd !== undefined) closeSync(outFd);
    if (errFd !== undefined) closeSync(errFd);
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Kill a child process and everything it spawned.
 *
 * @param child - the direct child process.
 * @param signal - SIGTERM or SIGKILL (POSIX only; Windows always force-kills).
 */
function killTree(child, signal) {
  if (child === undefined || child.pid === undefined) return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 10000 });
    } catch { /* best effort */ }
    try { child.kill(); } catch { /* best effort */ }
    return;
  }
  try { process.kill(-child.pid, signal); } catch { /* best effort */ }
  try { child.kill(signal); } catch { /* best effort */ }
}

/**
 * Run one `moli` invocation asynchronously, honouring `AbortSignal` mid-flight.
 *
 * Uses temp files instead of inherited pipes (same Windows sandbox discipline as
 * {@link runOnce}) while keeping the Node event loop unblocked so cancellation
 * signals kill the engine immediately.
 *
 * @param options - executable path, complete argv tail, timeouts, and optional `signal`.
 * @returns the settled outcome; never throws for a non-zero exit.
 */
export function runOnceAsync(options) {
  if (options.signal?.aborted === true) {
    return Promise.resolve({
      status: null,
      stdout: Buffer.alloc(0),
      stderr: '',
      aborted: true,
      spawnError: 'aborted',
    });
  }
  const dir = mkdtempSync(join(tmpdir(), 'dsh-moli-'));
  const outPath = join(dir, 'stdout.bin');
  const errPath = join(dir, 'stderr.txt');
  let outFd;
  let errFd;
  let timer;
  let killer;
  let child;
  let settled = false;
  let aborted = false;
  let timedOut = false;
  let onAbort;

  const cleanupDir = () => {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* best effort */ }
  };

  let resolve;
  const promise = new Promise(r => { resolve = r; });

  const settle = value => {
    if (settled) return;
    settled = true;
    if (timer !== undefined) clearTimeout(timer);
    if (killer !== undefined) clearTimeout(killer);
    if (onAbort !== undefined && options.signal !== undefined && options.signal !== null) {
      options.signal.removeEventListener('abort', onAbort);
    }
    if (child !== undefined) child.removeAllListeners();
    if (outFd !== undefined) closeSync(outFd);
    if (errFd !== undefined) closeSync(errFd);
    outFd = undefined;
    errFd = undefined;
    const stdout = existsSync(outPath) ? readFileSync(outPath) : Buffer.alloc(0);
    const stderrText = existsSync(errPath) ? readFileSync(errPath, 'utf8') : '';
    cleanupDir();
    const failed = value.spawnError !== undefined;
    resolve({
      status: (aborted || timedOut || failed) ? null : (value.status === undefined ? null : value.status),
      stdout,
      stderr: condense(stderrText),
      aborted,
      spawnError: value.spawnError,
    });
  };

  try {
    outFd = openSync(outPath, 'w');
    errFd = openSync(errPath, 'w');
  } catch (error) {
    cleanupDir();
    resolve({
      status: null,
      stdout: Buffer.alloc(0),
      stderr: '',
      aborted: false,
      spawnError: `open failed: ${error.message}`,
    });
    return promise;
  }

  try {
    child = spawn(options.exe, options.args, {
      stdio: ['ignore', outFd, errFd],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
  } catch (error) {
    settle({ status: null, spawnError: `${error.code ?? 'spawn failed'}: ${error.message}` });
    return promise;
  }

  child.once('error', error => settle({
    status: null,
    spawnError: `${error.code ?? 'spawn failed'}: ${error.message}`,
  }));
  child.once('close', code => settle({ status: code }));

  const timeoutMs = options.spawnTimeoutMs ?? (options.timeoutMs === undefined ? 60000 : options.timeoutMs + 30000);
  if (timeoutMs !== undefined) {
    timer = setTimeout(() => {
      if (settled || child === undefined) return;
      timedOut = true;
      killTree(child, 'SIGTERM');
      killer = setTimeout(() => {
        if (!settled && child !== undefined) killTree(child, 'SIGKILL');
      }, 2000);
      killer.unref?.();
    }, timeoutMs);
    timer.unref?.();
  }

  if (options.signal !== undefined && options.signal !== null) {
    onAbort = () => {
      aborted = true;
      if (!settled && child !== undefined) killTree(child, 'SIGKILL');
    };
    if (options.signal.aborted === true) {
      onAbort();
    } else {
      options.signal.addEventListener('abort', onAbort, { once: true });
    }
  }

  return promise;
}

/**
 * Run one `moli fetch` and return its stdout as bytes plus its stderr as text.
 *
 * The timeout is spliced in *before* the caller's options. Appending it would
 * place `-t <ms>` after a trailing `--eval <expression>`, whose option there
 * swallows the value — so `moli … --eval "1+1" -t 30000` would evaluate the
 * timeout instead of the expression.
 *
 * @param options - executable path, argv tail, timeout, and optional proxy.
 * @returns the settled outcome; never throws for a non-zero exit.
 */
function buildFetchPrelude(options) {
  const prelude = options.timeoutMs === undefined ? [] : ['-t', String(options.timeoutMs)];
  return options.args.length > 0 && options.args[0] === 'fetch'
    ? [options.args[0], ...prelude, ...options.args.slice(1)]
    : [...options.args, ...prelude];
}

export function fetchOnce(options) {
  const argv = buildFetchPrelude(options);
  return runOnce({
    ...options,
    args: argv,
    timeoutMs: undefined,
    spawnTimeoutMs: options.timeoutMs === undefined ? undefined : options.timeoutMs + 30000,
  });
}

/**
 * Asynchronous counterpart of {@link fetchOnce}, forwarding `options.signal`.
 *
 * @param options - executable path, argv tail, timeout, optional proxy, and `signal`.
 * @returns promise resolving to the settled engine outcome.
 */
export function fetchOnceAsync(options) {
  const argv = buildFetchPrelude(options);
  return runOnceAsync({
    ...options,
    args: argv,
    timeoutMs: undefined,
    spawnTimeoutMs: options.timeoutMs === undefined ? undefined : options.timeoutMs + 30000,
  });
}

/**
 * Translate one tool argument set into the engine's argv.
 *
 * @param args - validated tool arguments.
 * @returns the argv tail (everything after the executable).
 */
/**
 * Build the `moli fetch` argument vector for one call.
 *
 * Exported so the mapping from tool parameters to engine flags can be asserted
 * directly. That matters more than it sounds: a parameter that silently fails to
 * reach the engine is indistinguishable from a feature that does not work, and the
 * only fast, deterministic way to tell them apart is to check the vector.
 *
 * @param args - tool arguments.
 * @returns the argv tail (without the executable).
 */
export function buildArgs(args) {
  if (args.dump !== undefined && !TEXT_DUMPS.has(args.dump) && !BINARY_DUMPS.has(args.dump)) {
    throw new Error(`unsupported dump: ${String(args.dump)}`);
  }
  if (args.wait !== undefined && args.wait !== '' && !WAIT_STAGES.has(args.wait)) {
    throw new Error(`unsupported wait stage: ${String(args.wait)}`);
  }
  const needsLayout = LAYOUT_DUMPS.has(args.dump) || args.layout === true || args.scrollbars === true;
  // The URL is caller input and goes LAST, after `--`. Without the separator a URL
  // beginning with `-` is read as an option: `moli fetch --https-proxy=...` answers
  // "unexpected argument", and a crafted value could set a flag the caller never
  // asked for. The engine says as much in its own error ("to pass '--not-a-flag' as
  // a value, use '-- --not-a-flag'"). Flags therefore have to be pushed first and the
  // positional argument appended at the end, which is why the URL is not argv[1].
  //
  // That rule is also why `--http-proxy` lives here and not in `runOnce`: appending
  // it after `--` made clap read the proxy URL as a second positional argument and
  // reject the whole call ("unexpected argument '--http-proxy' found"), so setting a
  // proxy broke every fetch instead of routing it.
  const argv = ['fetch'];

  if (args.proxy !== undefined && args.proxy !== '') argv.push('--http-proxy', String(args.proxy));
  if (args.dump !== undefined) argv.push('-d', args.dump);
  // Screenshots and PDFs silently produce nothing without the layout renderer.
  if (needsLayout) argv.push('--layout');
  if (args.scrollbars === true) argv.push('--scrollbars');
  // `scroll`, `stripHidden`, `mainOnly`, and `selector` ride along in the same expression: the engine takes a
  // single `--eval`. `hasDump` matters -- see combineEval -- because with a dump the
  // expression exists only for its side effect, and without one it becomes the output.
  const evaluation = combineEval(
    args.eval,
    args.scroll,
    args.dump !== undefined,
    args.selector,
    args.stripHidden === true && !BINARY_DUMPS.has(args.dump),
    args.mainOnly === true && !BINARY_DUMPS.has(args.dump),
  );
  if (evaluation !== undefined) argv.push('--eval', evaluation);
  if (args.wait !== undefined && args.wait !== '') argv.push('--wait', args.wait);
  if (args.waitSelector !== undefined && args.waitSelector !== '') argv.push('--wait-selector', args.waitSelector);
  if (args.waitScript !== undefined && args.waitScript !== '') argv.push('--wait-script', args.waitScript);
  // Response waits: the right way to await an AJAX list, where a fixed delay is a
  // guess. The engine takes one of each, and a caller supplying several is asking
  // for "any of these", which is the engine's own semantics for multiple waits.
  if (args.waitResponseUrl !== undefined && args.waitResponseUrl !== '') argv.push('--wait-response-url', args.waitResponseUrl);
  if (args.waitResponseJson !== undefined && args.waitResponseJson !== '') argv.push('--wait-response-json', args.waitResponseJson);
  // The engine's own switch, but only when the caller asked for a failure to be
  // surfaced: adding it unconditionally would turn every 404 into `ok: false` and
  // change what existing calls do.
  if (args.failOnHttpError === true) argv.push('--fail-with-body');
  if (args.delayMs !== undefined) argv.push('--delay-ms', String(args.delayMs));
  if (args.noJs === true) argv.push('--disable-js');
  if (args.noCss === true) argv.push('--disable-css');
  if (args.resources === true) argv.push('--resource');
  if (args.withFrames === true) argv.push('--with-frames');
  if (args.insecureTls === true) argv.push('--insecure-disable-tls-host-verification');
  if (args.userAgent !== undefined && args.userAgent !== '') argv.push('--user-agent', args.userAgent);
  if (args.profileDir !== undefined && args.profileDir !== '') argv.push('--profile-dir', args.profileDir);
  if (args.cookieFile !== undefined && args.cookieFile !== '') argv.push('--cookie-file', args.cookieFile);
  if (Array.isArray(args.headers)) {
    for (const header of args.headers) argv.push('-H', header);
  }
  return [...argv, '--', args.url];
}

/**
 * Validate fetch arguments, resolve defaults, and compute the engine argv before spawning.
 *
 * @param options - resolved executable, validated arguments, and output policy.
 * @returns either `{ immediate }` (validation error) or `{ args, argv, timeoutMs, isBinary, options }`.
 */
function prepareFetch(options) {
  // The configured no-verify default applies only when the call stays silent;
  // an explicit false still means "verify fully".
  const baseArgs = options.insecureTls === true && options.args.insecureTls === undefined
    ? { ...options.args, insecureTls: true }
    : options.args;
  // The proxy is resolved by the adapter (per call, then the plugin configuration,
  // then the environment) and arrives as `options.proxy`. Folding it into the
  // argument set is what lets `buildArgs` put the flag on the flag side of the `--`
  // separator; appending it to the finished argv is the bug this release fixes.
  const withProxy = options.proxy === undefined || options.proxy === ''
    ? baseArgs
    : { ...baseArgs, proxy: String(options.proxy) };
  const isBinary = BINARY_DUMPS.has(withProxy.dump);
  const hasSelector = typeof withProxy.selector === 'string' && withProxy.selector.trim() !== '';
  const hasEval = typeof withProxy.eval === 'string' && withProxy.eval !== '';
  const mainOnly = !isBinary && !hasSelector && withProxy.mainOnly === true;
  const normalizedDump = mainOnly && withProxy.dump === undefined && !hasSelector && !hasEval
    ? 'html'
    : withProxy.dump;
  const hasTextDump = normalizedDump !== undefined && TEXT_DUMPS.has(normalizedDump);
  const stripHidden = isBinary
    ? false
    : (withProxy.stripHidden ?? (hasTextDump || hasSelector ? (options.stripHidden ?? true) : false));
  const cleanLinks = withProxy.cleanLinks ?? true;
  const includeNodeIds = withProxy.includeNodeIds === true;
  const serpInfo = isSearchResultPageUrl(withProxy.url);
  const useSerpExtract = !isBinary
    && !hasSelector
    && !hasEval
    && withProxy.failOnHttpError !== true
    && normalizedDump === 'markdown'
    && serpInfo !== undefined
    && withProxy.extractSearch !== false;
  const args = { ...withProxy, dump: normalizedDump, stripHidden, mainOnly };
  // `selector` replaces the whole-page output, so combining it with either reader is a
  // call that cannot do what it says: one of the two would be silently ignored. That
  // is the failure mode this plugin keeps having to fix, so it is refused up front and
  // as a structured result, the same way a binary dump with no writeTo is.
  if (hasSelector) {
    if (args.dump !== undefined) {
      return {
        immediate: {
          ok: false,
          url: args.url,
          selector: args.selector,
          error: '`selector` and `dump` cannot be combined: a selector returns one container\'s text and a dump returns the whole page, so one of them could only be ignored',
          hint: 'Use `selector` to read part of the page, or `dump` to read all of it.',
        },
      };
    }
    if (args.eval !== undefined && args.eval !== '') {
      return {
        immediate: {
          ok: false,
          url: args.url,
          selector: args.selector,
          error: '`selector` and `eval` cannot be combined: only one expression value can be returned',
          hint: 'Put the extra work in `eval` and drop `selector`, or keep `selector` and read the text it returns.',
        },
      };
    }
  }
  const argv = useSerpExtract
    ? buildArgs({
        ...args,
        dump: undefined,
        stripHidden: false,
        mainOnly: false,
        eval: `(() => '[dsh-moli:serp]' + (${buildSerpExtractScript(20)}))()`,
      })
    : buildArgs(args);
  const timeoutMs = args.timeoutMs ?? 30000;

  // Reject a byte-returning dump with nowhere to put it before spending a fetch.
  if (isBinary && (args.writeTo === undefined || args.writeTo === '')) {
    return {
      immediate: {
        ok: false,
        url: args.url,
        error: `dump "${String(args.dump)}" produces bytes and cannot be returned as text`,
        sandboxTlsBlock: false,
        hint: `Pass writeTo with an absolute .${args.dump === 'pdf' ? 'pdf' : 'png'} path, then read that file.`,
      },
    };
  }

  // Settle the destination before spending a fetch. The engine writes binary output
  // to stdout and this plugin writes the file, so the path is only this side's
  // problem -- and a typo in it should fail in milliseconds instead of after a full
  // render. A missing parent directory is created rather than refused: the caller
  // named where the artifact belongs, and the usage report's friction was having to
  // create `C:\temp` by hand before a PDF could land.
  const writeFailure = typeof args.writeTo === 'string' && args.writeTo !== ''
    ? ensureWritable(args.writeTo)
    : undefined;
  if (writeFailure !== undefined) {
    return {
      immediate: {
        ok: false,
        url: args.url,
        error: writeFailure,
        sandboxTlsBlock: false,
        hint: 'Pass an absolute path whose parent directory can be created, or read the result inline instead of using writeTo.',
      },
    };
  }

  return { args, argv, timeoutMs, isBinary, options, useSerpExtract, serpInfo, cleanLinks, includeNodeIds };
}

/**
 * Assemble the canonical tool value from a settled engine outcome.
 *
 * @param prepared - validated parameters from {@link prepareFetch}.
 * @param outcome - raw stdout/stderr/status from `fetchOnce` / `fetchOnceAsync`.
 * @returns the canonical tool value.
 */
function assembleFetchResult(prepared, outcome) {
  const { args, isBinary, options } = prepared;
  const bytes = outcome.stdout.length;
  const stderr = outcome.spawnError === undefined ? outcome.stderr : `${outcome.spawnError} | ${outcome.stderr}`;

  // Empty stdout on a zero exit is not a failure: a page can legitimately have
  // no content in the requested format, which is exactly what a client-rendered
  // page yields under `noJs` with a text dump. moli is right to print nothing
  // for it, and the old code answered with "moli exited with status 0 and no
  // output" plus a hint to re-check the install, sending the caller after a host
  // that was never broken.
  //
  // Both decisions live in this one branch on purpose. Splitting them -- empty
  // stdout treated as success here and stderr checked further down -- lets the
  // case below (silent stdout, a complaint on stderr, exit 0) fall through to
  // the normal success path with the complaint silently dropped.
  if (outcome.status === 0 && bytes === 0) {
    if (stderr !== '') {
      return {
        ok: false,
        url: args.url,
        error: stderr,
        sandboxTlsBlock: isSandboxTlsFailure(stderr),
        unreachable: false,
        possiblyUnreachable: false,
        hint: 'The engine exited cleanly but produced no output and explained why on stderr; the text above is its own message.',
      };
    }
    return {
      ok: true,
      url: args.url,
      kind: 'text',
      dump: args.dump ?? 'html',
      content: '',
      chars: 0,
      bytes: 0,
      empty: true,
      note: 'moli succeeded and produced no output, so the page had no content in this format. '
        + 'A page whose content is built by JavaScript yields nothing when noJs is set; '
        + 'the same URL renders normally without it.',
    };
  }

  // The engine signals an HTTP error with exit code 22 and, under
  // `--fail-with-body`, keeps whatever the output format produced. That is why the
  // body is still here: the caller is told the fetch failed *and* gets to read what
  // came back, which is what an error page is for.
  //
  // This branch is reached for binary dumps too -- a screenshot of an error page is
  // still a screenshot -- so it must not decode stdout as text.
  if (outcome.status === ENGINE_HTTP_ERROR_STATUS && bytes > 0) {
    // The status is in the stderr reason. A JSON dump also carries it in the body,
    // which is the fallback when the reason wording changes.
    const reported = httpStatusFrom(stderr);
    if (isBinary) {
      const writeFailure = writeOutput(args.writeTo, outcome.stdout);
      if (writeFailure !== undefined) {
        return { ok: false, url: args.url, httpError: true, error: writeFailure, hint: 'Pass an absolute path whose parent directory can be created.' };
      }
      return {
        ok: false,
        url: args.url,
        kind: 'binary',
        dump: args.dump,
        path: args.writeTo,
        bytes,
        httpError: true,
        ...(reported === undefined ? {} : { status: reported }),
        error: stderr.trim() === '' ? 'the server answered with an HTTP error status' : stderr.trim(),
        hint: `The image the server returned was written to ${String(args.writeTo)}. Drop \`failOnHttpError\` to treat this as ordinary output.`,
      };
    }
    const rawText = outcome.stdout.toString('utf8');
    const selectorPayload = typeof args.selector === 'string' && args.selector.trim() !== ''
      ? parseSelectorResult(rawText)
      : undefined;
    const processedError = selectorPayload !== undefined
      ? { text: selectorPayload.joined, rawBytes: Buffer.from(selectorPayload.joined, 'utf8') }
      : postProcessText(prepared, rawText, outcome.stdout);
    const errorText = processedError.text;
    const errorBytes = processedError.rawBytes;
    const status = reported
      ?? (args.dump === 'json' && rawText.trimStart().startsWith('{') ? parseStatus(rawText) : undefined);
    const errorLimit = args.maxChars !== undefined
      ? args.maxChars
      : Math.min(options.maxChars ?? 200000, DEFAULT_ERROR_BODY_MAX_CHARS);
    const clamped = clampOutput({
      text: errorText,
      rawBytes: errorBytes,
      maxChars: errorLimit,
      writeTo: args.writeTo,
    });
    const baseError = stderr.trim() === ''
      ? `the server answered with an HTTP error status${status === undefined ? '' : ` (${String(status)})`}`
      : stderr.trim();
    if (!clamped.ok) {
      return {
        ok: false,
        url: args.url,
        httpError: true,
        ...(status === undefined ? {} : { status }),
        error: clamped.error,
        hint: 'Pass an absolute path whose parent directory can be created.',
      };
    }
    if (clamped.path !== undefined) {
      return {
        ok: false,
        url: args.url,
        kind: 'text',
        httpError: true,
        ...(status === undefined ? {} : { status }),
        error: baseError,
        path: clamped.path,
        chars: clamped.chars,
        bytes: clamped.bytes,
        truncated: false,
        hint: `The error page body was written to ${String(clamped.path)} (${String(clamped.bytes)} bytes). Read that file to inspect it, or drop \`failOnHttpError\` to treat this as ordinary output.`,
      };
    }
    return {
      ok: false,
      url: args.url,
      kind: 'text',
      httpError: true,
      ...(status === undefined ? {} : { status }),
      error: baseError,
      content: clamped.content,
      chars: clamped.chars,
      bytes: clamped.bytes,
      truncated: clamped.truncated,
      ...(clamped.omitted !== undefined ? { omitted: clamped.omitted } : {}),
      ...(clamped.note !== undefined ? { note: clamped.note } : {}),
      hint: clamped.truncated
        ? 'The request reached a server and it refused. The error body above was truncated; pass `writeTo` (or a larger `maxChars`) to inspect the full page, or drop `failOnHttpError`.'
        : 'The request reached a server and it refused. The content above is the error page as the engine rendered it, '
          + 'so it is often worth reading. Drop `failOnHttpError` to treat this as ordinary content instead.',
    };
  }

  if (outcome.status !== 0) {
    const sandboxTls = isSandboxTlsFailure(stderr);
    // A blocked host fails at connect time ("Failed to connect" / RST) or, when
    // the socket never opens, as a readiness timeout with nothing to show. A
    // readiness timeout can also mean a genuinely slow page, so it is reported
    // as *possibly* unreachable and worded as a suggestion rather than a verdict.
    const { unreachable, possiblyUnreachable, conditionTimedOut } = isUnreachableFailure(stderr);
    // The engine reports a thrown expression as
    //   `Reason: JavaScript evaluation failed: TypeError: ... at <anonymous>:1:6`
    // which is a bug in the call, not an install or network problem. Falling
    // through to the generic hint below used to tell the caller to re-check the
    // installation with moli_probe, which cannot possibly help.
    const evalFailure = args.eval !== undefined && /JavaScript evaluation failed/u.test(stderr);
    // A binary dump that failed produced no file at all. Saying only "exited with
    // status 1" leaves the caller to guess whether an image exists; the useful fact
    // is that it does not, and that a text dump would have captured this page.
    const binaryFailure = isBinary && httpStatusFrom(stderr) !== undefined;
    // Name the wait that never resolved. "Retry or set a proxy" is actively
    // misleading here: the page arrived, so the network is fine, and the caller
    // would spend their time on the one part of the setup that is working.
    const conditionHint = args.waitSelector !== undefined
      ? `The selector ${JSON.stringify(args.waitSelector)} never matched. The page loaded, so this is not a network problem: check the spelling, and confirm the element is there with \`selector\` (it reports the match count, where a wait only times out) or \`dump\`.`
      : args.waitScript !== undefined
        ? 'The wait expression never became truthy. The page loaded, so this is not a network problem: check the expression against the page with `eval`, and remember it is polled rather than evaluated once.'
        : (args.waitResponseUrl !== undefined || args.waitResponseJson !== undefined)
          ? 'No response matching that condition arrived. The page loaded, so this is not a network problem: the request may never be made, or its payload may differ from what you matched on. Use `dump` with a short timeout to see what the page does, or an `eval` that inspects the fetch.'
          : 'The wait condition never became true. The page loaded, so this is not a network problem: check the condition.';
    const hint = evalFailure
      ? 'The eval expression threw. Check that the page has reached the state you expect (`wait` or `waitSelector`), that the selector matches an element, and that the expression is valid JavaScript. The engine error names the type and position.'
      : binaryFailure
        ? 'The engine could not render this page, so no file was written. An HTTP error still produces a body for a text dump (markdown, html or json), so ask for one of those if you need to see what the server returned.'
        : sandboxTls
          ? 'The DSH file sandbox blocks Schannel client credentials, so moli cannot do TLS at low integrity. Retry the same call with sandbox_permissions "danger-full-access" (with a justification), use an http:// URL, or pass proxy to reach a local forward proxy.'
          : conditionTimedOut
            ? conditionHint
            : possiblyUnreachable
              ? 'The host did not answer in time. Reachability to some hosts varies on this network, so retrying may succeed; if a local forward proxy is available, setting the plugin config field `proxy` is the other option. A certificate problem would report a schannel error instead of a timeout.'
              : 'Run moli_probe to confirm the install, then retry; use waitSelector or eval for a page that renders late.';
    const failureStatus = httpStatusFrom(stderr);
    return {
      ok: false,
      url: args.url,
      ...(failureStatus === undefined ? {} : { status: failureStatus, httpError: true }),
      error: stderr === '' ? `moli exited with status ${String(outcome.status)} and no output` : stderr,
      sandboxTlsBlock: sandboxTls,
      unreachable,
      possiblyUnreachable,
      ...(conditionTimedOut ? { conditionTimedOut: true } : {}),
      ...(evalFailure ? { evalFailed: true } : {}),
      hint,
    };
  }

  if (isBinary) {
    const writeFailure = writeOutput(args.writeTo, outcome.stdout);
    if (writeFailure !== undefined) {
      return { ok: false, url: args.url, error: writeFailure, sandboxTlsBlock: false, hint: 'Pass an absolute path whose parent directory can be created.' };
    }
    return {
      ok: true,
      url: args.url,
      kind: 'binary',
      dump: args.dump,
      path: args.writeTo,
      bytes,
      note: 'Binary output was written verbatim; read the file instead of asking moli to print it.',
    };
  }

  const text = outcome.stdout.toString('utf8');
  const limit = args.maxChars ?? options.maxChars;
  // A selector result comes back as our own sentinel, because an empty selection and
  // a page with no text are both an empty string from the engine -- verified: an
  // expression returning `""` exits 0 with an empty line. Reporting "matched
  // nothing" is the entire value of asking by selector, so it must not be silent.
  if (typeof args.selector === 'string' && args.selector.trim() !== '') {
    const payload = parseSelectorResult(text);
    if (payload === undefined) {
      return {
        ok: false,
        url: args.url,
        selector: args.selector,
        error: `the selector result could not be read: the engine returned ${JSON.stringify(text.slice(0, 120))}`,
        hint: 'The page may not have finished rendering. Try waitSelector, or wait for the content with waitResponseUrl.',
      };
    }
    if (payload.matched === 0) {
      return {
        ok: false,
        url: args.url,
        selector: args.selector,
        matched: 0,
        error: `no element matches ${JSON.stringify(args.selector)}`,
        hint: 'The selector found nothing on this page. Check the spelling, wait for the content to arrive (`waitSelector`, `waitResponseUrl`), or use `dump` to see what the page actually contains.',
      };
    }
    if (payload.withText === 0) {
      return {
        ok: false,
        url: args.url,
        selector: args.selector,
        matched: payload.matched,
        error: `${String(payload.matched)} element(s) match ${JSON.stringify(args.selector)} but none of them has any text`,
        hint: 'The elements are probably images, icons or empty containers. Use `eval` if you need their attributes rather than their text.',
      };
    }
    const clamped = clampOutput({
      text: payload.joined,
      rawBytes: Buffer.from(payload.joined, 'utf8'),
      maxChars: limit,
      writeTo: args.writeTo,
    });
    if (!clamped.ok) {
      return {
        ok: false,
        url: args.url,
        selector: args.selector,
        error: clamped.error,
        sandboxTlsBlock: false,
        hint: 'Pass an absolute path whose parent directory can be created.',
      };
    }
    const emptyNote = payload.matched > payload.withText
      ? `${String(payload.matched - payload.withText)} of the ${String(payload.matched)} matched elements had no text and were left out.`
      : undefined;
    const combinedNote = [emptyNote, clamped.note].filter(part => part !== undefined).join(' ');
    return {
      ok: true,
      url: args.url,
      kind: 'text',
      selector: args.selector,
      matched: payload.matched,
      ...(clamped.path !== undefined ? { path: clamped.path } : { content: clamped.content }),
      chars: clamped.chars,
      bytes: clamped.bytes,
      truncated: clamped.truncated,
      ...(clamped.omitted !== undefined ? { omitted: clamped.omitted } : {}),
      ...(combinedNote === '' ? {} : { note: combinedNote }),
    };
  }
  // `eval` together with `dump` is the engine's documented behaviour -- it discards
  // the expression's value and dumps the page state the expression produced -- but
  // it reads as a successful answer to a question that was never answered. The
  // caller asked for `{probe:1}` and got 900 characters of Markdown. The discard is
  // kept, because mutating a page before capturing it is a real use, so the result
  // has to say what happened instead of looking clean.
  const evalDiscarded = args.eval !== undefined && args.eval !== '' && args.dump !== undefined;
  const evalNote = evalDiscarded
    ? 'The `eval` expression produced no value here: `dump` was given too, and the engine discards the expression result in that combination. The output above is the page, not the expression. Run again with `eval` alone for the value, or keep both deliberately when the expression only changes the page before it is captured.'
    : undefined;
  // A JSON dump is the only format that reports the HTTP status, so an error
  // page is otherwise indistinguishable from content. Surface it rather than
  // letting the model read a 404 body as if the fetch succeeded.
  const httpStatus = args.dump === 'json' && text.trimStart().startsWith('{')
    ? parseStatus(text)
    : undefined;
  if (typeof httpStatus === 'number' && httpStatus >= 400) {
    return {
      ok: false,
      url: args.url,
      status: httpStatus,
      error: `the server answered HTTP ${String(httpStatus)}`,
      sandboxTlsBlock: false,
      hint: 'The request reached the server; the URL or credentials are the problem, not the network.',
    };
  }
  const processed = postProcessText(prepared, text, outcome.stdout);
  const clamped = clampOutput({
    text: processed.text,
    rawBytes: processed.rawBytes,
    maxChars: limit,
    writeTo: args.writeTo,
  });
  if (!clamped.ok) {
    return {
      ok: false,
      url: args.url,
      error: clamped.error,
      sandboxTlsBlock: false,
      hint: 'Pass an absolute path whose parent directory can be created.',
    };
  }
  const combinedNote = [clamped.note, evalNote].filter(part => part !== undefined).join(' ');
  return {
    ok: true,
    url: args.url,
    kind: 'text',
    dump: args.dump ?? 'html',
    ...(clamped.path !== undefined ? { path: clamped.path } : { content: clamped.content }),
    chars: clamped.chars,
    bytes: clamped.bytes,
    truncated: clamped.truncated,
    ...(clamped.omitted !== undefined ? { omitted: clamped.omitted } : {}),
    ...(evalDiscarded ? { evalDiscarded: true } : {}),
    ...(combinedNote === '' ? {} : { note: combinedNote }),
  };
}

/**
 * Execute one `moli fetch` request synchronously and materialize its result.
 *
 * Ordinary failures come back as `ok: false` values so the model can react; only
 * a malformed request throws.
 *
 * @param options - resolved executable, validated arguments, and output policy.
 * @returns the canonical tool value.
 */
export function runFetch(options) {
  const prepared = prepareFetch(options);
  if (prepared.immediate !== undefined) return prepared.immediate;
  const outcome = fetchOnce({
    exe: options.exe,
    args: prepared.argv,
    timeoutMs: prepared.timeoutMs,
  });
  if (prepared.useSerpExtract && outcome.status === 0) {
    const parsed = parseSerpResult(outcome.stdout.toString('utf8'));
    if (Array.isArray(parsed) && parsed.length > 0) {
      return finalizeSerpResult(prepared, parsed);
    }
    return runFetch({
      ...options,
      args: { ...options.args, extractSearch: false },
    });
  }
  return assembleFetchResult(prepared, outcome);
}

/**
 * Asynchronous counterpart of {@link runFetch} supporting mid-flight `AbortSignal`.
 *
 * @param options - resolved executable, validated arguments, output policy, and optional `signal`.
 * @returns promise resolving to the canonical tool value.
 */
export async function runFetchAsync(options) {
  if (options.signal?.aborted === true) {
    return {
      ok: false,
      url: options.args.url,
      aborted: true,
      error: 'moli fetch aborted',
      hint: 'The request was cancelled before it finished.',
    };
  }
  const prepared = prepareFetch(options);
  if (prepared.immediate !== undefined) return prepared.immediate;
  const outcome = await fetchOnceAsync({
    exe: options.exe,
    args: prepared.argv,
    timeoutMs: prepared.timeoutMs,
    signal: options.signal,
  });
  if (outcome.aborted === true || options.signal?.aborted === true) {
    return {
      ok: false,
      url: prepared.args.url,
      aborted: true,
      error: 'moli fetch aborted',
      hint: 'The request was cancelled before it finished.',
    };
  }
  if (prepared.useSerpExtract && outcome.status === 0) {
    const parsed = parseSerpResult(outcome.stdout.toString('utf8'));
    if (Array.isArray(parsed) && parsed.length > 0) {
      await expandBaiduRedirects(parsed, {
        proxy: options.proxy,
        signal: options.signal,
        resolveRedirect: options.resolveRedirect,
      });
      if (options.signal?.aborted === true) {
        return {
          ok: false,
          url: prepared.args.url,
          aborted: true,
          error: 'moli fetch aborted',
          hint: 'The request was cancelled before it finished.',
        };
      }
      return finalizeSerpResult(prepared, parsed);
    }
    return runFetchAsync({
      ...options,
      args: { ...options.args, extractSearch: false },
    });
  }
  return assembleFetchResult(prepared, outcome);
}

/**
 * Normalize text dump outputs (markdown link/banner cleanup and compact semantic tree).
 */
function postProcessText(prepared, rawText, rawBytes) {
  const { args } = prepared;
  let text = rawText;
  if (args.dump === 'markdown') {
    if (prepared.cleanLinks !== false) {
      text = cleanMarkdown(rawText, {
        cleanLinks: true,
        stripCookieBanners: args.mainOnly === true || args.stripHidden !== false,
      });
    } else if (args.mainOnly === true) {
      text = stripCookieBannerLines(rawText);
    }
  } else if (args.dump === 'semantic_tree_text' && prepared.includeNodeIds !== true) {
    text = compactSemanticTree(rawText);
  }
  if (text === rawText) return { text: rawText, rawBytes };
  return { text, rawBytes: Buffer.from(text, 'utf8') };
}

/** Parse `[dsh-moli:serp]` JSON array emitted by SERP extraction mode. */
function parseSerpResult(text) {
  const marker = '[dsh-moli:serp]';
  const at = String(text).indexOf(marker);
  if (at < 0) return undefined;
  try {
    const parsed = JSON.parse(String(text).slice(at + marker.length).trim());
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Format and clamp extracted SERP results into a `moli_fetch` markdown response. */
function finalizeSerpResult(prepared, results) {
  const { args, options } = prepared;
  if (prepared.cleanLinks !== false) {
    for (const item of results) {
      if (item !== null && typeof item === 'object' && typeof item.url === 'string') {
        item.url = cleanTrackingUrl(item.url);
      }
    }
  }
  const markdown = formatSearchResultsMarkdown(results, {
    query: prepared.serpInfo?.query,
    engine: prepared.serpInfo?.engine,
    url: args.url,
  });
  const limit = args.maxChars ?? options.maxChars;
  const clamped = clampOutput({
    text: markdown,
    rawBytes: Buffer.from(markdown, 'utf8'),
    maxChars: limit,
    writeTo: args.writeTo,
  });
  if (!clamped.ok) {
    return {
      ok: false,
      url: args.url,
      error: clamped.error,
      sandboxTlsBlock: false,
      hint: 'Pass an absolute path whose parent directory can be created.',
    };
  }
  const serpNote = 'Extracted structured search results from the search page. Pass extractSearch: false for the full page markdown.';
  const combinedNote = [clamped.note, serpNote].filter(part => part !== undefined).join(' ');
  return {
    ok: true,
    url: args.url,
    kind: 'text',
    dump: 'markdown',
    searchExtracted: true,
    resultCount: results.length,
    ...(clamped.path !== undefined ? { path: clamped.path } : { content: clamped.content }),
    chars: clamped.chars,
    bytes: clamped.bytes,
    truncated: clamped.truncated,
    ...(clamped.omitted !== undefined ? { omitted: clamped.omitted } : {}),
    note: combinedNote,
  };
}

/**
 * Read the payload {@link selectorScript} prefixes onto its result.
 *
 * The engine prints the expression value verbatim, so the script adds a sentinel to
 * tell a selector answer apart from page text. Anything without the sentinel is not
 * a selector answer and comes back as undefined, which the caller reports as a
 * failure rather than dressing it up as content.
 *
 * @param text - the engine's stdout.
 * @returns `{ matched, withText, joined }`, or undefined.
 */
function parseSelectorResult(text) {
  const marker = '[dsh-moli:selector]';
  const at = String(text).indexOf(marker);
  if (at < 0) return undefined;
  try {
    const raw = JSON.parse(String(text).slice(at + marker.length).trim());
    if (raw === null || typeof raw !== 'object') return undefined;
    if (typeof raw.matched !== 'number' || typeof raw.joined !== 'string') return undefined;
    return {
      matched: raw.matched,
      withText: typeof raw.withText === 'number' ? raw.withText : 0,
      joined: raw.joined,
    };
  } catch {
    return undefined;
  }
}

/**
 * Read the HTTP status out of the engine's stderr reason.
 *
 * The engine reports it there, in the form
 *   `Reason: final main document returned HTTP status 404 at ...`
 * for `--fail` and `--fail-with-body`, whatever the dump format. That makes stderr
 * the reliable source: a JSON dump also carries the status in its body, but a
 * markdown or HTML dump does not, and this branch has to name the status for those
 * too. Matching narrowly keeps an unrelated number in the text from being read as a
 * status.
 *
 * @param stderr - the engine's stderr text.
 * @returns the numeric status, or undefined when it is not reported.
 */
function httpStatusFrom(stderr) {
  const match = /HTTP status (\d{3})\b/u.exec(String(stderr));
  return match === null ? undefined : Number(match[1]);
}

/**
 * Read the HTTP status out of a JSON dump without trusting its shape.
 *
 * @param text - the dump's JSON text.
 * @returns the numeric status, or undefined when it is absent or not a number.
 */
function parseStatus(text) {
  try {
    const parsed = JSON.parse(text);
    return typeof parsed.status === 'number' ? parsed.status : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Settle an output path before the engine runs, creating a missing parent directory.
 *
 * Refusing a path whose directory does not exist yet made the caller create it by
 * hand first -- the one friction the usage report named for screenshots and PDFs
 * ("`capture` 必须给绝对路径 `writeTo`，不会自动落到临时目录，写文件前要自己确保目录
 * 存在"). The caller has already said where the artifact belongs, so creating that
 * directory is part of honouring the request; a path that is itself a directory, or
 * one whose parent cannot be created, is still an error.
 *
 * @param path - requested destination path.
 * @returns an error message, or undefined when the path is usable.
 */
function ensureWritable(path) {
  if (typeof path !== 'string' || path === '') return 'writeTo must be a non-empty path';
  if (existsSync(path) && !statIsFile(path)) return `destination is not a regular file: ${path}`;
  const parent = dirname(path);
  if (existsSync(parent)) return undefined;
  try {
    mkdirSync(parent, { recursive: true });
  } catch (error) {
    return `destination directory could not be created: ${parent} (${String(error?.code ?? error?.message ?? error)})`;
  }
  return existsSync(parent) ? undefined : `destination directory could not be created: ${parent}`;
}

/**
 * Whether a path exists as a regular file.
 *
 * @param path - candidate path.
 * @returns whether it is a file.
 */
function statIsFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Write the engine's stdout bytes to a destination that was already settled.
 *
 * `ensureWritable` ran before the fetch, so a failure here is a real filesystem
 * fault (a permission change, or something created at that path meanwhile) rather
 * than a caller mistake. Reporting it keeps the tool result a value instead of an
 * exception thrown out of the call.
 *
 * @param path - destination path.
 * @param bytes - the engine's stdout.
 * @returns an error message, or undefined on success.
 */
function writeOutput(path, bytes) {
  try {
    writeFileSync(path, bytes);
    return undefined;
  } catch (error) {
    return `output could not be written to ${path} (${String(error?.code ?? error?.message ?? error)})`;
  }
}

/**
 * Report whether the engine exists and can reach HTTPS from this process.
 *
 * @param exe - absolute path to `moli.exe`.
 * @param probeUrl - an HTTPS URL to fetch in text mode.
 * @param insecureTls - pass the engine's no-verify flag.
 * @param proxy - forward proxy to probe through, if one is configured. A probe that
 *   bypasses the proxy the real calls use reports a network the caller is not on.
 * @returns the diagnostic value.
 */
/** Build the probe diagnostic payload from a settled fetch outcome. */
function formatProbeResult({ exe, version, probeUrl, insecureTls, outcome }) {
  const stderr = outcome.spawnError === undefined ? outcome.stderr : `${outcome.spawnError} | ${outcome.stderr}`;
  // A zero exit means moli reached the host and fetched it. Requiring non-empty
  // stdout as well would report httpsOk:false for a page that simply has no
  // text — a probe URL is not guaranteed to carry content, and the field is
  // documented as "can reach HTTPS", which is what the exit status proves.
  const ok = outcome.status === 0;
  const revocation = /CRYPT_E_REVOCATION_OFFLINE|revocation/iu.test(stderr);
  const insecure = insecureTls === true;
  return {
    exe,
    version: version ?? 'unknown',
    // `httpsOk` describes the process that ran this call, which for the plugin is
    // the DSH host. It says nothing about whether a separate restricted shell can
    // reach the network -- under the file sandbox that shell fails on TLS while
    // this path succeeds, so the scope is stated rather than implied.
    httpsOkScope: 'the process that ran this probe (the DSH host process when called through moli_probe), not any other shell on this machine',
    httpsOk: ok,
    insecureTls: insecure,
    tlsVerification: insecure ? 'disabled' : 'enabled',
    probeUrl,
    detail: ok
      ? (outcome.stdout.length > 0
        ? (insecure
          ? 'HTTPS fetch succeeded from the DSH host process (with TLS verification disabled via insecureTls).'
          : 'HTTPS fetch succeeded from the DSH host process.')
        : (insecure
          ? 'HTTPS fetch succeeded from the DSH host process (the probe URL returned no text; TLS verification disabled via insecureTls).'
          : 'HTTPS fetch succeeded from the DSH host process (the probe URL returned no text).'))
      : revocation && !insecure
        ? `${stderr} | This is a certificate-revocation check failing (offline CRL/OCSP responder); retrying with insecureTls: true normally clears it.`
        : stderr,
    sandboxTlsBlock: isSandboxTlsFailure(stderr),
    revocationBlock: revocation,
  };
}

/**
 * Report whether the engine exists and can reach HTTPS from this process.
 *
 * @param exe - absolute path to `moli.exe`.
 * @param probeUrl - an HTTPS URL to fetch in text mode.
 * @param insecureTls - pass the engine's no-verify flag.
 * @param proxy - forward proxy to probe through, if one is configured. A probe that
 *   bypasses the proxy the real calls use reports a network the caller is not on.
 * @returns the diagnostic value.
 */
export function probe(exe, probeUrl, insecureTls = false, proxy = undefined) {
  const version = moliVersion(exe);
  // Built by the same function as every other fetch, so the probe exercises the
  // same flag placement -- including `--http-proxy` before the `--` separator.
  const probeArgs = buildArgs({
    url: probeUrl,
    dump: 'markdown',
    ...(insecureTls === true ? { insecureTls: true } : {}),
    ...(proxy === undefined || proxy === '' ? {} : { proxy }),
  });
  const outcome = fetchOnce({ exe, args: probeArgs, timeoutMs: 20000 });
  return formatProbeResult({ exe, version, probeUrl, insecureTls, outcome });
}

/**
 * Asynchronous counterpart of {@link probe}, forwarding an optional `AbortSignal`.
 *
 * @param exe - absolute path to `moli.exe`.
 * @param probeUrl - an HTTPS URL to fetch in text mode.
 * @param insecureTls - pass the engine's no-verify flag.
 * @param proxy - forward proxy to probe through, if one is configured.
 * @param signal - optional cancellation signal.
 * @returns promise resolving to the diagnostic value.
 */
export async function probeAsync(exe, probeUrl, insecureTls = false, proxy = undefined, signal = undefined) {
  const version = moliVersion(exe);
  const probeArgs = buildArgs({
    url: probeUrl,
    dump: 'markdown',
    ...(insecureTls === true ? { insecureTls: true } : {}),
    ...(proxy === undefined || proxy === '' ? {} : { proxy }),
  });
  const outcome = await fetchOnceAsync({ exe, args: probeArgs, timeoutMs: 20000, signal });
  return formatProbeResult({ exe, version, probeUrl, insecureTls, outcome });
}
