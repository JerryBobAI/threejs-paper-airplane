// 放飞航迹连拍：按 flight.t 跨过阈值时截一张，检查"飞远到消失"与窗外景片的覆盖
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const STYLE = process.env.STYLE || 'dart';
const MARKS = (process.env.MARKS || '0.30,0.50,0.65,0.80,0.95').split(',').map(Number);
const PORT = 9950 + (process.pid % 19);
const profile = mkdtempSync(join(tmpdir(), 'paper-flight-'));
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
  writeFileSync(`shots/flight-${STYLE}-${name}.png`, Buffer.from(r.data, 'base64'));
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
  await sleep(1500); // 等成品机位推近到位
  await shot('ready');
  await ev('window.__page.launch()');

  let next = 0;
  for (let i = 0; i < 900 && next < MARKS.length; i++) {
    const t = await ev('window.__page.flight.t');
    const z = await ev('window.__page.flight.group.position.z');
    if (t >= MARKS[next]) {
      await shot(String(MARKS[next]).replace('.', '_'));
      console.log('mark', MARKS[next], 't', Number(t).toFixed(3), 'z', Number(z).toFixed(2),
        'opacity', await ev('window.__page.flight.opacity.toFixed(2)'));
      next++;
    }
    await send('Page.captureScreenshot', { format: 'jpeg', quality: 15 });
    await sleep(30);
  }
  // away 态：镜头停在窗边，确认窗外没有景片缺口/米色底
  for (let i = 0; i < 80; i++) {
    if ((await ev('window.__page.state')) === 'away') break;
    await send('Page.captureScreenshot', { format: 'jpeg', quality: 15 });
    await sleep(100);
  }
  await sleep(1200);
  await shot('away');
  console.log('state', await ev('window.__page.state'));
}

function cleanup() {
  try { ws?.close(); } catch { /* noop */ }
  try { child.kill('SIGTERM'); } catch { /* noop */ }
  setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* noop */ } try { rmSync(profile, { recursive: true, force: true }); } catch { /* noop */ } }, 300).unref();
}
process.on('exit', cleanup);
main().then(() => { cleanup(); process.exit(0); }).catch((e) => { console.error(e.message); cleanup(); process.exit(1); });
