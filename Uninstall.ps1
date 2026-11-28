<#
.SYNOPSIS
  Uninstall Antigravity-Zh-Title (agy-zh-title)
#>
[CmdletBinding()]
param(
  [switch]$PurgeData,
  [string]$PluginDir = (Join-Path $HOME '.gemini\config\plugins\agy-zh-title')
)

$ErrorActionPreference = 'Stop'
$DataDir = Join-Path $HOME '.gemini\antigravity\plugin_data\agy-zh-title'
$PidFile = Join-Path $DataDir 'daemon.pid'

if (Test-Path -LiteralPath $PidFile) {
  try {
    $dpid = [int](Get-Content -LiteralPath $PidFile -Raw).Trim()
    if ($dpid -gt 0) {
      $proc = Get-Process -Id $dpid -ErrorAction SilentlyContinue
      if ($proc -and $proc.ProcessName -match 'node') {
        Stop-Process -Id $dpid -Force -ErrorAction SilentlyContinue
      }
    }
  } catch {}
}

if (Test-Path -LiteralPath $PluginDir) {
  Remove-Item -LiteralPath $PluginDir -Recurse -Force
  Write-Host "已移除插件目录: $PluginDir" -ForegroundColor Green
} else {
  Write-Host "插件目录不存在，无需清理: $PluginDir" -ForegroundColor Yellow
}

if ($PurgeData) {
  if (Test-Path -LiteralPath $DataDir) {
    Remove-Item -LiteralPath $DataDir -Recurse -Force
    Write-Host "已清除数据与日志目录: $DataDir" -ForegroundColor Green
  }
} else {
  Write-Host "已保留历史标题还原记录与配置: $DataDir（如需一并清除请加 -PurgeData）"
}
