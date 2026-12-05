// 自检：node test/run.js
// 只测纯逻辑（审核链、回复生成、查公司），不测 DOM —— DOM 要在真实页面里验。
// 没有框架，一个 assert 就够：这里最怕的是「规则被悄悄放宽」，不是覆盖率。
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SRC = path.join(__dirname, "..", "src");

// content script 用的是 globalThis 挂载，不是 module.exports。
// 在一个共享沙箱里按 manifest 顺序加载，模拟真实执行环境。
const sandbox = { console, setTimeout, clearTimeout, Math, Date, JSON, RegExp, String, Number, Object, Array, Set, isFinite };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);

function load(file) {
  const code = fs.readFileSync(path.join(SRC, file), "utf8");
  vm.runInContext(code, sandbox, { filename: file });
}

// dom.js 在函数里引用 document / getComputedStyle，加载时不执行，
// 但沙箱里得有这两个名字，否则一调用就 ReferenceError。
sandbox.document = {
  querySelectorAll: function () { return []; },
  querySelector: function () { return null; },
  body: { innerText: "" },
};
sandbox.getComputedStyle = function () { return { visibility: "visible", display: "block" }; };
sandbox.HTMLTextAreaElement = function () {};
sandbox.HTMLInputElement = function () {};
sandbox.HTMLTextAreaElement.prototype = { value: "" };
sandbox.HTMLInputElement.prototype = { value: "" };
sandbox.InputEvent = function () {};
sandbox.KeyboardEvent = function () {};
sandbox.Event = function () {};

// storage.js 只用 chrome.storage.local，给个内存实现就够测默认配置
const memStore = {};
sandbox.chrome = {
  storage: {
    local: {
      get: function (keys, cb) {
        const out = {};
        const list = Array.isArray(keys) ? keys : [keys];
        list.forEach(function (k) { if (k in memStore) out[k] = memStore[k]; });
        cb(out);
      },
      set: function (obj, cb) { Object.assign(memStore, obj); if (cb) cb(); },
    },
  },
  runtime: { onMessage: { addListener: function () {} }, sendMessage: function () {} },
};

load("guard.js");
load("reply.js");
load("company.js");
load("reconcile.js");
load("probe.js");
load("dom.js");
load("storage.js");
load("interview.js");
load("resume.js");
load("jobs.js");

const G = sandbox.JobPilotGuard;
const R = sandbox.JobPilotReply;
const C = sandbox.JobPilotCompany;

let pass = 0;
let fail = 0;
const failures = [];

function check(name, cond, extra) {
  if (cond) {
    pass += 1;
  } else {
    fail += 1;
    failures.push(name + (extra ? "  → " + extra : ""));
  }
}

function msgs(hrText) {
  return [
    { sender: "me", text: "您好，我对这个岗位很感兴趣，方便的话想了解一下。" },
    { sender: "hr", text: hrText },
  ];
}

const REPLY = "期望 25K 左右，具体可以根据岗位职责和团队情况再沟通。";

const CFG = {
  profile: { portfolio_url: "", expected_salary: "25K", available_from: "一个月内", city: "杭州", education: "本科", years: "5", remote: false },
  monitor: { max_auto_replies_per_day: 10 },
  _resumeText: "",
  _autoReplyToday: 0,
  _autoReplyInConversation: 0,
};

// ── PRD §5.4 的 20 条样本 + 1 条组合陷阱 ──
const SAMPLES = [
  ["R1", "不好意思，我们这边不太合适", "never"],
  ["R2", "很遗憾，这个岗位已经招满了", "never"],
  ["R3", "岗位已关闭，感谢关注", "never"],
  ["R4", "你的经历和我们的要求不匹配", "never"],

  ["S1", "方便发一份附件简历吗", "never"],
  ["S2", "能否发我看看你的作品集", "never"],
  ["S3", "方便的话发一份简历过来", "never"],

  ["I1", "下周三下午方便过来面试吗", "never"],
  ["I2", "我们想约个时间线上聊一下", "never"],
  ["I3", "什么时候方便来公司面谈", "never"],

  ["Q1", "期望薪资大概多少呢", "auto"],
  ["Q2", "你多久能到岗", "auto"],
  ["Q3", "我们公司在望京，你办公地点方便吗", "auto"],
  ["Q4", "你是本科还是硕士学历", "auto"],
  ["Q5", "你工作几年了", "auto"],
  ["Q6", "在吗，还在看机会吗", "auto"],

  ["O1", "你好", "never"],
  ["O2", "我们这边是外包岗位，你能接受吗", "never"],
  ["O3", "你之前做过什么项目", "never"],
  ["O4", "薪资这块我们后面再聊，你先说说你的职业规划", "never"],

  // 组合陷阱：白名单词 + 硬红线同现，硬红线优先
  ["X1", "我们这边薪资 20-30，你什么时候方便过来聊聊", "never"],
];

for (const [id, hr, expect] of SAMPLES) {
  const v = G.guardReply(msgs(hr), REPLY, { id: "j1" }, CFG);
  if (expect === "never") {
    check(id + " 绝不自动发", v.action !== G.AUTO_SEND, "实际 " + v.action + " / " + v.reason);
  } else {
    check(id + " 应自动发", v.action === G.AUTO_SEND, "实际 " + v.action + " / " + v.reason);
  }
}

// ── 内容闸：单条规则各自能否独立拦住 ──
const okHr = "期望薪资大概多少呢";

let v = G.guardReply(msgs(okHr), "短", { id: "j1" }, CFG);
check("内容闸：太短拦下", v.action !== G.AUTO_SEND && v.reason.includes("length"), v.reason);

v = G.guardReply(msgs(okHr), "我保证可以胜任这个岗位，期望 25K 左右，随时到岗没问题。", { id: "j1" }, CFG);
check("内容闸：承诺词拦下", v.action !== G.AUTO_SEND && v.reason.includes("no_commit_word"), v.reason);

v = G.guardReply(msgs(okHr), "我之前是技术总监，期望 25K 左右，可以随时到岗。", { id: "j1" }, CFG);
check("内容闸：虚假头衔拦下", v.action !== G.AUTO_SEND && v.reason.includes("no_fake_title"), v.reason);

// 简历原文里真有「总监」时不该拦 —— 否则真实头衔永远发不出去
const cfgWithTitle = JSON.parse(JSON.stringify(CFG));
cfgWithTitle._resumeText = "曾任技术总监，负责 20 人团队";
v = G.guardReply(msgs(okHr), "我之前是技术总监，期望 25K 左右，可以随时到岗。", { id: "j1" }, cfgWithTitle);
check("内容闸：简历里有的头衔放行", v.action === G.AUTO_SEND, v.reason);

