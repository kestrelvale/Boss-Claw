#!/bin/bash
# 以「可被 BossClaw 通过 CDP 驱动」的方式启动 ego lite，保留你真实的登录态。
# 用法: ./ego-lite-cdp.sh [端口]   默认 9333
# 说明: 本脚本不会杀你的浏览器；请先自己 ⌘Q 退出 ego lite 再运行。
set -euo pipefail
PORT="${1:-9333}"
EXT="${BOSSCLAW_CAPTCHA_EXT:-/tmp/ac}"
APP="/Applications/ego lite.app/Contents/MacOS/ego lite"

[ -x "$APP" ] || { echo "找不到 ego lite：$APP"; exit 1; }

if pgrep -f "ego lite.app/Contents/MacOS/ego lite" >/dev/null 2>&1; then
  if curl -s --max-time 2 "http://127.0.0.1:$PORT/json/version" >/dev/null 2>&1; then
    echo "✓ 已经开着调试端口，直接可用：http://127.0.0.1:$PORT"
  else
    echo "ego lite 正在运行但没开调试端口。请先 ⌘Q 完全退出，再运行本脚本。"
    exit 1
  fi
else
  ARGS=(--remote-debugging-port="$PORT")
  if [ -d "$EXT" ]; then
    ARGS+=(--load-extension="$EXT" --disable-extensions-except="$EXT")
    echo "→ 同时加载验证码插件：$EXT"
  else
    echo "→ 未找到验证码插件目录 $EXT，只开调试端口"
  fi
  echo "→ 启动 ego lite…"
  "$APP" "${ARGS[@]}" >/dev/null 2>&1 &
  for i in $(seq 1 20); do
    sleep 0.5
    curl -s --max-time 2 "http://127.0.0.1:$PORT/json/version" >/dev/null 2>&1 && break
  done
  curl -s --max-time 3 "http://127.0.0.1:$PORT/json/version" >/dev/null 2>&1 \
    || { echo "启动后仍连不上 CDP，请检查 $PORT 是否被占用"; exit 1; }
  echo "✓ CDP 已就绪 http://127.0.0.1:$PORT"
fi

mkdir -p "$HOME/.bossclaw"
echo "http://127.0.0.1:$PORT" > "$HOME/.bossclaw/cdp-endpoint"
echo "✓ 已写入 ~/.bossclaw/cdp-endpoint —— BossClaw 起浏览器时会直接连它（复用你的登录态）"
