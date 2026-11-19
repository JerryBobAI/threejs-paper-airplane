// 交互回归：滑杆 → 折成飞机 → 蓄力放飞 → 取回 / 再飞
// node tools/qa.mjs [url] [w] [h]
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const url = process.argv[2] || 'http://127.0.0.1:8461/';
const W = Number(process.argv[3] || 1280);
const H = Number(process.argv[4] || 800);
const PORT = 9500 + (process.pid % 130);
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const profile = mkdtempSync(join(tmpdir(), 'paper-qa-'));

const child = spawn(CHROME, [
  '--headless=new', '--use-angle=metal', '--no-first-run', '--hide-scrollbars',
  '--no-sandbox', '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  `--window-size=${W},${H}`, 'about:blank',
], { stdio: 'ignore' });

let ws = null;
let msgId = 0;
const pending = new Map();
const errors = [];
const log = [];

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result?.value;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pump() {
  await send('Page.captureScreenshot', { format: 'jpeg', quality: 20 });
}

async function waitState(want, timeout = 14000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const s = await evaluate('window.__page && window.__page.state');
    if (s === want) return Date.now() - t0;
    await sleep(120);
    await pump();
  }
  const s = await evaluate('window.__page && window.__page.state');
  throw new Error(`waitState(${want}) timeout, now=${s}`);
}

async function mouse(type, x, y, extra = {}) {
  await send('Input.dispatchMouseEvent', {
    type, x, y, button: 'left', clickCount: 1, ...extra,
  });
}

async function drag(x0, y0, x1, y1, steps = 10) {
  await mouse('mousePressed', x0, y0, { buttons: 1 });
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await mouse('mouseMoved', x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, { buttons: 1 });
    await sleep(24);
  }
  await mouse('mouseReleased', x1, y1);
}

async function rect(sel) {
  return evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();
    return {x:r.x,y:r.y,w:r.width,h:r.height};})()`);
}

async function click(sel) {
  const c = await evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();
    return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  await mouse('mousePressed', c.x, c.y, { buttons: 1 });
  await mouse('mouseReleased', c.x, c.y);
  await sleep(60);
}

async function shot(name) {
  const s = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(name, Buffer.from(s.data, 'base64'));
  log.push(`shot ${name}`);
}

async function main() {
  const t0 = Date.now();
  while (Date.now() - t0 < 20000) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) { ws = new WebSocket(page.webSocketDebuggerUrl); break; }
    } catch { /* 还没起来 */ }
    await sleep(150);
  }
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result);
      return;
    }
    if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning')) {
      errors.push(`[${m.params.type}] ` + m.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '));
    }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      errors.push(`[exception] ${d.text} ${d.exception?.description || ''}`);
    }
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await send('Page.navigate', { url });

  const tReady = Date.now();
  while (Date.now() - tReady < 90000) {
    if (await evaluate('window.__ready === true').catch(() => false)) break;
    await sleep(200);
  }
  log.push(`ready in ${Date.now() - tReady}ms`);

  // 1. 滑杆拖到 0.5
  const rail = await rect('#rail');
  await drag(rail.x + 4, rail.y + rail.h / 2, rail.x + rail.w * 0.5, rail.y + rail.h / 2, 8);
  await sleep(300);
  const p1 = await evaluate('window.__page.progress');
  log.push(`slider → progress=${p1.toFixed(3)} state=${await evaluate('window.__page.state')}`);
  await shot('shots/qa-1-half.png');

  // 2. 折成飞机
  await click('#foldBtn');
  const tFold = await waitState('ready', 16000);
  log.push(`auto fold → ready in ${tFold}ms`);
  await shot('shots/qa-2-ready.png');

  // 3. 蓄力：画布中央往右拖
  const cv = await rect('#stage');
  const cx = cv.w / 2;
  const cy = cv.h * 0.52;
  await mouse('mousePressed', cx, cy, { buttons: 1 });
  for (let i = 1; i <= 10; i++) {
    await mouse('mouseMoved', cx + i * 12, cy, { buttons: 1 });
    await sleep(30);
  }
  const chargeInfo = await evaluate(`JSON.stringify({
    charge: __page.charge,
    show: document.getElementById('charge').classList.contains('show'),
    pct: document.getElementById('chargePct').textContent
  })`);
  log.push(`charging ${chargeInfo}`);
  await shot('shots/qa-3-charge.png');
  await mouse('mouseReleased', cx + 120, cy);
  const tFly = await waitState('flying', 4000);
  log.push(`launch ok (+${tFly}ms)`);

  // 4. 飞到窗外 → away
  const tAway = await waitState('away', 9000);
  log.push(`away after ${tAway}ms`);
  await sleep(500);
  await shot('shots/qa-4-away.png');

  // 5. 取回
  await click('#retrieveBtn');
  const tBack = await waitState('ready', 6000);
  log.push(`retrieve → ready (+${tBack}ms)`);

  // 6. 再飞一次
  await click('#reflyBtn').catch(() => {});
  await sleep(200);
  const st = await evaluate('window.__page.state');
  log.push(`refly button while ready → state=${st} (期望 ready，按钮只在 away 出现)`);

  // 7. 帧时间
  const perf = await evaluate(`new Promise((res)=>{let n=0,first=0,last=0;const f=(ts)=>{if(!first)first=ts;last=ts;if(++n<90)requestAnimationFrame(f);else res(JSON.stringify({frames:n,avgMs:+((last-first)/(n-1)).toFixed(2)}));};requestAnimationFrame(f);})`);
  log.push(`perf ${perf}`);

  // 右键拖拽 = 环视（左键在 ready 态是蓄力，不能拿来测环视）
  const yawA = await evaluate('window.__page.rig.targetYaw');
  await mouse('mousePressed', cx, cy, { button: 'right', buttons: 2 });
  await mouse('mouseMoved', cx + 70, cy, { button: 'right', buttons: 2 });
  await mouse('mouseReleased', cx + 70, cy, { button: 'right' });
  await sleep(300);
  const yawB = await evaluate('window.__page.rig.targetYaw');
  log.push(`orbit (right drag) yawΔ=${(yawB - yawA).toFixed(3)} state=${await evaluate('window.__page.state')}`);

  console.log(log.join('\n'));
  if (errors.length) console.error('console issues:\n' + errors.slice(0, 10).join('\n'));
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
  .catch((e) => { console.error('qa failed:', e.message); cleanup(); process.exit(1); });