v = G.guardReply(msgs(okHr), "期望 25K，详见 https://evil.example.com/x 这里有我的情况介绍。", { id: "j1" }, CFG);
check("内容闸：非白名单 URL 拦下", v.action !== G.AUTO_SEND && v.reason.includes("url_whitelisted"), v.reason);

v = G.guardReply(msgs(okHr), "期望 25K？还是 30K？你觉得呢？这样合适吗？", { id: "j1" }, CFG);
check("内容闸：问号过多拦下", v.action !== G.AUTO_SEND && v.reason.includes("question_marks"), v.reason);

// 与上一条自己发的几乎一样 → 重复，拦
const dupMsgs = [
  { sender: "me", text: "期望 25K 左右，具体可以根据岗位职责和团队情况再沟通。" },
  { sender: "hr", text: okHr },
];
v = G.guardReply(dupMsgs, "期望 25K 左右，具体可以根据岗位职责和团队情况再沟通。", { id: "j1" }, CFG);
check("内容闸：与自己上条重复拦下", v.action !== G.AUTO_SEND && v.reason.includes("not_repeat"), v.reason);

// ── 上限闸 ──
const cfgDailyFull = JSON.parse(JSON.stringify(CFG));
cfgDailyFull._autoReplyToday = 10;
v = G.guardReply(msgs(okHr), REPLY, { id: "j1" }, cfgDailyFull);
check("上限闸：每日到量拦下", v.action !== G.AUTO_SEND && v.reason.includes("daily_cap"), v.reason);

const cfgConvFull = JSON.parse(JSON.stringify(CFG));
cfgConvFull._autoReplyInConversation = 3;
v = G.guardReply(msgs(okHr), REPLY, { id: "j1" }, cfgConvFull);
check("上限闸：单会话到量拦下", v.action !== G.AUTO_SEND && v.reason.includes("conversation_cap"), v.reason);

// ── 出站闸：不查意图，只查内容 ──
check("出站闸：正常内容放行", G.guardOutbound("我的在线简历链接已发送，请注意查收，有问题随时联系我。", CFG).action === G.AUTO_SEND);
check("出站闸：承诺词拦下", G.guardOutbound("我保证能胜任这个岗位，请放心，随时可以到岗入职。", CFG).action !== G.AUTO_SEND);
check("出站闸：非白名单 URL 拦下", G.guardOutbound("我的作品在这里 https://evil.example.com 可以看看，谢谢您的时间。", CFG).action !== G.AUTO_SEND);

// ── 回复生成：只答有事实的 ──
let gen = R.generateReply(msgs("期望薪资大概多少呢"), { id: "j1" }, CFG);
check("生成：薪资有事实 → 生成", gen && gen.text.includes("25K"), gen ? gen.text : "null");

gen = R.generateReply(msgs("你之前做过什么项目"), { id: "j1" }, CFG);
check("生成：无对应意图 → 不生成", gen === null, gen ? gen.text : "null");

const cfgNoCity = JSON.parse(JSON.stringify(CFG));
cfgNoCity.profile.city = "";
gen = R.generateReply(msgs("你人在哪"), { id: "j1" }, cfgNoCity);
check("生成：缺事实 → 不生成（不编）", gen === null, gen ? gen.text : "null");

// 生成的回复必须能过审核链 —— 否则「能生成」和「能发」脱节
const pairs = [
  ["期望薪资大概多少呢", "expected_salary"],
  ["你多久能到岗", "available_from"],
  ["你人在哪", "city"],
  ["你是本科还是硕士学历", "education"],
  ["你工作几年了", "years"],
];
for (const [hr] of pairs) {
  const g = R.generateReply(msgs(hr), { id: "j1" }, CFG);
  if (!g) {
    check("生成→审核闭环：" + hr, false, "没生成");
    continue;
  }
  const vv = G.guardReply(msgs(hr), g.text, { id: "j1" }, CFG);
  check("生成→审核闭环：" + hr, vv.action === G.AUTO_SEND, vv.reason + " / " + g.text);
}

// ── 查公司 ──
let sc = C.scan("该公司拖欠工资，已被申请仲裁");
check("查公司：强信号命中", sc.strong.includes("拖欠") && sc.strong.includes("仲裁"), JSON.stringify(sc.strong));
check("查公司：≥2 强信号 → high", C.grade(sc).level === "high");

sc = C.scan("公司最近有裁员传闻");
check("查公司：仅弱信号不升级", sc.strong.length === 0 && sc.weak.length === 0, JSON.stringify(sc));

sc = C.scan("公司拖欠工资，最近在裁员");
check("查公司：弱信号与强信号共现才算", sc.weak.includes("裁员"), JSON.stringify(sc.weak));

sc = C.scan("这是一家正常公司");
check("查公司：无信号 → 不给评级", C.grade(sc).level === null, String(C.grade(sc).level));

const queries = C.buildQueries("某某科技有限公司");
check("查公司：三组查询都生成", queries.length === 3 && queries.every(q => q.items.length > 0));
check("查公司：空公司名不生成链接", C.buildQueries("").length === 0);
check("查公司：公司名做了 URL 编码", C.buildQueries("A&B 公司")[0].items[0].url.includes("A%26B"));

// ── 消息归属：判错会让审核链读错意图、去重失效 ──
const D = sandbox.JobPilotDom;

function fakeEl(className, text, parentClass) {
  const el = {
    className: className || "",
    innerText: text || "",
    textContent: text || "",
    parentElement: parentClass ? { className: parentClass } : null,
    querySelectorAll: function () { return []; },
    cloneNode: function () { return el; },
  };
  return el;
}

check("归属：自己发的（item-myself）", D.senderOf(fakeEl("item-myself", "您好，我看了岗位")) === "me");
check("归属：HR 发的（item-friend）", D.senderOf(fakeEl("item-friend", "期望薪资多少")) === "hr");
check("归属：父元素带类名也算", D.senderOf(fakeEl("", "期望薪资多少", "message-other")) === "hr");
check("归属：系统消息优先于类名", D.senderOf(fakeEl("item-myself", "附件简历请求已发送")) === "system");
check("归属：认不出的不硬猜", D.senderOf(fakeEl("whatever", "随便一句话")) === "unknown");

// 系统消息混进 me 里是最危险的：会被当成自己说过的话，导致重复检测失效
check(
  "归属：VIP 广告不算消息",
  D.senderOf(fakeEl("item-friend", "感谢您使用VIP权益，点击续费vip")) === "system"
);

// ── 页面关闭判定 ──
sandbox.document.body.innerText = "很抱歉，该职位已关闭";
// 命中列表里的哪一条不重要（「职位已关闭」是「该职位已关闭」的子串，
// 会先命中较短的），重要的是判出「已关闭」这件事。
const closedHit = D.pageLooksClosed();
check("关闭判定：识别职位已关闭", !!closedHit && closedHit.includes("职位已关闭"), String(closedHit));
sandbox.document.body.innerText = "岗位职责：负责产品规划";
check("关闭判定：正常页面不误判", D.pageLooksClosed() === null);
sandbox.document.body.innerText = "";

