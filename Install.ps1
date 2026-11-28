<#
.SYNOPSIS
  Install Antigravity-Zh-Title (agy-zh-title) into ~/.gemini/config/plugins/agy-zh-title
#>
[CmdletBinding()]
param(
  [string]$PluginDir = (Join-Path $HOME '.gemini\config\plugins\agy-zh-title')
)

$ErrorActionPreference = 'Stop'
$SourceRoot = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw '未检测到 Node.js（需要 >= 22），请先安装 Node.js 后再运行安装脚本。'
}

$nodeVerRaw = (node -v).Trim()
$nodeMajor = [int]($nodeVerRaw -replace '^v(\d+)\..*$', '$1')
if ($nodeMajor -lt 22) {
  throw "当前 Node.js 版本为 $nodeVerRaw，本插件需要 Node.js >= 22（内置 fetch 与 WebSocket）。"
}

Write-Host "正在安装 中文会话标题 (agy-zh-title) 到: $PluginDir" -ForegroundColor Cyan

New-Item -ItemType Directory -Force -Path $PluginDir | Out-Null
foreach ($sub in @('assets', 'scripts', 'sidecars\daemon')) {
  New-Item -ItemType Directory -Force -Path (Join-Path $PluginDir $sub) | Out-Null
}

$files = @(
  'plugin.json',
  'hooks.json',
  'LICENSE',
  'README.md',
  'config.example.json',
  'assets\logo.svg',
  'scripts\on-stop.mjs',
  'scripts\storage.mjs',
  'scripts\translator.mjs',
  'scripts\translate-title.mjs',
  'sidecars\daemon\sidecar.json',
  'sidecars\daemon\main.mjs'
)

foreach ($rel in $files) {
  $src = Join-Path $SourceRoot $rel
  $dst = Join-Path $PluginDir $rel
  if (-not (Test-Path -LiteralPath $src)) {
    throw "缺少安装包文件: $rel"
  }
  Copy-Item -LiteralPath $src -Destination $dst -Force
}

Write-Host ''
Write-Host '安装完成！' -ForegroundColor Green
Write-Host '说明：'
Write-Host '  1. 打开 Antigravity（若客户端已在运行，建议重启或在「插件」页确认「中文会话标题」已启用）。'
Write-Host '  2. 本插件依赖 Antigravity 开启本机 CDP 调试端口（DevToolsActivePort），详见 README。'
Write-Host '  3. 个人状态与日志保存在 ~/.gemini/antigravity/plugin_data/agy-zh-title/，覆盖安装不会丢失还原记录。'
