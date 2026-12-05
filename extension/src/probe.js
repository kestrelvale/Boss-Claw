// 选择器存活探针（PRD F-12）：BOSS 改版时，最先坏掉的是选择器，
// 而坏了的表现是「静默跳过」—— 跑得通、什么都不做、看起来一切正常。
// 探针就是把这个静默变成一条明确的告警。
//
// 这里的选择器是**独立抄一份**的，不从 dom.js 读。探针的价值在于独立断言：
// 若共用同一份常量，dom.js 里写错的选择器会被探针一起判为「正常」。
(function () {
  const TARGETS = [
    {
      key: "chat_button",
      name: "招呼语入口",
      where: "职位详情页",
      selectors: [
        'a[redirect-url*="/web/geek/chat"]',
        'a[data-url*="/friend/add"]',
        "a.btn-startchat",
        '[ka="job_detail_chat"]',
        '[ka^="go_chat"]',
        '[ka*="gochat"]',
        ".op-btn-chat",
        ".btn-startchat-wrap",
      ],
    },
    {
      key: "greet_popup",
      name: "招呼语弹窗",
      where: "职位详情页",
      selectors: [".greet-boss-pop", ".greet-pop", ".dialog-wrap.startchat-dialog", ".dialog-wrap"],
    },
    {
      key: "chat_list",
      name: "聊天列表",
      where: "聊天页",
      selectors: [".chat-user", ".geek-chat-item", ".user-list .chat-user", ".chat-record-list .chat-user"],
    },
    {
      key: "chat_input",
      name: "聊天输入框",
      where: "聊天页",
      selectors: ["#chat-input", "textarea.input-area", ".chat-input textarea", ".chat-editor textarea"],
    },
    {
      key: "send_button",
      name: "发送按钮",
      where: "聊天页",
      selectors: [".btn-send", ".send-btn", ".chat-op .btn-send"],
    },
    {
      key: "message",
      name: "消息气泡",
      where: "聊天页",
      selectors: [".chat-message", ".message-item", ".message-list li"],
    },
  ];

  function qAll(sel, doc) {
    const d = doc || document;
    try {
      return Array.prototype.slice.call(d.querySelectorAll(sel));
    } catch (e) {
      return [];
    }
  }

  // 一组选择器里任意一条命中就算存活（它们本来就是按优先级排列的备选）。
  function probeOne(target, doc) {
    const hits = [];
    for (let i = 0; i < target.selectors.length; i += 1) {
      if (qAll(target.selectors[i], doc).length) hits.push(target.selectors[i]);
    }
    return { key: target.key, name: target.name, where: target.where, ok: hits.length > 0, hits: hits };
  }

  function runProbe(doc) {
    const results = TARGETS.map(function (t) { return probeOne(t, doc); });
    const failed = results.filter(function (r) { return !r.ok; });
    return {
      at: new Date().toISOString(),
      results: results,
      failed: failed,
      ok: failed.length === 0,
      // 页面只会有其中一半的控件（详情页没有聊天输入框），所以「全过」不是期望值，
      // 期望值是「该有的都有」—— 这里只报告，判定交给 dashboard 按页面类型看。
      summary: results.length - failed.length + "/" + results.length,
    };
  }

  globalThis.JobPilotProbe = {
    TARGETS: TARGETS,
    probeOne: probeOne,
    runProbe: runProbe,
  };
})();
