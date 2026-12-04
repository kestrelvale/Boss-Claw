// CLI vs MCP 同条件对比：同一台 mock 控制桥、同一条 /state 请求。
// 关注冷启动成本与单次调用延迟；另记代码量/常驻进程数这类固定成本。
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = path.join(ROOT, 'bossclaw');
const MCP = path.join(ROOT, 'mcp', 'bossclaw-mcp', 'bin', 'bossclaw-mcp.mjs');
const N = 15;
const now = () => Number(process.hrtime.bigint() / 1000000n);
const pct = (xs, p) => xs.slice().sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))];

function startMock() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        if (req.headers.authorization !== 'Bearer bench-token') { res.writeHead(401); return res.end('{"ok":false}'); }
        res.writeHead(200, { 'content-type': 'application/json' });
        if (req.url === '/state') return res.end(JSON.stringify({ ok: true, data: { state: { data: { pendingTotal: 7 } }, settings: { config: { executionMode: 'review' } } } }));
        if (req.url === '/health') return res.end('{"ok":true}');
        return res.end('{"ok":true,"applied":true}');
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

async function benchCli(userData, extraEnv) {
  const lat = [];
  let cold = 0;
  for (let i = 0; i < N; i += 1) {
    const t0 = now();
    await new Promise((res, rej) => { const c = spawn('bash', [CLI, 'state'], { stdio: 'ignore', env: Object.assign({}, process.env, extraEnv) }); c.on('exit', (code) => (code === 0 ? res() : rej(new Error('cli exit ' + code)))); });
    const dt = now() - t0;
    if (i === 0) cold = dt; else lat.push(dt);
  }
  return { cold, lat };
}

function benchMcp(userData) {
  return new Promise((resolve) => {
    const t0 = now();
    const child = spawn(process.execPath, [MCP], { env: Object.assign({}, process.env, { BOSSCLAW_USERDATA: userData, BOSSCLAW_REPO: ROOT }), stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = '';
    const pending = new Map();
    let seq = 0;
    const send = (m) => child.stdin.write(JSON.stringify(m) + '\n');
    child.stderr.on('data', () => {});
    child.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        const fn = msg.id != null && pending.get(msg.id);
        if (fn) { pending.delete(msg.id); fn(msg); }
      }
    });
    const request = (method, params) => new Promise((res) => { const id = ++seq; pending.set(id, res); send({ jsonrpc: '2.0', id, method, params }); });
    (async () => {
      await request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'bench', version: '0' } });
      const startupMs = now() - t0;
      send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      const list = await request('tools/list', {});
      const names = ((list.result && list.result.tools) || []).map((t) => t.name);
      const stateTool = names.find((n) => n === 'bossclaw_state') || names.find((n) => /state$/.test(n));
      if (!stateTool) { child.kill(); return resolve({ error: 'no_state_tool', names }); }
      const lat = [];
      for (let i = 0; i < N; i += 1) {
        const s = now();
        await request('tools/call', { name: stateTool, arguments: {} });
        lat.push(now() - s);
      }
      child.kill();
      resolve({ startupMs, lat, toolCount: names.length, stateTool });
    })().catch((e) => { child.kill(); resolve({ error: String(e.message) }); });
  });
}


const infoPath = path.join(os.tmpdir(), 'bossclaw-bench-port-' + process.pid + '.json');
const mock = spawn(process.execPath, [path.join(ROOT, 'desktop-app', 'scripts', 'mock-bridge.mjs'), infoPath], { stdio: 'ignore' });
const waitFile = async () => { for (let i = 0; i < 100; i += 1) { if (fs.existsSync(infoPath)) return JSON.parse(fs.readFileSync(infoPath, 'utf8')); await new Promise((r) => setTimeout(r, 50)); } throw new Error('mock bridge did not start'); };
const mockInfo = await waitFile();
const port = mockInfo.port;
const token = mockInfo.token;
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bossclaw-bench-'));
fs.writeFileSync(path.join(userData, 'control-bridge.json'), JSON.stringify({ port, token, pid: mock.pid, startedAt: Date.now(), enabledVia: 'env', userData }, null, 2));
// 真应用会同时写 .env（control-bridge.cjs writeInfo），这里是复现真实文件形态
fs.writeFileSync(path.join(userData, 'control-bridge.json.env'), 'BOSSCLAW_CONTROL_PORT=' + port + '\nBOSSCLAW_CONTROL_TOKEN=' + token + '\n');
const cli = await benchCli(userData, { BOSSCLAW_CONTROL_BRIDGE_FILE: path.join(userData, 'control-bridge.json') });
const cliEnv = await benchCli(userData, { BOSSCLAW_CONTROL_PORT: String(port), BOSSCLAW_CONTROL_TOKEN: token });
const mcp = await benchMcp(userData);
mock.kill();


const cliSrc = fs.readFileSync(CLI, 'utf8');
const mcpDir = path.join(ROOT, 'mcp', 'bossclaw-mcp');
const srcFiles = [];
function walk(d) { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) { if (f.name !== 'node_modules') walk(p); } else if (/\.mjs$/.test(f.name)) srcFiles.push(p); } }
walk(path.join(mcpDir, 'src'));
srcFiles.push(path.join(mcpDir, 'bin', 'bossclaw-mcp.mjs'));
const mcpLines = srcFiles.reduce((n, f) => n + fs.readFileSync(f, 'utf8').split('\n').length, 0);
const mcpDeps = Object.keys(JSON.parse(fs.readFileSync(path.join(mcpDir, 'package.json'), 'utf8')).dependencies || {}).length;

const row = {
  samples: N,
  cli: { cold_ms: cli.cold, p50_ms: pct(cli.lat, 0.5), p95_ms: pct(cli.lat, 0.95), code_lines: cliSrc.split('\n').length, npm_deps: 0, resident_processes: 0,
         env_cold_ms: cliEnv.cold, env_p50_ms: pct(cliEnv.lat, 0.5), env_p95_ms: pct(cliEnv.lat, 0.95) },
  mcp: { error: mcp.error, cold_ms: mcp.startupMs, p50_ms: mcp.lat ? pct(mcp.lat, 0.5) : null, p95_ms: mcp.lat ? pct(mcp.lat, 0.95) : null, code_lines: mcpLines, npm_deps: mcpDeps, resident_processes: 1, tools: mcp.toolCount, state_tool: mcp.stateTool },
};
console.log(JSON.stringify(row, null, 2));
fs.writeFileSync(path.join(ROOT, 'desktop-app', 'scripts', 'cli-vs-mcp-bench.json'), JSON.stringify(row, null, 2));
