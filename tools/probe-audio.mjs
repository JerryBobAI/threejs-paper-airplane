// 声音回归：自动播放边界、首手势解锁、音乐解码、音量/静音、总线 RMS
// node tools/probe-audio.mjs [baseUrl]
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = (process.argv[2] || 'http://127.0.0.1:8461/').replace(/\/$/, '');
const PORT = 9930 + (process.pid % 50);
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const profile = mkdtempSync(join(tmpdir(), 'paper-audio-'));
const child = spawn(CHROME, [
  '--headless=new', '--use-angle=metal', '--no-first-run', '--hide-scrollbars',
  '--no-sandbox', '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--window-size=1280,800', 'about:blank',
], { stdio: 'ignore' });

let ws = null;
let msgId = 0;
const pending = new Map();
const errors = [];
const log = [];

function send(method, params = {}) {
  return new Promise((res, rej) => {
    const id = ++msgId;
    pending.set(id, { resolve: res, reject: rej });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
  return r.result?.value;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pump = () => send('Page.captureScreenshot', { format: 'jpeg', quality: 20 });

async function waitReady() {
  const t0 = Date.now();
  while (Date.now() - t0 < 90000) {
    if (await evaluate('window.__ready === true').catch(() => false)) return;
    await sleep(200);
  }
  throw new Error('waitReady timeout');
}

async function clickSel(sel) {
  const c = await evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();
    return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: c.x, y: c.y, button: 'left', clickCount: 1 });
  }
  await sleep(120);
  return c;
}

const snap = () => evaluate('JSON.stringify(__audio.snapshot())');

async function main() {
  const t0 = Date.now();
  while (Date.now() - t0 < 20000) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) { ws = new WebSocket(page.webSocketDebuggerUrl); break; }
    } catch { /* not up */ }
    await sleep(150);
  }
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result);
      return;
    }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      errors.push('[console] ' + m.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '));
    }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      errors.push(`[exception] ${d.text} ${d.exception?.description || ''}`);
    }
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${base}/?p=0` });
  await waitReady();

  // 1. 没手势前：上下文挂起 → 450ms 后出现「轻触开声」，且音乐不能算在播
  await sleep(700);
  log.push(`A 初始 ${await snap()} hintVisible=${await evaluate(`!document.getElementById('soundHint').hidden`)} (期望 suspended / hint=true)`);

  // 2. 第一次点按 = 手势：解锁 + 音乐起播
  await clickSel('#soundBtn');
  await sleep(600);
  const s1 = JSON.parse(await snap());
  log.push(`B 首手势后 ctx=${s1.ctx} running=${s1.running} musicStarted=${s1.musicStarted} hint=${await evaluate(`!document.getElementById('soundHint').hidden`)}`);
  log.push(`B 音乐缓冲 ${await evaluate(`(() => { const b = __audio.musicBuf; return b ? b.duration.toFixed(2) + 's / ' + b.numberOfChannels + 'ch / ' + b.sampleRate : 'none'; })()`)}`);

  // 3. 面板开合 + 音量滑杆
  const panelOpen = await evaluate(`!document.getElementById('soundPanel').hidden`);
  await evaluate(`(() => { const el = document.getElementById('volMusic'); el.value = '20'; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await sleep(400);
  log.push(`C panelOpen=${panelOpen} musicBus=${await evaluate('__audio.musicBus.gain.value.toFixed(3)')} (期望 ≈0.200) stored=${await evaluate(`localStorage.getItem('paper-airplane-audio-v1')`)}`);

  // 4. 静音 → 总线归零；再开 → 恢复
  await clickSel('#soundOn');
  await sleep(500);
  const off = JSON.parse(await snap());
  log.push(`D mute on=${off.on} master=${await evaluate('__audio.master.gain.value.toFixed(3)')} mutedClass=${await evaluate(`document.getElementById('sound').classList.contains('muted')`)}`);
  await clickSel('#soundOn');
  await sleep(500);
  log.push(`D unmute on=${JSON.parse(await snap()).on} master=${await evaluate('__audio.master.gain.value.toFixed(3)')}`);

  // 5. 折一遍：纸声活动 → 总线 RMS 应大于 0；折痕数量递增
  await clickSel('#foldBtn');
  await sleep(1500);
  const rmsFold = await evaluate('__audio.rms()');
  log.push(`E 折纸中 ctx=${JSON.parse(await snap()).ctx} rms=${rmsFold.toFixed(5)} (期望 >0.0005) state=${await evaluate('__page.state')}`);

  // 6. 静音后 RMS 应掉到 0 附近（总线在 master 前取，读的是处理后的信号）
  await evaluate('__audio.setOn(false)');
  await sleep(600);
  log.push(`F 静音后 master=${await evaluate('__audio.master.gain.value.toFixed(3)')} 静音态仍保留折纸进度 state=${await evaluate('__page.state')}`);
  await evaluate('__audio.setOn(true)');

  // 7. suspend 复现 iOS 挂起，再点击恢复（suspend() 是异步的，必须等它落地）
  const sus = await evaluate('__audio.ctx.suspend().then(() => __audio.ctx.state)');
  await sleep(300);
  await clickSel('#dock');
  await sleep(500);
  log.push(`G suspendForTest → ${sus} 再点击 → ${await evaluate('__audio.ctx.state')} (期望 running)`);

  console.log(log.join('\n'));
  if (errors.length) console.error('console issues:\n' + errors.slice(0, 10).join('\n'));
}

function cleanup() {
  try { ws?.close(); } catch { /* noop */ }
  try { child.kill('SIGTERM'); } catch { /* noop */ }
  setTimeout(() => {
    try { child.kill('SIGKILL'); } catch { /* noop */ }
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* noop */ }
  }, 400).unref();
}
process.on('exit', cleanup);
process.on('SIGTERM', () => { cleanup(); process.exit(0); });
process.on('SIGINT', () => { cleanup(); process.exit(0); });

main().then(() => { cleanup(); process.exit(0); })
  .catch((e) => { console.error('probe-audio failed:', e.message); cleanup(); process.exit(1); });
