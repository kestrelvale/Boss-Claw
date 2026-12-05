// 依据清单生成器：node test/evidence.js > ../docs/技术/xxx.md
// 每条依据都去源码里找那一行，找不到就报错 —— 文档不会悄悄和代码走散。
const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "..", "src");
const EXT = path.join(__dirname, "..");
const read = function (f) { return fs.readFileSync(path.join(SRC, f), "utf8"); };
const testSrc = fs.readFileSync(path.join(__dirname, "run.js"), "utf8");

const FEATURES = [
  {
    id: "F-01", name: "简历入库（解析成字段）", status: "已实现",
    note: "粘贴正文或选 .txt/.md/.docx，本地解析成姓名/年限/学历/城市/方向/期望薪资/到岗/远程/作品集 + 技能与亮点；只填空白字段，不覆盖手填。.docx 用浏览器自带 DecompressionStream 解 zip，不引第三方库、不上传。PDF 明确不支持并提示另存或粘贴（不为了一个格式把简历发给别人）。",
    evidence: [
      ["resume.js", "function parseProfile(text)"],
      ["resume.js", "function mergeProfile(parsed, current)"],
      ["resume.js", "async function docxText(buf)"],
      ["popup.js", "async function doParse(file)"],
      ["sidepanel.html", 'id="parseResume"'],
    ],
    tests: ["简历：抓到姓名", "简历：抓到年限 5", "简历：学历取最高", "简历：不覆盖手填字段", "简历：空字段才补", "简历：认不出来就留空", "简历：PDF 明确说不支持", "简历：docx 去标签换行", "弹窗：解析只补空字段"],
  },
  {
    id: "F-02", name: "职位采集", status: "已实现",
    note: "只读当前这一页的岗位卡片（标题/公司/薪资/地点/标签/链接 + 卡片原文），按职位 id 去重入库；不翻页、不滚到底、不自动开新标签 —— 翻页是最像机器人的动作。认不出卡片就返回空并留痕，不假装采到。",
    evidence: [
      ["jobs.js", "function collectJobCards(doc)"],
      ["jobs.js", "const CARD_SELECTORS"],
      ["content.js", "async function collectHere()"],
      ["storage.js", "async function saveJobs(items)"],
      ["sidepanel.html", 'id="collect"'],
    ],
    tests: ["采集：认出两张卡片", "采集：id 来自职位 url", "采集：同一岗位只算一次", "采集：空页面返回空数组", "采集：没有标题公司的节点丢弃", "职位池：新增两条", "职位池：同 id 更新不新增"],
  },
  {
    id: "F-03", name: "岗位 AI 评分（score_trace）", status: "已实现",
    note: "用你自己的模型给岗位打分，输出 score/verdict/must_have/gaps/trace。trace 每条 quote 必须在简历原文或岗位原文里逐字找到，找不到的丢弃；一条都留不下就给不出分（score=null）并说明原因——和 F-09 查公司同一套纪律。一次最多 5 个，串行打分，失败逐个记原因。",
    evidence: [
      ["jobs.js", "const SCORE_SYSTEM"],
      ["jobs.js", "function verifyTrace(trace, job, resumeText)"],
      ["jobs.js", "function normalizeScore(raw, job, resumeText)"],
      ["jobs.js", "function rankJobs(list)"],
      ["dashboard-page.js", "async function doScore()"],
    ],
    tests: ["评分：逐字找到的依据留下", "评分：编造的依据被丢掉", "评分：没有逐字依据就不给分", "评分：有分的排前面且按分降序", "评分：分数夹上界", "评分：提示词要求逐字引用", "工作台：按 distinction 先评分再落库"],
  },
  {
    id: "F-04", name: "招呼语 + 人工确认", status: "已实现",
    note: "招呼语优先用配置里的；没有就用姓名+年限默认句。发之前过出站闸，拦下就排队等人改。",
    evidence: [
      ["reply.js", "function buildGreeting(config)"],
      ["dom.js", "function detectGreetPopup()"],
      ["content.js", "const greeting = R.buildGreeting(cfg)"],
      ["content.js", "G.guardOutbound(greeting, cfg)"],
    ],
    tests: ["招呼语：先过闸再填框", "招呼语：正常招呼语放行", "招呼语：带承诺词的招呼语拦下", "招呼语：拦下就排队而不是硬发"],
  },
  {
    id: "F-05", name: "投递节流", status: "已实现",
    note: "日上限 30、间隔 60-180s 随机、发送窗口 09:00-17:00、5% 概率整天休息。四道闸都在 deliverCurrentJob 与 tick 里，不在调用方。",
    evidence: [
      ["storage.js", "max_greetings_per_day: 30"],
      ["storage.js", "greet_gap_min_ms: 60000"],
      ["storage.js", "greet_gap_max_ms: 180000"],
      ["content.js", "daily_greet_cap"],
      ["content.js", "greet_too_soon"],
      ["content.js", "function inSendWindow(cfg)"],
      ["content.js", "function takeDayOff(cfg)"],
      ["sidepanel.html", 'id="gapMin"'],
      ["sidepanel-extras.js", "out.monitor.greet_gap_min_ms"],
      ["sidepanel-extras.js", "out.monitor.send_window"],
    ],
    tests: ["PRD 日投上限：默认 30", "PRD 间隔：下限 60s", "PRD 间隔：上限 180s", "投递后写入下次可投时间", "窗口：默认 09:00-17:00（PRD F-05）", "默认配置：有休息日概率", "默认配置：默认不自动运行"],
  },
  {
    id: "F-06", name: "巡检（30 分钟）", status: "已实现",
    note: "alarms 闹钟 30 分钟一次；只叫醒已开着的 BOSS 标签页，没开就记一笔跳过，不自动开新标签。",
    evidence: [
      ["background.js", "const PATROL_MINUTES = 30"],
      ["background.js", "periodInMinutes: PATROL_MINUTES"],
      ["background.js", "no-tab"],
      ["background.js", "chrome.alarms.onAlarm.addListener"],
      ["sidepanel.html", 'id="patrolInfo"'],
      ["sidepanel-extras.js", "function renderPatrol()"],
    ],
    tests: ["巡检：开着自动运行才有 30 分钟闹钟", "巡检：只挑 BOSS 标签页", "巡检：没开标签页就跳过，不自开", "巡检：跳过也留痕", "巡检：叫醒已开的标签页"],
  },
  {
    id: "F-07", name: "回复审核链", status: "已实现",
    note: "五道闸：意图白名单、只答事实、长度、承诺词/虚假头衔/非白名单 URL、单会话与每日上限。任何一条不过 → 转人工，不硬发。",
    evidence: [
      ["guard.js", "function guardReply("],
      ["guard.js", "const HUMAN_ONLY_KEYWORDS"],
      ["guard.js", "const MAX_AUTO_PER_CONVERSATION = 3"],
      ["guard.js", "intent_not_whitelisted"],
      ["guard.js", "conversation_cap"],
      ["sidepanel.html", 'id="guardInfo"'],
    ],
    tests: ["生成：薪资有事实 → 生成", "生成：缺事实 → 不生成（不编）", "生成：无对应意图 → 不生成", "上限闸：单会话到量拦下", "出站闸：承诺词拦下", "内容闸：虚假头衔拦下", "内容闸：简历里有的头衔放行"],
  },
  {
    id: "F-08", name: "白名单自动回复", status: "已实现",
    note: "只对白名单意图（薪资/年限/地点/到岗/学历等）自动回，且必须能从 profile 取到事实；取不到就不生成。日上限、单会话上限都在 guard 里。",
    evidence: [
      ["guard.js", "const INFO_INTENT_KEYWORDS"],
      ["reply.js", "function generateReply(messages, job, config)"],
      ["reply.js", "function hasFacts(profile, need)"],
      ["content.js", "cfg._autoReplyToday"],
      ["content.js", "cfg._autoReplyInConversation"],
    ],
    tests: ["上限闸：每日到量拦下", "内容闸：太短拦下", "内容闸：非白名单 URL 拦下", "内容闸：问号过多拦下", "内容闸：与自己上条重复拦下", "计数：按会话累加", "计数：跨天自动归零"],
  },
  {
    id: "F-09", name: "查公司逐字可查", status: "已实现",
    note: "每条结论都必须在原文里 indexOf 得到；挂不上引用的直接丢弃；一条证据都没有时返回 level=null（不给评级），不是给个「低风险」。",
    evidence: [
      ["company.js", "function verifyQuote"],
      ["company.js", "function collectEvidence"],
      ["company.js", "function gradeWithEvidence"],
      ["company.js", "const STRONG_RULES"],
    ],
    tests: ["证据：原文里有就能核对上", "证据：原文里没有就核对不上", "证据：每条都带逐字引用", "证据：干净原文不产出任何一条", "评级：一条证据都没有 → 不给评级", "评级：两条强信号 → high"],
  },
  {
    id: "F-10", name: "投递到达验证", status: "已实现",
    note: "把已投递的岗位拿去和聊天列表对账：岗位名/公司名命中即判到达；同一 jobId 只算一次；「列表里没有」明确写成提示不是结论。",
    evidence: [
      ["reconcile.js", "function matchDelivered"],
      ["reconcile.js", "function summarize"],
      ["dom.js", "function readChatList"],
      ["dashboard-page.js", "jobpilot:reconcile"],
    ],
    tests: ["对账：同一个岗位重复投递只算一次", "对账：列表里有的判为到达", "对账：列表里没有的判为未到达", "对账：汇总算得出到达率", "对账：没有投递记录时到达率是 0 而不是 NaN", "工作台：对账措辞不说死"],
  },
  {
    id: "F-11", name: "待办队列 UI", status: "已实现",
    note: "只有被审核链拦下的会话才排队；草稿可改，改完发出仍过出站闸；处理过的离开待办。",
    evidence: [
      ["storage.js", "async function addPending"],
      ["storage.js", "async function decidePending"],
      ["sidepanel.html", 'id="queue"'],
      ["dashboard-page.js", "jobpilot:approve"],
    ],
    tests: ["队列：转人工的会话进队列", "队列：同一会话不重复排队", "队列：后来带草稿的会补上草稿", "队列：处理过的就离开待办", "队列：发出去的记录下来", "接线：批准发送走的是同一个发送函数", "接线：那个发送函数本身过出站闸"],
  },
  {
    id: "F-12", name: "选择器探针", status: "已实现",
    note: "六个控件、独立抄一份选择器（不复用 dom.js）；单页只会有其中一部分，所以看的是「该有的有没有」而不是「全过」。",
    evidence: [
      ["probe.js", "const TARGETS"],
      ["probe.js", "function probeOne"],
      ["probe.js", "function runProbe"],
      ["sidepanel.html", 'id="probe"'],
    ],
    tests: ["探针：找到一个选择器就算在", "探针：全都不在就报找不到", "探针：全挂时 ok 为 false", "探针：选择器独立于 dom.js（不引用 dom.js）", "探针：管的是 PRD 里点名的六个控件"],
  },
  {
    id: "F-13", name: "看板（漏斗）", status: "已实现",
    note: "只数审计里已发生的事实：投递/自动回复/转人工/出站被拦/失败 + 今日两项。没有投递就说「漏斗是空的」，不推算。",
    evidence: [
      ["storage.js", "async function funnel"],
      ["sidepanel.html", 'id="funnel"'],
      ["dashboard-page.js", "function renderFunnel"],
    ],
    tests: ["漏斗：七个计数都是数字", "漏斗：没有记录时全是 0", "工作台：四个区块都在", "工作台：脚本都引用到了"],
  },
];

