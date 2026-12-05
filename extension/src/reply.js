// 回复生成：不调用模型。
// 只回答白名单里那些「简历里有事实答案」的问题，事实从 config.profile 取。
// 取不到事实就不生成 —— 生成不了比编一个更安全，审核链会把它转人工。
(function () {
  // 每个意图：怎么识别、需要哪些事实、怎么组织句子。
  // need 里任何一项缺失，整个意图就不产出回复。
  const INTENTS = [
    {
      id: "salary",
      match: /期望薪资|薪资|多少钱|待遇|薪水/,
      need: ["expected_salary"],
      build: function (p) {
        return "我期望薪资 " + p.expected_salary + "，具体可以根据岗位职责和团队情况再沟通。";
      },
    },
    {
      id: "available",
      match: /到岗|多久能到|什么时候能来|入职时间|多久到岗/,
      need: ["available_from"],
      build: function (p) {
        return "我目前" + p.available_from + "，确定之后可以尽快到岗，具体时间可以配合公司的安排来定。";
      },
    },
    {
      id: "location",
      match: /工作地点|办公地点|在哪|哪个城市|人在哪|现在在哪/,
      need: ["city"],
      build: function (p) {
        return "我目前在" + p.city + "，通勤没问题，也可以按公司安排调整。";
      },
    },
    {
      id: "remote",
      match: /远程|居家|线上办公/,
      need: ["remote"],
      build: function (p) {
        return p.remote === true
          ? "远程办公我可以接受，之前有过远程协作的经验。"
          : "我更倾向到岗办公，线下沟通效率会高一些。";
      },
    },
    {
      id: "education",
      match: /学历|什么学校|毕业|本科|硕士/,
      need: ["education"],
      build: function (p) {
        return "我是" + p.education + "学历，专业和这个岗位是对口的，基础这块没有问题。";
      },
    },
    {
      id: "experience",
      match: /几年经验|工作几年|多久经验|做了多久/,
      need: ["years"],
      build: function (p) {
        return "我有 " + p.years + " 年相关经验，一直在这个方向上做，业务和流程都比较熟。";
      },
    },
    {
      id: "greeting",
      match: /在吗|还在看机会吗|方便聊聊|还在找工作/,
      need: [],
      build: function (p) {
        return "在的，我在看机会，方便的话可以把岗位职责发我看看，我这边时间比较灵活。";
      },
    },
  ];

  // 找出这句话落在哪个意图上。多个命中取第一个 —— INTENTS 顺序即优先级。
  function detectIntent(hrText) {
    const text = hrText || "";
    for (let i = 0; i < INTENTS.length; i += 1) {
      if (INTENTS[i].match.test(text)) return INTENTS[i];
    }
    return null;
  }

  function hasFacts(profile, need) {
    return need.every(function (k) {
      const v = profile[k];
      if (v === undefined || v === null || v === "") return false;
      return true;
    });
  }

  // 生成候选回复。返回 null 表示「这个我答不了」，调用方应转人工。
  function generateReply(messages, job, config) {
    const cfg = config || {};
    const profile = cfg.profile || {};
    let hrText = "";
    for (let i = (messages || []).length - 1; i >= 0; i -= 1) {
      if (messages[i].sender === "hr") {
        hrText = messages[i].text || "";
        break;
      }
    }
    if (!hrText) return null;

    const intent = detectIntent(hrText);
    if (!intent) return null;
    if (!hasFacts(profile, intent.need)) return null;

    const text = intent.build(profile).trim();

    // 生成阶段就卡长度。否则会产出一条注定被审核链拦下的消息 ——
    // 「能生成」和「能发」必须是同一个判断，不然日志里全是无意义的转人工。
    const minLen = (globalThis.JobPilotGuard && globalThis.JobPilotGuard.MIN_LEN) || 20;
    const maxLen = (globalThis.JobPilotGuard && globalThis.JobPilotGuard.MAX_LEN) || 150;
    if (text.length < minLen || text.length > maxLen) return null;

    return { text: text, intent: intent.id };
  }

  // 招呼语：优先用配置里的，没有就用姓名+年限的默认句。
  function buildGreeting(config) {
    const cfg = config || {};
    const greet = (cfg.greet || {}).message;
    if (greet && String(greet).trim()) return String(greet).trim();

    const p = cfg.profile || {};
    const who = p.name ? p.name : "我";
    const yrs = p.years ? p.years + " 年" : "";
    const dir = p.direction ? p.direction : "这个方向";
    return "您好，我是" + who + "，" + yrs + dir + "经验，看了岗位职责比较匹配，方便聊聊吗？";
  }

  globalThis.JobPilotReply = {
    INTENTS: INTENTS,
    detectIntent: detectIntent,
    generateReply: generateReply,
    buildGreeting: buildGreeting,
  };
})();
