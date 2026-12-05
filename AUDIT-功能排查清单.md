# BossClaw v2.6.4 功能排查清单

四组只读代码审计汇总（12 个页面 + 7 个设置 Tab + electron 后端 + MCP/控制桥）。
审计对象：`desktop-app/src`、`desktop-app/electron`、`desktop-app/bridge`、`mcp/bossclaw-mcp`。
结论口径：**"完整"= 有真实数据流并落到 IPC/磁盘；"半实现"= 能跑但有关键路径被静默降级或作用域错位；"桩"= 有 UI 无实际效果。**

> 全仓 grep `TODO|FIXME|未实现` **零命中**。这不是"都做完了"，而是缺口全藏在**静默降级**和**状态壳**里，按注释找永远找不到。

---

## 一、总览：12 个页面 + 7 个设置 Tab

| 模块 | 主要能力 | 完成度 | 关键缺口（一句话） |
|---|---|---|---|
| 首页 Home | 开始投递、指标卡、新建任务、批量确认、快速入口 | 完整 | "成功率"公式错（分子今日投递/分母已处理，可 >100%）；"暂停"与"停止"是同一个 `setAutoAssist(false)`；批量确认无二次确认 |
| 工作台 Workbench | 采集（webview/隐身双通道）、AI 打分、待确认队列、一键投递、批量操作 | 完整（核心） | 隐身模式下 BOSS 登录校验直接 `return true`（`Workbench.tsx:430`）；终态 external/stop/skip 静默转"已跳过"；自动挑招呼语对用户不可见 |
| 简历中心 Resume | 导入解析、生成画像、草稿编辑、脱敏图、招呼语提示词 | 半实现 | AI 失败静默回退本地规则（`Resume.tsx:322`），用户会误以为拿到 AI 画像；dropzone 写 10MB 但无校验；提示词被 Skills 技能覆盖且不告知 |
| 投递方向 Directions | 方向生成、搜索词增删、AI 候选词、确认 | 半实现 | 任何编辑都把 `confirmed` 重置为 false 但**不提示**（`Directions.tsx:161`），到工作台点采集才被拦；自定义方向 score 写死 70 |
| 任务进度 Tasks | 任务卡、岗位状态筛选、批准/撤回/重试、清理已投递 | 半实现 | `approved_queue` 成死状态（不能重试/忽略，只能删）；投递任务"开始"提升**全局**队列而非本任务；清理已投递=硬删统计源 |
| 定时任务 ScheduleTasks | 新建/一键三条/开关/编辑 | 半实现 | 定时器只在渲染进程（`scheduler.ts:167`），关窗即停、不补触发；deliver 触发零前置校验（不查画像/方向/引擎/登录） |
| 数据统计 Stats | 6 指标卡、漏斗、趋势、AI 分析、CSV/PDF 导出 | 完整（最完整一页） | `openedAt` 全库无写入方→打开率无时间维度；空库也能导出全 0 报表；清理已投递后历史直接消失 |
| 定制简历 JobAssistant | 岗位多选、要点对照、AI 生成、批量导出 PDF、历史 | 完整 | 岗位只能从工作台队列挑，无自由粘贴 JD；无 key 时按钮仍叫"AI 生成"，只靠一条 warning 区分 |
| 模拟面试 MockInterview | 两阶段题数、语音作答、克隆音色、题库、报告 | 完整 | 全库最诚实的一处降级：AI 不可用时显式拒绝出分（`MockInterview.tsx:1246`） |
| OpenClaw 桥接 | 状态刷新、启动/停止桥、暂停/恢复/停止采集、日报、日志、OCR | **大量桩** | `/command` 只改 `data.json` 布尔值，**全仓无消费者**；`database.events` **无写入方**→日报永久"暂无记录"；"扫描版 OCR"根本不存在（无 tesseract） |
| 自动沟通 AutoChat | 批量沟通、引擎状态、多平台登录、防封节奏 | 完整（风控扎实） | `camoufoxStatus(platform)` 的 platform 参数被 preload 吞掉→**所有平台卡片都显示 BOSS 状态**；"后台"实为渲染进程循环，关窗即停 |
| 设置 Settings（7 Tab） | 外观/平台/偏好/AI/引擎/语音/数据 | 完整 | 开机自启 `autostart.set` 不 await 就乐观置为"已开启"；Camoufox 可选依赖失败被吞成 info 日志；**唯一死配置** `collectResumeIndex`（断点续采起始序号，写了没人读） |

**设置页实际是 7 个 Tab**，不是文档说的 6 个：`appearance / platforms / criteria / llm / engine / speech / data`，多出的"语音"是独立的第 7 个。

---

## 二、后端与对外控制能力（这些是好的）

| 能力 | 状态 | 说明 |
|---|---|---|
| MCP Server 9 个工具 | 完整 | 运行控制 3（app_start/stop/status）+ 应用控制 2（app_state/app_action）+ Agent 代答 4（tasks/submit/cancel/send） |
| 控制桥 HTTP | 完整 | 3 端点（/health /state /action）+ 主进程 7 动作 + 渲染层 **65 动作**；只监听 127.0.0.1、随机 token、默认关闭 |
| 风控与守卫链 | **完整、共享** | 限速 8 次/分（进程级单例，双引擎共享）、冷却 30min、活跃时段（跨午夜）、每日/平台上限、批次休息、岗位间隔抖动、单岗位占位锁、首条人工验收、气泡确认、风控即停不绕验证码 |
| AI 打分失败兜底 | 完整 | 硬约束早退不发 AI；任意异常→本地确定性规则（`matching.ts:538`），卡片永远有分 |
| 数据持久化 | 完整 | 队列迁出 localStorage 走文件队列（tmp+rename 原子写），localStorage 5 分钟脏检查备份 |
| 自动更新 | **缺失** | 只查版本给"前往下载"，`publish: null`，无 electron-updater |
| macOS 签名/公证 | **缺失** | CI 用 `identity=-` + `hardenedRuntime=false`，首次打开被 Gatekeeper 拦 |

