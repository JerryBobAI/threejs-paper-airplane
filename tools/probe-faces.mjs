// 逐面体检：在「合身」末段列出所有「正面朝下（渲染成白背）」的面，
// 并标出它们的层号与位置，区分「翻过去的那半」和「不该白的静止半」
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PS = (process.env.PS || '0.71,0.75,0.79').split(',').map(Number);
const PORT = 9940 + (process.pid % 19);
const profile = mkdtempSync(join(tmpdir(), 'paper-faces-'));
const child = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', '--use-angle=metal', '--no-first-run', '--hide-scrollbars', '--no-sandbox',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--window-size=800,600', 'about:blank',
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
  await send('Page.navigate', { url: 'http://127.0.0.1:8461/?p=0' });
  for (let i = 0; i < 300 && !(await ev('window.__ready===true').catch(() => false)); i++) await sleep(200);

  for (const p of PS) {
    const out = await ev(`(async () => {
      const m = await import('./src/paper/engine.js');
      const faces = m.buildSheet(${p});
      const rows = [];
      let total = 0, whiteUp = 0, whiteTop = 0;
      for (const f of faces) {
        if (f.verts.length < 3) continue;
        const n = { x: 0, y: 0, z: 0 };
        let cx = 0, cy = 0, lv = 0;
        for (let i = 0; i < f.verts.length; i++) {
          const a = f.verts[i].p, b = f.verts[(i + 1) % f.verts.length].p;
          n.x += (a.y - b.y) * (a.z + b.z);
          n.y += (a.z - b.z) * (a.x + b.x);
          n.z += (a.x - b.x) * (a.y + b.y);
          cx += a.x; cy += a.y; lv += f.verts[i].level;
        }
        const len = Math.hypot(n.x, n.y, n.z);
        const nz = len > 1e-10 ? n.z / len : 0;
        total++;
        if (nz < -0.3) {
          whiteUp++;
          const level = lv / f.verts.length;
          // 层号 >= -0.3 且不在折痕正上方 => 静止层被翻成了白背（可疑）
          if (level > -0.3) whiteTop++;
          rows.push({ tag: f.tag || '-', nz: +nz.toFixed(2), lv: +level.toFixed(2),
            x: +(cx / f.verts.length).toFixed(3), y: +(cy / f.verts.length).toFixed(3), n: f.verts.length });
        }
      }
      rows.sort((a, b) => b.lv - a.lv);
      return JSON.stringify({ p: ${p}, total, whiteUp, whiteTop, top: rows.slice(0, 12) }, null, 0);
    })()`);
    console.log('=== p', p, out);
  }
}

function cleanup() {
  try { ws?.close(); } catch { /* noop */ }
  try { child.kill('SIGTERM'); } catch { /* noop */ }
  setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* noop */ } try { rmSync(profile, { recursive: true, force: true }); } catch { /* noop */ } }, 300).unref();
}
process.on('exit', cleanup);
main().then(() => { cleanup(); process.exit(0); }).catch((e) => { console.error(e.message); cleanup(); process.exit(1); });