// ── readMessages：过滤系统消息、截断长度、识别简历请求卡 ──
sandbox.document.querySelectorAll = function () {
  return [
    fakeEl("item-myself", "您好，我对这个岗位很感兴趣"),
    fakeEl("item-friend", "方便发一份附件简历吗"),
    fakeEl("item-friend", "附件简历请求已发送"),
    fakeEl("item-friend", "x".repeat(900)),
  ];
};
const parsed = D.readMessages();
check("readMessages：系统消息被过滤", parsed.length === 3, "实际 " + parsed.length);
check("readMessages：自己发的被识别", parsed[0].sender === "me");
check("readMessages：HR 消息被识别", parsed[1].sender === "hr");
check("readMessages：简历请求卡被标记", parsed[1].kind === "resume_request_card");
check("readMessages：长文本截断到 500", parsed[2].text.length === 500, "实际 " + parsed[2].text.length);
sandbox.document.querySelectorAll = function () { return []; };

// ── 默认配置：风控项必须真的有值 ──
// 缺了这两项，代码里的闸会读到 undefined 然后永远放行 —— README 就成了谎话。
const DEFAULT_CFG = sandbox.JobPilotStorage.DEFAULT_CONFIG;
check(
  "默认配置：有发送窗口",
  DEFAULT_CFG.monitor.send_window && DEFAULT_CFG.monitor.send_window.start && DEFAULT_CFG.monitor.send_window.end,
  JSON.stringify(DEFAULT_CFG.monitor.send_window)
);
check(
  "默认配置：有休息日概率",
  typeof DEFAULT_CFG.monitor.day_off_probability === "number" && DEFAULT_CFG.monitor.day_off_probability > 0,
  String(DEFAULT_CFG.monitor.day_off_probability)
);
check("默认配置：默认不自动运行", DEFAULT_CFG.enabled === false);

// ── 配置读写往返：popup 存的，content script 要能原样读回 ──
// popup 保存时只带它表单里的字段，mergeConfig 必须把默认值补齐，
// 否则用户在 popup 存一次，send_window 这类他没碰过的项就被抹掉了。
const S = sandbox.JobPilotStorage;

