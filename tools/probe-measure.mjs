// 成品世界空间测量：包围盒、最低点、触桌判断、龙骨/翼面高度分布
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const STYLE = process.env.STYLE || 'dart';
const PORT = 9950 + (process.pid % 20);
const profile = mkdtempSync(join(tmpdir(), 'paper-measure-'));
const child = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', '--use-angle=metal', '--no-first-run', '--hide-scrollbars', '--no-sandbox',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--window-size=900,700', 'about:blank',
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
  await send('Emulation.setDeviceMetricsOverride', { width: 900, height: 700, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `http://127.0.0.1:8461/?p=1&ui=0&style=${STYLE}` });
  for (let i = 0; i < 300 && !(await ev('window.__ready===true').catch(() => false)); i++) await sleep(200);
  await sleep(1500);

  const out = await ev(`(() => {
    const THREE = __page.paper.group ? null : null;
    const g = __page.paper.geometry;
    const pos = g.getAttribute('position').array;
    const n = g.drawRange.count;
    const grp = __page.paper.group;
    grp.updateWorldMatrix(true, true);
    const m = grp.matrixWorld;
    const world = (i) => {
      const x = pos[i*3], y = pos[i*3+1], z = pos[i*3+2];
      return {
        x: m.elements[0]*x + m.elements[4]*y + m.elements[8]*z + m.elements[12],
        y: m.elements[1]*x + m.elements[5]*y + m.elements[9]*z + m.elements[13],
        z: m.elements[2]*x + m.elements[6]*y + m.elements[10]*z + m.elements[14],
      };
    };
    let mn = { x: 9, y: 9, z: 9 }, mx = { x: -9, y: -9, z: -9 };
    const hist = {};
    for (let i = 0; i < n; i++) {
      const w = world(i);
      mn.x = Math.min(mn.x, w.x); mn.y = Math.min(mn.y, w.y); mn.z = Math.min(mn.z, w.z);
      mx.x = Math.max(mx.x, w.x); mx.y = Math.max(mx.y, w.y); mx.z = Math.max(mx.z, w.z);
      const b = Math.round(w.y * 1000) / 10; // cm 桶
      hist[b] = (hist[b] || 0) + 1;
    }
    const fg = __page.flight.group;
    return JSON.stringify({
      min: mn, max: mx,
      size: { x: +(mx.x-mn.x).toFixed(4), y: +(mx.y-mn.y).toFixed(4), z: +(mx.z-mn.z).toFixed(4) },
      flightGroup: { y: +fg.position.y.toFixed(4), ry: +fg.rotation.y.toFixed(3) },
      paperGroup: { y: +grp.parent.position.y.toFixed(4), ry: +grp.rotation.y.toFixed(3) },
      heightHistCm: hist,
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
