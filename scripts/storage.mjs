import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = resolve(SCRIPT_DIR, '..');

export const DEFAULT_CONFIG = {
  enabled: true,
  engine: 'edge',
  targetLang: 'zh-CN',
  initialDelayMs: 1200,
  retryDelaysMs: [2500, 4500],
  pollIntervalMs: 4000,
  protectedTerms: [],
  ai: null
};

const MAX_LOG_LINES = 250;

/**
 * Resolve persistent data directory (prefers PLUGIN_DATA, else standard Antigravity plugin_data).
 * @returns {string}
 */
export function getDataDir() {
  const envData = String(process.env.PLUGIN_DATA || '').trim();
  if (envData) return resolve(envData);
  return join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-zh-title');
}

export function getPaths() {
  const dataDir = getDataDir();
  return {
    pluginRoot: PLUGIN_ROOT,
    dataDir,
    configPath: join(dataDir, 'config.json'),
    statePath: join(dataDir, 'state.json'),
    logPath: join(dataDir, 'hook.log'),
    daemonLogPath: join(dataDir, 'daemon.log'),
    pendingPath: join(dataDir, 'pending.json'),
    pidPath: join(dataDir, 'daemon.pid')
  };
}

function ensureDataDir() {
  const { dataDir } = getPaths();
  mkdirSync(dataDir, { recursive: true });
  return dataDir;
}

function readJsonFile(filePath) {
  if (!existsSync(filePath)) return null;
  try {
    const raw = readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function atomicWriteJson(filePath, data) {
  ensureDataDir();
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  renameSync(tmpPath, filePath);
}

/**
 * Load effective plugin config merged with defaults.
 * @returns {typeof DEFAULT_CONFIG}
 */
export function loadConfig() {
  const { configPath } = getPaths();
  const raw = readJsonFile(configPath);
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_CONFIG,
      retryDelaysMs: [...DEFAULT_CONFIG.retryDelaysMs],
      protectedTerms: []
    };
  }
  const retryDelaysMs = Array.isArray(raw.retryDelaysMs)
    ? raw.retryDelaysMs.map(n => Number(n)).filter(n => Number.isFinite(n) && n >= 0)
    : [...DEFAULT_CONFIG.retryDelaysMs];
  const protectedTerms = Array.isArray(raw.protectedTerms)
    ? raw.protectedTerms.map(t => String(t || '').trim()).filter(Boolean)
    : [];
  const aiRaw = raw.ai && typeof raw.ai === 'object' ? raw.ai : null;
  const ai = aiRaw && aiRaw.baseUrl && aiRaw.apiKey && aiRaw.model
    ? {
        baseUrl: String(aiRaw.baseUrl).trim(),
        apiKey: String(aiRaw.apiKey).trim(),
        model: String(aiRaw.model).trim()
      }
    : null;
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_CONFIG.enabled,
    engine: raw.engine === 'google-gtx' ? 'google-gtx' : DEFAULT_CONFIG.engine,
    targetLang: typeof raw.targetLang === 'string' && raw.targetLang.trim()
      ? raw.targetLang.trim()
      : DEFAULT_CONFIG.targetLang,
    initialDelayMs: Number.isFinite(Number(raw.initialDelayMs)) && Number(raw.initialDelayMs) >= 0
      ? Number(raw.initialDelayMs)
      : DEFAULT_CONFIG.initialDelayMs,
    retryDelaysMs: retryDelaysMs.length > 0 ? retryDelaysMs : [...DEFAULT_CONFIG.retryDelaysMs],
    pollIntervalMs: Number.isFinite(Number(raw.pollIntervalMs)) && Number(raw.pollIntervalMs) >= 1500
      ? Number(raw.pollIntervalMs)
      : DEFAULT_CONFIG.pollIntervalMs,
    protectedTerms,
    ai
  };
}

