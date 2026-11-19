// 一次性：读成品的世界包围盒与最高/最低点，判断龙骨在翼面之上还是之下
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 9970 + (process.pid % 20);
const profile = mkdtempSync(join(tmpdir(), 'paper-bbox-'));
const child = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', '--use-angle=metal', '--no-first-run', '--hide-scrollbars', '--no-sandbox',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--window-size=800,800', 'about:blank',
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
  await send('Emulation.setDeviceMetricsOverride', { width: 800, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: 'http://127.0.0.1:8461/?p=1&ui=0' });
  for (let i = 0; i < 300 && !(await ev('window.__ready===true').catch(() => false)); i++) await sleep(200);
  await sleep(600);

  const out = await ev(`(() => {
    const g = __page.paper.geometry;
    const pos = g.getAttribute('position').array;
    const uv = g.getAttribute('uv').array;
    const n = g.drawRange.count;
    const m = __page.paper.front.matrixWorld;
    const fg = __page.flight.group;
    // 世界矩阵含 flightGroup 的 yaw；这里把 yaw 去掉，只看纸自身的姿态
    fg.updateMatrixWorld(true);
    const inv = new DOMMatrix();
    const v = { x: 0, y: 0, z: 0 };
    let minY = 1e9, maxY = -1e9, minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
    let top = null, bot = null;
    const e = m.elements;
    const xf = (x, y, z) => ({
      x: e[0] * x + e[4] * y + e[8] * z + e[12],
      y: e[1] * x + e[5] * y + e[9] * z + e[13],
      z: e[2] * x + e[6] * y + e[10] * z + e[14],
    });
    for (let i = 0; i < n; i++) {
      const w = xf(pos[i*3], pos[i*3+1], pos[i*3+2]);
      if (w.y < minY) { minY = w.y; bot = { x: pos[i*3], y: pos[i*3+1], z: pos[i*3+2], u: uv[i*2], v: uv[i*2+1] }; }
      if (w.y > maxY) { maxY = w.y; top = { x: pos[i*3], y: pos[i*3+1], z: pos[i*3+2], u: uv[i*2], v: uv[i*2+1] }; }
      minX = Math.min(minX, w.x); maxX = Math.max(maxX, w.x);
      minZ = Math.min(minZ, w.z); maxZ = Math.max(maxZ, w.z);
    }
    return JSON.stringify({
      world: {
        x: [+minX.toFixed(4), +maxX.toFixed(4)],
        y: [+minY.toFixed(4), +maxY.toFixed(4)],
        z: [+minZ.toFixed(4), +maxZ.toFixed(4)],
      },
      top: { ...top, x: +top.x.toFixed(4), y: +top.y.toFixed(4), z: +top.z.toFixed(4), u: +top.u.toFixed(3), v: +top.v.toFixed(3) },
      bottom: { ...bot, x: +bot.x.toFixed(4), y: +bot.y.toFixed(4), z: +bot.z.toFixed(4), u: +bot.u.toFixed(3), v: +bot.v.toFixed(3) },
      roll: +__page.paper.group.rotation.y.toFixed(3),
      yaw: +fg.rotation.y.toFixed(3),
    }, null, 1);
  })()`);
  console.log(out);
}

function cleanup() {
  try { ws?.close(); } catch { /* noop */ }
  try { child.kill('SIGTERM'); } catch { /* noop */ }
  setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* noop */ } try { rmSync(profile, { recursive: true, force: true }); } catch { /* noop */ } }, 300).unref();
}
process.on('exit', cleanup);
main().then(() => { cleanup(); process.exit(0); }).catch((e) => { console.error(e.message); cleanup(); process.exit(1); });
