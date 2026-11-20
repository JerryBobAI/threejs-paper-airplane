// 状态机漏洞探针：
// A. away 态拖滑杆 → 飞机是否还停在窗外（纸不可见、状态却回到 photo）
// B. 上传照片后点「完整显示」→ 印花是否被打回默认素材
// C. 自动折过程中按住滑杆不拖动 → 是否卡在 folding、按钮全灰
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 9780 + (process.pid % 37);
const profile = mkdtempSync(join(tmpdir(), 'paper-logic-'));
const child = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', '--use-angle=metal', '--no-first-run', '--hide-scrollbars', '--no-sandbox',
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
const pump = async (n = 12) => { for (let i = 0; i < n; i++) { await send('Page.captureScreenshot', { format: 'jpeg', quality: 12 }); await sleep(40); } };
const waitFor = async (expr, ms = 12000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await ev(expr).catch(() => false)) return true;
    await pump(2);
  }
  return false;
};

const snap = () => ev(`(() => {
  const p = window.__page;
  const f = p.flight;
  const pos = f.group.position;
  return JSON.stringify({
    state: p.state, progress: +p.progress.toFixed(2), flightMode: f.mode,
    flightPos: [ +pos.x.toFixed(2), +pos.y.toFixed(2), +pos.z.toFixed(2) ],
    paperOpacity: p.paper._opacity,
    awayShown: document.getElementById('away').classList.contains('show'),
    foldBtnDisabled: document.getElementById('foldBtn').disabled,
    railDisabled: document.getElementById('rail').disabled,
  });
})()`);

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
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.text);
  };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });

  // ---------- A：away 态拖滑杆 ----------
  await send('Page.navigate', { url: 'http://127.0.0.1:8461/?p=1' });
  await waitFor('window.__ready===true', 60000);
  await sleep(800);
  await ev('window.__page.launch()');
  const okAway = await waitFor(`window.__page.state==='away'`, 15000);
  console.log('A0 到达 away:', okAway, await snap());
  // 真实用户路径：pointerdown(取消自动) → 改值 → input
  await ev(`(() => {
    const r = document.getElementById('rail');
    r.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    r.value = '500';
    r.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await pump(20);
  console.log('A1 away 拖滑杆到 0.5 →', await snap());

  // ---------- B：上传后点「完整显示」 ----------
  await send('Page.navigate', { url: 'http://127.0.0.1:8461/' });
  await waitFor('window.__ready===true', 60000);
  await sleep(500);
  await ev(`(async () => {
    const c = document.createElement('canvas'); c.width = 1200; c.height = 900;
    const g = c.getContext('2d'); g.fillStyle = '#22cc44'; g.fillRect(0, 0, 1200, 900);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const dt = new DataTransfer(); dt.items.add(new File([blob], 'green.png', { type: 'image/png' }));
    const input = document.getElementById('file'); input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await sleep(900);
  const sample = `(() => {
    const c = __page.paper.frontMat.map.image;
    const g = c.getContext('2d');
    const d = g.getImageData(Math.round(c.width*0.5), Math.round(c.height*0.32), 1, 1).data;
    return JSON.stringify([d[0], d[1], d[2]]);
  })()`;
  console.log('B0 上传后纸面中心色:', await ev(sample), 'state=', await ev('__page.state'));
  const fr = await ev(`(() => { const r = document.getElementById('fitBtn').getBoundingClientRect(); return JSON.stringify({ x: r.x + r.width/2, y: r.y + r.height/2 }); })()`);
  const { x: fx, y: fy } = JSON.parse(fr);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: fx, y: fy, button: 'left', clickCount: 1, buttons: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: fx, y: fy, button: 'left', clickCount: 1 });
  await sleep(700);
  console.log('B1 点「完整显示」后色:', await ev(sample), 'fitText=', await ev('document.getElementById("fitBtn").textContent'));

  // ---------- C：自动折时按住滑杆不拖 ----------
  await send('Page.navigate', { url: 'http://127.0.0.1:8461/' });
  await waitFor('window.__ready===true', 60000);
  await sleep(500);
  // 折成飞机
  const fb = JSON.parse(await ev(`(() => { const r = document.getElementById('foldBtn').getBoundingClientRect(); return JSON.stringify({ x: r.x + r.width/2, y: r.y + r.height/2 }); })()`));
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: fb.x, y: fb.y, button: 'left', clickCount: 1, buttons: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: fb.x, y: fb.y, button: 'left', clickCount: 1 });
  await sleep(1200);
  console.log('C0 自动折中:', await snap());
  // 按住滑杆的滑块本体（不移动；按住轨道会改值并发 input，测不出这条路径）
  const rr = JSON.parse(await ev(`(() => {
    const el = document.getElementById('rail');
    const r = el.getBoundingClientRect();
    const p = Number(el.value) / 1000;
    return JSON.stringify({ x: r.x + 6.5 + (r.width - 13) * p, y: r.y + r.height / 2 });
  })()`));
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rr.x, y: rr.y, button: 'left', clickCount: 1, buttons: 1 });
  const frozen1 = await ev('+__page.progress.toFixed(3)');
  await sleep(1500);
  const frozen2 = await ev('+__page.progress.toFixed(3)');
  console.log('C1 按住滑杆 1.5s 后:', await snap(), 'progress', frozen1, '→', frozen2);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rr.x, y: rr.y, button: 'left', clickCount: 1 });

  if (errors.length) console.log('exceptions:', errors.slice(0, 5));
}

function cleanup() {
  try { ws?.close(); } catch { /* noop */ }
  try { child.kill('SIGTERM'); } catch { /* noop */ }
  setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* noop */ } try { rmSync(profile, { recursive: true, force: true }); } catch { /* noop */ } }, 300).unref();
}
process.on('exit', cleanup);
main().then(() => { cleanup(); process.exit(0); }).catch((e) => { console.error('probe failed:', e.message); cleanup(); process.exit(1); });
