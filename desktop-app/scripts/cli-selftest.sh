#!/bin/bash
# CLI 通道自检：起一台 mock 桥，逐个子命令断言「打到哪个路由/带什么参数/退出码对不对」。
# 这是非平凡逻辑（鉴权头、参数拼装、配置值类型转换）的可运行检查。
set -uo pipefail
cd "$(dirname "$0")/../.."
INFO="${TMPDIR:-/tmp}/bossclaw-cli-selftest-$$.json"
rm -f "$INFO"
MOCK_TOKEN=mock-token node desktop-app/scripts/mock-bridge.mjs "$INFO" & MOCK=$!
for _ in $(seq 1 100); do [ -s "$INFO" ] && grep -q token "$INFO" && break; sleep 0.05; done
export BOSSCLAW_CONTROL_BRIDGE_FILE="$INFO"
pass=0; fail=0
ck() { # ck <名字> <期望包含> <实际>
  if [[ "$3" == *"$2"* ]]; then pass=$((pass+1)); else fail=$((fail+1)); printf '  ✗ %s\n    期望包含: %s\n    实际: %s\n' "$1" "$2" "$3"; fi
}
ck "status 读 /health"        '"ok":true'                 "$(./bossclaw status)"
ck "state 读 pendingTotal"    '"pendingTotal":7'          "$(./bossclaw state)"
ck "deliver start 参数透传"    '"action":"autochatStart"'  "$(./bossclaw deliver start '{"maxCount":2}')"
ck "deliver start 带 maxCount" '"maxCount":2'             "$(./bossclaw deliver start '{"maxCount":2}')"
ck "deliver stop"             '"autochatStop"'            "$(./bossclaw deliver stop)"
ck "watch on"                 '"on":true'                 "$(./bossclaw watch on)"
ck "watch status"             '"autochatWatch"'           "$(./bossclaw watch status)"
ck "patrol"                   '"engineStatus"'            "$(./bossclaw patrol)"
ck "collect 默认按钮"          '采集'                      "$(./bossclaw collect)"
# collect 必须走 runtime 的 collect 动作（带 waitMs 核验），不能再是裸 uiClick —— 否则又回到「点击成功=采集成功」
ck "collect 走 collect 动作"    '"action": "collect"'       "$(./bossclaw collect 搜索采集 1000)"
ck "collect 传按钮名"           '"label": "搜索采集"'        "$(./bossclaw collect 搜索采集 1000)"
ck "collect 传 waitMs"          '"waitMs": 1000'             "$(./bossclaw collect 搜索采集 1000)"
ck "logs 条数"                '"maxLogs":5'               "$(./bossclaw logs 5)"
ck "config get"               '"executionMode": "review"' "$(./bossclaw config get)"
ck "config set 数字转 number"  '"maxActionsPerMinute": 30'  "$(./bossclaw config set maxActionsPerMinute 30)"
ck "config set 布尔"           '"chatWatch": true'          "$(./bossclaw config set chatWatch true)"
# D-1：mcp-config 必须吐可直接粘贴的片段（指向打包内启动器，且带 userData）
ck "mcp-config 输出 mcpServers" '"mcpServers"'           "$(./bossclaw mcp-config)"
ck "mcp-config 指向启动器"       'bossclaw-mcp.sh'        "$(./bossclaw mcp-config)"
ck "mcp-config 带 BOSSCLAW_USERDATA" 'BOSSCLAW_USERDATA' "$(./bossclaw mcp-config)"
ck "mcp-config 是合法 JSON"      '"command"'              "$(./bossclaw mcp-config | python3 -c 'import json,sys;print(json.dumps(json.load(sys.stdin)))' 2>/dev/null)"
# 第23轮：doctor / mode（放开控制桥后新增的两个子命令）
ck "doctor 打 doctor 动作"     '"action": "doctor"'        "$(./bossclaw doctor)"
ck "mode review 不打 confirm"  '"mode":"review"'          "$(./bossclaw mode review)"
out_auto="$(./bossclaw mode auto --reason '自检显式授权')"
ck "mode auto 带 confirm"      '"confirm":true'           "$out_auto"
ck "mode auto 带 reason"       '自检显式授权'               "$out_auto"
./bossclaw mode bogus 2>/dev/null; [ $? -eq 3 ] && pass=$((pass+1)) || { fail=$((fail+1)); echo "  ✗ mode 非法值应退 3"; }
./bossclaw deliver 2>/dev/null; [ $? -eq 3 ] && pass=$((pass+1)) || { fail=$((fail+1)); echo "  ✗ 缺参数应退 3"; }
# .env 快路径：与 info 文件等价
printf 'BOSSCLAW_CONTROL_PORT=%s\nBOSSCLAW_CONTROL_TOKEN=%s\n' "$(python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['port'])" "$INFO")" "mock-token" > "$INFO.env"
ck ".env 快路径可用" '"ok":true' "$(./bossclaw status)"
ck ".env 路径得到 pendingTotal" '"pendingTotal":7' "$(./bossclaw state)"
# 坏 token 必须被拒（非 200 且不是 ok:true）
PORTF="$(python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['port'])" "$INFO")"
out=$(BOSSCLAW_CONTROL_PORT="$PORTF" BOSSCLAW_CONTROL_TOKEN=wrong ./bossclaw state || true)
[[ "$out" == *'"ok":false'* ]] && pass=$((pass+1)) || { fail=$((fail+1)); echo "  ✗ 坏 token 应被拒：$out"; }
rm -f "$INFO.env"
kill $MOCK 2>/dev/null
rm -f "$INFO"
echo "CLI 自检：通过 $pass / 失败 $fail"
[ "$fail" -eq 0 ]