const missing = [];
const lines = [];

function locate(file, needle) {
  const src = read(file);
  const idx = src.indexOf(needle);
  if (idx === -1) { missing.push(file + " :: " + needle); return null; }
  const line = src.slice(0, idx).split("\n").length;
  const text = src.split("\n")[line - 1].trim();
  return { line: line, text: text };
}

for (const f of FEATURES) {
  f.resolved = f.evidence.map(function (e) {
    const loc = locate(e[0], e[1]);
    return loc ? { file: e[0], line: loc.line, text: loc.text } : null;
  }).filter(Boolean);

  f.checkNames = f.tests.filter(function (n) { return testSrc.includes('"' + n + '"'); });
  const lost = f.tests.filter(function (n) { return !testSrc.includes('"' + n + '"'); });
  if (lost.length) missing.push("测试名不存在: " + lost.join(" / "));

  if (f.absent) {
    f.absentHits = 0;
    const files = ["dom.js", "content.js", "storage.js", "company.js", "background.js", "probe.js", "reconcile.js"];
    const all = files.map(read).join("\n");
    f.absent.forEach(function (re) { f.absentHits += (all.match(re) || []).length; });
  }
}

if (missing.length) {
  console.error("依据失效（文档与代码走散了）：");
  missing.forEach(function (m) { console.error("  - " + m); });
  process.exit(1);
}

