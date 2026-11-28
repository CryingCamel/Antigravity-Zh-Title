#!/usr/bin/env sh
set -eu

PURGE_DATA=0
PLUGIN_DIR="$HOME/.gemini/config/plugins/agy-zh-title"
DATA_DIR="$HOME/.gemini/antigravity/plugin_data/agy-zh-title"

for arg in "$@"; do
  case "$arg" in
    --purge-data) PURGE_DATA=1 ;;
    *) PLUGIN_DIR="$arg" ;;
  esac
done

if [ -f "$DATA_DIR/daemon.pid" ]; then
  DPID="$(tr -d '[:space:]' < "$DATA_DIR/daemon.pid" || true)"
  if [ -n "$DPID" ]; then
    kill "$DPID" 2>/dev/null || true
  fi
fi

if [ -d "$PLUGIN_DIR" ]; then
  rm -rf "$PLUGIN_DIR"
  echo "已移除插件目录: $PLUGIN_DIR"
else
  echo "插件目录不存在，无需清理: $PLUGIN_DIR"
fi

if [ "$PURGE_DATA" -eq 1 ]; then
  if [ -d "$DATA_DIR" ]; then
    rm -rf "$DATA_DIR"
    echo "已清除数据与日志目录: $DATA_DIR"
  fi
else
  echo "已保留还原记录与配置: $DATA_DIR（如需一并删除请加 --purge-data）"
fi
