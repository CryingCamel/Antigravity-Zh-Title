const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
const EDGE_TRANSLATE_URL = 'https://edge.microsoft.com/translate/translatetext';
const GOOGLE_GTX_URL = 'https://translate.googleapis.com/translate_a/single';

const CHINESE_RE = /[\u4e00-\u9fff]/;
const LATIN_RE = /[A-Za-z]/;
const ONLY_SYMBOLS_OR_NUMBERS_RE = /^[\d\s.,:%$€£¥#+\-/\\*=()[\]{}<>_|~`!?'"@^&]+$/;
const URL_OR_PATH_RE = /^(?:(?:https?|file):\/\/\S+|[A-Za-z]:[\\/]\S+|(?:~\/|\.\.?\/|\/)\S+)$/i;

const DEFAULT_PROTECTED_TERMS = [
  'Antigravity Context Viewer',
  'DeepSeek Harness',
  'Obsidian Prism',
  'Agy Powertools',
  'Pixel Paper',
  'Antigravity',
  'JavaScript',
  'TypeScript',
  'PowerShell',
  'Powertools',
  'Agy-Fast',
  'DeepSeek',
  'ChatGPT',
  'Windows',
  'Android',
  'Node.js',
  'GitHub',
  'Claude',
  'Gemini',
  'Docker',
  'Python',
  'SQLite',
  'Skills',
  'Tokens',
  'VS Code',
  '/swarm',
  '/plan',
  'macOS',
  'Linux',
  'Steam',
  'Codex',
  'Skill',
  'Agent',
  'Hooks',
  'Plugin',
  'Token',
  'JSONL',
  'WSL2',
  'Hook',
  'CDP',
  'MCP',
  'SSH',
  'API',
  'CLI',
  'URL',
  'Git'
];

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildProtectedTermList(extraTerms = []) {
  const seen = new Set();
  const merged = [];
  for (const raw of [...(Array.isArray(extraTerms) ? extraTerms : []), ...DEFAULT_PROTECTED_TERMS]) {
    const term = String(raw || '').trim();
    if (!term) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(term);
  }
  return merged.sort((a, b) => b.length - a.length);
}

/**
 * Check whether text contains at least one CJK Unified Ideograph.
 * @param {string} text
 * @returns {boolean}
 */
export function hasChinese(text) {
  return CHINESE_RE.test(String(text || ''));
}

/**
 * Determine whether a conversation title needs Chinese naming/translation.
 * @param {string} title
 * @returns {boolean}
 */
export function shouldTranslateTitle(title) {
  const s = String(title || '').trim();
  if (!s) return false;
  if (hasChinese(s)) return false;
  if (!LATIN_RE.test(s)) return false;
  if (ONLY_SYMBOLS_OR_NUMBERS_RE.test(s)) return false;
  if (URL_OR_PATH_RE.test(s)) return false;
  return true;
}

/**
 * Mask proper nouns before machine translation so they keep canonical English names.
 * @param {string} text
 * @param {string[]} [extraTerms=[]]
 * @returns {{masked: string, tokens: string[]}}
 */
export function maskProtectedTerms(text, extraTerms = []) {
  let masked = String(text || '');
  const tokens = [];
  const terms = buildProtectedTermList(extraTerms);
  for (const term of terms) {
    const isSlash = term.startsWith('/');
    const pattern = isSlash
      ? `(^|\\s)(${escapeRegex(term)})(?=$|\\s|[^A-Za-z0-9_-])`
      : `(?<![A-Za-z0-9])${escapeRegex(term)}(?![A-Za-z0-9])`;
    const re = new RegExp(pattern, 'gi');
    masked = masked.replace(re, (...args) => {
      if (isSlash) {
        const prefix = args[1];
        const idx = tokens.length;
        tokens.push(term);
        return `${prefix}[[AGYTERM${idx}]]`;
      }
      const idx = tokens.length;
      tokens.push(term);
      return `[[AGYTERM${idx}]]`;
    });
  }
  return { masked, tokens };
}

/**
 * Restore masked proper nouns after translation, tolerating whitespace added by MT engines.
 * @param {string} text
 * @param {string[]} tokens
 * @returns {string}
 */
export function unmaskProtectedTerms(text, tokens) {
  if (!Array.isArray(tokens) || tokens.length === 0) return String(text || '');
  let out = String(text || '');
  for (let i = 0; i < tokens.length; i += 1) {
    const re = new RegExp(`\\[\\s*\\[\\s*AGYTERM\\s*${i}\\s*\\]\\s*\\]`, 'gi');
    out = out.replace(re, tokens[i]);
  }
  return out;
}

/**
 * Normalize spacing, punctuation, and length of a Chinese conversation title.
 * @param {string} text
 * @returns {string}
 */
export function cleanTranslatedTitle(text) {
  let s = String(text || '').replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const pairs = [
    ['"', '"'],
    ["'", "'"],
    ['“', '”'],
    ['‘', '’'],
    ['「', '」'],
    ['『', '』']
  ];
  for (const [open, close] of pairs) {
    if (s.length >= 2 && s.startsWith(open) && s.endsWith(close)) {
      s = s.slice(open.length, s.length - close.length).trim();
    }
  }
  s = s
    .replace(/Google\s+Antigravity/gi, 'Antigravity')
    .replace(/([\u4e00-\u9fff])([A-Za-z0-9/])/g, '$1 $2')
    .replace(/([A-Za-z0-9])([\u4e00-\u9fff])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .replace(/[。.，,；;：:？?！!]+$/g, '')
    .trim();
  if (s.length > 48) {
    s = s.slice(0, 48).trim();
  }
  return s;
}

const LEADING_FILLER_PREFIXES = [
  '如何',
  '怎么',
  '关于',
  '使用',
  '通过',
  '了解',
  '介绍',
  '查看',
  '查询'
];

const LEADING_ACTION_VERBS = [
  '下载并安装',
  '下载安装',
  '安装并配置',
  '安装与配置',
  '排查并解决',
  '排查并修复',
  '检查',
  '排查',
  '解决',
  '修复',
  '调试',
  '下载',
  '安装',
  '制作',
  '创建',
  '开发',
  '编写',
  '配置',
  '设置',
  '迁移',
  '更改',
  '修改',
  '调整',
  '优化',
  '清理'
];

const TRAILING_NOISE_SUFFIXES = [
  '安装配置',
  '排查修复',
  '分析报告',
  '检查结果',
  '使用说明',
  '命令说明',
  '功能说明',
  '下载安装',
  '安装',
  '下载',
  '排查',
  '分析',
  '方案',
  '规划',
  '计划',
  '指南',
  '说明',
  '介绍',
  '检查',
  '咨询',
  '报告',
  '问题',
  '调整',
  '迁移',
  '步骤',
  '项目'
];

/**
 * Normalize a Chinese title into a concise core noun phrase without leading verbs or trailing generic suffixes.
 * @param {string} text
 * @returns {string}
 */
export function normalizeToNounTitle(text) {
  let s = cleanTranslatedTitle(text);
  if (!s) return '';

  const withoutGh = s.replace(/\bGitHub\s*项目\s+/gi, '').replace(/\s+GitHub\s*项目\b/gi, '').trim();
  if (withoutGh.length >= 4 && hasChinese(withoutGh)) {
    s = withoutGh;
  }

  for (const filler of LEADING_FILLER_PREFIXES) {
    if (s.startsWith(filler)) {
      const rest = s.slice(filler.length).trim();
      if (rest.length >= 4 && hasChinese(rest)) {
        s = rest;
        break;
      }
    }
  }

  for (const verb of LEADING_ACTION_VERBS) {
    if (s.startsWith(verb)) {
      const rest = s.slice(verb.length).trim();
      if (rest.length >= 4 && hasChinese(rest)) {
        s = rest;
        break;
      }
    }
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const suffix of TRAILING_NOISE_SUFFIXES) {
      if (s.endsWith(suffix)) {
        const rest = s.slice(0, s.length - suffix.length).trim();
        if (rest.length >= 4 && hasChinese(rest)) {
          s = rest;
          changed = true;
          break;
        }
      }
    }
  }

  s = cleanTranslatedTitle(s);
  if (s.length > 36) {
    s = s.slice(0, 36).trim();
  }
  return s;
}

function mapEdgeTarget(targetLang) {
  const raw = String(targetLang || 'zh-CN').toLowerCase();
  if (raw === 'zh-tw' || raw === 'zh-hant') return 'zh-Hant';
  return 'zh-Hans';
}

function mapGoogleTarget(targetLang) {
  const raw = String(targetLang || 'zh-CN').toLowerCase();
  if (raw === 'zh-tw' || raw === 'zh-hant') return 'zh-TW';
  return 'zh-CN';
}

export async function translateEdge(text, targetLang = 'zh-Hans', timeoutMs = 6000) {
  const to = mapEdgeTarget(targetLang);
  const url = `${EDGE_TRANSLATE_URL}?from=&to=${encodeURIComponent(to)}&isEnterpriseClient=false`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': DEFAULT_UA
    },
    body: JSON.stringify([String(text || '')]),
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) {
    throw new Error(`Edge translate HTTP ${res.status}`);
  }
  const data = await res.json();
  let out = '';
  if (Array.isArray(data)) {
    if (typeof data[0] === 'string') {
      out = data[0];
    } else if (typeof data[0]?.translations?.[0]?.text === 'string') {
      out = data[0].translations[0].text;
    }
  }
  if (!out) {
    throw new Error('Edge translate returned unexpected payload');
  }
  return out;
}

