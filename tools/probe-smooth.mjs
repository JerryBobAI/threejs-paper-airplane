// 折纸连贯性数值巡检：真实跑一遍 startFold()，逐帧采样整机/相机状态，
// 用帧间位移和角速度找跳变（截图看不出的瞬移就藏在这里）
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const STYLE = process.env.STYLE || 'dart';
const SECONDS = Number(process.env.SECS || 13);
const PORT = 9990 + (process.pid % 20);
const profile = mkdtempSync(join(tmpdir(), 'paper-smooth-'));
const child = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', '--use-angle=metal', '--no-first-run', '--hide-scrollbars', '--no-sandbox',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--window-size=1000,700', 'about:blank',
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
  await send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 700, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await send('Page.navigate', { url: `http://127.0.0.1:8461/?p=1&ui=0&style=${STYLE}` });
  for (let i = 0; i < 300 && !(await ev('window.__ready===true').catch(() => false)); i++) await sleep(200);
  await sleep(800);

  // 采样器：每条 rAF 记录一次，等 setState 之后由 Node 侧读回
  await ev(`(() => {
    const S = (window.__samples = []);
    const paper = __page.paper;
    const fg = __page.flight.group;            // flightGroup
    const cam = __page.rig.camera;
    const v = new (Object.getPrototypeOf(cam.position).constructor)();
    let t0 = performance.now();
    (function loop() {
      // 顶点质心 → 世界坐标：几何重建、滚转、整机偏航、质心补偿任何一处跳变都会体现在它身上
      const pos = paper.geometry.getAttribute('position').array;
      const n = paper.geometry.drawRange.count;
      v.set(0, 0, 0);
      for (let i = 0; i < n; i++) { v.x += pos[i * 3]; v.y += pos[i * 3 + 1]; v.z += pos[i * 3 + 2]; }
      v.multiplyScalar(1 / Math.max(1, n));
      paper.group.localToWorld(v);
      S.push([
        (performance.now() - t0) / 1000,
        __page.state, __page.progress,
        v.x, v.y, v.z,
        paper.group.rotation.y,
        fg.rotation.y,
        cam.position.x, cam.position.y, cam.position.z,
        n,
      ]);
      if (S.length < 200000) requestAnimationFrame(loop);
    })();
    return 1;
  })()`);

  await ev('__page.startFold()');
  // 用真实 rAF 跑完整个折叠 + 机位推近
  const endAt = Date.now() + SECONDS * 1000;
  while (Date.now() < endAt) { await send('Page.captureScreenshot', { format: 'png' }); await sleep(30); }

  const S = await ev('window.__samples');
  const rows = S.filter((r) => r[1] !== 'photo' || r[2] > 0);
  console.log('frames', S.length, 'duration', S[S.length - 1][0].toFixed(2), 's');

  let maxDp = 0, maxDpAt = null, maxDcam = 0, maxDcamAt = null;
  let maxDroll = 0, maxDrollAt = null, maxDyaw = 0, maxDyawAt = null;
  for (let i = 1; i < S.length; i++) {
    const a = S[i - 1], b = S[i];
    const dt = b[0] - a[0];
    if (dt <= 0) continue;
    // 质心跳变按「米/秒」比「毫米/帧」公平：掉帧时帧间差本来就大
    const dp = Math.hypot(b[3] - a[3], b[4] - a[4], b[5] - a[5]) / dt;
    const dcam = Math.hypot(b[8] - a[8], b[9] - a[9], b[10] - a[10]) / dt;
    const droll = Math.abs(b[6] - a[6]) / dt;
    const dyaw = Math.abs(b[7] - a[7]) / dt;
    if (dp > maxDp) { maxDp = dp; maxDpAt = b; }
    if (dcam > maxDcam) { maxDcam = dcam; maxDcamAt = b; }
    if (droll > maxDroll) { maxDroll = droll; maxDrollAt = b; }
    if (dyaw > maxDyaw) { maxDyaw = dyaw; maxDyawAt = b; }
  }
  const fmt = (r) => r ? `p=${r[2].toFixed(3)} state=${r[1]} t=${r[0].toFixed(2)}s` : '-';
  console.log('纸面质心速度 max', maxDp.toFixed(3), 'm/s @', fmt(maxDpAt));
  console.log('相机速度 max', maxDcam.toFixed(3), 'm/s @', fmt(maxDcamAt));
  console.log('纸滚转角速度 max', (maxDroll * 180 / Math.PI).toFixed(1), '°/s @', fmt(maxDrollAt));
  console.log('机身偏航角速度 max', (maxDyaw * 180 / Math.PI).toFixed(1), '°/s @', fmt(maxDyawAt));
  // 按进度分桶，看每段的质心速度峰值，找出哪一段特别快
  const buckets = new Map();
  for (let i = 1; i < S.length; i++) {
    const a = S[i - 1], b = S[i];
    const dt = b[0] - a[0];
    if (dt <= 0) continue;
    const key = (Math.floor(b[2] * 20) / 20).toFixed(2);
    const dp = Math.hypot(b[3] - a[3], b[4] - a[4], b[5] - a[5]) / dt;
    const e = buckets.get(key) || { n: 0, sum: 0, max: 0 };
    e.n++; e.sum += dp; e.max = Math.max(e.max, dp);
    buckets.set(key, e);
  }
  const seg = [...buckets.entries()].sort((x, y) => x[0] - y[0])
    .map(([k, e]) => `p${k} avg${(e.sum / e.n * 1000).toFixed(1)}mm/s max${(e.max * 1000).toFixed(1)}mm/s`);
  console.log(seg.join('\n'));
  // 顶点数变化会改变质心权重：把「顶点数变化帧」单独列出来，判断速度尖峰是几何跳变还是采样口径变了
  let lastN = S[0][11];
  const countJumps = [];
  for (let i = 1; i < S.length; i++) {
    if (S[i][11] !== lastN) {
      countJumps.push(`t=${S[i][0].toFixed(2)}s p=${S[i][2].toFixed(3)} ${lastN}→${S[i][11]} verts`);
      lastN = S[i][11];
    }
  }
  console.log('顶点数变化帧', countJumps.length);
  console.log(countJumps.slice(0, 14).join('\n'));
}
function cleanup() {
  try { ws?.close(); } catch { /* noop */ }
  try { child.kill('SIGTERM'); } catch { /* noop */ }
  setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* noop */ } try { rmSync(profile, { recursive: true, force: true }); } catch { /* noop */ } }, 300).unref();
}
process.on('exit', cleanup);
main().then(() => { cleanup(); process.exit(0); }).catch((e) => { console.error(e.message); cleanup(); process.exit(1); });