---

## 三、真正影响"能不能投出去"的缺口（按严重度）

### P0 — 会让用户以为在做、实际没做

1. **隐身通道只实现了采集，投递全流程是占位**
   `cloakbrowser/cloakPreload.cjs:164-169` 明确写着"占位：后续阶段…start-apply 全流程"。所以 Camoufox/Cloak 模式下能采集，**不能投递**。
   → 要么搬入投递链路，要么在 UI 明说"隐身仅采集"。

2. **OpenClaw 页的暂停/恢复/停止/日报/日志是状态壳**
   `/command` 只写 `database.control.paused/running`（`bridge/server.cjs:370-372`），**全仓无任何消费者**读它；真控制变量是 `webview.cjs` 的 `collectCtl`。`database.events` 无写入方 → 日报永远是空的。
   → 接真事件，或把这一整块摘到只剩 `/ocr` + `/resume-text`。

3. **多平台登录态失真（一行参数丢失）**
   `electron/preload/app.cjs:278`：`camoufoxStatus: () => ipcRenderer.invoke('jc:camoufox-status')` 不转发 platform，而 `main.cjs:924` 的 handler 签名要 platform，`vite-env.d.ts:47` 又声明了可选参数 → **TS 编译不报错**。
   结果：猎聘/智联的登录卡显示的是 BOSS 的状态，用户带着"已登录"的错觉启动。

4. **隐身模式下 BOSS 登录校验被跳过**
   `Workbench.tsx:430`：`if (engineMode === 'cloak') return true;`。注释解释得通（Cloak 用独立 profile，cookie 探测无效，改由页面 loginWall 收口），但登录失效时用户只看到"采不到结果"，没有任何"你可能没登录"的归因。

### P1 — 数据与状态会坏

5. **`approved_queue` 是死状态**：`Tasks.tsx:176` 对它是终态，重试/忽略/跳过全 disabled。前置校验一失败（缺画像/方向/引擎未就绪），岗位永久卡死，只能删。
6. **清理已投递 = 硬删统计源**：`useDataStore.ts:208-221` 纯 filter，无归档表；Stats 的趋势/漏斗/回复率全部按 `pending.sentAt` 现算，清理后历史不可逆消失。
7. **定时任务只活在渲染进程**：`scheduler.ts:167` 模块级 `setInterval`，关窗即停，且**明确不补触发**（`scheduler.ts:136`）。"定时任务"这个功能名实质不成立。
8. **Camoufox 可选依赖失败被吞**：`main.cjs:783` 把 `camoufox[geoip]` 失败记成 `install skipped (optional)`，只剩 Playwright 驱动 Chromium，而注释 `main.cjs:822` 自认这条路会被 BOSS 拦（已修：装后复核 `probeMissingDeps`，不误报就绪）。
9. **AI 全线静默降级**：画像生成、方向细化、招呼语、定制简历，失败都回本地规则/模板，**只有 Resume 的预览页把"本地兜底"显性标注**，其余页面不说。

### P2 — 体验与如实性

10. 首页"成功率"公式错；"失败恢复"按钮只跳页不做重试。
11. 首页批量确认/全部忽略无二次确认（工作台有）。
12. `openedAt` 无写入方 → Stats 打开率只是状态计数。
13. 开机自启不 await，IPC 失败界面照样显示"已开启"（`Settings.tsx:910`）。
14. Token 命中率在无数据时显示 `100%`（`Settings.tsx:2141`），显示 `—` 更诚实。
15. 定制简历无自由粘贴 JD 入口，脱离采集无法使用。
16. 扫描版 PDF 两处（OpenClaw、补充材料）必失败，且报错文案提到并不存在的 OCR。

---

## 四、已经真正做完的部分（可以依赖）

- 采集双通道（webview / Camoufox）+ 协作式停止（最坏延迟约一次 settle，1.2s）
- AI 打分 + 硬约束早退 + 本地兜底 + 硬性黑名单/城市/薪资/学历过滤
- 投递风控全套（见上表，含首条人工验收与气泡确认）
- 自动沟通的巡检节奏、去重、引擎自愈、HR 拒绝收口
- 定制简历的上下文预算、分片、两轮 review、批量 PDF
- 模拟面试的语音包/克隆音色/题库/报告导出
- Stats 的指标、漏斗、趋势、交叉视图、CSV/PDF 导出
- 控制桥 65 动作 + MCP 9 工具，足以从外部完整驱动它

---

## 五、建议的修复顺序

1. **先修一行参数丢失**（preload 透传 platform）——成本最低，避免所有多平台状态判断失真。
2. **隐身投递要么补齐要么明示**——当前会空转，最伤信任。
3. **OpenClaw 桩功能收口**——接真事件或砍掉，别留会动的按钮。
4. **`approved_queue` 出口 + 归档表**——解决"卡死"和"统计掉数据"两个同根问题。
5. **定时器下沉主进程**——否则定时任务只是"应用开着才有"。
6. 静默降级统一可见化（画像/方向/招呼语/定制简历都标注"本次为本地规则"）。
7. 打包分发：mac 签名公证、自动更新通道。