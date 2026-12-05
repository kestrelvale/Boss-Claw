// 页面操作层：只做「看页面、点按钮、读消息」。
// 所有选择器都来自 bosshunter 的实测代码，不猜。
(function () {
  // ---- 职位详情页：投递入口 ----
  // 来源 bosshunter/src/bosshunter/executor/sender.py:35-44，按优先级排列。
  const CHAT_BUTTON_SELECTOR = [
    'a[redirect-url*="/web/geek/chat"]',
    'a[data-url*="/friend/add"]',
    "a.btn-startchat",
    '[ka="job_detail_chat"]',
    '[ka^="go_chat"]',
    '[ka*="gochat"]',
    ".op-btn-chat",
    ".btn-startchat-wrap",
  ];

  // 来源 sender.py:46 起。页面出现任一条，说明这个岗位不能再投。
  const JOB_CLOSED_MARKERS = [
    "访问的页面不存在", "您访问的页面不存在", "Oops!",
    "职位已关闭", "职位已经关闭", "该职位已关闭", "此职位已关闭", "岗位已关闭",
    "该职位已下线", "该职位已下架", "职位已下线", "职位已下架",
    "该职位已暂停招聘", "该职位暂停招聘", "职位暂停招聘",
    "停止招聘", "已停止招聘", "暂停招聘", "招聘已暂停",
    "该职位已招满", "职位已招满", "已招满",
    "该职位暂不招人", "暂不招人",
  ];

  // ---- 聊天页 ----
  const MESSAGE_SELECTOR = ".chat-message, .message-item";

  // ---- 聊天列表（对账用，PRD F-10）----
  // 行容器按优先级排列，取自 bosshunter 的 chat_list 读取代码。
  const CHAT_LIST_SELECTOR = [
    ".chat-user",
    ".geek-chat-item",
    ".user-list .chat-user",
    ".chat-record-list .chat-user",
  ];
  const CHAT_ROW_NAME = ".geek-name, .name-box .name, .title-name, .name";
  const CHAT_ROW_TITLE = ".source-job .job-name, .title-box .job-name, .job-name";
  const CHAT_ROW_MSG = ".message, .last-msg, .latest-msg";

  const SYSTEM_RE =
    /正在与Boss.+沟通|近30天过滤了.+BOSS发来的消息|你与该职位竞争者PK情况|新岗位速递|VIP数据总结|根据你的历史开聊\/收藏岗位|根据你的开聊\/收藏岗位.+为你推荐\d+个新岗位|识别到以下新发布岗位你可能感兴趣|我是你的求职助手|感谢您使用VIP权益|(?:您的|VIP)权益已到期|点击续费vip|牛人vip怎么样|附件简历请求已发送|附件简历已发送给对方|附件简历.{0,80}已发送给Boss/i;

  const ME_RE =
    /(^|\s|[-_])(item-myself|message-self|msg-self|is-self|my-message|message-mine|from-me|outgoing)(\s|$|[-_])/;
  const HR_RE =
    /(^|\s|[-_])(item-friend|message-other|message-receive|from-other|incoming)(\s|$|[-_])/;

  const RESUME_REQUEST_RE = /简历|附件|发一份|发我|作品集/;

  function q(sel, root) {
    return (root || document).querySelector(sel);
  }

  function qAll(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  }

  function isVisible(el) {
    if (!el) return false;
    if (!el.getClientRects().length) return false;
    const st = getComputedStyle(el);
    return st.visibility !== "hidden" && st.display !== "none";
  }

  // 只取渲染文本，跳过 script/style，避免把埋点数据当成消息内容。
  function visibleText(el) {
    if (!el) return "";
    const clone = el.cloneNode(true);
    Array.prototype.slice.call(clone.querySelectorAll("script,style,noscript")).forEach(function (n) {
      n.remove();
    });
    return (clone.innerText || clone.textContent || "").replace(/\s+/g, " ").trim();
  }

  // 页面上是否出现了「职位不可投」的标志
  function pageLooksClosed() {
    const body = document.body ? document.body.innerText || "" : "";
    for (let i = 0; i < JOB_CLOSED_MARKERS.length; i += 1) {
      if (body.includes(JOB_CLOSED_MARKERS[i])) return JOB_CLOSED_MARKERS[i];
    }
    return null;
  }

  function findChatButton() {
    for (let i = 0; i < CHAT_BUTTON_SELECTOR.length; i += 1) {
      const el = q(CHAT_BUTTON_SELECTOR[i]);
      if (isVisible(el)) return el;
    }
    return null;
  }

  // 来源 sender.py:185-218。三种弹窗，处理方式不同：
  // preset_greeting = 预设招呼语确认框，直接确认；
  // startchat_dialog = 有输入框，要填自己的招呼语。
  function detectGreetPopup() {
    const preset = q(".greet-boss-pop, .greet-pop");
    if (isVisible(preset)) return { popup: true, kind: "preset_greeting", el: preset };

    const dialog = q(".dialog-wrap.startchat-dialog");
    if (isVisible(dialog) && q("textarea.input-area", dialog)) {
      return { popup: true, kind: "startchat_dialog", el: dialog };
    }

    const generic = q(".dialog-wrap");
    if (isVisible(generic) && !q("textarea.input-area", generic)) {
      if (/预设招呼语|默认招呼语|自动招呼语|打招呼语/.test(visibleText(generic))) {
        return { popup: true, kind: "preset_greeting", el: generic };
      }
    }

    return { popup: false, kind: null, el: null };
  }

  // 消息归属：这是谁的发言。判错会把 HR 的话当成自己说的，
  // 于是「避免重复」失效、审核链的意图判断也跟着错。
  function senderOf(el) {
    const cls = (el.className || "") + " " + (el.parentElement ? el.parentElement.className || "" : "");
    const t = visibleText(el);
    if (SYSTEM_RE.test(t)) return "system";
    if (ME_RE.test(cls)) return "me";
    if (HR_RE.test(cls)) return "hr";
    return "unknown";
  }

  function readMessages(root) {
    const scope = root || document;
    let nodes = qAll(MESSAGE_SELECTOR, scope);
    if (!nodes.length) {
      nodes = qAll(".message-list li, .chat-conversation .item-friend, .chat-conversation .item-myself", scope);
    }
    return nodes
      .map(function (el) {
        const sender = senderOf(el);
        const text = visibleText(el).slice(0, 500);
        return { sender: sender, text: text, kind: RESUME_REQUEST_RE.test(text) ? "resume_request_card" : "text" };
      })
      .filter(function (m) {
        return m.text && m.sender !== "system";
      });
  }

  function findChatInput() {
    const cands = ["#chat-input", "textarea.input-area", ".chat-input textarea", ".chat-editor textarea"];
    for (let i = 0; i < cands.length; i += 1) {
      const el = q(cands[i]);
      if (isVisible(el)) return el;
    }
    return null;
  }

  function findSendButton() {
    const cands = [".btn-send", ".send-btn", ".chat-op .btn-send"];
    for (let i = 0; i < cands.length; i += 1) {
      const el = q(cands[i]);
      if (isVisible(el)) return el;
    }
    return null;
  }

  // 输入框赋值。两条路，优先级不同：
  // 1) execCommand('insertText')：浏览器自己产出的编辑，input 事件 isTrusted=true。
  //    合成事件（isTrusted=false）是页面侧能直接看出来的脚本特征，能不用就不用。
  // 2) 原生 setter + 派发 input：execCommand 不可用时兜底，React 受控输入也认这条路。
  // 返回 true 表示走了可信输入。
  function setInputValue(el, value) {
    try {
      if (el.focus) el.focus();
      if (typeof document.execCommand === "function") {
        if (typeof el.select === "function") {
          el.select();
        } else {
          const range = document.createRange();
          range.selectNodeContents(el);
          const sel = window.getSelection();
          if (sel) {
            sel.removeAllRanges();
            sel.addRange(range);
          }
        }
        if (document.execCommand("insertText", false, value) === true &&
            String(el.value) === String(value)) {
          return true;
        }
      }
    } catch (e) { /* 落到下面的兜底 */ }

    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, "value");
    if (desc && desc.set) desc.set.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return false;
  }

  function waitFor(fn, timeoutMs, intervalMs) {
    const timeout = timeoutMs || 5000;
    const step = intervalMs || 200;
    return new Promise(function (resolve) {
      const started = Date.now();
      (function tick() {
        let val = null;
        try {
          val = fn();
        } catch (e) {
          val = null;
        }
        if (val) return resolve(val);
        if (Date.now() - started > timeout) return resolve(null);
        setTimeout(tick, step);
      })();
    });
  }

  function sleep(ms) {
    return new Promise(function (r) { setTimeout(r, ms); });
  }

  // 读聊天列表：每行给出名字、岗位、最后一句话、整行文本。
  // 整行文本是给对账做模糊匹配用的 —— 版面结构变化时靠它兜底。
  function readChatList() {
    let rows = [];
    for (let i = 0; i < CHAT_LIST_SELECTOR.length; i += 1) {
      const els = qAll(CHAT_LIST_SELECTOR[i]);
      if (els.length) { rows = els; break; }
    }
    return rows
      .map(function (el) {
        return {
          name: visibleText(q(CHAT_ROW_NAME, el)).trim(),
          title: visibleText(q(CHAT_ROW_TITLE, el)).trim(),
          last: visibleText(q(CHAT_ROW_MSG, el)).trim(),
          text: visibleText(el).trim(),
        };
      })
      .filter(function (r) { return r.text; });
  }

  globalThis.JobPilotDom = {
    CHAT_BUTTON_SELECTOR: CHAT_BUTTON_SELECTOR,
    JOB_CLOSED_MARKERS: JOB_CLOSED_MARKERS,
    MESSAGE_SELECTOR: MESSAGE_SELECTOR,
    CHAT_LIST_SELECTOR: CHAT_LIST_SELECTOR,
    readChatList: readChatList,
    q: q,
    qAll: qAll,
    isVisible: isVisible,
    visibleText: visibleText,
    pageLooksClosed: pageLooksClosed,
    findChatButton: findChatButton,
    detectGreetPopup: detectGreetPopup,
    senderOf: senderOf,
    readMessages: readMessages,
    findChatInput: findChatInput,
    findSendButton: findSendButton,
    setInputValue: setInputValue,
    waitFor: waitFor,
    sleep: sleep,
  };
})();
