// 高角度近景扫状态：复现用户截图里的「平铺纸 + 大白翻盖 + 右下小白块」
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PS = (process.env.PS || '0.62,0.70,0.75,0.80,0.84,0.86,0.88,0.90').split(',').map(Number);
const PITCH = Number(process.env.PITCH || 1.05);
const YAW = Number(process.env.YAW || 0.0);
const DIST = Number(process.env.DIST || 0.34);
const PORT = 9900 + (process.pid % 29);
const profile = mkdtempSync(join(tmpdir(), 'paper-cams-'));
const child = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', '--use-angle=metal', '--no-first-run', '--hide-scrollbars', '--no-sandbox',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--window-size=1180,760', 'about:blank',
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
const pump = async (n = 25) => { for (let i = 0; i < n; i++) { await send('Page.captureScreenshot', { format: 'jpeg', quality: 12 }); await sleep(30); } };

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
  await send('Emulation.setDeviceMetricsOverride', { width: 1180, height: 760, deviceScaleFactor: 1, mobile: false });
  for (const p of PS) {
    await send('Page.navigate', { url: `http://127.0.0.1:8461/?p=${p}&ui=0` });
    for (let i = 0; i < 300 && !(await ev('window.__ready===true').catch(() => false)); i++) await sleep(200);
    await sleep(400);
    await ev(`(() => {
      const r = window.__page.rig;
      r.targetPitch = ${PITCH}; r.pitch = ${PITCH};
      r.targetYaw = ${YAW}; r.yaw = ${YAW};
      r.targetDist = ${DIST}; r.dist = ${DIST};
      // 视点压到纸面高度，俯视时纸才落在画面中央
      r.baseTarget.set(0, 0.001, 0);
      return 1;
    })()`);
    await pump(30);
    const r = await send('Page.captureScreenshot', { format: 'png' });
    const name = `shots/cam-${String(p).replace('.', '_')}.png`;
    writeFileSync(name, Buffer.from(r.data, 'base64'));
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
