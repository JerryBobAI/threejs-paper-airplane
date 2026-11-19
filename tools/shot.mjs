// CDP 单张截图：node tools/shot.mjs <url> <out.png> [w] [h] [waitMs] [js]
// 先开 about:blank 再导航，确保能抓到加载期 console 错误。
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const url = process.argv[2] || 'http://localhost:8461/';
const out = process.argv[3] || 'shots/shot.png';
const W = Number(process.argv[4] || 1600);
const H = Number(process.argv[5] || 1000);
const waitMs = Number(process.argv[6] || 0);
const preEval = process.argv[7] || '';
const READY_TIMEOUT = 90000;
const PORT = 9300 + (process.pid % 150);

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const profile = mkdtempSync(join(tmpdir(), 'paper-cdp-'));

const child = spawn(CHROME, [
  '--headless=new',
  '--use-angle=metal',
  '--disable-extensions',
  '--no-first-run',
  '--hide-scrollbars',
  '--no-sandbox',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`,
  `--window-size=${W},${H}`,
  'about:blank',
], { stdio: 'ignore' });

let ws = null;
let msgId = 0;
const pending = new Map();
const errors = [];

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expr) {
  const r = await send('Runtime.evaluate', {
    expression: expr,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
  }
  return r.result?.value;
}

async function waitReady() {
  const t0 = Date.now();
  while (Date.now() - t0 < READY_TIMEOUT) {
    const ready = await evaluate('window.__ready === true').catch(() => false);
    if (ready) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  const prog = await evaluate('window.__progress').catch(() => undefined);
  throw new Error(`ready timeout, progress=${prog}`);
}

async function findTarget() {
  const t0 = Date.now();
  while (Date.now() - t0 < 20000) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch { /* 还没起来 */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('no page target');
}

async function main() {
  const target = await findTarget();
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message));
      else p.resolve(m.result);
      return;
    }
    if (m.method === 'Runtime.consoleAPICalled') {
      const type = m.params.type;
      if (type === 'error' || type === 'warning') {
        const text = m.params.args.map((a) => a.value ?? a.description ?? a.type).join(' ');
        errors.push(`[${type}] ${text}`);
      }
    }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      errors.push(`[exception] ${d.text} ${d.exception?.description || ''}`);
    }
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: W,
    height: H,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send('Page.navigate', { url });

  await waitReady();
  if (preEval) {
    const r = await evaluate(preEval);
    if (r !== undefined && r !== null) {
      console.log('eval:', typeof r === 'string' ? r : JSON.stringify(r));
    }
    await new Promise((r2) => setTimeout(r2, 450));
  }
  await new Promise((r) => setTimeout(r, 600 + waitMs));

  const shot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(out, Buffer.from(shot.data, 'base64'));
  const info = await evaluate(`JSON.stringify({
    progress: window.__progress,
    state: window.__page && window.__page.state,
    verts: window.__page && window.__page.paper && window.__page.paper.geometry.getDrawRange
      ? window.__page.paper.geometry.getDrawRange().count : null
  })`).catch(() => '{}');
  console.log(`saved ${out} (${W}x${H}) ${info}`);
  if (errors.length) {
    console.error('console issues:\n' + errors.slice(0, 12).join('\n'));
  }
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
  .catch((e) => { console.error('shot failed:', e.message); cleanup(); process.exit(1); });
