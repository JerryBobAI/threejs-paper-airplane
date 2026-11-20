// 纯色诊断：正面红 / 背面蓝 / 芯条黄，逐角度拍，读 3D 形态用
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const STYLE = process.env.STYLE || 'dart';
const PORT = 9970 + (process.pid % 20);
const profile = mkdtempSync(join(tmpdir(), 'paper-tag-'));
const child = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', '--use-angle=metal', '--no-first-run', '--hide-scrollbars', '--no-sandbox',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--window-size=900,760', 'about:blank',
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
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`shots/tag-${STYLE}-p${process.env.P||'1'}-${name}.png`, Buffer.from(r.data, 'base64'));
};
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
  await send('Emulation.setDeviceMetricsOverride', { width: 900, height: 760, deviceScaleFactor: 1, mobile: false });
  const P0 = process.env.P || '1';
  await send('Page.navigate', { url: `http://127.0.0.1:8461/?p=${P0}&ui=0&style=${STYLE}` });
  for (let i = 0; i < 300 && !(await ev('window.__ready===true').catch(() => false)); i++) await sleep(200);
  await sleep(600);

  await ev(`(() => {
    const p = __page.paper;
    for (const [mat, col] of [[p.frontMat, 0xd42a2a], [p.backMat, 0x2a5ad4], [p.edgeMat, 0xf2c21a]]) {
      mat.map = null;
      mat.color.setHex(col);
      mat.vertexColors = false;
      if (mat.sheen !== undefined) mat.sheen = 0;
      mat.needsUpdate = true;
    }
    return 1;
  })()`);

  // 先拍一张不动机位的：就是用户进成品页看到的构图，只是换成纯色
  for (let i = 0; i < 30; i++) { await send('Page.captureScreenshot', { format: 'png' }); await sleep(30); }
  await shot('default');
  console.log('shot default');

  // 传入的 pitch 是「叠加前的轨道俯仰」，成品态还会 +0.16，所以 0.14 → 实际约 17°
  const views = [
    ['rear-q', 0.0, 0.14],
    ['right-q', 0.9, 0.14],
    ['front-q', -2.1, 0.14],
    ['top', 0.0, 1.0],
  ];
  for (const [name, yawOff, pitch] of views) {
    await ev(`(() => {
      const r = __page.rig;
      r.targetYaw = r.baseYaw + ${yawOff};
      r.targetPitch = ${pitch};
      r.targetDist = r.baseDist * 1.0;
      return 1;
    })()`);
    for (let i = 0; i < 45; i++) { await send('Page.captureScreenshot', { format: 'png' }); await sleep(30); }
    await shot(name);
    console.log('shot', name);
  }
}
function cleanup() {
  try { ws?.close(); } catch { /* noop */ }
  try { child.kill('SIGTERM'); } catch { /* noop */ }
  setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* noop */ } try { rmSync(profile, { recursive: true, force: true }); } catch { /* noop */ } }, 300).unref();
}
process.on('exit', cleanup);
main().then(() => { cleanup(); process.exit(0); }).catch((e) => { console.error(e.message); cleanup(); process.exit(1); });
