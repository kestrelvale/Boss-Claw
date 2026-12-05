# ego lite + AutoCaptcha 接入验证（2026-12-06）

**一句话结论**：验证码插件能在 ego lite 里本地识别并自动填（实测 2.6s，7A3K→7a3k）；
BossClaw 已能通过 CDP 直接驱动 ego lite 复用真实登录态；当前卡点是**出口 IP 被限流（code 35）**，
不是指纹、也不是软件版本。

## 1. 结论与证据

| 验证项 | 结果 | 证据 |
|---|---|---|
| ego lite 是 Chromium 且可 CDP 驱动 | ✅ | `/json/version` → `Browser Chrome/158.0.8127.89`，Protocol-Version 1.3，DevTools listening 9333/9334 |
| AutoCaptcha（unpacked）能装进 ego lite | ✅ | targets 出现 `service_worker chrome-extension://fpecajplmgjohkpklmfenlednkdndine/src/background/service-worker.js` |
| 插件本地 OCR 真的能识别并填表 | ✅ | 合成字符验证码 "7A3K"（160×56，带干扰线/噪点/旋转）→ 输入框值 `7a3k`，耗时 **2597ms**，零网络请求 |
| BossClaw 能驱动 ego lite | ✅ | `open_browser(platform='boss')` 走 CDP 打开页面，`title=captcha test`，并经该浏览器请求 BOSS 接口拿到 HTTP 200 |
| BOSS 侧当前状态 | ⚠️ 被限流 | 同一浏览器 → `{"code":35,"message":"您的IP地址存在异常行为."}`；裸 curl（无指纹）→ `{"code":37,"message":"您的环境存在异常.","zpData":{"name":"a72d8405","seed":"..."}}` |
| BOSS 真站验证码（滑块/点选）能否解 | ⚠️ 未验证 | 插件源码内无 slider/滑块/拖拽逻辑，只做字符验证码与算术验证码；且本机 IP 当前被限流，无法进入验证码页面 |

关键判断：**35 与 37 是两个不同闸门**。37 是环境/指纹可疑（带 name+seed 挑战标识），35 是 IP 级异常行为
（当天高频自动化把出口 IP 打进限流）。这说明「换一个更干净的浏览器」解决不了 35，只能等冷却或换出口；
反过来，即便 IP 正常，Camoufox 反复冷启动仍容易撞 37 —— 而复用用户真实浏览器（ego lite）恰好同时绕开
「指纹可疑」和「多 profile 反复登录」两个历史根因（对应事故 A3/A4、阶段 8 的 37 根因分析）。

## 2. 代码改动

1. `desktop-app/camoufox/platforms/common.py`（唯一浏览器入口，全部平台共用）
   - 新增 `_cdp_endpoint()`：端点来源 = 环境变量 `BOSSCLAW_CDP_ENDPOINT` → `~/.bossclaw/cdp-endpoint` 首行；
     支持 `9333`（纯端口）、`host:port`、`http(s)://`、`ws(s)://` 四种写法；取不到返回 `''`（原逻辑不变）。
   - 新增 `_cdp_page(endpoint)`：`playwright.chromium.connect_over_cdp` → 取已有 context 的第一个 http 页面；
     退出时**只 `pw.stop()` 断开连接，绝不关闭用户浏览器**。
   - `open_browser()` 开头加分支：有端点就走 CDP 并直接 return，不再检测/启动 Camoufox 内核。
2. `desktop-app/scripts/ego-lite-cdp.sh`：以调试端口启动 ego lite 并顺手写 `~/.bossclaw/cdp-endpoint`；
   **不杀进程**，检测到已在运行且没开端口时提示用户自己 ⌘Q。
3. `desktop-app/camoufox/tests/test_cdp_endpoint.py`：4 项回归（端口展开、ws 透传、空值回落 Camoufox、
   源码结构守卫「CDP 分支存在且不调用 browser.close()」）——`python3 tests/test_cdp_endpoint.py` 4/4 PASS。

## 3. 怎么用（三步）

```bash
# 1) ⌘Q 完全退出 ego lite（保留你已登录的 profile）
cd /Users/chinkinoko/projects/cv/boss-claw/desktop-app
./scripts/ego-lite-cdp.sh            # 默认 9333，自动加载 /tmp/ac 验证码插件并写好 cdp-endpoint

# 2) 确认 CDP 与登录态
curl -s http://127.0.0.1:9333/json/version | head -c 120

# 3) 正常用 BossClaw（引擎起浏览器时会打印「使用外部 CDP 会话：…」）
./bossclaw doctor
```

注意：此时 BOSS 页面由**你自己的 browser profile** 承担，BossClaw 不注入 cookie、不另起 profile。

## 4. 限制与未验证

- 插件只覆盖**字符/算术**验证码；BOSS 常见的**滑块/按顺序点选**不在其能力内 —— 这类需要人点一次或另配方案。
- 本机出口 IP 当前 `code 35`，真站端到端（登录 → 采集 → 投递）今天无法验证；冷却后再测。
- CDP 模式复用真实 profile，意味着**用户手动关掉浏览器即断开**；BossClaw 不会（也不该）替用户重开。
- 未做：把「CDP 端点」显示进 `doctor` 与设置页（下一步，等你确认这套接入方式可用后再补）。

## 5. 复现命令

```bash
python3 camoufox/tests/test_cdp_endpoint.py                 # 4/4
NODE_PATH=/Users/chinkinoko/projects/cv/jobpilot/extension/test/e2e/node_modules \
  node /tmp/cap-test.js                                     # 插件 OCR 实测（7a3k / 2597ms）
python3 /tmp/cdp-test.py                                    # BossClaw CDP 驱动 ego lite 实测
```
