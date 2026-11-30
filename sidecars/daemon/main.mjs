/**
 * agy-zh-title 常驻后台 Sidecar（sidecars/daemon/main.mjs）
 * - 零外部依赖（Node >= 22 内置 fetch + WebSocket）
 * - 读取本机 Antigravity DevToolsActivePort 连接渲染页
 * - 不修改客户端安装文件，不注入持久化 DOM/CSS
 * - 支持常驻监听（默认）、单次扫描（--once [--include-archived]）以及零 Token 无损还原（--restore / --restore-all）
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  appendDaemonLog,
  consumePendingTriggers,
  getPaths,
  loadConfig,
  loadState,
  saveState
} from '../../scripts/storage.mjs';
import {
  deriveChineseTitle,
  readConversationContext
} from '../../scripts/translate-title.mjs';
import { hasChinese } from '../../scripts/translator.mjs';

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';
const APP_DATA = IS_MAC
  ? path.join(os.homedir(), 'Library', 'Application Support')
  : IS_WIN
  ? process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
  : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');

const PORT_FILE = path.join(APP_DATA, 'Antigravity', 'DevToolsActivePort');
const COOLDOWN_MS = 120_000;
const FAILED_COOLDOWN = new Map();

function readDebugPort() {
  if (process.env.AG_CDP_PORT) {
    const p = parseInt(process.env.AG_CDP_PORT, 10);
    if (Number.isInteger(p) && p > 0) return p;
  }
  try {
    const raw = fs.readFileSync(PORT_FILE, 'utf8');
    const port = parseInt(raw.split(/\r?\n/)[0].trim(), 10);
    return Number.isInteger(port) && port > 0 ? port : null;
  } catch {
    return null;
  }
}

function isEligibleTarget(target) {
  if (!target || target.type !== 'page' || !target.webSocketDebuggerUrl) return false;
  const url = String(target.url || '').trim();
  const title = String(target.title || '').trim();
  if (!url) return false;
  const lowUrl = url.toLowerCase();
  if (
    lowUrl.startsWith('devtools://') ||
    lowUrl.startsWith('data:') ||
    lowUrl.startsWith('about:') ||
    lowUrl.startsWith('chrome:') ||
    lowUrl.startsWith('chrome-extension:') ||
    lowUrl.startsWith('edge:') ||
    lowUrl.startsWith('blob:') ||
    lowUrl.startsWith('plugin:')
  ) {
    return false;
  }
  if (/^(?:untitled|launchpad)$/i.test(title) || /\/launchpad(?:\.html)?(?:[?#]|$)/i.test(lowUrl)) return false;
  if (lowUrl.startsWith('vscode-file://') || lowUrl.startsWith('app://')) return true;
  if (lowUrl.startsWith('file://')) {
    return /workbench|antigravity/i.test(lowUrl) || /\bantigravity\b/i.test(title);
  }
  const m = /^(https?):\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(\/[^?#]*)?(?:[?#]|$)/i.exec(url);
  if (!m) return false;
  const pathname = (m[3] || '/').toLowerCase();
  if (/^\/(?:viewer(?:\/|$)|sandbox(?:\/|$)|stream(?:\/|$)|api(?:\/|$))/.test(pathname)) return false;
  if (/\bantigravity\b/i.test(title)) return true;
  if (m[1].toLowerCase() === 'https' && (!title || /^127\.0\.0\.1(?::\d+)?/.test(title))) return true;
  return false;
}

async function listEligiblePages(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
    signal: AbortSignal.timeout(2500)
  });
  if (!res.ok) throw new Error(`CDP /json/list HTTP ${res.status}`);
  const targets = await res.json();
  return Array.isArray(targets) ? targets.filter(isEligibleTarget) : [];
}

class CdpSession {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;

    ws.addEventListener('message', evt => {
      let msg;
      try {
        msg = JSON.parse(evt.data);
      } catch {
        return;
      }
      if (!msg.id) return;
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else p.resolve(msg.result);
    });

    const handleClose = reason => {
      if (this.closed) return;
      this.closed = true;
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error(reason));
      }
      this.pending.clear();
    };
    ws.addEventListener('close', () => handleClose('CDP closed'));
    ws.addEventListener('error', () => handleClose('CDP error'));
  }

  static connect(wsUrl, timeoutMs = 3000) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        try { ws.close(); } catch {}
        reject(new Error('CDP connect timeout'));
      }, timeoutMs);
      timer.unref?.();
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(new CdpSession(ws));
      }, { once: true });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('CDP connect failed'));
      }, { once: true });
    });
  }

  send(method, params = {}, timeoutMs = 6000) {
    if (this.closed) return Promise.reject(new Error('CDP closed'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timeout`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  close() {
    this.closed = true;
    try { this.ws.close(); } catch {}
  }
}

async function evalInPage(session, expression, timeoutMs = 6000) {
  const res = await session.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true
  }, timeoutMs);
  if (res?.exceptionDetails) {
    const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Runtime.evaluate exception';
    throw new Error(desc);
  }
  return res?.result?.value;
}

const FETCH_SUMMARIES_EXPR = `(() => {
  const pageSource = () =>
    document.querySelector('[aria-label="Message input"],[data-agy-original-aria-label="Message input"]') ||
    document.querySelector('a[href="/customizations"]') ||
    document.querySelector('#root')?.firstElementChild ||
    document.body?.firstElementChild;
  const fiber = el => el?.[Object.keys(el || {}).find(k => k.startsWith('__reactFiber$'))];
  const providers = el => {
    const out = [];
    for (let n = fiber(el); n; n = n.return) {
      if (n.tag === 10 && n.memoizedProps?.value !== undefined) out.push(n.memoizedProps.value);
    }
    return out;
  };
  const ps = providers(pageSource());
  const store = ps.map(v => v?.store).find(s => s?.getState && s?.dispatch);
  const svc = ps.find(v => typeof v?.forkConversation === 'function');
  if (!store) return { ok: false, reason: 'no-store', items: [] };
  const map = store.getState()?.trajectorySummaries?.summaries || {};
  const items = [];
  for (const [id, entry] of Object.entries(map)) {
    if (!entry || typeof entry !== 'object') continue;
    const meta = entry.trajectoryMetadata || {};
    const isSub = Boolean(
      entry.parentConversationId ||
      meta.parentConversationId ||
      Number(entry.nestingDepth || meta.nestingDepth || 0) > 0
    );
    if (isSub) continue;
    items.push({
      id,
      title: String(entry.annotations?.title || '').trim(),
      summary: String(entry.summary || '').trim().slice(0, 220),
      archived: Boolean(entry.annotations?.archived),
      notFullyIdle: Boolean(entry.notFullyIdle)
    });
  }
  return {
    ok: true,
    hasRenameApi: Boolean(typeof svc?.updateConversationAnnotations === 'function'),
    items
  };
})()`;

function buildRenameExpr(conversationId, newTitle) {
  return `(async () => {
    const id = ${JSON.stringify(conversationId)};
    const title = ${JSON.stringify(newTitle)};
    const pageSource = () =>
      document.querySelector('[aria-label="Message input"],[data-agy-original-aria-label="Message input"]') ||
      document.querySelector('a[href="/customizations"]') ||
      document.querySelector('#root')?.firstElementChild ||
      document.body?.firstElementChild;
    const fiber = el => el?.[Object.keys(el || {}).find(k => k.startsWith('__reactFiber$'))];
    const providers = el => {
      const out = [];
      for (let n = fiber(el); n; n = n.return) {
        if (n.tag === 10 && n.memoizedProps?.value !== undefined) out.push(n.memoizedProps.value);
      }
      return out;
    };
    const ps = providers(pageSource());
    const svc = ps.find(v => typeof v?.forkConversation === 'function');
    const store = ps.map(v => v?.store).find(s => s?.getState && s?.dispatch);
    if (!svc || typeof svc.updateConversationAnnotations !== 'function') {
      return { ok: false, error: 'updateConversationAnnotations unavailable' };
    }
    const existing = store?.getState?.()?.trajectorySummaries?.summaries?.[id]?.annotations;
    let payload = { title };
    if (existing && typeof existing === 'object') {
      try {
        const proto = Object.getPrototypeOf(existing);
        if (proto && proto !== Object.prototype) {
          payload = Object.assign(Object.create(proto), existing, { title });
        } else {
          payload = { ...existing, title };
        }
      } catch {
        payload = { title };
      }
    }
    try {
      await svc.updateConversationAnnotations([id], payload, true);
      return { ok: true, mode: payload === existing ? 'same' : 'cloned-or-plain' };
    } catch (err1) {
      try {
        await svc.updateConversationAnnotations([id], { title }, true);
        return { ok: true, mode: 'plain-fallback' };
      } catch (err2) {
        return { ok: false, error: String(err2?.message || err1?.message || err2) };
      }
    }
  })()`;
}

async function connectEligibleSession() {
  const port = readDebugPort();
  if (!port) return { conn: null, missingPort: true };
  const pages = await listEligiblePages(port);
  for (const page of pages) {
    let session = null;
    try {
      session = await CdpSession.connect(page.webSocketDebuggerUrl, 2500);
      const probe = await evalInPage(session, FETCH_SUMMARIES_EXPR, 3500);
      if (probe?.ok && probe.hasRenameApi) {
        return { conn: { session, probe, pageTitle: page.title || page.url }, missingPort: false };
      }
      session.close();
    } catch {
      if (session) session.close();
    }
  }
  return { conn: null, missingPort: false };
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function acquirePidLock() {
  const { pidPath, dataDir } = getPaths();
  fs.mkdirSync(dataDir, { recursive: true });
  if (fs.existsSync(pidPath)) {
    try {
      const oldPid = parseInt(fs.readFileSync(pidPath, 'utf8').trim(), 10);
      if (oldPid && oldPid !== process.pid && isPidAlive(oldPid)) {
        return false;
      }
    } catch {}
  }
  fs.writeFileSync(pidPath, `${process.pid}\n`, 'utf8');
  const cleanup = () => {
    try {
      const cur = parseInt(fs.readFileSync(pidPath, 'utf8').trim(), 10);
      if (cur === process.pid) fs.unlinkSync(pidPath);
    } catch {}
  };
  process.on('exit', cleanup);
  process.on('SIGINT', () => { cleanup(); process.exit(0); });
  process.on('SIGTERM', () => { cleanup(); process.exit(0); });
  return true;
}

async function runScanPass(session, pendingMap, { includeArchived = false, dryRun = false } = {}) {
  const config = loadConfig();
  if (!config.enabled) return { scanned: 0, renamed: 0, results: [] };

  const probe = await evalInPage(session, FETCH_SUMMARIES_EXPR, 4500);
  if (!probe?.ok || !probe.hasRenameApi) {
    throw new Error(probe?.reason || 'renderer-unavailable');
  }

  const state = loadState();
  const now = Date.now();
  const results = [];
  let renamed = 0;

  for (const item of probe.items) {
    if (item.archived && !includeArchived) continue;
    const id = item.id;
    const currentTitle = item.title;

    // Wait for Antigravity to generate its native English summary title first;
    // writing to annotations.title while empty would suppress native auto-summarization.
    if (!currentTitle) continue;
    if (hasChinese(currentTitle)) continue;

    const tracked = state.items[id];
    if (tracked) {
      if (currentTitle === tracked.translatedTitle) continue;
      if (currentTitle !== tracked.originalTitle && currentTitle !== tracked.translatedTitle) {
        continue;
      }
    }

    const cooldownUntil = FAILED_COOLDOWN.get(id) || 0;
    if (cooldownUntil > now && !pendingMap.has(id)) continue;

    const pendingInfo = pendingMap.get(id);
    const context = readConversationContext(id, pendingInfo?.transcriptPath || '');

    const derived = await deriveChineseTitle(
      {
        id,
        annotations: { title: currentTitle },
        state: { summary: item.summary }
      },
      context,
      config
    );

    if (!derived.ok || !derived.text || !hasChinese(derived.text)) {
      FAILED_COOLDOWN.set(id, now + COOLDOWN_MS);
      appendDaemonLog({
        event: 'Skip',
        id,
        originalTitle: currentTitle,
        reason: derived.reason || 'no-chinese-title'
      });
      continue;
    }

    if (dryRun) {
      results.push({
        id,
        action: 'would-rename',
        originalTitle: currentTitle,
        translatedTitle: derived.text,
        engine: derived.engine
      });
      continue;
    }

    const writeRes = await evalInPage(session, buildRenameExpr(id, derived.text), 6000);
    if (!writeRes?.ok) {
      FAILED_COOLDOWN.set(id, now + COOLDOWN_MS);
      appendDaemonLog({
        event: 'RenameError',
        id,
        originalTitle: currentTitle,
        targetTitle: derived.text,
        error: writeRes?.error || 'unknown'
      });
      continue;
    }

    FAILED_COOLDOWN.delete(id);
    state.items[id] = {
      originalTitle: tracked?.originalTitle ?? currentTitle,
      translatedTitle: derived.text,
      engine: derived.engine,
      updatedAt: new Date().toISOString()
    };
    saveState(state);
    renamed += 1;

    const rec = {
      id,
      originalTitle: state.items[id].originalTitle,
      translatedTitle: derived.text,
      engine: derived.engine,
      mode: writeRes.mode
    };
    results.push(rec);
    appendDaemonLog({ event: 'Renamed', ...rec });
  }

  return { scanned: probe.items.length, renamed, results };
}

async function runRestoreViaCdp(targetId, { restoreAll = false, dryRun = false, force = false } = {}) {
  const { conn, missingPort } = await connectEligibleSession();
  if (!conn) {
    console.log(JSON.stringify({
      ok: false,
      error: missingPort
        ? 'Antigravity DevToolsActivePort not found. Make sure Antigravity is started with --remote-debugging-port.'
        : 'No eligible Antigravity CDP window found'
    }, null, 2));
    process.exitCode = 1;
    return;
  }
  try {
    const state = loadState();
    const probe = await evalInPage(conn.session, FETCH_SUMMARIES_EXPR, 4500);
    const byId = new Map((probe?.items || []).map(it => [it.id, it]));
    const ids = restoreAll ? Object.keys(state.items) : [targetId].filter(Boolean);
    const results = [];

    for (const id of ids) {
      const tracked = state.items[id];
      if (!tracked) {
        results.push({ id, action: 'skipped', reason: 'not-tracked' });
        continue;
      }
      const cur = byId.get(id);
      if (!cur) {
        results.push({ id, action: 'skipped', reason: 'not-found-in-store' });
        continue;
      }
      if (cur.title && cur.title !== tracked.translatedTitle && !force) {
        results.push({ id, action: 'skipped', reason: 'user-modified', currentTitle: cur.title });
        continue;
      }
      if (dryRun) {
        results.push({ id, action: 'would-restore', fromTitle: cur.title, originalTitle: tracked.originalTitle });
        continue;
      }
      const writeRes = await evalInPage(conn.session, buildRenameExpr(id, tracked.originalTitle), 6000);
      if (!writeRes?.ok) {
        results.push({ id, action: 'error', error: writeRes?.error || 'rename-failed' });
        continue;
      }
      delete state.items[id];
      saveState(state);
      results.push({ id, action: 'restored', fromTitle: cur.title, originalTitle: tracked.originalTitle });
    }
    console.log(JSON.stringify({ ok: true, dryRun, total: results.length, results }, null, 2));
  } finally {
    conn.session.close();
  }
}

async function runOnce() {
  const includeArchived = process.argv.includes('--include-archived');
  const dryRun = process.argv.includes('--dry-run');
  const { conn, missingPort } = await connectEligibleSession();
  if (!conn) {
    console.log(JSON.stringify({
      ok: false,
      error: missingPort
        ? 'Antigravity DevToolsActivePort not found. Start Antigravity with --remote-debugging-port (e.g. 9222) or alongside Agy Powertools.'
        : 'No eligible Antigravity CDP window found'
    }, null, 2));
    process.exitCode = 1;
    return;
  }
  try {
    const pendingList = dryRun ? [] : consumePendingTriggers();
    const pendingMap = new Map(pendingList.map(x => [x.conversationId, x]));
    const res = await runScanPass(conn.session, pendingMap, { includeArchived, dryRun });
    console.log(JSON.stringify({ ok: true, dryRun, pageTitle: conn.pageTitle, ...res }, null, 2));
  } finally {
    conn.session.close();
  }
}

async function runDaemon() {
  if (!acquirePidLock()) {
    appendDaemonLog({ event: 'AlreadyRunning', pid: process.pid });
    return;
  }
  appendDaemonLog({ event: 'DaemonStart', pid: process.pid });

  let activeSession = null;
  let lastFullScanAt = 0;
  let busy = false;
  let loggedMissingPort = false;

  const ensureSession = async () => {
    if (activeSession && !activeSession.closed) return activeSession;
    const { conn, missingPort } = await connectEligibleSession().catch(() => ({ conn: null, missingPort: false }));
    if (!conn) {
      if (missingPort && !loggedMissingPort) {
        loggedMissingPort = true;
        appendDaemonLog({
          event: 'NoDebugPort',
          hint: 'DevToolsActivePort not found; start Antigravity with --remote-debugging-port to enable automatic renaming.'
        });
      }
      return null;
    }
    loggedMissingPort = false;
    activeSession = conn.session;
    appendDaemonLog({ event: 'CdpConnected', pageTitle: conn.pageTitle });
    return activeSession;
  };

  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const config = loadConfig();
      if (!config.enabled) return;

      const pendingList = consumePendingTriggers();
      const now = Date.now();
      const shouldFullScan = now - lastFullScanAt >= config.pollIntervalMs;
      if (pendingList.length === 0 && !shouldFullScan) return;

      const session = await ensureSession();
      if (!session) return;

      const pendingMap = new Map(pendingList.map(x => [x.conversationId, x]));
      lastFullScanAt = now;
      await runScanPass(session, pendingMap, { includeArchived: false });
    } catch (err) {
      if (activeSession) {
        activeSession.close();
        activeSession = null;
      }
      appendDaemonLog({ event: 'TickError', error: err?.message || String(err) });
    } finally {
      busy = false;
    }
  };

  await tick();
  const timer = setInterval(() => { void tick(); }, 1200);
  timer.ref?.();
}

const argv = process.argv.slice(2);
const restoreIdx = argv.indexOf('--restore');
if (argv.includes('--restore-all') || (restoreIdx >= 0 && argv[restoreIdx + 1])) {
  runRestoreViaCdp(restoreIdx >= 0 ? argv[restoreIdx + 1] : '', {
    restoreAll: argv.includes('--restore-all'),
    dryRun: argv.includes('--dry-run'),
    force: argv.includes('--force')
  }).catch(err => {
    console.error(JSON.stringify({ ok: false, error: err?.message || String(err) }));
    process.exitCode = 1;
  });
} else if (argv.includes('--once')) {
  runOnce().catch(err => {
    console.error(JSON.stringify({ ok: false, error: err?.message || String(err) }));
    process.exitCode = 1;
  });
} else {
  runDaemon().catch(err => {
    appendDaemonLog({ event: 'Fatal', error: err?.message || String(err) });
    process.exitCode = 1;
  });
}
