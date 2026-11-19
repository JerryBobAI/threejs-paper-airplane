// 本轮修复的定点验证：点飞机放飞、away 换照片、三种折法、朝向
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 9850 + (process.pid % 60);
const profile = mkdtempSync(join(tmpdir(), 'paper-fix-'));
const child = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', '--use-angle=metal', '--no-first-run', '--hide-scrollbars', '--no-sandbox',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--window-size=1280,800', 'about:blank',
], { stdio: 'ignore' });

let ws; let id = 0; const pending = new Map(); const errors = [];
const send = (method, params = {}) => new Promise((res, rej) => {
  const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params }));
});
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
  return r.result?.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pump = () => send('Page.captureScreenshot', { format: 'jpeg', quality: 20 });
const shot = async (name) => {
  const s = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(name, Buffer.from(s.data, 'base64'));
};

async function clickAt(x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await sleep(40);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}

async function dragAt(x0, y0, x1, y1, steps = 8) {
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= steps; i++) {
    await send('Input.dispatchMouseEvent', {
      type: 'mouseMoved', x: x0 + ((x1 - x0) * i) / steps, y: y0 + ((y1 - y0) * i) / steps,
      button: 'left', buttons: 1,
    });
    await sleep(22);
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button: 'left', clickCount: 1 });
}

async function waitState(want, timeout = 12000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if ((await ev('__page.state')) === want) return true;
    await sleep(120); await pump();
  }
  return false;
}

const UPLOAD = `(async () => {
  const c = document.createElement('canvas'); c.width = 1200; c.height = 900;
  const g = c.getContext('2d');
  g.fillStyle = '#ff2d55'; g.fillRect(0, 0, 1200, 900);
  g.fillStyle = '#1f3cff'; g.fillRect(0, 600, 1200, 300);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  const dt = new DataTransfer(); dt.items.add(new File([blob], 'qa.png', { type: 'image/png' }));
  const input = document.getElementById('file'); input.files = dt.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`;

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
      return;
    }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      errors.push('[console] ' + m.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '));
    }
    if (m.method === 'Runtime.exceptionThrown') {
      errors.push('[exception] ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
    }
  };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

  await send('Page.navigate', { url: 'http://127.0.0.1:8461/?p=1' });
  for (let i = 0; i < 300 && !(await ev('window.__ready===true').catch(() => false)); i++) await sleep(200);
  await sleep(1200);
  console.log('ready:', await ev('JSON.stringify({state:__page.state, recipe:__page.recipe, yaw:+__page.flight.group.rotation.y.toFixed(3), parkYaw:__page.parkYaw})'));
  await shot('shots/fix-ready-dart.png');

  // 绕一圈再回来：拖拽不应该放飞
  const ps = await ev('JSON.stringify(__page.planeScreen())');
  const p = JSON.parse(ps);
  await dragAt(p.x - 60, p.y - 40, p.x + 70, p.y - 20);
  await sleep(300);
  console.log('after orbit drag:', await ev('JSON.stringify({state:__page.state, yaw:+__page.rig.targetYaw.toFixed(3)})'));

  // 点飞机 → 飞走
  const p2 = JSON.parse(await ev('JSON.stringify(__page.planeScreen())'));
  await clickAt(p2.x, p2.y);
  const flying = await waitState('flying', 2500);
  console.log('click on plane → flying:', flying);
  await sleep(500);
  await shot('shots/fix-flight.png');
  console.log('away:', await waitState('away', 10000));
  await sleep(400);

  // away 状态换照片 → 回到桌面且 ready
  await ev(UPLOAD);
  await sleep(1000);
  console.log('away upload →', await ev('JSON.stringify({state:__page.state, map:__page.paper.frontMat.map.uuid.slice(0,8), back:!!__page.paper.backMat.map})'));
  await shot('shots/fix-away-upload.png');

  // 三种折法各拍一张
  for (const r of ['glider', 'wide', 'dart']) {
    await ev(`__page.setRecipe('${r}')`);
    await sleep(500);
    console.log(`recipe ${r}:`, await ev(`JSON.stringify({recipe:__page.recipe, ticks:[...document.querySelectorAll('#ticks span')].map(e=>e.textContent).join('/')})`));
    await shot(`shots/fix-ready-${r}.png`);
  }

  // 折法切换在 photo 状态也要工作
  await ev('__page.setProgress(0.3)');
  await ev('__page.setRecipe("glider")');
  await sleep(300);
  console.log('photo recipe switch:', await ev('JSON.stringify({state:__page.state, progress:+__page.progress.toFixed(2), recipe:__page.recipe})'));

  console.log(errors.length ? 'errors:\n' + errors.slice(0, 8).join('\n') : 'no console errors');
}

function cleanup() {
  try { ws?.close(); } catch { /* noop */ }
  try { child.kill('SIGTERM'); } catch { /* noop */ }
  setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* noop */ } try { rmSync(profile, { recursive: true, force: true }); } catch { /* noop */ } }, 300).unref();
}
process.on('exit', cleanup);
main().then(() => { cleanup(); process.exit(0); }).catch((e) => { console.error(e.message); cleanup(); process.exit(1); });
