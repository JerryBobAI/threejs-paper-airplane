// 放飞冻结帧：把 flight.duration 拉长后设 flight.t，等镜头收敛再拍
// 同时打印飞机在屏幕上的位置，区分「飞出画面」和「被窗框挡住」
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const STYLE = process.env.STYLE || 'dart';
const TS = (process.env.TS || '0.05,0.12,0.20,0.30,0.42,0.55,0.70,0.85').split(',').map(Number);
const PORT = 9930 + (process.pid % 19);
const profile = mkdtempSync(join(tmpdir(), 'paper-flight2-'));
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
const pump = async (n = 30) => { for (let i = 0; i < n; i++) { await send('Page.captureScreenshot', { format: 'jpeg', quality: 15 }); await sleep(30); } };
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`shots/ff-${STYLE}-${name}.png`, Buffer.from(r.data, 'base64'));
};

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
  await send('Page.navigate', { url: `http://127.0.0.1:8461/?p=1&ui=0&style=${STYLE}` });
  for (let i = 0; i < 300 && !(await ev('window.__ready===true').catch(() => false)); i++) await sleep(200);
  await sleep(1500);
  await ev('window.__page.launch(); window.__page.flight.duration = 1e9; 1');
  for (const t of TS) {
    await ev(`window.__page.flight.t = ${t}; 1`);
    await pump(40);
    const info = await ev(`(() => {
      const s = window.__page.planeScreen();
      const p = window.__page.flight.group.position;
      return { sx: Math.round(s.x), sy: Math.round(s.y), x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2),
               op: +window.__page.flight.opacity.toFixed(2) };
    })()`);
    await shot(String(t).replace('.', '_'));
    console.log('t', t, JSON.stringify(info));
  }
}

function cleanup() {
  try { ws?.close(); } catch { /* noop */ }
  try { child.kill('SIGTERM'); } catch { /* noop */ }
  setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* noop */ } try { rmSync(profile, { recursive: true, force: true }); } catch { /* noop */ } }, 300).unref();
}
process.on('exit', cleanup);
main().then(() => { cleanup(); process.exit(0); }).catch((e) => { console.error(e.message); cleanup(); process.exit(1); });
