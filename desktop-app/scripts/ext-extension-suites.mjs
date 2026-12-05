// 插件侧三套自检的入口：让 `npm run test:all` 一条命令同时覆盖主程序与插件。
// 插件是浏览器扩展（有自己的 test/ 与 jsdom 夹具），不在这里重写，只负责调用与汇总。
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const ext = resolve(root, 'extension');

const SUITES = [
  ['test/run.js', '插件内核自检'],
  ['test/bridge-selftest.mjs', '插件 ↔ 控制桥（连接页）'],
  ['test/bridge-mode-selftest.mjs', '插件模式整体操作区'],
];

let bad = 0;
for (const [file, name] of SUITES) {
  const r = spawnSync(process.execPath, [join(ext, file)], { cwd: ext, encoding: 'utf8', timeout: 120000 });
  const out = String(r.stdout || '') + String(r.stderr || '');
  const tail = out.trim().split('\n').slice(-2).join(' | ');
  if (r.status !== 0) {
    bad += 1;
    console.log('  ✗ ' + name + ' — ' + tail);
    console.log(out.split('\n').slice(-15).join('\n'));
  } else {
    console.log('  ✓ ' + name + ' — ' + tail);
  }
}
console.log('插件侧自检：' + (SUITES.length - bad) + '/' + SUITES.length + ' 套件通过');
if (bad) process.exit(1);
