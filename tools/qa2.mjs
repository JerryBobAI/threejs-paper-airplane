// 补充回归：铺满/完整切换、换照片、?ui=0、?quality=low、再飞一次、手机触屏
// node tools/qa2.mjs [baseUrl]
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = (process.argv[2] || 'http://127.0.0.1:8461/').replace(/\/$/, '');
const PORT = 9700 + (process.pid % 200);
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const profile = mkdtempSync(join(tmpdir(), 'paper-qa2-'));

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
const errors = [];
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
const pump = () => send('Page.captureScreenshot', { format: 'jpeg', quality: 20 });

async function waitReady(timeout = 90000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (await evaluate('window.__ready === true').catch(() => false)) return Date.now() - t0;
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

async function goto(path) {
  await send('Page.navigate', { url: `${base}/${path}` });
  await sleep(300);
  return waitReady();
}

async function click(sel) {
  const c = await evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});
    if(!el) return null; const r=el.getBoundingClientRect();
    return {x:r.x+r.width/2,y:r.y+r.height/2,w:r.width,h:r.height};})()`);
  if (!c) throw new Error(`no element ${sel}`);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: c.x, y: c.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: c.x, y: c.y, button: 'left', clickCount: 1 });
  await sleep(80);
  return c;
}

async function drag(x0, y0, x1, y1, steps = 10) {
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await send('Input.dispatchMouseEvent', {
      type: 'mouseMoved', x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t, button: 'left', buttons: 1,
    });
    await sleep(24);
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button: 'left', clickCount: 1 });
}

const touch = (type, points) => send('Input.dispatchTouchEvent', {
  type, touchPoints: points.map((p) => ({ x: p.x, y: p.y, id: p.id ?? 0, radiusX: 6, radiusY: 6, force: 1 })),
});

async function shot(name) {
  const s = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(name, Buffer.from(s.data, 'base64'));
  log.push(`shot ${name}`);
}

// 页面里造一张色块图当上传文件：默认照片和被上传的是同一张，看不出有没有换
const UPLOAD_TEST = `(async () => {
  const c = document.createElement('canvas');
  c.width = 1200; c.height = 900;
  const g = c.getContext('2d');
  g.fillStyle = '#ff2d55'; g.fillRect(0, 0, 1200, 450);
  g.fillStyle = '#1f3cff'; g.fillRect(0, 450, 1200, 450);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  const dt = new DataTransfer();
  dt.items.add(new File([blob], 'qa-upload.png', { type: 'image/png' }));
  const input = document.getElementById('file');
  input.files = dt.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`;

const UPLOAD_TOO_BIG = `(() => {
  const dt = new DataTransfer();
  dt.items.add(new File([new Uint8Array(16 * 1024 * 1024)], 'big.png', { type: 'image/png' }));
  const input = document.getElementById('file');
  input.files = dt.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`;

async function main() {
  while (true) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) { ws = new WebSocket(page.webSocketDebuggerUrl); break; }
    } catch { /* not up yet */ }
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
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      errors.push('[console] ' + m.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '));
    }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      errors.push(`[exception] ${d.text} ${d.exception?.description || ''}`);
    }
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('DOM.enable');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });

  // ---- A. 桌面 ----
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  log.push(`A ready in ${await goto('?p=1')}ms`);

  const fit0 = await evaluate(`JSON.stringify({label:fitBtn.textContent,pressed:fitBtn.getAttribute('aria-pressed')})`);
  await click('#fitBtn');
  await sleep(400);
  const fit1 = await evaluate(`JSON.stringify({label:fitBtn.textContent,pressed:fitBtn.getAttribute('aria-pressed')})`);
  await shot('shots/qa2-fit-contain.png');
  await click('#fitBtn');
  await sleep(400);
  const fit2 = await evaluate(`JSON.stringify({label:fitBtn.textContent,pressed:fitBtn.getAttribute('aria-pressed')})`);
  log.push(`fit ${fit0} → ${fit1} → ${fit2}`);

  const map0 = await evaluate('__page.paper.frontMat.map.uuid.slice(0,8)');
  await evaluate(UPLOAD_TEST);
  await sleep(900);
  const upload = await evaluate(`JSON.stringify({
    map:__page.paper.frontMat.map.uuid.slice(0,8),
    toastShown:document.getElementById('toast').classList.contains('show'),
    toast:document.getElementById('toast').textContent,
    toastBottom:getComputedStyle(document.getElementById('toast')).bottom,
    dockTop:Math.round(innerHeight - document.getElementById('dock').getBoundingClientRect().top)})`);
  log.push(`upload map ${map0} → ${upload}`);
  await shot('shots/qa2-upload.png');

  // 超大文件：错误提示仍要出现，且位置在底栏上方
  await evaluate(UPLOAD_TOO_BIG);
  await sleep(300);
  log.push(`upload too big → ${await evaluate(`JSON.stringify({text:document.getElementById('toast').textContent,
    show:document.getElementById('toast').classList.contains('show')})`)}`);
  await sleep(2400);

  // 再飞一次：ready → launch → away → refly
  await evaluate('__page.setProgress(1)');
  await sleep(200);
  await evaluate('__page.launch(0.9, 0)');
  const away = await waitState('away', 10000);
  log.push(`away ${away}`);
  await click('#reflyBtn');
  await sleep(400);
  log.push(`refly → state=${await evaluate('__page.state')}`);
  await waitState('away', 10000);
  log.push('refly landed away again');

  // ?ui=0
  log.push(`A ui=0 ready ${await goto('?p=1&ui=0')}ms`);
  log.push(`ui=0 display=${await evaluate(`getComputedStyle(document.getElementById('ui')).display`)}`);

  // ?quality=low
  log.push(`A low ready ${await goto('?p=1&quality=low')}ms`);
  log.push(`low canvas ${await evaluate(`JSON.stringify({w:stage.width,h:stage.height,cw:innerWidth,ch:innerHeight})`)}`);
  await sleep(1500); // 等启动页淡出 + 成品镜头到位
  await shot('shots/qa2-low.png');

  // 系统「减少动态」：折纸直接出成品
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  log.push(`A reduced ready ${await goto('?p=0')}ms`);
  await sleep(1300);
  await click('#foldBtn');
  await sleep(300);
  log.push(`reduced fold → state=${await evaluate('__page.state')} progress=${(await evaluate('__page.progress')).toFixed(3)}`);
  await send('Emulation.setEmulatedMedia', { features: [] });

  // ---- B. 手机 ----
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  log.push(`B ready ${await goto('?p=1')}ms`);

  log.push(`B hint "${await evaluate('document.getElementById("hint").textContent')}"`);
  const dock = await evaluate(`(()=>{const r=document.getElementById('dock').getBoundingClientRect();
    return JSON.stringify({l:Math.round(r.left),r:Math.round(r.right),b:Math.round(r.bottom),vw:innerWidth,vh:innerHeight});})()`);
  log.push(`B dock ${dock}`);
  await sleep(1100); // 等启动页淡出，否则截到的是加载遮罩
  log.push(`B fov ${(await evaluate('__page.rig.camera.fov')).toFixed(1)}`);
  await shot('shots/qa2-mobile-ready.png');

  // 双指捏合 → 缩放
  const dist0 = await evaluate('__page.rig.targetDist');
  await touch('touchStart', [{ x: 150, y: 400, id: 1 }, { x: 240, y: 400, id: 2 }]);
  for (let i = 1; i <= 8; i++) {
    await touch('touchMove', [{ x: 150 - i * 9, y: 400, id: 1 }, { x: 240 + i * 9, y: 400, id: 2 }]);
    await sleep(24);
  }
  await touch('touchEnd', []);
  await sleep(200);
  const dist1 = await evaluate('__page.rig.targetDist');
  log.push(`B pinch targetDist ${dist0.toFixed(3)} → ${dist1.toFixed(3)}`);

  // 单指拖 → 环视（需要非 ready 态；ready 下单指是蓄力）
  await evaluate('__page.setProgress(0.35)');
  await sleep(250);
  const yaw0 = await evaluate('__page.rig.targetYaw');
  await touch('touchStart', [{ x: 120, y: 300, id: 1 }]);
  for (let i = 1; i <= 6; i++) {
    await touch('touchMove', [{ x: 120 + i * 14, y: 300 - i * 6, id: 1 }]);
    await sleep(24);
  }
  await touch('touchEnd', []);
  await sleep(200);
  log.push(`B orbit yawΔ=${(await evaluate('__page.rig.targetYaw') - yaw0).toFixed(4)} state=${await evaluate('__page.state')}`);

  // 单指拖蓄力（途中读值）→ 松手放飞
  await evaluate('__page.setProgress(1)');
  await sleep(250);
  await touch('touchStart', [{ x: 160, y: 420, id: 3 }]);
  for (let i = 1; i <= 10; i++) {
    await touch('touchMove', [{ x: 160 + i * 13, y: 420, id: 3 }]);
    await sleep(30);
  }
  log.push(`B charge mid-drag ${await evaluate('JSON.stringify({c:+__page.charge.toFixed(2),shown:document.getElementById("charge").classList.contains("show"),pct:document.getElementById("chargePct").textContent})')}`);
  await shot('shots/qa2-mobile-charge.png');
  await touch('touchEnd', []);
  await sleep(200);
  log.push(`B released → state=${await evaluate('__page.state')}`);
  await shot('shots/qa2-mobile-fly.png');
  log.push(`B away=${await waitState('away', 10000)}`);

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
  .catch((e) => { console.error('qa2 failed:', e.message); cleanup(); process.exit(1); });
