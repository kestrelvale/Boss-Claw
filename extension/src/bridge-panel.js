// 侧边栏：只做三件事——连上 BossClaw、把页面数据交给它、把它给的文字打出去。
(function () {
  const B = globalThis.BossClawBridge;
  const $ = (id) => document.getElementById(id);
  const logEl = $('log');
  let pending = [];   // 待投递队列（BossClaw 里的数据）
  let current = null; // 当前展示的那条

  function log(msg, cls) {
    const line = document.createElement('div');
    if (cls) line.className = cls;
    line.textContent = '[' + new Date().toLocaleTimeString() + '] ' + msg;
    logEl.appendChild(line);
    logEl.scrollTop = logEl.scrollHeight;
  }

  async function settings() {
    const s = await B.load();
    $('url').value = s.url;
    $('token').value = s.token;
    return s;
  }

  function zhipinTab() {
    return new Promise(function (resolve) {
      chrome.tabs.query({}, function (tabs) {
        const hit = (tabs || []).filter(function (t) { return String(t.url || '').indexOf('zhipin.com') !== -1; });
        const active = hit.find(function (t) { return t.active; });
        resolve(active || hit[0] || null);
      });
    });
  }

  function execOnTab(tabId, op, args) {
    return new Promise(function (resolve, reject) {
      chrome.tabs.sendMessage(tabId, { type: 'bc:exec', op: op, args: args || {} }, function (res) {
        const err = chrome.runtime.lastError;
        if (err) return reject(new Error('页面脚本没响应：' + err.message + '（刷新一下 BOSS 标签页）'));
        if (!res) return reject(new Error('页面脚本没有返回'));
        if (!res.ok) return reject(new Error(res.error || '执行失败'));
        resolve(res);
      });
    });
  }

  async function withTab(fn) {
    const tab = await zhipinTab();
    if (!tab) throw new Error('没有打开的 BOSS 标签页——先打开 zhipin.com 再点');
    return fn(tab);
  }

  function toPendingItem(card) {
    return {
      id: 'ext_' + String(card.id || ''),
      job: {
        jobId: String(card.id || ''),
        title: card.title || '',
        company: card.company || '',
        salary: card.salary || '',
        area: card.area || '',
        platform: 'boss',
        url: card.url || '',
      },
      status: 'pending',
      deliveryGreeting: '',
      createdAt: Date.now(),
    };
  }

  async function collect() {
    const r = await withTab(function (tab) { return execOnTab(tab.id, 'cards'); });
    if (!r.count) { log('这一页没认出岗位卡片（先跑一次探针，或换到搜索结果页）', 'err'); return; }
    let added = 0;
    for (const card of r.cards) {
      const res = await B.action('dataPendingAdd', { item: toPendingItem(card) });
      if (res && res.applied) added += 1;
    }
    log('认出 ' + r.count + ' 个岗位，交给 BossClaw ' + added + ' 条', 'ok');
  }

  async function pull() {
    pending = (await B.pending()).filter(function (p) {
      return p && p.deliveryGreeting && (p.status === 'approved' || p.status === 'approved_queue');
    });
    if (!pending.length) { log('BossClaw 里没有「已批准待发」的岗位', 'err'); return; }
    current = pending[0];
    $('taskCard').hidden = false;
    $('taskTitle').textContent = current.job.title + ' · ' + current.job.company;
    $('taskMeta').textContent = current.job.salary + ' / ' + current.job.area + ' · 队列里还有 ' + pending.length + ' 条';
    $('draft').value = current.deliveryGreeting || '';
    log('拉取到 ' + pending.length + ' 条待投递', 'ok');
  }

  async function sendText(text) {
    const r = await withTab(function (tab) { return execOnTab(tab.id, 'send', { text: text }); });
    const sent = r.result && r.result.sent;
    log(sent ? '已发送' : '没发出去：' + ((r.result && r.result.reason) || '未知原因'), sent ? 'ok' : 'err');
    if (sent && current) {
      await B.action('dataPendingUpdate', { id: current.id, patch: { status: 'sent', sentAt: Date.now() } }).catch(function () {});
      current = null;
      $('taskCard').hidden = true;
    }
    return sent;
  }

  async function sendCurrent() {
    const text = $('draft').value.trim();
    if (!text) { log('草稿是空的', 'err'); return; }
    await sendText(text);
  }

  async function replyCurrent() {
    const r = await withTab(function (tab) { return execOnTab(tab.id, 'thread'); });
    const msgs = r.messages || [];
    const lastHr = msgs.slice().reverse().find(function (m) { return m.sender === 'hr'; });
    if (!lastHr) { log('当前会话里没找到 HR 发来的消息', 'err'); return; }
    const history = msgs.slice(-10).map(function (m) { return (m.sender === 'hr' ? 'HR：' : m.sender === 'me' ? '我：' : '系统：') + m.text; });
    const res = await B.action('extReply', { hrMessage: lastHr.text, jobTitle: r.jobTitle || '', history: history });
    const next = (res && res.next) || {};
    if (!next.text) { log((res && res.message) || '没有生成回复', 'err'); return; }
    $('taskCard').hidden = false;
    $('taskTitle').textContent = '回复：' + (r.conversation || '当前会话');
    $('taskMeta').textContent = 'HR：' + lastHr.text.slice(0, 60) + (res.message ? ' · ' + res.message : '');
    $('draft').value = next.text;
    current = null;
    log('已生成回复，确认后点发送', 'ok');
  }

  async function once() {
    const tab = await zhipinTab();
    if (!tab) { log('没有打开的 BOSS 标签页', 'err'); return; }
    const page = await execOnTab(tab.id, 'page');
    log('当前页面：' + page.kind + ' · ' + (page.conversation || page.url));
    if (page.kind === 'list') return collect();
    if (page.kind === 'chat') return replyCurrent();
    log('这个页面既不是列表也不是聊天，先打开对应页面', 'err');
  }

  $('save').addEventListener('click', async function () {
    await B.save({ url: $('url').value, token: $('token').value });
    try {
      const h = await B.health();
      const s = await B.state('app');
      $('conn').textContent = '已连接 BossClaw ' + (h.version || '') + ' · 登录 ' + (s.bossLoggedIn ? '是' : '否') + (s.bossRisk ? ' · 风控 ' + s.bossRisk.code : '');
      $('conn').className = 'hint ok';
      log('连接成功', 'ok');
    } catch (e) { $('conn').textContent = '连接失败：' + e.message; $('conn').className = 'hint err'; }
  });
  $('collect').addEventListener('click', function () { collect().catch(function (e) { log(e.message, 'err'); }); });
  $('pull').addEventListener('click', function () { pull().catch(function (e) { log(e.message, 'err'); }); });
  $('reply').addEventListener('click', function () { replyCurrent().catch(function (e) { log(e.message, 'err'); }); });
  $('once').addEventListener('click', function () { once().catch(function (e) { log(e.message, 'err'); }); });
  $('send').addEventListener('click', function () { sendCurrent().catch(function (e) { log(e.message, 'err'); }); });

  settings().then(function (s) {
    if (!s.token) log('第一次用：把 BossClaw 的 control-bridge.json 里的 token 粘进来，点「保存并测试」', 'err');
  });
})();
