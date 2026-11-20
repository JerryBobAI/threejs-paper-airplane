// 交互回归：滑杆 → 折成飞机 → 点飞机放飞 → 取回 / 换照片 / 换折法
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
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || '').split('\n')[0] + ' :: ' + JSON.stringify(expr));
  }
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
  // 没按键的移动必须带 button:'none'：带 'left' 时 Blink 不合成 pointermove，悬停光标测不出来
  await send('Input.dispatchMouseEvent', {
    type, x, y, button: type === 'mouseMoved' && !extra.buttons ? 'none' : 'left', clickCount: 1, ...extra,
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

// 在页面里造一张红蓝图当上传素材（真机选文件没法在 CDP 里走，直接喂 File 到 input）
const UPLOAD = `(async () => {
  const c = document.createElement('canvas'); c.width = 1200; c.height = 900;
  const g = c.getContext('2d');
  g.fillStyle = '#ff2d55'; g.fillRect(0, 0, 1200, 600);
  g.fillStyle = '#1f3cff'; g.fillRect(0, 600, 1200, 300);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  const dt = new DataTransfer(); dt.items.add(new File([blob], 'qa.png', { type: 'image/png' }));
  const input = document.getElementById('file'); input.files = dt.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`;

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

  // 3. 点空白处不飞：ready 态下点桌面（离飞机和面板都远）只当成普通点击
  const cv = await rect('#stage');
  const emptyX = W * 0.84;
  const emptyY = H * 0.34;
  await mouse('mousePressed', emptyX, emptyY, { buttons: 1 });
  await mouse('mouseReleased', emptyX, emptyY);
  await sleep(150);
  log.push(`click empty desk → state=${await evaluate('window.__page.state')} (期望 ready)`);

  // 4. 悬停机器人光标 + 点飞机起飞
  // 质心可能正好落在双翼 V 形缺口上（射线穿过去打在背景上），就近找一个真正命中机身的点
  const plane = JSON.parse(await evaluate(`(() => {
    const s = __page.planeScreen();
    const cands = [[s.x, s.y], [s.x, s.y - 60], [s.x + 70, s.y + 10], [s.x - 70, s.y + 10], [s.x, s.y + 50]];
    for (const [x, y] of cands) if (__page.hitPlane(x, y)) return JSON.stringify({ x, y });
    return JSON.stringify({ x: s.x, y: s.y, miss: true });
  })()`));
  log.push(`click point ${JSON.stringify(plane)} hit=${await evaluate(`__page.hitPlane(${plane.x}, ${plane.y})`)}`);
  await mouse('mouseMoved', plane.x, plane.y);
  await sleep(200);
  log.push(`hover plane cursor=${await evaluate(`getComputedStyle(document.getElementById('stage')).cursor`)} (期望 pointer) hitNow=${await evaluate(`__page.hitPlane(${plane.x}, ${plane.y})`)}`);
  // CDP 的 mouseMoved 是否真的走到 hover 分支：手动派发一次 pointermove 对照
  log.push(`synthetic pointermove cursor=${await evaluate(`(() => {
    const el = document.getElementById('stage');
    el.dispatchEvent(new PointerEvent('pointermove', { clientX: ${plane.x}, clientY: ${plane.y}, buttons: 0, pointerId: 777, pointerType: 'mouse', bubbles: true }));
    return getComputedStyle(el).cursor;
  })()`)}`);
  await mouse('mousePressed', plane.x, plane.y, { buttons: 1 });
  await mouse('mouseReleased', plane.x, plane.y);
  const tFly = await waitState('flying', 4000);
  log.push(`click plane → flying (+${tFly}ms)`);
  await shot('shots/qa-3-fly.png');

  // 5. 飞到窗外 → away
  const tAway = await waitState('away', 9000);
  log.push(`away after ${tAway}ms`);
  await sleep(500);
  await shot('shots/qa-4-away.png');
  log.push(`away overlay=${await evaluate(`document.getElementById('away').classList.contains('show')`)} (期望 true)`);

  // 6. 取回
  await click('#retrieveBtn');
  const tBack = await waitState('ready', 6000);
  log.push(`retrieve → ready (+${tBack}ms)`);
  log.push(`away overlay after retrieve=${await evaluate(`document.getElementById('away').classList.contains('show')`)} (期望 false)`);

  // 7. 换折法：从头重折（进度归零 → folding → ready）、按钮高亮、刻度标签
  await click('#styles button[data-recipe="glider"]');
  await sleep(350);
  const g = await evaluate("JSON.stringify({id: __page.recipe, state: __page.state, progress: +__page.progress.toFixed(3), pressed: document.querySelector('#styles button[data-recipe=\"glider\"]').getAttribute('aria-pressed'), ticks: document.getElementById('ticks').textContent})");
  log.push(`recipe → ${g} (期望 state=folding)`);
  const tGlider = await waitState('ready', 16000);
  log.push(`glider refold → ready in ${tGlider}ms`);
  await sleep(500);
  await shot('shots/qa-5-glider.png');
  await click('#styles button[data-recipe="dart"]');
  await sleep(350);
  log.push(`recipe back → ${await evaluate("JSON.stringify({ id: __page.recipe, state: __page.state })")} (期望 dart+folding)`);
  await waitState('ready', 16000);
  log.push(`dart refold → ready`);

  // 8. 换一张照片：成品态上传后回到摊平的初始态，且不自动开折（用户要重新点「折成飞机」）
  await evaluate('window.__oldMap = __page.paper.frontMat.map.uuid; 1');
  await evaluate(UPLOAD);
  await sleep(800);
  log.push(`upload → ${await evaluate(`JSON.stringify({
    state: __page.state,
    progress: +__page.progress.toFixed(3),
    changed: __page.paper.frontMat.map.uuid !== window.__oldMap,
    backWhite: !__page.paper.backMat.map,
  })`)} (期望 state=photo progress=0 changed=true)`);
  await shot('shots/qa-6-upload.png');
  await sleep(1200);
  log.push(`upload 后 1.2s → state=${await evaluate('__page.state')} progress=${await evaluate('+__page.progress.toFixed(3)')} (期望仍是 photo/0，没自动折)`);

  // 9. 帧时间
  const perf = await evaluate(`new Promise((res)=>{let n=0,first=0,last=0;const f=(ts)=>{if(!first)first=ts;last=ts;if(++n<90)requestAnimationFrame(f);else res(JSON.stringify({frames:n,avgMs:+((last-first)/(n-1)).toFixed(2)}));};requestAnimationFrame(f);})`);
  log.push(`perf ${perf}`);

  // 10. 左键拖空白处 = 环视，且不能误放飞
  const yawA = await evaluate('window.__page.rig.targetYaw');
  await drag(W * 0.84, H * 0.6, W * 0.84 - 90, H * 0.6, 8);
  await sleep(300);
  const yawB = await evaluate('window.__page.rig.targetYaw');
  log.push(`orbit (left drag on desk) yawΔ=${(yawB - yawA).toFixed(3)} state=${await evaluate('window.__page.state')} (上传后是 photo，拖拽只环视)`);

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