/**
 * Load tracked conversation title translations.
 * @returns {{version: number, items: Record<string, {originalTitle: string, translatedTitle: string, engine: string, updatedAt: string}>}}
 */
export function loadState() {
  const { statePath } = getPaths();
  const raw = readJsonFile(statePath);
  if (!raw || typeof raw !== 'object' || typeof raw.items !== 'object' || !raw.items) {
    return { version: 1, items: {} };
  }
  return {
    version: 1,
    items: { ...raw.items }
  };
}

/**
 * Save tracked conversation title translations atomically.
 * @param {{version: number, items: Record<string, any>}} state
 */
export function saveState(state) {
  const { statePath } = getPaths();
  atomicWriteJson(statePath, {
    version: 1,
    items: state?.items && typeof state.items === 'object' ? state.items : {}
  });
}

/**
 * Record a conversation ID triggered by Stop hook for immediate pickup by the Sidecar daemon.
 * @param {{conversationId: string, transcriptPath?: string}} info
 */
export function recordPendingTrigger({ conversationId, transcriptPath = '' }) {
  const id = String(conversationId || '').trim();
  if (!id) return;
  const { pendingPath } = getPaths();
  const cur = readJsonFile(pendingPath);
  const items = cur && typeof cur.items === 'object' && cur.items ? { ...cur.items } : {};
  items[id] = {
    conversationId: id,
    transcriptPath: String(transcriptPath || '').trim(),
    ts: Date.now()
  };
  const cutoff = Date.now() - 10 * 60 * 1000;
  for (const [k, v] of Object.entries(items)) {
    if (!v || Number(v.ts) < cutoff) delete items[k];
  }
  atomicWriteJson(pendingPath, { version: 1, items });
}

/**
 * Read and clear pending hook trigger entries.
 * @returns {Array<{conversationId: string, transcriptPath: string, ts: number}>}
 */
export function consumePendingTriggers() {
  const { pendingPath } = getPaths();
  const cur = readJsonFile(pendingPath);
  const items = cur && typeof cur.items === 'object' && cur.items ? cur.items : {};
  const list = Object.values(items).filter(v => v && v.conversationId);
  if (list.length > 0) {
    try {
      atomicWriteJson(pendingPath, { version: 1, items: {} });
    } catch {}
  }
  return list;
}

function appendNdjson(filePath, entry) {
  try {
    ensureDataDir();
    const safeEntry = {
      ts: new Date().toISOString(),
      ...entry
    };
    delete safeEntry.csrfToken;
    delete safeEntry.token;
    delete safeEntry.apiKey;
    const line = JSON.stringify(safeEntry);
    let lines = [];
    if (existsSync(filePath)) {
      const content = readFileSync(filePath, 'utf8');
      lines = content.split(/\r?\n/).filter(Boolean);
    }
    lines.push(line);
    if (lines.length > MAX_LOG_LINES) {
      lines = lines.slice(lines.length - MAX_LOG_LINES);
    }
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmpPath, lines.join('\n') + '\n', 'utf8');
    renameSync(tmpPath, filePath);
  } catch {
    // Logging must never crash execution
  }
}

export function appendLog(entry) {
  appendNdjson(getPaths().logPath, entry);
}

export function appendDaemonLog(entry) {
  appendNdjson(getPaths().daemonLogPath, entry);
}

function readRecentNdjson(filePath, limit = 10) {
  if (!existsSync(filePath)) return [];
  try {
    const lines = readFileSync(filePath, 'utf8').split(/\r?\n/).filter(Boolean);
    return lines.slice(-Math.max(1, limit)).map(line => {
      try {
        return JSON.parse(line);
      } catch {
        return line;
      }
    });
  } catch {
    return [];
  }
}

export function readRecentLogs(limit = 10) {
  return readRecentNdjson(getPaths().logPath, limit);
}

export function readRecentDaemonLogs(limit = 15) {
  return readRecentNdjson(getPaths().daemonLogPath, limit);
}
