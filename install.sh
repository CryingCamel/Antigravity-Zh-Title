#!/usr/bin/env sh
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
PLUGIN_DIR="${1:-$HOME/.gemini/config/plugins/agy-zh-title}"

if ! command -v node >/dev/null 2>&1; then
  echo "未检测到 Node.js（需要 >= 22），请先安装后再试。" >&2
  exit 1
fi

NODE_MAJOR="$(node -p "parseInt(process.versions.node.split('.')[0], 10)")"
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "当前 Node.js 版本为 $(node -v)，本插件需要 Node.js >= 22。" >&2
  exit 1
fi

echo "正在安装 中文会话标题 (agy-zh-title) 到: $PLUGIN_DIR"
mkdir -p "$PLUGIN_DIR/assets" "$PLUGIN_DIR/scripts" "$PLUGIN_DIR/sidecars/daemon"

for rel in \
  plugin.json \
  hooks.json \
  LICENSE \
  README.md \
  config.example.json \
  assets/logo.svg \
  scripts/on-stop.mjs \
  scripts/storage.mjs \
  scripts/translator.mjs \
  scripts/translate-title.mjs \
  sidecars/daemon/sidecar.json \
  sidecars/daemon/main.mjs
do
  cp -f "$SCRIPT_DIR/$rel" "$PLUGIN_DIR/$rel"
done

echo ""
echo "安装完成！"
echo "1. 打开或重启 Antigravity，在插件页确认「中文会话标题」已启用。"
echo "2. 确保 Antigravity 开启了本机 CDP 调试端口（DevToolsActivePort），详见 README。"
echo "3. 数据与还原记录保存在 ~/.gemini/antigravity/plugin_data/agy-zh-title/。"
