// 飞走到底后画面里那个「很小的点」是谁：状态切到 away 后分别隐藏
// 飞行组 / 尘点，各截一张对比；同时读 flight.opacity 与材质实际状态。
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 9760 + (process.pid % 23);
const OUT = '/tmp/away';
const profile = mkdtempSync(join(tmpdir(), 'paper-away-'));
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
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${OUT}-${name}.png`, Buffer.from(r.data, 'base64'));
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
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

  await send('Page.navigate', { url: 'http://127.0.0.1:8461/?p=1&ui=0' });
  for (let i = 0; i < 300 && !(await ev('window.__ready===true').catch(() => false)); i++) await sleep(200);
  await sleep(500);
  await ev('window.__page.launch()');
  for (let i = 0; i < 200 && (await ev('window.__page.state')) !== 'away'; i++) { await pump(4); }
  await sleep(1200); await pump(30);
  const st = await ev(`(() => {
    const f = window.__page.flight;
    const p = window.__page.paper;
    return {
      state: window.__page.state,
      mode: f.mode,
      opacity: f.opacity,
      pos: f.group.position.toArray().map(v => +v.toFixed(3)),
      visible: f.group.visible,
      matOpacity: [p.frontMat.opacity, p.backMat.opacity, p.edgeMat.opacity],
      matTransparent: [p.frontMat.transparent, p.backMat.transparent, p.edgeMat.transparent],
    };
  })()`);
  console.log('state@away =', JSON.stringify(st));
  await shot('a-all');
  await ev('window.__page.flight.group.visible = false');
  await pump(6);
  await shot('b-noflight');
  await ev(`(() => {
    const d = window.__page.scene.children.find(o => o.isPoints);
    if (d) d.visible = false;
  })()`);
  await pump(6);
  await shot('c-nodust');
  console.log('shots: /tmp/away-a-all.png /tmp/away-b-noflight.png /tmp/away-c-nodust.png');
}

function cleanup() {
  try { ws?.close(); } catch { /* noop */ }
  try { child.kill('SIGTERM'); } catch { /* noop */ }
  setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* noop */ } try { rmSync(profile, { recursive: true, force: true }); } catch { /* noop */ } }, 300).unref();
}
process.on('exit', cleanup);
main().then(() => { cleanup(); process.exit(0); }).catch((e) => { console.error('probe failed:', e.message); cleanup(); process.exit(1); });