export async function translateGoogleGtx(text, targetLang = 'zh-CN', timeoutMs = 6000) {
  const tl = mapGoogleTarget(targetLang);
  const url = `${GOOGLE_GTX_URL}?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      'User-Agent': DEFAULT_UA
    },
    body: `q=${encodeURIComponent(String(text || ''))}`,
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) {
    throw new Error(`Google GTX translate HTTP ${res.status}`);
  }
  const data = await res.json();
  if (!Array.isArray(data?.[0])) {
    throw new Error('Google GTX translate returned unexpected payload');
  }
  let out = '';
  for (const seg of data[0]) {
    if (Array.isArray(seg) && typeof seg[0] === 'string') {
      out += seg[0];
    }
  }
  if (!out) {
    throw new Error('Google GTX translate returned empty text');
  }
  return out;
}

/**
 * Translate a title using primary engine with fallback and proper-noun protection.
 * @param {string} title
 * @param {object} [options]
 * @returns {Promise<{ok: boolean, text: string, engine: string, unchanged: boolean, error?: string}>}
 */
export async function translateTitle(title, options = {}) {
  const source = String(title || '').trim();
  const primary = options.engine === 'google-gtx' ? 'google-gtx' : 'edge';
  const secondary = primary === 'edge' ? 'google-gtx' : 'edge';
  const targetLang = options.targetLang || 'zh-CN';
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 6000;

  const { masked, tokens } = maskProtectedTerms(source, options.protectedTerms);
  const engines = [primary, secondary];
  const errors = [];

  for (const engine of engines) {
    try {
      const raw = engine === 'edge'
        ? await translateEdge(masked, targetLang, timeoutMs)
        : await translateGoogleGtx(masked, targetLang, timeoutMs);
      const unmasked = unmaskProtectedTerms(raw, tokens);
      if (/\[\[?\s*AGYTERM/i.test(unmasked)) {
        errors.push(`${engine}: placeholder leak`);
        continue;
      }
      const cleaned = normalizeToNounTitle(unmasked);
      if (!cleaned) {
        errors.push(`${engine}: empty translation`);
        continue;
      }
      const unchanged =
        cleaned.toLowerCase() === source.toLowerCase() || !hasChinese(cleaned);
      return {
        ok: true,
        text: cleaned,
        engine,
        unchanged
      };
    } catch (err) {
      errors.push(`${engine}: ${err?.message || String(err)}`);
    }
  }

  return {
    ok: false,
    text: '',
    engine: '',
    unchanged: true,
    error: errors.join('; ')
  };
}

/**
 * Optional OpenAI-compatible AI summarizer when user provides ai config in config.json.
 * @param {object} params
 * @returns {Promise<{ok: boolean, text: string, engine: string, error?: string}>}
 */
export async function summarizeTitleWithAi({
  userMessages = [],
  assistantReply = '',
  currentTitle = '',
  aiConfig = null,
  timeoutMs = 8000
}) {
  const baseUrl = String(aiConfig?.baseUrl || '').trim().replace(/\/+$/, '');
  const apiKey = String(aiConfig?.apiKey || '').trim();
  const model = String(aiConfig?.model || '').trim();
  if (!baseUrl || !apiKey || !model) {
    return { ok: false, text: '', engine: '', error: 'AI config incomplete' };
  }
  if (!/^https?:\/\//i.test(baseUrl)) {
    return { ok: false, text: '', engine: '', error: 'AI baseUrl must use http:// or https://' };
  }

  const snippet = [
    userMessages.length ? `用户提问：\n${userMessages.slice(0, 2).join('\n---\n').slice(0, 800)}` : '',
    assistantReply ? `助手回复摘要：\n${assistantReply.slice(0, 400)}` : '',
    currentTitle ? `现有标题参考：${currentTitle}` : ''
  ].filter(Boolean).join('\n\n');

  if (!snippet) {
    return { ok: false, text: '', engine: '', error: 'Empty conversation context' };
  }

  const endpoint = baseUrl.endsWith('/chat/completions') ? baseUrl : `${baseUrl}/chat/completions`;
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: 48,
        messages: [
          {
            role: 'system',
            content:
              '你是会话标题提炼助手。请使用极简核心名词短语（4到12个字）概括对话主题，核心主体/项目名放最前面（例如“Antigravity 像素伙伴插件”、“Codex 持续重连”、“Obsidian Prism 更新分支冲突”、“电脑全方位优化”）。严禁以“下载/安装/制作/排查/解决/配置/使用/如何/关于”等动词或虚词开头，也严禁在末尾添加“安装/分析/方案/规划/计划/说明/排查/检查/问题/项目”等泛化后缀。保留 Antigravity、GitHub、Codex、Powertools、Obsidian Prism、Docker、Skill、Token 等英文专有名词原文不要机翻。只输出标题本身，不要加引号、句号或任何解释。'
          },
          {
            role: 'user',
            content: snippet
          }
        ]
      }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) {
      throw new Error(`AI HTTP ${res.status}`);
    }
    const data = await res.json();
    const raw = data?.choices?.[0]?.message?.content || '';
    const cleaned = normalizeToNounTitle(raw);
    if (!cleaned || !hasChinese(cleaned)) {
      throw new Error('AI returned invalid Chinese title');
    }
    return { ok: true, text: cleaned, engine: 'ai' };
  } catch (err) {
    const safeMsg = String(err?.message || err).replaceAll(apiKey, '***');
    return { ok: false, text: '', engine: 'ai', error: safeMsg };
  }
}
