// src/bridge-exec.js —— 页面里的「手」：只执行 BossClaw 让做的 DOM 操作，不自己判断业务
// 加载顺序在 content.js 之后，复用 JobPilotDom / JobPilotJobs / JobPilotContent。
(function () {
  const D = globalThis.JobPilotDom;
  const J = globalThis.JobPilotJobs;
  const C = globalThis.JobPilotContent;

  function pageKind() {
    const u = location.href;
    if (/\/web\/geek\/chat/.test(u)) return 'chat';
    if (/job_detail\//.test(u)) return 'detail';
    if (/\/web\/geek\/job|\/web\/geek\/search|\/shenzhen\/|\/\?/.test(u)) return 'list';
    return 'other';
  }

  function conversationName() {
    const rows = Array.from(document.querySelectorAll(D.CHAT_LIST_SELECTOR.join(', ')));
    const active = rows.find(function (r) { return /active|selected|current/i.test(r.className || ''); }) || rows[0];
    if (!active) return '';
    const nameEl = active.querySelector(D.CHAT_ROW_NAME.join(', '));
    return nameEl ? D.visibleText(nameEl) : '';
  }

  function jobTitle() {
    const el = document.querySelector('.position-name, .job-name, .chat-position .name, .title-box .job-name');
    return el ? D.visibleText(el) : '';
  }

  async function exec(op, args) {
    args = args || {};
    if (op === 'page') {
      return { ok: true, url: location.href, kind: pageKind(), conversation: conversationName() };
    }
    if (op === 'cards') {
      const cards = J.collectJobCards(document);
      return { ok: true, url: location.href, count: cards.length, cards: cards };
    }
    if (op === 'thread') {
      const msgs = D.readMessages(document);
      return {
        ok: true,
        conversation: conversationName(),
        jobTitle: jobTitle(),
        messages: msgs.slice(-20).map(function (m) {
          return { sender: m.sender, text: m.text, kind: m.kind };
        }),
      };
    }
    if (op === 'send') {
      const text = String(args.text || '');
      if (!text.trim()) throw new Error('要发送的文本是空的');
      const r = await C.send(text);
      return { ok: true, result: r };
    }
    if (op === 'probe') {
      return { ok: true, probe: await globalThis.JobPilotProbe.probePage(document) };
    }
    throw new Error('未知操作：' + op);
  }

  chrome.runtime.onMessage.addListener(function (msg, _sender, sendResponse) {
    if (!msg || msg.type !== 'bc:exec') return false;
    exec(msg.op, msg.args)
      .then(sendResponse)
      .catch(function (e) { sendResponse({ ok: false, error: String((e && e.message) || e) }); });
    return true;
  });
})();
