#!/bin/bash
# BossClaw macOS 启动器 —— 对应 Windows 的 start-bossclaw.cmd
#
#   ./start-bossclaw.command              启动，并开启本地控制桥（MCP / agent 可用）
#   ./start-bossclaw.command --no-agent   启动，但不开控制桥
#
# 为什么要它：MCP 的 bossclaw_app_start 需要「带 --control-bridge 启动安装版」，
# 而 macOS 上直接双击 .app 永远走默认关闭分支，桥不开 → MCP 只能看见应用、改不动。
set -eo pipefail

APP="${BOSSCLAW_APP:-/Applications/BossClaw.app/Contents/MacOS/BossClaw}"
[ -x "$APP" ] || APP="$HOME/Applications/BossClaw.app/Contents/MacOS/BossClaw"
if [ ! -x "$APP" ]; then
  echo "找不到 BossClaw.app（可用 BOSSCLAW_APP=/path/to/BossClaw 指定）" >&2
  exit 1
fi

# 沙箱 / IDE / 本 harness 常注入这些变量：留着会让 Electron 退化成 node 模式，
# 报 `bad option: --control-bridge` 然后静默退出。
unset ELECTRON_RUN_AS_NODE NODE_OPTIONS PYTHONPATH

ARGS=()
# 无 GPU / 沙箱 / CI / SSH 里启动时加 BOSSCLAW_NO_GPU=1（否则 Electron 会以 GPU 进程崩溃退出）
[ "${BOSSCLAW_NO_GPU:-0}" = "1" ] && ARGS+=(--no-sandbox --disable-gpu)
case " $* " in
  *" --no-agent "*) : ;;                                   # 显式关闭
  *) ARGS+=(--control-bridge); export BOSSCLAW_CONTROL=1 ;;
esac

# 安装版里 package.json 的 build.asarUnpack 缺 bridge/**，打包后 OpenClaw 桥（18765）
# spawn 的是 asar 内路径，起不来 → 设置页永远「未连接」。这里用仓库里的 server.cjs 补一个。
# 端口已占用则不重复起（重新打包后就由应用自己拉）。
BRIDGE="$(cd "$(dirname "$0")" && pwd)/desktop-app/bridge/server.cjs"
if [ -f "$BRIDGE" ] && command -v node >/dev/null 2>&1 \
   && ! (exec 3<>/dev/tcp/127.0.0.1/18765) 2>/dev/null; then
  nohup node "$BRIDGE" > /tmp/bossclaw-openclaw-bridge.log 2>&1 &
  echo "OpenClaw 桥已在 18765 后台启动（日志 /tmp/bossclaw-openclaw-bridge.log）"
fi

exec "$APP" "${ARGS[@]}" "$@"
