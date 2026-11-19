// 成品取景候选：按「最终轨道参数」反解 target*（先把 ready 叠加量减掉），带 UI 拍 1280×800
// 用法：STYLE=dart node tools/probe-ready2.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const STYLE = process.env.STYLE || 'dart';
const PORT = 9930 + (process.pid % 20);
const profile = mkdtempSync(join(tmpdir(), 'paper-ready2-'));
const child = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', '--use-angle=metal', '--no-first-run', '--hide-scrollbars', '--no-sandbox',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--window-size=1280,800', 'about:blank',
], { stdio: 'ignore' });

let ws; let id = 0; const pending = new Map();
const send = (method, params = {}) => new Promise((res, rej) => {
  const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params }));
});
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
  return r.result?.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`shots/ready2-${STYLE}-${name}.png`, Buffer.from(r.data, 'base64'));
};

// 候选：最终机位的 偏航(轨道角) / 俯仰 / 距离（米）
// 机头朝 world (−0.66,−0.75)（PARK_YAW 0.72），所以 0.72 是正后方、−0.85 / 2.29 是正侧面
const CAND = JSON.parse(process.env.CAND_JSON || 'null') || [
  ['d33p30', 1.00, 0.30, 0.33],
  ['d36p34', 1.00, 0.34, 0.36],
  ['d30p26', 0.95, 0.26, 0.30],
  ['d33p20', 1.05, 0.20, 0.33],
  ['d33p40', 0.90, 0.40, 0.33],
];

async function main() {
  for (;;) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
      const p = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (p) { ws = new WebSocket(p.webSocketDebuggerUrl); break; }
    } catch { /* wait */ }
    await sleep(150);
  }
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      m.error ? p.rej(new Error(m.error.message)) : p.res(m.result);
    }
  };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await send('Page.navigate', { url: `http://127.0.0.1:8461/?p=1&style=${STYLE}` });
  for (let i = 0; i < 300 && !(await ev('window.__ready===true').catch(() => false)); i++) await sleep(200);
  await sleep(1200);

  for (const [name, yaw, pitch, dmul] of CAND) {
    // 反解用户轨道参数：成品机位 = 轨道 + 折法自己的 ready 叠加量
    await ev(`(() => {
      const r = __page.rig;
      r.targetYaw = ${yaw} - r.ready.yaw;
      r.targetPitch = ${pitch} - r.ready.pitch;
      r.targetDist = ${dmul} / (1 - r.ready.dist);
      return 1;
    })()`);
    for (let i = 0; i < 40; i++) { await send('Page.captureScreenshot', { format: 'png' }); await sleep(35); }
    await shot(name);
    console.log('shot', name);
  }
}
function cleanup() {
  try { ws?.close(); } catch { /* noop */ }
  try { child.kill('SIGTERM'); } catch { /* noop */ }
  setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* noop */ } try { rmSync(profile, { recursive: true, force: true }); } catch { /* noop */ } }, 300).unref();
}
process.on('exit', cleanup);
main().then(() => { cleanup(); process.exit(0); }).catch((e) => { console.error(e.message); cleanup(); process.exit(1); });
