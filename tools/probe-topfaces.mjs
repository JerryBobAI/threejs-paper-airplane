// 屏幕上到底哪一面在最上面：从相机往画面网格发射线，取最近命中，
// 按命中网格（front/back）打印 ASCII 图，并标出命中三角形的 tag/level/UV。
// P=印花面（front），W=白纸背（back），.=背景
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PS = (process.env.PS || '0.65,0.75,0.81').split(',').map(Number);
// 可选机位：ORBIT_YAW 是相对默认机位的偏航增量，PITCH / DIST 为绝对值
const ORBIT_YAW = Number(process.env.ORBIT_YAW || 0);
const ORBIT_PITCH = process.env.PITCH ? Number(process.env.PITCH) : null;
const ORBIT_DIST = process.env.DIST ? Number(process.env.DIST) : null;
const SHOT = process.env.SHOT || '';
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
    if (ORBIT_YAW || ORBIT_PITCH != null || ORBIT_DIST != null) {
      await ev(`(() => {
        const r = window.__page.rig;
        const yaw = r.baseYaw + (${ORBIT_YAW});
        const pitch = ${ORBIT_PITCH != null ? ORBIT_PITCH : 'r.basePitch'};
        const dist = ${ORBIT_DIST != null ? ORBIT_DIST : 'r.baseDist'};
        r.yaw = r.targetYaw = yaw;
        r.pitch = r.targetPitch = pitch;
        r.dist = r.targetDist = dist;
      })()`);
      await sleep(300);
    }
    await pump(12);
    if (SHOT) {
      const r = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(SHOT.replace('.png', `-${String(p).replace('.', '_')}.png`), Buffer.from(r.data, 'base64'));
    }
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
      const rows = []; let whiteCells = 0, photoCells = 0;
      const classes = { W: new Map(), P: new Map() };
      const bump = (side, ti) => {
        const key = ti ? (ti.tag + '|' + ti.lv) : '?';
        const m = classes[side];
        if (!m.has(key)) m.set(key, 0);
        m.set(key, m.get(key) + 1);
      };
      for (let j = 0; j < H; j++) {
        let line = '';
        for (let i = 0; i < W; i++) {
          const ndc = new THREE.Vector2((i + 0.5) / W * 2 - 1, -((j + 0.5) / H * 2 - 1));
          ray.setFromCamera(ndc, cam);
          const hits = ray.intersectObjects(paper.pickTargets(), false);
          if (!hits.length) { line += '.'; continue; }
          const h = hits[0];
          const isBack = h.object === paper.back || h.object === paper.white;
          line += isBack ? 'W' : 'P';
          if (isBack) whiteCells++; else photoCells++;
          bump(isBack ? 'W' : 'P', triInfo[h.faceIndex]);
        }
        rows.push(line);
      }
      const dump = (m) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => k + ':' + n).join(' ');
      return JSON.stringify({ p: ${p}, whiteCells, photoCells, white: dump(classes.W), photo: dump(classes.P), rows }, null, 0);
    })()`);
    const o = JSON.parse(out);
    console.log('=== p', p, 'white', o.whiteCells, 'photo', o.photoCells); console.log('W:', o.white); console.log('P:', o.photo);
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
