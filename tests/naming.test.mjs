import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanTranslatedTitle,
  hasChinese,
  maskProtectedTerms,
  normalizeToNounTitle,
  shouldTranslateTitle,
  unmaskProtectedTerms
} from '../scripts/translator.mjs';
import {
  deriveChineseTitle,
  extractChineseIntentFromUserMsg,
  isAutoTitleSuspiciousOrWeak
} from '../scripts/translate-title.mjs';

test('shouldTranslateTitle filters Chinese, empty, paths, and numbers', () => {
  assert.equal(shouldTranslateTitle('Antigravity 中文会话标题'), false);
  assert.equal(shouldTranslateTitle(''), false);
  assert.equal(shouldTranslateTitle('https://github.com/CryingCamel/Antigravity-Zh-Title'), false);
  assert.equal(shouldTranslateTitle('C:\\Users\\demo\\project'), false);
  assert.equal(shouldTranslateTitle('2026-11-28 12:00'), false);
  assert.equal(shouldTranslateTitle('Prompt Cache Hit Rate Analysis'), true);
});

test('proper noun protection preserves canonical casing and custom terms', () => {
  const { masked, tokens } = maskProtectedTerms('DeepSeek Harness and MyCustomApp with GitHub', ['MyCustomApp']);
  assert.doesNotMatch(masked, /DeepSeek Harness|MyCustomApp|GitHub/);
  const restored = unmaskProtectedTerms(masked.replace('and', '与').replace('with', '及'), tokens);
  assert.equal(cleanTranslatedTitle(restored), 'DeepSeek Harness 与 MyCustomApp 及 GitHub');
});

test('normalizeToNounTitle strips leading verbs and trailing generic suffixes', () => {
  assert.equal(normalizeToNounTitle('安装 Agy Powertools 插件'), 'Agy Powertools 插件');
  assert.equal(normalizeToNounTitle('Agy Powertools 插件安装'), 'Agy Powertools 插件');
  assert.equal(normalizeToNounTitle('电脑全方位优化方案'), '电脑全方位优化');
  assert.equal(normalizeToNounTitle('排查 Codex 持续重连问题'), 'Codex 持续重连');
  assert.equal(normalizeToNounTitle('如何配置 FlClash 拦截 Antigravity 遥测'), 'FlClash 拦截 Antigravity 遥测');
  assert.equal(normalizeToNounTitle('提示缓存命中率分析'), '提示缓存命中率');
});

test('content heuristics only override proven slash-command misclassifications', () => {
  assert.equal(isAutoTitleSuspiciousOrWeak('Docker Swarm Introduction', '这个/swarm是干啥的'), true);
  assert.equal(isAutoTitleSuspiciousOrWeak('Stardew Mod Maintenance Update', '/stardew-mod-maintenance 刚有更新模组'), false);
  assert.equal(isAutoTitleSuspiciousOrWeak('', '你是一名资深网络与无线射频诊断工程师'), false);
  assert.equal(extractChineseIntentFromUserMsg('这个/swarm是干啥的'), 'Antigravity /swarm 命令');
  assert.equal(hasChinese(extractChineseIntentFromUserMsg('这个/swarm是干啥的')), true);
});

test('deriveChineseTitle waits when native title is empty instead of racing ahead', async () => {
  const res = await deriveChineseTitle(
    {
      id: 'test-empty',
      annotations: { title: '' },
      state: { summary: '你是一名资深网络与无线射频诊断工程师。请帮我全面排查并优化当前连接的 Wi-Fi 网络。' }
    },
    { userMessages: ['你是一名资深网络与无线射频诊断工程师。请帮我全面排查并优化当前连接的 Wi-Fi 网络。'], assistantReply: '' },
    { engine: 'edge', targetLang: 'zh-CN', protectedTerms: [], ai: null }
  );
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'waiting-for-native-title');
});

test('deriveChineseTitle overrides Docker Swarm misclassification for /swarm', async () => {
  const res = await deriveChineseTitle(
    {
      id: 'test-swarm',
      annotations: { title: 'Docker Swarm Introduction' },
      state: { summary: '这个/swarm是干啥的' }
    },
    { userMessages: ['这个/swarm是干啥的'], assistantReply: '' },
    { engine: 'edge', targetLang: 'zh-CN', protectedTerms: [], ai: null }
  );
  assert.equal(res.ok, true);
  assert.equal(res.text, 'Antigravity /swarm 命令');
  assert.equal(res.engine, 'content');
});
