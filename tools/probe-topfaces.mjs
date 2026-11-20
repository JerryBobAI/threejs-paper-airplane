// 屏幕上到底哪一面在最上面：从相机往画面网格发射线，取最近命中，
// 按命中网格（front/back）打印 ASCII 图，并标出命中三角形的 tag/level/UV。
// P=印花面（front），W=白纸背（back），.=背景
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PS = (process.env.PS || '0.65,0.75,0.81').split(',').map(Number);
const PORT = 9700 + (process.pid % 29);
const profile = mkdtempSync(join(tmpdir(), 'paper-top-'));
const child = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', '--use-angle=metal', '--no-first-run', '--hide-scrollbars', '--no-sandbox',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--window-size=1280,800', 'about:blank',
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
const pump = async (n = 20) => { for (let i = 0; i < n; i++) { await send('Page.captureScreenshot', { format: 'jpeg', quality: 12 }); await sleep(30); } };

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
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

  for (const p of PS) {
    await send('Page.navigate', { url: `http://127.0.0.1:8461/?p=${p}&ui=0` });
    for (let i = 0; i < 300 && !(await ev('window.__ready===true').catch(() => false)); i++) await sleep(200);
    await sleep(400);
    await pump(12);
    const out = await ev(`(async () => {
      const THREE = await import('three');
      const eng = await import('./src/paper/engine.js');
      const page = window.__page;
      const cam = page.rig.camera;
      const paper = page.paper;
      // 重建同参数的面表，给每个三角形配 tag/level
      const faces = eng.buildSheet(${p});
      const triInfo = [];
      for (const f of faces) {
        if (f.verts.length < 3) continue;
        // buildPaperData 会跳过法线退化的面，这里必须同样跳过，否则三角序号错位
        let nx = 0, ny = 0, nz = 0, lv = 0, cx = 0, cy = 0;
        for (let i = 0; i < f.verts.length; i++) {
          const a = f.verts[i].p, b = f.verts[(i + 1) % f.verts.length].p;
          nx += (a.y - b.y) * (a.z + b.z);
          ny += (a.z - b.z) * (a.x + b.x);
          nz += (a.x - b.x) * (a.y + b.y);
        }
        if (Math.hypot(nx, ny, nz) < 1e-10) continue;
        for (const vt of f.verts) { lv += vt.level; cx += vt.p.x; cy += vt.p.y; }
        lv /= f.verts.length; cx /= f.verts.length; cy /= f.verts.length;
        for (let i = 1; i < f.verts.length - 1; i++) triInfo.push({ tag: f.tag || '-', lv: +lv.toFixed(2), x: +cx.toFixed(3), y: +cy.toFixed(3) });
      }
      const ray = new THREE.Raycaster();
      const W = 64, H = 30;
      const rows = []; let whiteCells = 0, photoCells = 0; const whiteTris = new Map();
      for (let j = 0; j < H; j++) {
        let line = '';
        for (let i = 0; i < W; i++) {
          const ndc = new THREE.Vector2((i + 0.5) / W * 2 - 1, -((j + 0.5) / H * 2 - 1));
          ray.setFromCamera(ndc, cam);
          const hits = ray.intersectObjects(paper.pickTargets(), false);
          if (!hits.length) { line += '.'; continue; }
          const h = hits[0];
          const isBack = h.object === paper.back;
          line += isBack ? 'W' : 'P';
          if (isBack) {
            whiteCells++;
            const ti = triInfo[h.faceIndex];
            const ti2 = hits[1] ? triInfo[hits[1].faceIndex] : null;
            const key = ti ? (ti.tag + '|' + ti.lv) : '?';
            if (!whiteTris.has(key)) whiteTris.set(key, { n: 0, sample: [] });
            const rec = whiteTris.get(key); rec.n++;
            if (rec.sample.length < 2) rec.sample.push({ y: +h.point.y.toFixed(5), uv: [+h.uv.x.toFixed(2), +h.uv.y.toFixed(2)], under: ti2 ? ti2.tag + '|' + ti2.lv + '@' + hits[1].point.y.toFixed(5) : '-' });
          } else photoCells++;
        }
        rows.push(line);
      }
      const top = [...whiteTris.entries()].map(([k, r]) => [k, r.n, r.sample]).sort((a, b) => b[1] - a[1]).slice(0, 8);
      return JSON.stringify({ p: ${p}, whiteCells, photoCells, top, rows }, null, 0);
    })()`);
    const o = JSON.parse(out);
    console.log('=== p', p, 'white', o.whiteCells, 'photo', o.photoCells, 'whiteTri', JSON.stringify(o.top));
    for (const r of o.rows) console.log(r);
  }
}

function cleanup() {
  try { ws?.close(); } catch { /* noop */ }
  try { child.kill('SIGTERM'); } catch { /* noop */ }
  setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* noop */ } try { rmSync(profile, { recursive: true, force: true }); } catch { /* noop */ } }, 300).unref();
}
process.on('exit', cleanup);
main().then(() => { cleanup(); process.exit(0); }).catch((e) => { console.error('probe failed:', e.message); cleanup(); process.exit(1); });
