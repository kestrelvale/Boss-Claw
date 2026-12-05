# BossClaw 桥（浏览器插件）

这是从 jobpilot 扩展搬过来的**壳**：DOM 识别、出站文本闸门、采集卡片这几件脏活留着，
业务判断（打分、招呼语、回复内容、队列、风控、审计）全部回 BossClaw 主程序。

## 为什么换这个

- 原来的隐身引擎 + 指纹伪装 = 第二个身份、第二套 IP、第二套 cookie，BOSS 侧看到的就是「同账号环境异常」。
- 插件跑在你**自己**的 Chrome 里：同一个登录态、同一个出口 IP、同一个 UA，没有额外指纹。
- 插件不直接调模型、不自己写队列：它把页面数据交给 BossClaw，拿回文本再打进输入框。

## 安装

1. Chrome 地址栏打开 `chrome://extensions`，开启「开发者模式」。
2. 「加载已解压的扩展程序」选本目录。
3. 打开 BossClaw（控制桥默认 `http://127.0.0.1:17650`）。
4. 点扩展图标 → 侧边栏 → 粘贴 `control-bridge.json` 里的 token → 「保存并测试」。
   该文件在：`~/Library/Application Support/BossClaw/control-bridge.json`。

## 能做什么

| 按钮 | 插件做什么 | BossClaw 做什么 |
|---|---|---|
| 采集当前页 | 读当前列表页的岗位卡片 | 去重入队（`dataPendingAdd`） |
| 拉取待投递 | 显示一条待发岗位与话术 | 提供「已批准待发」队列与招呼语 |
| 发送到当前对话 | 往当前聊天窗口的输入框写入并发送 | 标记已投递、审计 |
| 回复当前会话 | 读出 HR 最后一条消息 | `extReply` 用同一套生成入口写回复 |
| 执行一轮 | 按当前页面类型选采集或回复 | 同上 |

## 边界

- 插件不发第一句给陌生会话、不连续追发、不做批量；判断都在主程序。
- 出站文字仍过 `guard.js`（承诺词、微信、简历索要等）和主程序的 `validateOutboundText`。
- token 只存在扩展的 `chrome.storage.local`，不上传、不写日志。

## 自检

```bash
node test/run.js            # 253 项：DOM 选择器、闸门、采集、回复审核
node test/bridge-selftest.mjs  # 13 项：插件壳 ↔ 控制桥（真 HTTP + jsdom）
```