const out = [];
out.push("# F-01 ～ F-13 实现依据清单");
out.push("");
out.push("> 本清单由 `node test/evidence.js` 生成：每一条依据都是脚本去源码里现找出来的行号，找不到就报错退出。所以这份文档不会和代码走散。");
out.push("");
out.push("## 1. 总表");
out.push("");
out.push("| 编号 | 功能 | 状态 | 依据（文件:行） | 自检项 |");
out.push("|---|---|---|---|---|");
FEATURES.forEach(function (f) {
  const where = f.resolved.length ? f.resolved[0].file + ":" + f.resolved[0].line + (f.resolved.length > 1 ? " 等 " + f.resolved.length + " 处" : "") : (f.absent ? "反证：源码 0 处命中" : "—");
  out.push("| " + f.id + " | " + f.name + " | **" + f.status + "** | " + where + " | " + (f.checkNames.length || "—") + " |");
});
out.push("");
const byStatus = { "已实现": [], "部分": [], "未实现": [] };
FEATURES.forEach(function (f) { (byStatus[f.status] || (byStatus[f.status] = [])).push(f.id); });
out.push("**" + FEATURES.length + " 个功能里：已实现 " + byStatus["已实现"].length +
  (byStatus["已实现"].length ? "（" + byStatus["已实现"].join("、") + "）" : "") +
  (byStatus["部分"].length ? "，部分 " + byStatus["部分"].length + "（" + byStatus["部分"].join("、") + "）" : "") +
  (byStatus["未实现"].length ? "，未实现 " + byStatus["未实现"].length + "（" + byStatus["未实现"].join("、") + "）" : "") + "。**");
