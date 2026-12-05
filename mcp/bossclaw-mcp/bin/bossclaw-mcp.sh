#!/bin/sh
# bossclaw-mcp.sh —— MCP stdio 服务启动器（打包版免装 Node）
#
# 打包版自带 Electron（内置 Node），用 ELECTRON_RUN_AS_NODE=1 以 node 模式执行 .mjs，
# 因此用户机器上不需要另外装 Node.js。开发环境没有安装版时回落系统 node。
#
# 环境变量：
#   BOSSCLAW_APP_BIN   显式指定打包后的 Electron 可执行文件
#   BOSSCLAW_USERDATA  覆盖 userData 目录（一般由 .mcp.json 的 env 传入）
set -e
DIR=$(cd "$(dirname "$0")" && pwd)
ENTRY="$DIR/bossclaw-mcp.mjs"

APP_BIN="${BOSSCLAW_APP_BIN:-}"
if [ -z "$APP_BIN" ]; then
  for c in "/Applications/BossClaw.app/Contents/MacOS/BossClaw" \
           "$HOME/Applications/BossClaw.app/Contents/MacOS/BossClaw" \
           "/Applications/BossClaw/BossClaw.exe"; do
    if [ -x "$c" ]; then APP_BIN="$c"; break; fi
  done
fi

if [ -n "$APP_BIN" ] && [ -x "$APP_BIN" ]; then
  ELECTRON_RUN_AS_NODE=1 exec "$APP_BIN" "$ENTRY" "$@"
fi
exec node "$ENTRY" "$@"
