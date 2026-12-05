// 真桥基准：CLI vs MCP 打同一个正在运行的控制桥（不是 mock），测冷启动/单次延迟/失败率。
import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import readline from 'node:readline';

const ROOT = '/Users/chinkinoko/projects/cv/boss-claw';
const INFO = path.join(os.homedir(), 'Library/Application Support/BossClaw/control-bridge.json');
const N = Number(process.argv[2] || 15);
const t = () => Number(process.hrtime.bigint() / 1000000n);
const pct = (xs, p) => xs.slice().sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))];
const run = (cmd, args) => new Promise((res) => { const c = spawn(cmd, args, { stdio: 'ignore' }); c.on('exit', res); });

const result = { info: INFO, n: N };
// --- CLI
const cli = []; let cliFail = 0;
for (let i = 0; i < N; i += 1) {
  const t0 = t();
  const code = await run('bash', [path.join(ROOT, 'bossclaw'), '--bridge', INFO, 'state']);
  cli.push(t() - t0);
  if (code !== 0) cliFail += 1;
}
result.cli = { p50: pct(cli, 0.5), p95: pct(cli, 0.95), min: Math.min(...cli), max: Math.max(...cli), fails: cliFail };

// --- MCP
const child = spawn(process.execPath, [path.join(ROOT, 'mcp/bossclaw-mcp/bin/bossclaw-mcp.mjs')], { stdio: ['pipe', 'pipe', 'pipe'] });
const rl = readline.createInterface({ input: child.stdout });
const pending = new Map(); let seq = 0;
rl.on('line', (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  const r = pending.get(msg.id); if (r) { pending.delete(msg.id); r(msg); }
});
const rpc = (method, params, timeoutMs = 20000) => new Promise((resolve, reject) => {
  const id = ++seq; pending.set(id, resolve);
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  setTimeout(() => { if (pending.delete(id)) reject(new Error('timeout ' + method)); }, timeoutMs);
});
const tCold = t();
const init = await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'bench', version: '1' } });
const cold = t() - tCold;
child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
const mcp = []; let mcpFail = 0; let toolNames = null;
if (init && init.result && init.result.serverInfo) result.serverInfo = init.result.serverInfo;
for (let i = 0; i < N; i += 1) {
  const s = t();
  try {
    const r = await rpc('tools/call', { name: 'bossclaw_state', arguments: {} });
    if (r.error || (r.result && r.result.isError)) mcpFail += 1;
    if (i === 0 && r.result) result.mcpFirstResultPreview = JSON.stringify(r.result).slice(0, 180);
  } catch { mcpFail += 1; }
  mcp.push(t() - s);
}
const list = await rpc('tools/list', {}).catch(() => null);
if (list && list.result) toolNames = list.result.tools.map((x) => x.name);
result.mcp = { coldStartMs: cold, p50: pct(mcp, 0.5), p95: pct(mcp, 0.95), min: Math.min(...mcp), max: Math.max(...mcp), fails: mcpFail, toolCount: toolNames ? toolNames.length : null, hasStateTool: toolNames ? toolNames.includes('bossclaw_state') : null };
child.kill('SIGKILL');
console.log(JSON.stringify(result, null, 2));
