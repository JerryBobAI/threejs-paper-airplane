// 直接调 buildSheet，按面打印质心/法线/面积，检查双翼是否对称、龙骨是否竖直
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const STYLE = process.env.STYLE || 'dart';
const PORT = 9970 + (process.pid % 20);
const profile = mkdtempSync(join(tmpdir(), 'paper-faces-'));
const child = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', '--use-angle=metal', '--no-first-run', '--hide-scrollbars', '--no-sandbox',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--window-size=600,600', 'about:blank',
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
  await send('Emulation.setDeviceMetricsOverride', { width: 600, height: 600, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `http://127.0.0.1:8461/?p=1&ui=0&style=${STYLE}` });
  for (let i = 0; i < 300 && !(await ev('window.__ready===true').catch(() => false)); i++) await sleep(200);

  const out = await ev(`(async () => {
    const m = await import('/src/paper/engine.js');
    const faces = m.buildSheet(1, '${STYLE}');
    const rows = faces.filter(f => f.verts.length >= 3).map(f => {
      let cx=0, cy=0, cz=0, area=0;
      const n = f.verts.length;
      for (let i = 0; i < n; i++) {
        const a = f.verts[i].p, b = f.verts[(i+1)%n].p;
        cx += a.x; cy += a.y; cz += a.z;
        area += (a.x*b.y - b.x*a.y) * 0.5;
      }
      // 3D 面积近似：投影到纸法线方向（这里用三角扇向量和长度）
      const nrm = { x: 0, y: 0, z: 0 };
      for (let i = 0; i < n; i++) {
        const a = f.verts[i].p, b = f.verts[(i+1)%n].p;
        nrm.x += (a.y-b.y)*(a.z+b.z);
        nrm.y += (a.z-b.z)*(a.x+b.x);
        nrm.z += (a.x-b.x)*(a.y+b.y);
      }
      const len = Math.hypot(nrm.x, nrm.y, nrm.z) || 1;
      return {
        tag: f.tag || '',
        n: n,
        area3: +(len/2).toFixed(6),
        c: [+(cx/n).toFixed(4), +(cy/n).toFixed(4), +(cz/n).toFixed(4)],
        nrm: [+(nrm.x/len).toFixed(3), +(nrm.y/len).toFixed(3), +(nrm.z/len).toFixed(3)],
        lv: +Math.max(...f.verts.map(v => v.level)).toFixed(2),
      };
    }).sort((a,b) => b.area3 - a.area3);

    // 细长条诊断：把顶点放到世界系，找又小又长、挂得低的面（龙骨下的亮针）
    const pg = __page.paper.group;
    pg.updateWorldMatrix(true, true);
    const e = pg.matrixWorld.elements;
    const wv = (p) => ({
      x: e[0]*p.x + e[4]*p.y + e[8]*p.z + e[12],
      y: e[1]*p.x + e[5]*p.y + e[9]*p.z + e[13],
      z: e[2]*p.x + e[6]*p.y + e[10]*p.z + e[14],
    });
    const slivers = faces.filter(f => f.verts.length >= 3).map(f => {
      const ws = f.verts.map(v => wv(v.p));
      const ys = ws.map(v => v.y);
      let area = 0;
      for (let i = 0; i < ws.length; i++) {
        const a = ws[i], b = ws[(i+1)%ws.length];
        area += Math.hypot((a.y-b.y)*(a.z+b.z), (a.z-b.z)*(a.x+b.x), (a.x-b.x)*(a.y+b.y)) / 2;
      }
      const cx = ws.reduce((s,v)=>s+v.x,0)/ws.length;
      const cz = ws.reduce((s,v)=>s+v.z,0)/ws.length;
      const diag = Math.max(...ws.map(a => Math.max(...ws.map(b => Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z)))));
      return {
        tag: f.tag || '',
        n: f.verts.length,
        area: +area.toFixed(6),
        aspect: +(diag*diag/Math.max(area,1e-9)).toFixed(1),
        y: [+Math.min(...ys).toFixed(4), +Math.max(...ys).toFixed(4)],
        c: [+cx.toFixed(4), +cz.toFixed(4)],
        lv: +Math.max(...f.verts.map(v => v.level)).toFixed(2),
      };
    }).filter(r => r.y[0] < 0.004).sort((a,b) => b.aspect - a.aspect);

    return JSON.stringify({
      count: rows.length,
      total: rows.reduce((s,r)=>s+r.area3,0).toFixed(4),
      rows: rows.slice(0, 10),
      slivers: slivers.slice(0, 10),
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
