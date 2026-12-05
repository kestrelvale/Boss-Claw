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


## 插件模式（整体操作在插件里完成，评分/出题在 BossClaw）

侧边栏从上到下三块：

1. **插件模式 · 连 BossClaw** —— 显示连接状态与版本；「采集本页岗位」把当前页岗位逐条交给 BossClaw 队列（id 前缀 `ext_`，不与应用内岗位撞号），「拉取队列」把队列拉回来，每条可「生成招呼语」（走主程序 `extScore`）与「发送」（走页面输入框）。
2. **回复当前会话** —— 读当前会话最近消息，把 HR 原话交给主程序 `extReply` 生成回复，草稿可改再发。
3. **模拟面试** —— 粘 JD、选难度，「按 JD 出题」调 `extInterviewStart`；作答提交调 `extInterviewAnswer`；结束调 `extInterviewFinish` 拿报告。题干、追问、评分、报告全部由 BossClaw 生成，插件只负责显示与作答。

模型 API Key、提示词、记忆召回、面试会话状态都留在 BossClaw；插件只持有本机控制桥令牌。

自检：

```bash
cd extension
node test/run.js               # 253 项内核
node test/bridge-selftest.mjs  # 13 项：连接页 ↔ 控制桥
node test/bridge-mode-selftest.mjs  # 20 项：插件模式整体操作区
```

## 边界

- 插件不发第一句给陌生会话、不连续追发、不做批量；判断都在主程序。
- 出站文字仍过 `guard.js`（承诺词、微信、简历索要等）和主程序的 `validateOutboundText`。
- token 只存在扩展的 `chrome.storage.local`，不上传、不写日志。

## 自检

```bash
node test/run.js            # 253 项：DOM 选择器、闸门、采集、回复审核
node test/bridge-selftest.mjs  # 13 项：插件壳 ↔ 控制桥（真 HTTP + jsdom）
```