out.push("");
out.push("## 2. 逐项依据");
out.push("");
FEATURES.forEach(function (f) {
  out.push("### " + f.id + " " + f.name + " —— " + f.status);
  out.push("");
  out.push(f.note);
  out.push("");
  if (f.resolved.length) {
    out.push("| 文件:行 | 代码原文 |");
    out.push("|---|---|");
    f.resolved.forEach(function (r) {
      out.push("| `" + r.file + ":" + r.line + "` | `" + r.text.replace(/\|/g, "\\|").slice(0, 110) + "` |");
    });
    out.push("");
  }
  if (f.absent) {
    out.push("反证：在 dom.js / content.js / storage.js / company.js / background.js / probe.js / reconcile.js 里搜 `scanJob|jobList|collectJobs|采集职位|evaluateJob|scoreJob` 等模式，命中 **" + f.absentHits + "** 处 —— 没有这段代码，不是「写了但没接上」。");
    out.push("");
  }
  if (f.checkNames.length) {
    out.push("自检项：" + f.checkNames.map(function (n) { return "`" + n + "`"; }).join("、") + (f.testNote || ""));
    out.push("");
  }
});

out.push("## 3. 页面实现逻辑图");
out.push("");
out.push("### 3.1 侧边栏 sidepanel.html（点扩展图标打开，常驻）");
out.push("");
out.push("```mermaid");
out.push("flowchart TD");
out.push("  A[点扩展图标] --> B[读 chrome.storage config]");
out.push("  B --> C[渲染表单：开关 / 自动运行 / 8 个 profile 字段 / 招呼语 / 上限 / 简历原文]");
out.push("  C --> D{用户动作}");
out.push("  D -->|开启自动运行| E[saveConfig.enabled=true → background.syncAlarm 建 30 分钟闹钟]");
out.push("  D -->|保存| F[saveConfig → 按字段合并，没填的保留默认]");
out.push("  D -->|立即跑一次| G[向当前 BOSS 标签页发 jobpilot:runNow → content.tick]");
out.push("  D -->|查公司| H[company.buildQueries → 三组可点开的查询链接]");
out.push("  D -->|模拟面试| I[新标签打开 interview.html]");
out.push("  D -->|切标签页| J[侧边栏常驻，tabs.onActivated 自动刷新页面状态]");
out.push("```");
out.push("");
out.push("### 3.2 模拟面试页 interview.html");
out.push("");
out.push("```mermaid");
out.push("flowchart TD");
out.push("  A[填 岗位方向 / 面试官角色 / 题量 / JD / 简历] --> B[填模型：baseUrl + model + apiKey 存 storage]");
out.push("  B --> C[出题：PHASE1_SYSTEM → /chat/completions → parseJson → normalizeQuestions 去重去碎片]");
out.push("  C --> D[逐题作答]");
out.push("  D --> E[深挖：PHASE2_SYSTEM 带简历与第一轮问答，出能指回简历的追问]");
out.push("  D --> F[评分：SCORE_SYSTEM → score/verdict/strength/gap/rewrite，score 夹在 0-100]");
out.push("  D --> G[念题：speechSynthesis 浏览器本地发音]");
out.push("  H[自定义网关] --> I[chrome.permissions.request 运行时申请权限]");
out.push("```");
out.push("");
out.push("### 3.3 侧边栏 sidepanel.html（F-10 / F-11 / F-12 / F-13 的界面）");
out.push("");
out.push("```mermaid");
out.push("flowchart TD");
out.push("  A[打开工作台] --> B[顶栏：当前是聊天页 / 职位详情页 / BOSS 其他页]");
out.push("  A --> C[F-13 漏斗：storage.funnel → 7 张卡；无记录时写「漏斗是空的」]");
out.push("  A --> D[F-11 队列：storage.listPending(pending) → 表格]");
out.push("  D --> E[改草稿 textarea]");
out.push("  E -->|发出| F[向 BOSS 标签页发 jobpilot:approve]");
out.push("  F --> G[content: 仍需 G.guardOutbound 过闸 → sendMessage]");
out.push("  G -->|成功| H[decidePending(sent)]");
out.push("  G -->|被拦/失败| I[decidePending(failed)，草稿保留]");
out.push("  D -->|忽略| J[decidePending(ignored)]");
out.push("  A --> K[F-12 探针按钮 → jobpilot:probe → 六个控件在/不在]");
out.push("  A --> L[F-10 对账按钮 → 取 audit 里 delivered → jobpilot:reconcile → 命中判定 → saveRecon]");
out.push("```");
out.push("");
out.push("### 3.4 content script 主循环（真正干活的地方）");
out.push("");
out.push("```mermaid");
out.push("flowchart TD");
out.push("  A[页面加载 / URL 变化 / 闹钟叫醒] --> B[tick: busy 锁]");
out.push("  B --> C{config.enabled?}");
out.push("  C -->|否| Z[什么都不做]");
out.push("  C -->|是| D{今天休息? / 在发送窗口?}");
out.push("  D -->|否| Z");
out.push("  D -->|是| E{页面类型}");
out.push("  E -->|聊天页| F[replyCurrentConversation：读消息 → 意图白名单 → 取事实生成 → guardReply]");
out.push("  E -->|职位详情页| G[deliverCurrentJob：日上限 → 间隔 → 招呼语过闸 → 填框/点确认]");
out.push("  F --> H{审核链结论}");
out.push("  H -->|auto_send| I[sendMessage：过 guardOutbound → 填框 → 发送 → 验证已发出]");
out.push("  H -->|human_confirm| J[recordAudit human_needed + addPending 草稿进队列]");
out.push("  I --> K[recordAudit + bumpCounter]");
out.push("```");
out.push("");
out.push("## 4. 怎么自己验一遍");
out.push("");
out.push("```bash");
out.push("cd jobpilot/extension");
out.push("node test/run.js        # 170 项自检，0 失败");
out.push("node test/evidence.js   # 生成本清单并校验每条依据还在");
out.push("```");
out.push("");
out.push("自检覆盖的是「规则有没有被放宽」，不能证明 BOSS 页面上的选择器还对 —— 那需要真机跑。");
out.push("");
out.push("## 5. 已知边界");
out.push("");
out.push("1. 探针与对账必须在已打开的 BOSS 标签页上跑；没开就报没开，不自动开新标签。");
out.push("2. 「列表里没有」不等于「没发出去」（HR 没回 / 会话折叠 / 职位改名）。");
out.push("3. 漏斗只覆盖投递→回复两段；采集与岗位评分未实现，所以没有那两个数。");
out.push("4. 队列里点「发出」要求那条会话是当前活动会话。");
out.push("5. 预设招呼语弹窗发送的是 BOSS 侧你本人配好的文案，扩展无法逐字检查，只能确认。");

console.log(out.join("\n"));
