// 宽体折法外形对照：同一机位下改 dihedral / wingX，看哪种参数读起来像飞机而不是摊开的书
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 9950 + (process.pid % 20);
const profile = mkdtempSync(join(tmpdir(), 'paper-wide-'));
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
const pump = async (n = 30) => { for (let i = 0; i < n; i++) { await send('Page.captureScreenshot', { format: 'png' }); await sleep(30); } };
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`shots/wide-${name}.png`, Buffer.from(r.data, 'base64'));
};

// [名字, dihedral, wingX]
const COMBOS = [
  ['base-d52-w32', 0.52, 0.032],
  ['d52-w24', 0.52, 0.024],
  ['d44-w24', 0.44, 0.024],
  ['d46-w20', 0.46, 0.020],
];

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
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await send('Page.navigate', { url: 'http://127.0.0.1:8461/?p=1&style=wide' });
  for (let i = 0; i < 300 && !(await ev('window.__ready===true').catch(() => false)); i++) await sleep(200);
  await sleep(1000);

  for (const [name, dih, wx] of COMBOS) {
    await ev(`(() => {
      const R = __page.recipes.wide;
      R.dihedral = ${dih};
      R.wingX = ${wx};
      const r = __page.rig;
      // 固定同一机位（不依赖折法自己的 ready 参数），便于只比较外形
      r.ready = { dist: 0.44, pitch: -0.10, yaw: 0.50, lookX: -0.02 };
      r.targetYaw = 1.00 - r.ready.yaw;
      r.targetPitch = 0.22 - r.ready.pitch;
      r.targetDist = 0.36 / (1 - r.ready.dist);
      __page.setProgress(1);
      return 1;
    })()`);
    await pump(40);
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
