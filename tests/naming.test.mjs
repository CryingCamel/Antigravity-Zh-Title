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
  const { masked, tokens } = maskProtectedTerms('Antigravity and MyCustomApp with GitHub', ['MyCustomApp']);
  assert.doesNotMatch(masked, /Antigravity|MyCustomApp|GitHub/);
  const restored = unmaskProtectedTerms(masked.replace('and', '与').replace('with', '及'), tokens);
  assert.equal(cleanTranslatedTitle(restored), 'Antigravity 与 MyCustomApp 及 GitHub');
});

test('normalizeToNounTitle strips leading verbs and trailing generic suffixes', () => {
  assert.equal(normalizeToNounTitle('安装 Agy Powertools 插件'), 'Agy Powertools 插件');
  assert.equal(normalizeToNounTitle('Agy Powertools 插件安装'), 'Agy Powertools 插件');
  assert.equal(normalizeToNounTitle('电脑全方位优化方案'), '电脑全方位优化');
  assert.equal(normalizeToNounTitle('排查 Codex 持续重连问题'), 'Codex 持续重连');
  assert.equal(normalizeToNounTitle('如何配置 FlClash 拦截 Antigravity 遥测'), 'FlClash 拦截 Antigravity 遥测');
  assert.equal(normalizeToNounTitle('提示缓存命中率分析'), '提示缓存命中率');
});

test('content heuristics catch slash-command misclassifications and bare file titles', () => {
  assert.equal(isAutoTitleSuspiciousOrWeak('Docker Swarm Introduction', '这个/swarm是干啥的'), true);
  assert.equal(isAutoTitleSuspiciousOrWeak('Gemini.md', '把全局配置迁移到新目录'), true);
  assert.equal(isAutoTitleSuspiciousOrWeak('', '你好'), true);
  assert.equal(extractChineseIntentFromUserMsg('这个/swarm是干啥的'), 'Antigravity /swarm 命令');
  assert.equal(hasChinese(extractChineseIntentFromUserMsg('这个/swarm是干啥的')), true);
});
