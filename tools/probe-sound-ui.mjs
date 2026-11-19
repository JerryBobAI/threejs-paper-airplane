// 声音控件的取景截图：初始提示、面板打开、手机窄屏
// node tools/probe-sound-ui.mjs [baseUrl]
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = (process.argv[2] || 'http://127.0.0.1:8461/').replace(/\/$/, '');
const PORT = 9960 + (process.pid % 30);
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const profile = mkdtempSync(join(tmpdir(), 'paper-soundui-'));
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
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result?.value;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function shot(name) {
  await send('Page.captureScreenshot', { format: 'jpeg', quality: 20 }); // 泵一帧
  const s = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(name, Buffer.from(s.data, 'base64'));
  log.push(`shot ${name}`);
}

async function waitReady() {
  const t0 = Date.now();
  while (Date.now() - t0 < 90000) {
    if (await evaluate('window.__ready === true').catch(() => false)) return;
    await sleep(200);
  }
  throw new Error('waitReady timeout');
}

async function clickSel(sel) {
  const c = await evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();
    return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: c.x, y: c.y, button: 'left', clickCount: 1 });
  }
  await sleep(250);
}

async function load(w, h, mobile) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, mobile });
  await send('Emulation.setTouchEmulationEnabled', { enabled: !!mobile, maxTouchPoints: 5 });
  await send('Page.navigate', { url: `${base}/?p=1` });
  await sleep(300);
  await waitReady();
  await sleep(1300);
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

  await load(1280, 800, false);
  await shot('shots/sound-hint.png');
  log.push(`desk btn=${await evaluate(`JSON.stringify(document.getElementById('soundBtn').getBoundingClientRect())`)} hint=${await evaluate(`!document.getElementById('soundHint').hidden`)}`);

  await clickSel('#soundBtn');
  await shot('shots/sound-panel.png');
  log.push(`panel rect=${await evaluate(`JSON.stringify(document.getElementById('soundPanel').getBoundingClientRect())`)}`);

  await load(390, 844, true);
  await clickSel('#soundBtn');
  await shot('shots/sound-panel-mobile.png');
  log.push(`mobile panel rect=${await evaluate(`JSON.stringify(document.getElementById('soundPanel').getBoundingClientRect())`)} vw=${await evaluate('innerWidth')}`);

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
  .catch((e) => { console.error('probe-sound-ui failed:', e.message); cleanup(); process.exit(1); });
