// away 态按钮与底栏是否重叠：多个视口高度各拍一张并读矩形
// node tools/probe-away.mjs [baseUrl]
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = (process.argv[2] || 'http://127.0.0.1:8461/').replace(/\/$/, '');
const PORT = 9900 + (process.pid % 80);
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const profile = mkdtempSync(join(tmpdir(), 'paper-away-'));

const child = spawn(CHROME, [
  '--headless=new', '--use-angle=metal', '--no-first-run', '--hide-scrollbars',
  '--no-sandbox', '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--window-size=1280,800', 'about:blank',
], { stdio: 'ignore' });

let ws = null;
let msgId = 0;
const pending = new Map();
const log = [];

function send(method, params = {}) {
  return new Promise((res, rej) => {
    const id = ++msgId;
    pending.set(id, { resolve: res, reject: rej });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
  return r.result?.value;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pump = () => send('Page.captureScreenshot', { format: 'jpeg', quality: 20 });

async function waitReady() {
  const t0 = Date.now();
  while (Date.now() - t0 < 90000) {
    if (await evaluate('window.__ready === true').catch(() => false)) return;
    await sleep(200);
  }
  throw new Error('waitReady timeout');
}

async function waitState(want, timeout = 12000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if ((await evaluate('window.__page && window.__page.state')) === want) return true;
    await sleep(120);
    await pump();
  }
  return false;
}

async function shot(name) {
  const s = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(name, Buffer.from(s.data, 'base64'));
}

// 两个矩形是否相交（留 1px 容差）
const OVERLAP = (a, b) => `(()=>{const a=${a},b=${b};
  return a.left < b.right-1 && b.left < a.right-1 && a.top < b.bottom-1 && b.top < a.bottom-1;})()`;

async function runCase(name, w, h, mobile) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, mobile });
  await send('Emulation.setTouchEmulationEnabled', { enabled: !!mobile, maxTouchPoints: mobile ? 5 : 1 });
  await send('Page.navigate', { url: `${base}/?p=1` });
  await sleep(300);
  await waitReady();
  await sleep(1200);
  await evaluate('__page.launch()');
  const ok = await waitState('away');
  await sleep(600);
  const r = await evaluate(`(()=>{
    const g = (s) => { const r = document.querySelector(s).getBoundingClientRect();
      return {left:r.left, top:r.top, right:r.right, bottom:r.bottom, w:Math.round(r.width), h:Math.round(r.height)}; };
    return JSON.stringify({ away: g('#away'), dock: g('#dock'), styles: g('#styles'), row: g('.dock .row'), shown: document.getElementById('away').classList.contains('show') });
  })()`);
  const o = JSON.parse(r);
  const awayVsDock = await evaluate(OVERLAP('document.querySelector("#away").getBoundingClientRect()', 'document.querySelector("#dock").getBoundingClientRect()'));
  const awayVsStyles = await evaluate(OVERLAP('document.querySelector("#away").getBoundingClientRect()', 'document.querySelector("#styles").getBoundingClientRect()'));
  const inView = o.away.top >= 0 && o.away.bottom <= h;
  log.push(`${name} away=${ok} show=${o.shown} away=${o.away.w}x${o.away.h}@${Math.round(o.away.left)},${Math.round(o.away.top)} dockTop=${Math.round(o.dock.top)} overlapDock=${awayVsDock} overlapStyles=${awayVsStyles} inView=${inView}`);
  await shot(`shots/away-${name}.png`);
}

async function main() {
  const t0 = Date.now();
  while (Date.now() - t0 < 20000) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) { ws = new WebSocket(page.webSocketDebuggerUrl); break; }
    } catch { /* not up */ }
    await sleep(150);
  }
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result);
    }
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });

  await runCase('desk-800', 1280, 800, false);
  await runCase('desk-560', 1280, 560, false);
  await runCase('desk-460', 1280, 460, false);
  await runCase('phone', 390, 844, true);

  console.log(log.join('\n'));
}

function cleanup() {
  try { ws?.close(); } catch { /* noop */ }
  try { child.kill('SIGTERM'); } catch { /* noop */ }
  setTimeout(() => {
    try { child.kill('SIGKILL'); } catch { /* noop */ }
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* noop */ }
  }, 400).unref();
}
process.on('exit', cleanup);
process.on('SIGTERM', () => { cleanup(); process.exit(0); });
process.on('SIGINT', () => { cleanup(); process.exit(0); });

main().then(() => { cleanup(); process.exit(0); })
  .catch((e) => { console.error('probe-away failed:', e.message); cleanup(); process.exit(1); });
