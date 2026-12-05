// 测试用 mock 控制桥：回显请求体，便于断言「CLI 打的是哪个 action」。
import http from 'node:http';
import fs from 'node:fs';
const out = process.argv[2];
const token = process.env.MOCK_TOKEN || 'mock-token';
const srv = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    // /health 与真桥一致：不校验 token
    if (req.url !== '/health' && req.headers['x-bossclaw-token'] !== token) { res.writeHead(401); return res.end('{"ok":false,"error":"bad token"}'); }
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url === '/health') return res.end(JSON.stringify({ ok: true, pid: 4242 }));
    // 形状对齐真实 control-bridge.cjs:284 —— { ok, at, pid, port, state: <snapshot> }，不是 data 包裹
    if (req.url.startsWith('/state')) return res.end(JSON.stringify({ ok: true, at: Date.now(), pid: process.pid, port: srv.address().port, state: { data: { pendingTotal: 7 }, settings: { config: { executionMode: 'review', maxActionsPerMinute: 20 } } } }));
    let parsed = body;
    try { parsed = JSON.parse(body); } catch { /* 原样 */ }
    return res.end(JSON.stringify({ ok: true, applied: true, message: 'done', received: parsed }));
  });
});
srv.listen(0, '127.0.0.1', () => fs.writeFileSync(out, JSON.stringify({ port: srv.address().port, token })));
