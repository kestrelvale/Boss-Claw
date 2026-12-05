// src/bridge-mode.js —— 插件模式的「整体操作区」
// 分工：插件只做当前标签页的读写与展示；评分、招呼语、回复、面试出题全在 BossClaw。
// 这里不碰 chrome.storage 的业务键，也不调模型 —— 所以插件里不需要 API Key。
(function () {
  const B = globalThis.BossClawBridge;
  if (!B) return;

  const $ = function (id) { return document.getElementById(id); };
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function hint(msg, bad) {
    const el = $('bmHint');
    if (!el) return;
    el.textContent = msg || '';
    el.style.color = bad ? '#c62828' : '#777';
  }

  function bossTab() {
    return new Promise(function (resolve) {
      chrome.tabs.query({}, function (tabs) {
        resolve((tabs || []).filter(function (t) { return (t.url || '').indexOf('zhipin.com') !== -1; })[0] || null);
      });
    });
  }
  function exec(op, args) {
    return bossTab().then(function (tab) {
      if (!tab) throw new Error('没有打开的 BOSS 标签页，先打开 zhipin.com 的页面');
      return chrome.tabs.sendMessage(tab.id, { type: 'bc:exec', op: op, args: args || {} });
    });
  }
  function needBridge() {
    return B.load().then(function (c) {
      if (!c.token) throw new Error('还没连接 BossClaw：点「连接设置」把控制桥令牌粘进去');
      return c;
    });
  }

  // ── 状态 ──
  function renderStatus() {
    return needBridge()
      .then(function () { return B.health(); })
      .then(function (h) {
        $('bmStatus').textContent = '已连接 BossClaw v' + (h.version || '?') + ' · 端口 ' + (h.port || '?');
        $('bmStatus').style.color = '#0a7c2e';
      })
      .catch(function (e) {
        $('bmStatus').textContent = '未连接：' + e.message;
        $('bmStatus').style.color = '#c62828';
      });
  }

  // ── 队列 ──
  let queue = [];
  function renderQueue() {
    const box = $('bmQueue');
    if (!box) return;
    if (!queue.length) { box.innerHTML = '<div class="muted" style="padding:6px 0">BossClaw 里还没有待投递岗位，先「拉取队列」或「采集本页」</div>'; return; }
    box.innerHTML = queue.slice(0, 20).map(function (it, i) {
      const j = it.job || {};
      const score = it.analysis && it.analysis.score != null ? ' · ' + it.analysis.score + ' 分' : '';
      return '<div style="border-top:1px solid #eee;padding:6px 0" data-i="' + i + '">' +
        '<div><b>' + esc(j.title || j.jobTitle || '（无标题）') + '</b> <span class="muted">' + esc(j.company || '') + '</span></div>' +
        '<div class="muted">' + esc(j.salary || '') + ' · ' + esc(it.status || '') + score + '</div>' +
        '<textarea data-draft="' + i + '" placeholder="招呼语（点「生成招呼语」，或自己写）">' + esc(it.deliveryGreeting || '') + '</textarea>' +
        '<div class="row" style="margin-top:4px">' +
        '<button data-act="greet" data-i="' + i + '">生成招呼语</button>' +
        '<button data-act="send" data-i="' + i + '" class="primary">发送</button>' +
        '<span class="hint" data-note="' + i + '"></span></div></div>';
    }).join('');
  }

  function loadQueue() {
    return needBridge()
      .then(function () { return B.pending(); })
      .then(function (items) {
        queue = (items || []).filter(function (it) {
          return it && it.status !== 'sent' && it.status !== 'skipped';
        });
        renderQueue();
        hint('队列里有 ' + queue.length + ' 个待投递岗位');
      })
      .catch(function (e) { hint(e.message, true); });
  }

  function note(i, msg, bad) {
    const el = document.querySelector('[data-note="' + i + '"]');
    if (el) { el.textContent = msg || ''; el.style.color = bad ? '#c62828' : '#0a7c2e'; }
  }

  // 评分 / 招呼语统一走 extScore：模型 Key 在 BossClaw，插件不存密钥
  function score(item) {
    return needBridge().then(function () {
      return B.action('extScore', { job: item.job || {} });
    }).then(function (r) {
      if (!r || r.ok === false) throw new Error((r && (r.error || r.message)) || '评分失败');
      return (r.next && (r.next.next || r.next)) || {};
    });
  }

  function onGreet(i) {
    const it = queue[i];
    if (!it) return;
    note(i, '生成中…');
    score(it).then(function (out) {
      const g = out.greeting || '';
      const ta = document.querySelector('[data-draft="' + i + '"]');
      if (ta && g) ta.value = g;
      note(i, g ? '已生成招呼语' : '没有生成招呼语（看 BossClaw 里的提示）', !g);
    }).catch(function (e) { note(i, e.message, true); });
  }

  function onSend(i) {
    const it = queue[i];
    const ta = document.querySelector('[data-draft="' + i + '"]');
    const text = ta ? ta.value.trim() : '';
    if (!it || !text) return note(i, '先写或生成招呼语', true);
    note(i, '发送中…');
    exec('send', { text: text }).then(function (r) {
      if (!r || r.ok === false || (r.result && r.result.sent === false)) {
        throw new Error((r && (r.error || (r.result && r.result.reason))) || '发送失败');
      }
      // 插件只报告「页面里发出去了」，队列状态仍由 BossClaw 记账
      return B.action('dataPendingUpdate', { id: it.id, patch: { status: 'sent', sentAt: Date.now() } });
    }).then(function () {
      note(i, '已发送，BossClaw 队列已记账');
    }).catch(function (e) { note(i, e.message, true); });
  }

  // ── 采集 ──
  function onCollect() {
    hint('读取当前页岗位卡…');
    exec('cards').then(function (r) {
      if (!r || r.ok === false) throw new Error((r && r.error) || '读页面失败');
      const cards = r.cards || [];
      if (!cards.length) throw new Error('当前页没认出岗位卡（在搜索结果列表页点这个按钮）');
      return needBridge().then(async function () {
        let added = 0;
        for (const c of cards) {
          const resp = await B.action('dataPendingAdd', {
            item: {
              id: 'ext_' + c.id,
              job: {
                jobId: c.id, title: c.title, company: c.company, salary: c.salary,
                location: c.area, platform: 'boss', url: c.url, jdText: c.text || '',
              },
              deliveryGreeting: '',
              status: 'pending',
              createdAt: Date.now(),
            },
          });
          if (resp && resp.ok !== false) added += 1;
        }
        return added;
      });
    }).then(function (added) {
      hint('已把 ' + added + ' 个岗位交回 BossClaw 队列');
      return loadQueue();
    }).catch(function (e) { hint(e.message, true); });
  }

  // ── 回复 ──
  function onReply() {
    hint('读当前会话…');
    exec('thread').then(function (r) {
      if (!r || r.ok === false) throw new Error((r && r.error) || '读会话失败');
      const msgs = r.messages || [];
      const lastHr = msgs.slice().reverse().find(function (m) { return m.sender === 'hr' && m.text; });
      if (!lastHr) throw new Error('没找到 HR 的最后一条消息（打开一个聊天对话再点）');
      return needBridge().then(function () {
        return B.action('extReply', { hrMessage: lastHr.text, jobTitle: r.jobTitle || '', history: msgs });
      });
    }).then(function (resp) {
      const out = (resp && resp.next) || {};
      const text = out.text || '';
      $('bmReply').value = text;
      hint(text ? '已生成回复草稿，确认后点「发送草稿」' : ('没有生成回复：' + (resp && resp.message ? resp.message : out.outcome || '')),
        !text);
    }).catch(function (e) { hint(e.message, true); });
  }

  function onSendReply() {
    const text = ($('bmReply').value || '').trim();
    if (!text) return hint('草稿是空的', true);
    exec('send', { text: text }).then(function (r) {
      if (!r || r.ok === false || (r.result && r.result.sent === false)) {
        throw new Error((r && (r.error || (r.result && r.result.reason))) || '发送失败');
      }
      hint('回复已发到当前会话');
    }).catch(function (e) { hint(e.message, true); });
  }

  // ── 面试（出题在 BossClaw，这里只有作答界面）──
  let ivSession = '';
  function fillQuestion(q) {
    $('bmQuestion').textContent = q ? ('第 ' + (q.phase === 2 ? '二' : '一') + '阶段 · ' + (q.text || '')) : '（本题已答完）';
  }
  function renderReport(report) {
    if (!report) return;
    const dims = Array.isArray(report.dimensions) ? report.dimensions : [];
    $('bmReport').textContent = '总分 ' + (report.total != null ? report.total : '?') +
      (report.band ? '（' + report.band + '）' : '') +
      (dims.length ? ' · ' + dims.map(function (d) { return (d.name || d.key || '维度') + ' ' + (d.score != null ? d.score : '?'); }).join(' / ') : '');
  }
  function onIvStart() {
    const jd = ($('bmJd').value || '').trim();
    if (!jd) return hint('先把岗位 JD 粘到上面的框里，面试要按 JD 出题', true);
    hint('出题中（AI 看 JD 与简历）…');
    needBridge().then(function () {
      return B.action('extInterviewStart', {
        jobTitle: ($('bmIvTitle').value || '').trim() || '插件模式练习',
        jdText: jd,
        difficulty: $('bmDiff').value,
      });
    }).then(function (r) {
      if (!r || r.ok === false) throw new Error((r && (r.error || r.message)) || '出题失败');
      const n = r.next || {};
      ivSession = n.sessionId || '';
      fillQuestion(n.question);
      $('bmReport').textContent = '';
      hint(r.message || '已出题');
    }).catch(function (e) { hint(e.message, true); });
  }
  function onIvNext() {
    const ans = ($('bmAnswer').value || '').trim();
    if (!ans) return hint('先写回答', true);
    hint('判分与追问中…');
    needBridge().then(function () { return B.action('extInterviewAnswer', { answer: ans }); })
      .then(function (r) {
        if (!r || r.ok === false) throw new Error((r && (r.error || r.message)) || '提交失败');
        const n = r.next || {};
        $('bmAnswer').value = '';
        fillQuestion(n.question);
        renderReport(n.report);
        hint(r.message || '已记录');
      }).catch(function (e) { hint(e.message, true); });
  }
  function onIvFinish() {
    hint('汇总评分中…');
    needBridge().then(function () { return B.action('extInterviewFinish', {}); })
      .then(function (r) {
        if (!r || r.ok === false) throw new Error((r && (r.error || r.message)) || '生成报告失败');
        renderReport((r.next || {}).report);
        hint(r.message || '报告已生成');
      }).catch(function (e) { hint(e.message, true); });
  }

  function openSettings() {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/bridge-panel.html') });
  }

  function wire() {
    if (!$('bmQueue')) return;
    const on = function (id, fn) { const el = $(id); if (el) el.addEventListener('click', fn); };
    on('bmPull', loadQueue);
    on('bmCollect', onCollect);
    on('bmRefresh', function () { renderStatus(); return loadQueue(); });
    on('bmSettings', openSettings);
    on('bmReplyBtn', onReply);
    on('bmReplySend', onSendReply);
    on('bmIvStart', onIvStart);
    on('bmIvNext', onIvNext);
    on('bmIvFinish', onIvFinish);
    $('bmQueue').addEventListener('click', function (e) {
      const btn = e.target && e.target.closest ? e.target.closest('button[data-act]') : null;
      if (!btn) return;
      const i = Number(btn.getAttribute('data-i'));
      if (btn.getAttribute('data-act') === 'greet') onGreet(i);
      if (btn.getAttribute('data-act') === 'send') onSend(i);
    });
    renderStatus();
    loadQueue();
  }

  globalThis.JobPilotBridgeMode = { loadQueue: loadQueue, renderStatus: renderStatus, score: score, exec: exec };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();