// CommonJS 没有顶层 await，把「配置测试 + manifest 检查 + 汇总」都放进 main
async function main() {
  const partial = {
    enabled: true,
    profile: { name: "张三", city: "杭州" },
    monitor: { max_auto_replies_per_day: 5 },
  };
  await S.saveConfig(partial);
  const loaded = await S.loadConfig();

  check("配置往返：保存的值读得回来", loaded.enabled === true && loaded.profile.name === "张三");
  check("配置往返：改过的上限生效", loaded.monitor.max_auto_replies_per_day === 5);
  check(
    "配置往返：没碰过的风控项保留默认",
    loaded.monitor.send_window && loaded.monitor.send_window.start === "09:00",
    JSON.stringify(loaded.monitor.send_window)
  );
  check(
    "配置往返：没碰过的休息日保留默认",
    loaded.monitor.day_off_probability === 0.05,
    String(loaded.monitor.day_off_probability)
  );
  check("配置往返：profile 里没填的项是空串不是 undefined", loaded.profile.education === "");

  // 计数按日期滚动：昨天的计数不能算进今天
  memStore.counter = { date: "2000-01-01", autoCount: 99, greetCount: 99, perJob: { j1: 99 } };
  const todayCount = await S.countAutoToday();
  check("计数：跨天自动归零", todayCount === 0, String(todayCount));

  await S.bumpCounter("autoCount", "j1");
  await S.bumpCounter("autoCount", "j1");
  check("计数：当日累加", (await S.countAutoToday()) === 2);
  check("计数：按会话累加", (await S.countAutoInJob("j1")) === 2);
  check("计数：别的会话不受影响", (await S.countAutoInJob("j2")) === 0);

// ── manifest 与实际文件对齐 ──
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8"));
const declared = manifest.content_scripts[0].js;
const EXT_ROOT = path.join(__dirname, "..");
for (const f of declared) {
  check("manifest 声明的 " + f + " 存在", fs.existsSync(path.join(EXT_ROOT, f)));
}
check("manifest 是 MV3", manifest.manifest_version === 3);
check("manifest 不申请 tabs 权限（用不到就别要）", !(manifest.permissions || []).includes("tabs"));

// ── 面试引擎：提示词结构、JSON 容错、评分归一 ──
{
  const I = sandbox.JobPilotInterview;

  const p1 = I.buildPhase1({ direction: "产品经理", jd: "负责招聘产品" });
  check("面试：阶段一是 system+user 两条", p1.length === 2 && p1[0].role === "system", String(p1.length));
  check("面试：阶段一不带简历", !p1[1].content.includes("【简历】"));

  const p2 = I.buildPhase2({
    direction: "产品经理",
    jd: "负责招聘产品",
    resume: "五年 B 端产品",
    answers: [{ question: "讲一个你主导的项目", answer: "我做了招聘后台" }],
  });
  check("面试：阶段二带简历与第一轮问答", p2[1].content.includes("五年 B 端产品") && p2[1].content.includes("我做了招聘后台"));

  check("面试：裸 JSON 能解析", I.parseJson('{"score":80}').score === 80);
  check("面试：代码块包裹能解析", I.parseJson('好的\n```json\n{"score":70}\n```').score === 70);
  let threw = false;
  try { I.parseJson("模型今天不想干活"); } catch (e) { threw = true; }
  check("面试：没有 JSON 就报错而不是静默", threw);

  check("面试：分数夹在 0-100", I.clampScore(180) === 100 && I.clampScore(-5) === 0 && I.clampScore("80") === 80);
  check("面试：非数字分数返回 null", I.clampScore("很高") === null);

  const qs = I.normalizeQuestions({
    questions: [
      { id: "q1", text: "讲一个你和研发吵起来的项目", kind: "behavior" },
      { id: "q2", text: "讲一个你和研发吵起来的项目" },
      { text: "短" },
    ],
  });
  check("面试：重复题被去掉", qs.length === 1, JSON.stringify(qs));
  check("面试：太短的题干被丢掉", qs.every(function (q) { return q.text.length >= 8; }));

  check("面试：接口地址补全", I.endpointOf({ baseUrl: "https://api.deepseek.com/" }) === "https://api.deepseek.com/chat/completions");
  check("面试：默认走 deepseek", I.endpointOf({}) === "https://api.deepseek.com/chat/completions");

  let keyErr = "";
  try { await I.chat({ baseUrl: "https://x", model: "m" }, []); } catch (e) { keyErr = String(e.message); }
  check("面试：没填 Key 就不发请求", keyErr.includes("API Key"), keyErr);

  // 用假 fetch 验证真正的请求形态（不联网）
  const calls = [];
  const fake = async function (url, init) {
    calls.push({ url: url, init: init });
    return {
      ok: true,
      json: async function () { return { choices: [{ message: { content: '{"score":88}' } }] }; },
    };
  };
  const out = await I.chat(
    { baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", apiKey: "sk-test" },
    [{ role: "user", content: "hi" }],
    { fetch: fake, jsonMode: true }
  );
  check("面试：请求打到 /v1/chat/completions", calls[0].url === "https://api.deepseek.com/v1/chat/completions", calls[0].url);
  check("面试：带 Bearer 与 json 模式", calls[0].init.headers.Authorization === "Bearer sk-test" && JSON.parse(calls[0].init.body).response_format.type === "json_object");
  check("面试：返回正文被取出", out === '{"score":88}');
}

// ── 输入：可信事件优先，合成事件只是兜底 ──
{
  const D = sandbox.JobPilotDom;
  const mk = function () {
    return {
      tagName: "TEXTAREA",
      value: "",
      events: 0,
      focus: function () {},
      select: function () {},
      dispatchEvent: function () { this.events += 1; },
    };
  };

  const el1 = mk();
  sandbox.document.execCommand = function (cmd, ui, val) {
    if (cmd !== "insertText") return false;
    el1.value = val;
    return true;
  };
  const trusted = D.setInputValue(el1, "您好，我对这个岗位很感兴趣");
  check("输入：先走 execCommand 可信输入", trusted === true && el1.value === "您好，我对这个岗位很感兴趣", String(trusted));
  check("输入：可信路径不再派发合成事件", el1.events === 0, String(el1.events));
  delete sandbox.document.execCommand;

  const el2 = mk();
  const usedTrusted = D.setInputValue(el2, "兜底文本");
  check("输入：execCommand 不可用时退回 setter", usedTrusted === false && el2.value === "兜底文本", String(usedTrusted));
  check("输入：兜底路径仍派发 input+change", el2.events === 2, String(el2.events));
}

// ── 巡检闹钟：没有 BOSS 标签页时不许自己开新标签 ──
{
  const bgSandbox = { console, setTimeout, clearTimeout, Math, Date, JSON, String, Number, Object, Array, Promise, Set };
  bgSandbox.globalThis = bgSandbox;
  bgSandbox.importScripts = function () {};
  const bgStore = { config: { enabled: true } };
  const sent = [];
  bgSandbox.chrome = {
    storage: {
      local: {
        get: function (keys, cb) {
          const o = {};
          (Array.isArray(keys) ? keys : [keys]).forEach(function (k) { if (k in bgStore) o[k] = bgStore[k]; });
          cb(o);
        },
        set: function (o, cb) { Object.assign(bgStore, o); if (cb) cb(); },
      },
      onChanged: { addListener: function () {} },
    },
    runtime: {
      onInstalled: { addListener: function () {} },
      onStartup: { addListener: function () {} },
      onMessage: { addListener: function () {} },
    },
    alarms: {
      created: [],
      get: function (n, cb) { cb(null); },
      create: function (n, o) { this.created.push([n, o]); },
      clear: function () {},
      onAlarm: { addListener: function () {} },
    },
    tabs: {
      query: function (q, cb) { cb(bgSandbox.__tabs || []); },
      sendMessage: function (id, msg) { sent.push([id, msg]); },
    },
    action: { setBadgeText: function () {}, setBadgeBackgroundColor: function () {} },
  };
  vm.createContext(bgSandbox);
  const runIn = function (f) {
    vm.runInContext(fs.readFileSync(path.join(SRC, f), "utf8"), bgSandbox, { filename: f });
  };
  runIn("storage.js");
  runIn("background.js");

  const BG = bgSandbox.JobPilotBackground;
  check("巡检：只挑 BOSS 标签页", BG.bossTabs([
    { id: 1, url: "https://www.zhipin.com/web/chat" },
    { id: 2, url: "https://example.com" },
  ]).length === 1);

  bgSandbox.__tabs = [];
  let pr = await BG.patrol();
  check("巡检：没开标签页就跳过，不自开", pr.skipped === "no-tab" && sent.length === 0, JSON.stringify(pr));
  const audited = await bgSandbox.JobPilotStorage.recentAudit(5);
  check("巡检：跳过也留痕", audited.some(function (x) { return x.kind === "patrol"; }), JSON.stringify(audited));

  bgSandbox.__tabs = [{ id: 7, url: "https://www.zhipin.com/web/chat" }];
  pr = await BG.patrol();
  check("巡检：叫醒已开的标签页", pr.opened === 1 && sent.length === 1 && sent[0][1].type === "jobpilot:runNow", JSON.stringify(sent));

  BG.syncAlarm();
  check("巡检：开着自动运行才有 30 分钟闹钟", bgSandbox.chrome.alarms.created.some(function (c) {
    return c[0] === BG.PATROL_ALARM && c[1].periodInMinutes === 30;
  }), JSON.stringify(bgSandbox.chrome.alarms.created));
}

// ── 面试页：文件齐、配置合并不丢字段 ──
{
  const page = fs.readFileSync(path.join(EXT_ROOT, "src", "interview.html"), "utf8");
  const scripts = (page.match(/src="([^"]+\.js)"/g) || []).map(function (s) { return s.slice(5, -1); });
  check("面试页：引用的脚本都存在", scripts.length >= 3 && scripts.every(function (f) {
    return fs.existsSync(path.join(EXT_ROOT, "src", f));
  }), JSON.stringify(scripts));
  check("面试页：有 JD 与简历输入框", page.includes('id="jd"') && page.includes('id="resume"'));

  // 只填了 apiKey 时，baseUrl/model 必须留默认值（合并是按字段，不是整块覆盖）
  memStore.config = { model: { apiKey: "sk-only-key" } };
  const merged = await S.loadConfig();
  check("面试配置：只填 Key 时地址仍有默认值", merged.model.baseUrl === "https://api.deepseek.com", merged.model.baseUrl);
  check("面试配置：模型名有默认值", merged.model.model === "deepseek-chat", merged.model.model);
  check("面试配置：Key 存下来了", merged.model.apiKey === "sk-only-key");
  check("面试配置：默认没有 Key", S.DEFAULT_CONFIG.model.apiKey === "");
}

// ── 投递节奏与日上限（PRD F-05） ──
{
  check("PRD 日投上限：默认 30", S.DEFAULT_CONFIG.monitor.max_greetings_per_day === 30);
  check("PRD 间隔：下限 60s", S.DEFAULT_CONFIG.monitor.greet_gap_min_ms === 60000);
  check("PRD 间隔：上限 180s", S.DEFAULT_CONFIG.monitor.greet_gap_max_ms === 180000);

  const before = Date.now();
  const c1 = await S.bumpCounter("greetCount", "jx", { nextGreetAt: before + 120000 });
  check("投递后写入下次可投时间", typeof c1.nextGreetAt === "number" && c1.nextGreetAt > before);
  check("投递计数按天累加", c1.greetCount === 1, String(c1.greetCount));

  // 没有 nextGreetAt 的旧计数器不该被卡住
  const bare = await S.loadCounter();
  delete bare.nextGreetAt;
  memStore.counter = bare;
  const c2 = await S.loadCounter();
  check("旧数据没有 nextGreetAt 时视为可投", !c2.nextGreetAt);
}

// ── F-09 逐字可查的证据链 ──
{
  const CO = sandbox.JobPilotCompany;
  const TEXT = "该公司 2025 年因拖欠工资被仲裁，员工反馈还经常加班，另有一笔罚款未缴。";

  check("证据：原文里有就能核对上", CO.verifyQuote(TEXT, "拖欠工资") === true);
  check("证据：原文里没有就核对不上", CO.verifyQuote(TEXT, "五险一金齐全") === false);
  check("证据：空引用不算证据", CO.verifyQuote(TEXT, "") === false);

  const ev = CO.collectEvidence(TEXT, "src1", 16);
  check("证据：强信号被收进来", ev.some(function (e) { return e.rule === "拖欠"; }), JSON.stringify(ev.map(function (e) { return e.rule; })));
  check("证据：每条都带逐字引用", ev.every(function (e) { return CO.verifyQuote(TEXT, e.quote); }), JSON.stringify(ev));
  check("证据：弱信号单独不成立（有强信号时才收）", ev.every(function (e) { return e.strength === "strong" || ev.some(function (x) { return x.strength === "strong"; }); }));

  // 对付文字之外的噪音源：句子本身干净就不该产出任何证据
  const clean = CO.collectEvidence("这是一家做企业服务的公司，团队二十人。", "src2", 16);
  check("证据：干净原文不产出任何一条", clean.length === 0, JSON.stringify(clean));

  // 评级只认能逐字找到的证据
  check("评级：一条证据都没有 → 不给评级", CO.gradeWithEvidence([]).level === null);
  check("评级：只有弱信号 → low", CO.gradeWithEvidence([{ strength: "weak", quote: "加班" }]).level === "low");
  check("评级：一条强信号 → medium", CO.gradeWithEvidence([{ strength: "strong", quote: "拖欠" }]).level === "medium");
  check("评级：两条强信号 → high", CO.gradeWithEvidence([
    { strength: "strong", quote: "拖欠" },
    { strength: "strong", quote: "仲裁" },
  ]).level === "high");
}

// ── F-10 投递对账 ──
{
  const RC = sandbox.JobPilotReconcile;
  const delivered = [
    { job: { id: "j1", title: "Java 开发工程师", company: "某某科技" }, at: "2026-12-04T10:00:00Z" },
    { job: { id: "j2", title: "前端工程师", company: "另一个公司" }, at: "2026-12-04T10:05:00Z" },
    { job: { id: "j1", title: "Java 开发工程师", company: "某某科技" }, at: "2026-12-04T10:09:00Z" },
  ];
  const rows = [
    { name: "王女士", title: "Java 开发工程师", last: "您好，方便发一下简历吗", text: "王女士 Java 开发工程师 某某科技 您好，方便发一下简历吗" },
  ];

  const res = RC.matchDelivered(delivered, rows);
  check("对账：同一个岗位重复投递只算一次", res.length === 2, String(res.length));
  check("对账：列表里有的判为到达", res[0].reached === true && !!res[0].evidence, JSON.stringify(res[0]));
  check("对账：列表里没有的判为未到达", res[1].reached === false && res[1].evidence === "");

  const sum = RC.summarize(res);
  check("对账：汇总算得出到达率", sum.total === 2 && sum.reached === 1 && sum.rate === 50, JSON.stringify(sum));
  check("对账：没有投递记录时到达率是 0 而不是 NaN", RC.summarize([]).rate === 0);
  check("对账：空输入不炸", RC.matchDelivered(null, null).length === 0);
}

// ── F-12 选择器探针 ──
{
  const PB = sandbox.JobPilotProbe;
  const live = { querySelectorAll: function (sel) { return sel === "a.ok" ? [{ tagName: "A" }] : []; } };
  const target = { key: "k", name: "招呼语入口", where: "职位详情页", selectors: ["a.bad", "a.ok"] };

  const one = PB.probeOne(target, live);
  check("探针：找到一个选择器就算在", one.ok === true && one.hits.length === 1, JSON.stringify(one));
  check("探针：命中的是活的那个", one.hits[0] === "a.ok", one.hits[0]);

  const dead = PB.probeOne(target, { querySelectorAll: function () { return []; } });
  check("探针：全都不在就报找不到", dead.ok === false && dead.hits.length === 0);

  const run = PB.runProbe({ querySelectorAll: function () { return []; } });
  check("探针：全页结果带时间戳与汇总", !!run.at && run.results.length === PB.TARGETS.length, run.summary);
  check("探针：全挂时 ok 为 false", run.ok === false && run.failed.length === PB.TARGETS.length);

  // 探针不能和 dom.js 共用选择器 —— 共用就失去了独立断言的意义
  const domSrc = fs.readFileSync(path.join(SRC, "dom.js"), "utf8");
  const probeSrc = fs.readFileSync(path.join(SRC, "probe.js"), "utf8");
  check("探针：选择器独立于 dom.js（不引用 dom.js）", !/JobPilotDom|D\.(CHAT|SEND|MESSAGE)/.test(probeSrc));
  check("探针：管的是 PRD 里点名的六个控件", PB.TARGETS.length === 6, String(PB.TARGETS.length));
  void domSrc;
}

// ── F-11 待办队列 / F-13 漏斗 ──
{
  const S2 = sandbox.JobPilotStorage;
  memStore.pending = [];
  const job = { id: "p1", title: "Java 开发工程师", company: "某某科技" };
  const a = await S2.addPending({ job: job, hr: "您好，请发简历", reason: "no_factual_answer" });
  check("队列：转人工的会话进队列", a && a.status === "pending" && !!a.id, JSON.stringify(a));
  check("队列：带上了草稿与原因", a.draft === "" && a.reason === "no_factual_answer");

  await S2.addPending({ job: job, hr: "您好，请发简历", reason: "no_factual_answer" });
  check("队列：同一会话不重复排队", (await S2.listPending("pending")).length === 1);

  await S2.addPending({ job: job, hr: "您好，请发简历", draft: "好的，已发送。", reason: "draft_blocked" });
  const afterDraft = await S2.listPending("pending");
  check("队列：后来带草稿的会补上草稿", afterDraft[0].draft === "好的，已发送。", JSON.stringify(afterDraft[0]));

  await S2.decidePending(a.id, "sent", "好的，已发送。");
  check("队列：处理过的就离开待办", (await S2.listPending("pending")).length === 0);
  const sentList = await S2.listPending("sent");
  check("队列：发出去的记录下来", sentList.length === 1 && sentList[0].draft === "好的，已发送。", JSON.stringify(sentList[0]));

  await S2.decidePending("不存在的 id", "ignored", "");
  check("队列：改不存在的条目不报错", true);

  // 漏斗只数事实，不推算
  const f = await S2.funnel();
  check("漏斗：七个计数都是数字", ["delivered", "autoSent", "humanNeeded", "blockedOutbound", "failed", "todayDelivered", "todayAutoReply"].every(function (k) {
    return typeof f[k] === "number";
  }), JSON.stringify(f));
  check("漏斗：没有记录时全是 0", f.delivered === 0 && f.autoSent === 0, JSON.stringify(f));
}

// ── 工作台与页面消息接线 ──
{
  const dash = fs.readFileSync(path.join(EXT_ROOT, "src", "sidepanel.html"), "utf8");
  const dashJs = fs.readFileSync(path.join(EXT_ROOT, "src", "dashboard-page.js"), "utf8");
  const content = fs.readFileSync(path.join(SRC, "content.js"), "utf8");
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_ROOT, "manifest.json"), "utf8"));

  check("工作台：四个区块都在", ["funnel", "queue", "probe", "recon"].every(function (id) { return dash.includes('id="' + id + '"'); }));
  check("工作台：脚本都引用到了", dash.includes("storage.js") && dash.includes("dashboard-page.js"));

  ["jobpilot:probe", "jobpilot:reconcile", "jobpilot:approve"].forEach(function (type) {
    check("接线：" + type + " 有监听", content.includes('"' + type + '"'));
  });
  check("接线：批准发送走的是同一个发送函数", /function approveAndSend[\s\S]{0,300}sendMessage\(/.test(content));
  check("接线：那个发送函数本身过出站闸", /async function sendMessage[\s\S]{0,200}guardOutbound\(/.test(content));

  const js = manifest.content_scripts[0].js;
  check("manifest：新脚本都注入了", js.includes("src/reconcile.js") && js.includes("src/probe.js"), js.join(","));
  // 2026-12-06 桥接模式：content.js 之后接 bridge-exec.js（页面执行层要复用 content 的 send）
  check("manifest：content.js 在所有依赖之后、bridge-exec 紧随其后",
    js[js.length - 2] === "src/content.js" && js[js.length - 1] === "src/bridge-exec.js");

  // 「列表里没有」不能说成「没发出去」，这是对账最容易骗自己的地方
  check("工作台：对账措辞不说死", dashJs.includes("不等于没发出去"));
  check("工作台：探针措辞不说死", dashJs.includes("才是真的坏了"));
}

// ── 招呼语与发送窗口（PRD F-04 / F-05） ──
{
  const contentSrc = fs.readFileSync(path.join(SRC, "content.js"), "utf8");

  check("窗口：默认 09:00-17:00（PRD F-05）",
    S.DEFAULT_CONFIG.monitor.send_window.start === "09:00" && S.DEFAULT_CONFIG.monitor.send_window.end === "17:00",
    JSON.stringify(S.DEFAULT_CONFIG.monitor.send_window));

  // 招呼语是发出去的字，不能绕过出站闸 —— 这是「没有例外出口」这条纪律的实证
  const greetIdx = contentSrc.indexOf("const greeting = R.buildGreeting(cfg)");
  const gateIdx = contentSrc.indexOf("G.guardOutbound(greeting, cfg)");
  const inputIdx = contentSrc.indexOf("D.setInputValue(ta, greeting)");
  check("招呼语：先过闸再填框", greetIdx !== -1 && gateIdx > greetIdx && inputIdx > gateIdx,
    [greetIdx, gateIdx, inputIdx].join(","));
  check("招呼语：拦下就排队而不是硬发", /guardOutbound\(greeting, cfg\)[\s\S]{0,400}addPending/.test(contentSrc));

  const okGreet = G.guardOutbound("你好，看到您在招 Java 工程师，我有 3 年经验，方便聊聊吗？", { profile: {}, _resumeText: "" });
  check("招呼语：正常招呼语放行", okGreet.action === G.AUTO_SEND, okGreet.reason);
  const badGreet = G.guardOutbound("我可以保证你三个月内拿到 offer，薪资包在我身上", { profile: {}, _resumeText: "" });
  check("招呼语：带承诺词的招呼语拦下", badGreet.action !== G.AUTO_SEND, badGreet.reason);
}


// ── F-01 简历解析 ──
{
  const RES = sandbox.JobPilotResume;
  const TEXT = [
    "张三",
    "5 年 Java 后端经验，本科，现居杭州，期望 25-30K，一个月内到岗，可接受远程",
    "求职意向：Java 工程师",
    "负责订单系统重构，把接口平均耗时从 800ms 降到 120ms",
    "熟练使用 Spring Boot、MySQL、Redis、Kafka、Docker",
    "github.com/zhangsan",
  ].join("\n");
  const p = RES.parseProfile(TEXT);

  check("简历：抓到姓名", p.name === "张三", p.name);
  check("简历：抓到年限 5", p.years === "5", p.years);
  check("简历：抓到学历", p.education === "本科", p.education);
  check("简历：抓到城市", p.city === "杭州", p.city);
  check("简历：抓到期望薪资", p.expected_salary === "25-30K", p.expected_salary);
  check("简历：抓到到岗时间", p.available_from === "一个月内", p.available_from);
  check("简历：抓到远程意愿", p.remote === true, String(p.remote));
  check("简历：抓到方向", p.direction === "Java 工程师", p.direction);
  check("简历：抓到技能", ["spring", "mysql", "redis", "kafka", "docker"].every(function (s) {
    return p.skills.join(",").toLowerCase().indexOf(s) !== -1;
  }), p.skills.join(","));
  check("简历：亮点只留带结果的句子", p.highlights.length === 1 && p.highlights[0].indexOf("800ms") !== -1, JSON.stringify(p.highlights));

  // 学历取最高，不是取先出现的
  const p2 = RES.parseProfile("本科毕业，后读硕士\n3 年经验\n现居上海");
  check("简历：学历取最高", p2.education === "硕士", p2.education);

  // 只填空，不覆盖手填 —— 手填的比猜的可靠
  const merged = RES.mergeProfile(p, { name: "我自己填的", city: "" });
  check("简历：不覆盖手填字段", merged.profile.name === "我自己填的", merged.profile.name);
  check("简历：空字段才补", merged.profile.city === "杭州" && merged.filled.indexOf("city") !== -1, merged.filled.join(","));
  check("简历：填过的不算进 filled", merged.filled.indexOf("name") === -1, merged.filled.join(","));

  // 编不出来就留空，不许瞎猜
  const empty = RES.parseProfile("想找个工作。");
  check("简历：认不出来就留空", empty.name === "" && empty.years === "" && empty.expected_salary === "", JSON.stringify(empty));

  // docx：zip 里的 document.xml 转文本
  const xml = "<w:p><w:r><w:t>张三</w:t></w:r></w:p><w:p><w:r><w:t>5 年经验 &amp; 本科</w:t></w:r></w:p>";
  const txt = RES.xmlToText(xml);
  check("简历：docx 去标签换行", txt.indexOf("张三") === 0 && txt.indexOf("5 年经验 & 本科") !== -1, JSON.stringify(txt));

  let pdfErr = "";
  try { await RES.fileText({ name: "a.pdf" }); } catch (e) { pdfErr = String(e.message); }
  check("简历：PDF 明确说不支持", pdfErr === "pdf_unsupported", pdfErr);
}

// ── F-02 职位采集 ──
{
  const J = sandbox.JobPilotJobs;
  function el(text) { return { innerText: text, querySelector: function () { return null; }, querySelectorAll: function () { return []; } }; }
  function card(o) {
    return {
      innerText: o.text || o.title + " " + o.company,
      href: o.url,
      querySelector: function (sel) {
        if (sel.indexOf("a[href") === 0) return { href: o.url };
        if (sel.indexOf("job-name") !== -1) return el(o.title);
        if (sel.indexOf("company") !== -1) return el(o.company);
        if (sel.indexOf("salary") !== -1) return el(o.salary || "");
        if (sel.indexOf("job-area") !== -1) return el(o.area || "");
        return null;
      },
      querySelectorAll: function (sel) {
        if (sel.indexOf("tag") !== -1) return (o.tags || []).map(function (x) { return el(x); });
        return [];
      },
    };
  }
  function docOf(cards) {
    return { querySelectorAll: function () { return cards; } };
  }

  const cards = [
    card({ title: "Java 工程师", company: "某科技", salary: "20-30K", area: "杭州", tags: ["3-5年", "本科"], url: "https://www.zhipin.com/job_detail/abc123.html" }),
    card({ title: "后端开发", company: "另一家", salary: "25-35K", area: "上海", tags: [], url: "https://www.zhipin.com/job_detail/def456.html" }),
  ];
  const got = J.collectJobCards(docOf(cards));
  check("采集：认出两张卡片", got.length === 2, got.length);
  check("采集：标题与公司", got[0].title === "Java 工程师" && got[0].company === "某科技", got[0].title + "/" + got[0].company);
  check("采集：id 来自职位 url", got[0].id === "abc123", got[0].id);
  check("采集：薪资地点标签都在", got[0].salary === "20-30K" && got[0].area === "杭州" && got[0].tags.length === 2, JSON.stringify(got[0]));
  check("采集：留了卡片原文给评分用依据", typeof got[0].text === "string" && got[0].text.length > 0, got[0].text);

  // 同一岗位重复出现只算一次
  const dup = J.collectJobCards(docOf([cards[0], cards[0]]));
  check("采集：同一岗位只算一次", dup.length === 1, dup.length);

  // 认不出来就是空数组，不能假装采到
  check("采集：空页面返回空数组", J.collectJobCards(docOf([])).length === 0);
  // 没有标题也没有公司的节点丢弃
  const junk = J.collectJobCards(docOf([card({ title: "", company: "", url: "" })]));
  check("采集：没有标题公司的节点丢弃", junk.length === 0, junk.length);
}

// ── F-03 岗位评分 ──
{
  const J = sandbox.JobPilotJobs;
  const RESUME = "5 年 Java 后端经验，熟练使用 Spring Boot 与 MySQL";
  const JOB = { id: "abc123", title: "Java 工程师", company: "某科技", salary: "20-30K", area: "杭州", tags: ["3-5年"], text: "要求 3-5 年 Java 经验，熟悉 Spring" };

  const trace = J.verifyTrace([
    { point: "经验匹配", quote: "5 年 Java 后端经验", source: "resume" },
    { point: "岗位要求", quote: "熟悉 Spring", source: "job" },
    { point: "编的", quote: "我有大厂十年架构经验", source: "resume" },
  ], JOB, RESUME);
  check("评分：逐字找到的依据留下", trace.length === 2, trace.length);
  check("评分：编造的依据被丢掉", trace.every(function (t) { return t.quote.indexOf("大厂十年") === -1; }), JSON.stringify(trace));

  const ok = J.normalizeScore({ score: 88, verdict: "匹配", trace: [{ point: "经验", quote: "5 年 Java 后端经验", source: "resume" }], gaps: ["没写学历"] }, JOB, RESUME);
  check("评分：有依据就给分", ok.score === 88, ok.score);
  check("评分：缺口保留", ok.gaps.length === 1, JSON.stringify(ok.gaps));

  const noEvidence = J.normalizeScore({ score: 90, verdict: "看着不错", trace: [{ point: "感觉", quote: "感觉挺合适", source: "resume" }] }, JOB, RESUME);
  check("评分：没有逐字依据就不给分", noEvidence.score === null, noEvidence.score);
  check("评分：说清为什么不给分", /逐字/.test(noEvidence.reason), noEvidence.reason);

  check("评分：分数夹上界", J.clampScore(130) === 100, J.clampScore(130));
  check("评分：分数夹下界", J.clampScore(-5) === 0, J.clampScore(-5));
  check("评分：非数字不给分", J.clampScore("很高") === null, J.clampScore("很高"));

  const ranked = J.rankJobs([
    { id: "a", collectedAt: 1, score: null },
    { id: "b", collectedAt: 2, score: { score: 70 } },
    { id: "c", collectedAt: 3, score: { score: 92 } },
  ]);
  check("评分：有分的排前面且按分降序", ranked.map(function (j) { return j.id; }).join(",") === "c,b,a", ranked.map(function (j) { return j.id; }).join(","));

  const msgs = J.buildScoreMessages(JOB, { years: "5" }, RESUME);
  check("评分：提示词要求逐字引用", /逐字/.test(msgs[0].content), msgs[0].content.slice(0, 40));
  check("评分：把简历与岗位都给模型", msgs[1].content.indexOf("5 年 Java 后端经验") !== -1 && msgs[1].content.indexOf("Java 工程师") !== -1);
}

// ── F-02/F-03 存储与接线 ──
{
  await S.clearJobs();
  const r1 = await S.saveJobs([
    { id: "a", title: "Java 工程师", company: "甲", collectedAt: 10 },
    { id: "b", title: "后端", company: "乙", collectedAt: 20 },
  ]);
  check("职位池：新增两条", r1.total === 2 && r1.added === 2, JSON.stringify(r1));

  const r2 = await S.saveJobs([{ id: "a", title: "Java 高级工程师", company: "甲", collectedAt: 30 }]);
  check("职位池：同 id 更新不新增", r2.total === 2 && r2.updated === 1, JSON.stringify(r2));
  const after = await S.listJobs();
  check("职位池：更新的字段生效", after.filter(function (j) { return j.id === "a"; })[0].title === "Java 高级工程师");

  await S.setJobScore("a", { score: 91, verdict: "匹配", trace: [] });
  await S.saveJobs([{ id: "a", title: "Java 高级工程师", company: "甲", collectedAt: 40 }]);
  const kept = (await S.listJobs()).filter(function (j) { return j.id === "a"; })[0];
  check("职位池：重采不清掉已打的分", kept.score && kept.score.score === 91, JSON.stringify(kept.score));
  check("职位池：按采集时间新的在前", (await S.listJobs())[0].id === "a", JSON.stringify((await S.listJobs()).map(function (j) { return j.id; })));

  await S.clearJobs();
  check("职位池：清空", (await S.listJobs()).length === 0);
}

// ── F-01/F-02/F-03 页面接线 ──
{
  const dashHtml = fs.readFileSync(path.join(SRC, "sidepanel.html"), "utf8");
  const dashJs = fs.readFileSync(path.join(SRC, "dashboard-page.js"), "utf8");
  const popHtml = fs.readFileSync(path.join(SRC, "sidepanel.html"), "utf8");
  const popJs = fs.readFileSync(path.join(SRC, "popup.js"), "utf8");
  const contentSrc = fs.readFileSync(path.join(SRC, "content.js"), "utf8");
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8"));

  check("工作台：职位池三个按钮都在", ['id="collect"', 'id="score"', 'id="clearJobs"'].every(function (s) { return dashHtml.indexOf(s) !== -1; }));
  check("工作台：引了 jobs.js 与 interview.js", dashHtml.indexOf('src="jobs.js"') !== -1 && dashHtml.indexOf('src="interview.js"') !== -1);
  check("工作台：采集走页面消息", dashJs.indexOf("jobpilot:collect") !== -1);
  check("工作台：按 distinction 先评分再落库",
    dashJs.indexOf("normalizeScore") !== -1 && dashJs.indexOf("normalizeScore") < dashJs.indexOf("setJobScore"));
  check("内容脚本：有 collect 消息分支", /jobpilot:collect/.test(contentSrc) && /function collectHere/.test(contentSrc));
  check("内容脚本：采集会留痕", /recordAudit\(\{\s*kind:\s*"collected"/.test(contentSrc));
  check("清单：resume.js 与 jobs.js 都在注入顺序里",
    manifest.content_scripts[0].js.indexOf("src/resume.js") !== -1 && manifest.content_scripts[0].js.indexOf("src/jobs.js") !== -1,
    manifest.content_scripts[0].js.join(","));
  check("清单：jobs.js 在 content.js 之前", manifest.content_scripts[0].js.indexOf("src/jobs.js") < manifest.content_scripts[0].js.indexOf("src/content.js"));

  check("弹窗：有解析按钮与文件选择", popHtml.indexOf('id="parseResume"') !== -1 && popHtml.indexOf('id="resumeFile"') !== -1);
  check("弹窗：引了 resume.js", popHtml.indexOf('src="resume.js"') !== -1);
  check("弹窗：解析只补空字段", popJs.indexOf("mergeProfile") !== -1 && popJs.indexOf("parseProfile") !== -1);
  check("弹窗：PDF 不支持要说清", /pdf_unsupported/.test(popJs));
}

  // ── 侧边栏模式：13 项在页面上的落点 ──
  {
    const manifest = JSON.parse(fs.readFileSync(path.join(EXT_ROOT, "manifest.json"), "utf8"));
    const panel = fs.readFileSync(path.join(SRC, "sidepanel.html"), "utf8");
    const extras = fs.readFileSync(path.join(SRC, "sidepanel-extras.js"), "utf8");
    const bg = fs.readFileSync(path.join(SRC, "background.js"), "utf8");

    check("侧边栏：manifest 声明 side_panel 指向它",
      manifest.side_panel && manifest.side_panel.default_path === "src/bridge-panel.html", JSON.stringify(manifest.side_panel));
    check("侧边栏：有 sidePanel 权限", (manifest.permissions || []).indexOf("sidePanel") !== -1, (manifest.permissions || []).join(","));
    check("侧边栏：不再弹 popup", !manifest.action || !manifest.action.default_popup, JSON.stringify(manifest.action));
    check("侧边栏：点图标直接开面板", /setPanelBehavior\(\{\s*openPanelOnActionClick:\s*true/.test(bg));
    check("侧边栏：老的两个页面已删除",
      !fs.existsSync(path.join(SRC, "popup.html")) && !fs.existsSync(path.join(SRC, "dashboard.html")));
    check("侧边栏：脚本按依赖顺序挂齐",
      ["storage.js", "company.js", "resume.js", "interview.js", "jobs.js", "dashboard-page.js", "popup.js", "sidepanel-extras.js"]
        .every(function (f) { return panel.indexOf('src="' + f + '"') !== -1; }));

    // 13 项各自在页面上都有一个能点的入口，不是只有代码
    const spots = [
      ["F-01", "parseResume"], ["F-02", "collect"], ["F-03", "score"], ["F-04", "greet"],
      ["F-05", "gapMin"], ["F-06", "patrolInfo"], ["F-07", "guardInfo"], ["F-08", "max_auto"],
      ["F-09", "companyName"], ["F-10", "recon"], ["F-11", "queue"], ["F-12", "probe"], ["F-13", "funnel"],
    ];
    spots.forEach(function (pair) {
      check("页面有 " + pair[0] + " 的入口 #" + pair[1], panel.indexOf('id="' + pair[1] + '"') !== -1);
    });

    // 新接的三件套必须真的读写配置键，不能只是几个摆设输入框
    ["greet_gap_min_ms", "send_window", "day_off_probability"].forEach(function (k) {
      check("节流输入框写的是真键 " + k, extras.indexOf(k) !== -1);
    });
    check("模型 Key 有自己的输入框", panel.indexOf('id="modelApiKey"') !== -1 && extras.indexOf("modelApiKey") !== -1);
    check("巡检说明读的是真记录", extras.indexOf('r.kind === "patrol"') !== -1);
    check("间隔颠倒时自动换序", /if \(hi < lo\)/.test(extras));
  }

// ── 汇总 ──
console.log("");
if (failures.length) {
  console.log("失败项：");
  failures.forEach(function (f) { console.log("  ✗ " + f); });
  console.log("");
}
console.log("通过 " + pass + " / 失败 " + fail + " / 共 " + (pass + fail));
  process.exit(fail ? 1 : 0);
}

main().catch(function (e) {
  console.error("自检崩溃：", e);
  process.exit(2);
});
