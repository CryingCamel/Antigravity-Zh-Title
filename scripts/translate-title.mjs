import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  appendLog,
  getPaths,
  loadConfig,
  loadState,
  readRecentDaemonLogs,
  readRecentLogs,
  saveState
} from './storage.mjs';
import {
  cleanTranslatedTitle,
  hasChinese,
  normalizeToNounTitle,
  shouldTranslateTitle,
  summarizeTitleWithAi,
  translateTitle
} from './translator.mjs';

function sleep(ms) {
  return new Promise(resolveFn => setTimeout(resolveFn, ms));
}

function getRpcCredentials() {
  const lsAddress = String(process.env.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const csrfToken = String(process.env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  if (!lsAddress || !csrfToken) {
    throw new Error(
      'Missing Antigravity RPC env (ANTIGRAVITY_LS_ADDRESS / ANTIGRAVITY_CSRF_TOKEN). In an external terminal, use "node sidecars/daemon/main.mjs --once" or "--restore-all" instead.'
    );
  }
  return { lsAddress, csrfToken };
}

async function callConversationService(method, body) {
  const { lsAddress, csrfToken } = getRpcCredentials();
  const url = `http://${lsAddress}/product.v1.ConversationService/${method}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'x-antigravity-csrf-token': csrfToken
    },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(10000)
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`ConversationService/${method} failed HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  return res.json();
}

async function listAllConversations(limit, includeArchived) {
  const all = [];
  let pageToken = '';
  const target = Math.max(1, Number(limit) || 100);
  while (all.length < target) {
    const pageSize = Math.min(100, target - all.length);
    const body = { pageSize, includeArchived: Boolean(includeArchived) };
    if (pageToken) body.pageToken = pageToken;
    const res = await callConversationService('ListConversations', body);
    const batch = Array.isArray(res?.conversations) ? res.conversations : [];
    all.push(...batch);
    if (!res?.nextPageToken || batch.length === 0) break;
    pageToken = res.nextPageToken;
  }
  return all;
}

/**
 * Read initial user messages and first assistant reply from local transcript.jsonl.
 * @param {string} conversationId
 * @param {string} [transcriptPathOverride='']
 * @returns {{userMessages: string[], assistantReply: string}}
 */
export function readConversationContext(conversationId, transcriptPathOverride = '') {
  const candidates = [
    String(transcriptPathOverride || '').trim(),
    join(homedir(), '.gemini', 'antigravity', 'brain', conversationId, '.system_generated', 'logs', 'transcript.jsonl')
  ].filter(Boolean);

  const path = candidates.find(p => existsSync(p));
  if (!path) return { userMessages: [], assistantReply: '' };

  try {
    const lines = readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean);
    const userMessages = [];
    let assistantReply = '';
    for (const line of lines) {
      try {
        const o = JSON.parse(line);
        const content = typeof o.content === 'string' ? o.content : '';
        if (!content) continue;
        if (o.type === 'USER_INPUT' || o.source === 'USER_EXPLICIT') {
          const match = content.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
          const clean = (match ? match[1] : content).replace(/\s+/g, ' ').trim();
          if (clean && !clean.startsWith('[Message]') && !clean.startsWith('<SYSTEM_MESSAGE>')) {
            userMessages.push(clean.slice(0, 500));
          }
        } else if (!assistantReply && (o.type === 'PLANNER_RESPONSE' || o.source === 'MODEL')) {
          assistantReply = content.replace(/\s+/g, ' ').trim().slice(0, 300);
        }
        if (userMessages.length >= 2 && assistantReply) break;
      } catch {}
    }
    return { userMessages, assistantReply };
  } catch {
    return { userMessages: [], assistantReply: '' };
  }
}

/**
 * Extract a concise Chinese intent phrase from a user's first message when clearly expressible.
 * @param {string} rawText
 * @returns {string}
 */
export function extractChineseIntentFromUserMsg(rawText) {
  let s = String(rawText || '').trim();
  if (!s) return '';

  const ghMatch = s.match(/https?:\/\/github\.com\/[^\s/]+\/([A-Za-z0-9._-]+)/i);
  const slashMatch = s.match(/(?:^|[^A-Za-z0-9_])(\/[a-z0-9_-]+)/i);

  if (slashMatch && /(?:是干啥的|是什么|怎么用|用法|作用|干嘛|说明|介绍)/.test(s)) {
    return `Antigravity ${slashMatch[1]} 命令`;
  }

  s = s
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[A-Za-z]:\\[^\s]+/g, ' ')
    .replace(/(?:~\/|\/(?!swarm\b|plan\b))[^\s]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const firstClause = s.split(/[。！？!?\n]/).map(x => x.trim()).find(Boolean) || s;
  let cleaned = firstClause
    .replace(/^(?:你好|您好|请问|请帮我|请把|请|帮我|帮忙|我想让你|我想|我想要|你可以|你能|你看一下|看一下|麻烦|能否|能不能|现在|关于|这个|那个)+/g, '')
    .replace(/(?:怎么回事|是什么情况|是干啥的|是什么|怎么办|可以吗|对吗|好吗|行吗|哈|啊|呀|吗|呢|吧)+$/g, '')
    .trim();

  if (slashMatch && !cleaned.includes(slashMatch[1]) && firstClause.includes(slashMatch[1])) {
    cleaned = `${slashMatch[1]} ${cleaned}`.trim();
  }
  if (ghMatch && cleaned.length <= 12 && !cleaned.toLowerCase().includes(ghMatch[1].toLowerCase())) {
    cleaned = `${cleaned} ${ghMatch[1]}`.trim();
  }

  cleaned = normalizeToNounTitle(cleaned);
  if (cleaned.length < 4 || cleaned.length > 24 || !hasChinese(cleaned)) {
    return '';
  }
  return cleaned;
}

/**
 * Detect when the host-generated English title is empty, too weak, or mismatches user content.
 * @param {string} currentTitle
 * @param {string} userMsg
 * @returns {boolean}
 */
export function isAutoTitleSuspiciousOrWeak(currentTitle, userMsg) {
  const title = String(currentTitle || '').trim();
  const msg = String(userMsg || '').trim();
  if (!title) return true;

  const words = title.split(/\s+/).filter(Boolean);
  const looksSingleFileOrToken =
    words.length === 1 && (/^[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,8}$/.test(title) || title.length <= 14);
  if (looksSingleFileOrToken && hasChinese(msg)) return true;

  const slashMatches = msg.match(/(?:^|[^A-Za-z0-9_])\/([a-z0-9_-]+)/gi) || [];
  for (const rawCmd of slashMatches) {
    const cmd = rawCmd.replace(/^[^/]*\//, '').toLowerCase();
    if (cmd === 'swarm' && /\bdocker\b/i.test(title) && !/\bdocker\b/i.test(msg)) {
      return true;
    }
  }
  return false;
}

async function fetchConversationWithWait(conversationId, config, fromHook) {
  if (!fromHook) {
    return callConversationService('GetConversation', { conversationId });
  }
  const delays = [config.initialDelayMs, ...config.retryDelaysMs];
  let lastConv = null;
  for (let i = 0; i < delays.length; i += 1) {
    if (delays[i] > 0) await sleep(delays[i]);
    lastConv = await callConversationService('GetConversation', { conversationId });
    const title = String(lastConv?.annotations?.title || '').trim();
    if (title) return lastConv;
  }
  return lastConv;
}

export async function deriveChineseTitle(conv, context, config) {
  const currentTitle = String(conv.annotations?.title || '').trim();
  const { userMessages, assistantReply } = context;
  const firstUser = userMessages[0] || String(conv.state?.summary || '').trim();

  if (config.ai && userMessages.length > 0) {
    const aiRes = await summarizeTitleWithAi({
      userMessages,
      assistantReply,
      currentTitle,
      aiConfig: config.ai
    });
    if (aiRes.ok && aiRes.text) {
      return { ok: true, text: aiRes.text, engine: 'ai' };
    }
  }

  const intent = extractChineseIntentFromUserMsg(firstUser);
  const weakOrSuspicious = isAutoTitleSuspiciousOrWeak(currentTitle, firstUser);

  if (intent && (weakOrSuspicious || (intent.length <= 18 && firstUser.length <= 45))) {
    return { ok: true, text: intent, engine: 'content' };
  }

  if (currentTitle && shouldTranslateTitle(currentTitle)) {
    const tr = await translateTitle(currentTitle, {
      engine: config.engine,
      targetLang: config.targetLang,
      protectedTerms: config.protectedTerms
    });
    if (tr.ok && !tr.unchanged && tr.text) {
      return { ok: true, text: tr.text, engine: tr.engine };
    }
  }

  if (intent) {
    return { ok: true, text: intent, engine: 'content-fallback' };
  }

  if (firstUser && hasChinese(firstUser)) {
    const fallback = normalizeToNounTitle(
      firstUser
        .replace(/https?:\/\/\S+/gi, '')
        .replace(/[A-Za-z]:\\[^\s]+/g, '')
        .split(/[。！？!?\n]/)[0]
        .slice(0, 24)
    );
    if (fallback && hasChinese(fallback)) {
      return { ok: true, text: fallback, engine: 'summary-fallback' };
    }
  }

  return { ok: false, text: '', engine: '', reason: 'no-chinese-title-derived' };
}

async function processConversation(conversationOrId, options) {
  const { config, state, dryRun, force, fromHook, transcriptPath } = options;
  const id = typeof conversationOrId === 'string'
    ? conversationOrId
    : String(conversationOrId?.id || '').trim();
  if (!id) {
    return { id: '', action: 'skipped', reason: 'missing-id' };
  }

  const conv = typeof conversationOrId === 'object' && !fromHook
    ? conversationOrId
    : await fetchConversationWithWait(id, config, fromHook);

  if (!conv || !conv.id) {
    return { id, action: 'skipped', reason: 'not-found' };
  }
  if (conv.metadata?.parentConversationId) {
    return { id, action: 'skipped', reason: 'subagent-conversation' };
  }

  const currentTitle = String(conv.annotations?.title || '').trim();
  const tracked = state.items[id];
  if (tracked && !force) {
    if (currentTitle === tracked.translatedTitle) {
      return { id, action: 'skipped', reason: 'already-translated', title: currentTitle };
    }
    if (currentTitle && currentTitle !== tracked.originalTitle && currentTitle !== tracked.translatedTitle) {
      return { id, action: 'skipped', reason: 'user-renamed', title: currentTitle };
    }
  }

  if (currentTitle && hasChinese(currentTitle) && !force) {
    return { id, action: 'skipped', reason: 'already-chinese', title: currentTitle };
  }

  const context = readConversationContext(id, transcriptPath);
  if (!currentTitle && context.userMessages.length === 0 && !conv.state?.summary) {
    return { id, action: 'skipped', reason: 'empty-title-and-context' };
  }

  const derived = await deriveChineseTitle(conv, context, config);
  if (!derived.ok || !derived.text) {
    return {
      id,
      action: 'skipped',
      reason: derived.reason || 'unchanged-or-brand',
      title: currentTitle
    };
  }

  if (dryRun) {
    return {
      id,
      action: 'would-translate',
      originalTitle: currentTitle,
      translatedTitle: derived.text,
      engine: derived.engine
    };
  }

  await callConversationService('UpdateConversation', {
    conversationId: id,
    annotations: { title: derived.text }
  });

  state.items[id] = {
    originalTitle: tracked?.originalTitle ?? currentTitle,
    translatedTitle: derived.text,
    engine: derived.engine,
    updatedAt: new Date().toISOString()
  };
  saveState(state);

  return {
    id,
    action: 'translated',
    originalTitle: state.items[id].originalTitle,
    translatedTitle: derived.text,
    engine: derived.engine
  };
}

async function applyTitlesFromFile(filePath, { state, dryRun }) {
  const raw = JSON.parse(readFileSync(filePath, 'utf8'));
  const entries = Object.entries(raw || {});
  const results = [];
  for (const [id, newTitle] of entries) {
    const cleanNew = cleanTranslatedTitle(newTitle);
    if (!cleanNew) {
      results.push({ id, action: 'skipped', reason: 'empty-target-title' });
      continue;
    }
    const conv = await callConversationService('GetConversation', { conversationId: id }).catch(() => null);
    if (!conv || !conv.id) {
      results.push({ id, action: 'skipped', reason: 'not-found' });
      continue;
    }
    const currentTitle = String(conv.annotations?.title || '').trim();
    const tracked = state.items[id];
    const originalTitle = tracked?.originalTitle ?? currentTitle;

    if (dryRun) {
      results.push({ id, action: 'would-apply', originalTitle, translatedTitle: cleanNew });
      continue;
    }

    await callConversationService('UpdateConversation', {
      conversationId: id,
      annotations: { title: cleanNew }
    });
    state.items[id] = {
      originalTitle,
      translatedTitle: cleanNew,
      engine: 'content-curated',
      updatedAt: new Date().toISOString()
    };
    saveState(state);
    results.push({ id, action: 'applied', originalTitle, translatedTitle: cleanNew });
    await sleep(80);
  }
  return results;
}

async function restoreConversation(id, { state, dryRun, force }) {
  const tracked = state.items[id];
  if (!tracked) {
    return { id, action: 'skipped', reason: 'not-tracked' };
  }
  const conv = await callConversationService('GetConversation', { conversationId: id }).catch(() => null);
  if (!conv) {
    return { id, action: 'skipped', reason: 'not-found' };
  }
  const currentTitle = String(conv.annotations?.title || '').trim();
  if (currentTitle && currentTitle !== tracked.translatedTitle && !force) {
    return {
      id,
      action: 'skipped',
      reason: 'title-modified-since-translation',
      currentTitle,
      trackedTranslatedTitle: tracked.translatedTitle
    };
  }
  if (dryRun) {
    return {
      id,
      action: 'would-restore',
      currentTitle,
      originalTitle: tracked.originalTitle
    };
  }
  await callConversationService('UpdateConversation', {
    conversationId: id,
    annotations: { title: tracked.originalTitle }
  });
  delete state.items[id];
  saveState(state);
  return {
    id,
    action: 'restored',
    fromTitle: currentTitle,
    originalTitle: tracked.originalTitle
  };
}

function parseArgs(argv) {
  const args = {
    conversation: '',
    transcript: '',
    applyTitles: '',
    all: false,
    limit: 100,
    includeArchived: false,
    dryRun: false,
    force: false,
    fromHook: false,
    restore: '',
    restoreAll: false,
    status: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--conversation' && argv[i + 1]) args.conversation = argv[++i];
    else if (a === '--transcript' && argv[i + 1]) args.transcript = argv[++i];
    else if (a === '--apply-titles' && argv[i + 1]) args.applyTitles = argv[++i];
    else if (a === '--all') args.all = true;
    else if (a === '--limit' && argv[i + 1]) args.limit = Math.max(1, Math.min(500, Number(argv[++i]) || 100));
    else if (a === '--include-archived') args.includeArchived = true;
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === '--force') args.force = true;
    else if (a === '--from-hook') args.fromHook = true;
    else if (a === '--restore' && argv[i + 1]) args.restore = argv[++i];
    else if (a === '--restore-all') args.restoreAll = true;
    else if (a === '--status') args.status = true;
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const config = loadConfig();
  const state = loadState();
  const paths = getPaths();

  if (args.status) {
    let manifestVersion = '';
    try {
      const pkg = JSON.parse(readFileSync(`${paths.pluginRoot}/plugin.json`, 'utf8'));
      manifestVersion = pkg.version || '';
    } catch {}
    const safeConfig = {
      ...config,
      ai: config.ai ? { baseUrl: config.ai.baseUrl, model: config.ai.model, hasApiKey: Boolean(config.ai.apiKey) } : null
    };
    console.log(JSON.stringify({
      ok: true,
      version: manifestVersion,
      paths,
      config: safeConfig,
      trackedCount: Object.keys(state.items).length,
      trackedItems: state.items,
      recentHookLogs: readRecentLogs(10),
      recentDaemonLogs: readRecentDaemonLogs(15)
    }, null, 2));
    return;
  }

  if (args.applyTitles) {
    const results = await applyTitlesFromFile(args.applyTitles, { state, dryRun: args.dryRun });
    console.log(JSON.stringify({ ok: true, dryRun: args.dryRun, total: results.length, results }, null, 2));
    return;
  }

  if (args.restore) {
    const res = await restoreConversation(args.restore, { state, dryRun: args.dryRun, force: args.force });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (args.restoreAll) {
    const ids = Object.keys(state.items);
    const results = [];
    for (const id of ids) {
      const res = await restoreConversation(id, { state, dryRun: args.dryRun, force: args.force });
      results.push(res);
      await sleep(120);
    }
    console.log(JSON.stringify({ ok: true, dryRun: args.dryRun, total: ids.length, results }, null, 2));
    return;
  }

  if (args.all) {
    const list = await listAllConversations(args.limit, args.includeArchived);
    const results = [];
    for (const conv of list) {
      const res = await processConversation(conv, {
        config,
        state,
        dryRun: args.dryRun,
        force: args.force,
        fromHook: false,
        transcriptPath: ''
      });
      results.push(res);
      if (res.action === 'translated' || res.action === 'would-translate') {
        await sleep(120);
      }
    }
    const summary = results.reduce((acc, r) => {
      acc[r.action] = (acc[r.action] || 0) + 1;
      return acc;
    }, {});
    console.log(JSON.stringify({ ok: true, dryRun: args.dryRun, summary, results }, null, 2));
    return;
  }

  if (args.conversation) {
    const res = await processConversation(args.conversation, {
      config,
      state,
      dryRun: args.dryRun,
      force: args.force,
      fromHook: args.fromHook,
      transcriptPath: args.transcript
    });
    if (args.fromHook) {
      appendLog({ event: 'WorkerDone', ...res });
    }
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  console.error(
    'Usage: node translate-title.mjs [--status | --conversation <id> | --all [--limit 100] [--include-archived] [--dry-run] | --restore <id> | --restore-all]'
  );
  process.exitCode = 1;
}

const isDirectEntry = (() => {
  if (!process.argv[1]) return false;
  const norm = p => {
    let resolved = resolve(p);
    try { resolved = realpathSync(resolved); } catch {}
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  return norm(fileURLToPath(import.meta.url)) === norm(process.argv[1]);
})();

if (isDirectEntry) {
  main().catch(err => {
    const message = err?.message || String(err);
    if (process.argv.includes('--from-hook')) {
      appendLog({ event: 'WorkerError', error: message });
    }
    console.error(JSON.stringify({ ok: false, error: message }));
    process.exitCode = 1;
  });
}
