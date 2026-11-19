// 成品几何体检：固定朝向 + 六个正交机位，另出截面统计
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const STYLE = process.env.STYLE || 'dart';
const PORT = 9920 + (process.pid % 30);
const profile = mkdtempSync(join(tmpdir(), 'paper-shape-'));
const child = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', '--use-angle=metal', '--no-first-run', '--hide-scrollbars', '--no-sandbox',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--window-size=900,900', 'about:blank',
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

async function shot(name) {
  const s = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(name, Buffer.from(s.data, 'base64'));
}

// 机位：纸飞机在局部空间 x 向右、y 向机头（世界 -z）、z 向上（世界 +y）
const VIEWS = {
  front: [0, 0.03, 0.34],
  nose: [0, 0.03, -0.34],
  side: [-0.34, 0.05, 0],
  top: [0, 0.4, 0.001],
  iso: [0.22, 0.16, 0.24],
  iso2: [-0.2, 0.14, -0.24],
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
  await send('Emulation.setDeviceMetricsOverride', { width: 900, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await send('Page.navigate', { url: `http://127.0.0.1:8461/?p=1&ui=0&style=${STYLE}` });
  for (let i = 0; i < 300 && !(await ev('window.__ready===true').catch(() => false)); i++) await sleep(200);
  await sleep(800);

  // 冻结相机与朝向，方便正交比较
  await ev(`(() => {
    __page.rig.update = () => {};
    const fg = __page.flight.group; fg.rotation.set(0,0,0); fg.position.set(0,0,0);
    return true;
  })()`);
  if (process.env.WIRE) {
    await ev(`(() => {
      const p = __page.paper;
      for (const m of [p.frontMat, p.backMat]) {
        m.wireframe = true; m.map = null;
        m.color.setHex(0x1d1a16); m.vertexColors = false; m.needsUpdate = true;
      }
      p.edge.visible = false;
      return true;
    })()`);
  }
  if (process.env.NOSHADOW) {
    await ev(`(() => {
      for (const m of [__page.paper.front, __page.paper.back, __page.paper.edge]) {
        m.castShadow = false; m.receiveShadow = false;
      }
      return true;
    })()`);
  }

  for (const [name, pos] of Object.entries(VIEWS)) {
    await ev(`(() => {
      const c = __page.rig.camera;
      c.fov = 30; c.near = 0.01; c.far = 5; c.updateProjectionMatrix();
      c.position.set(${pos.join(',')});
      c.lookAt(0, 0.008, 0);
      return true;
    })()`);
    await sleep(260);
    await shot(`shots/shape-${STYLE}-${name}.png`);
  }

  // 截面统计：按「离中线多远 + 高度」看两翼是否对称
  const stats = await ev(`(() => {
    const g = __page.paper.geometry;
    const pos = g.getAttribute('position').array;
    const nrm = g.getAttribute('normal').array;
    const n = g.drawRange.count;
    const buckets = { leftHigh: 0, rightHigh: 0, leftLow: 0, rightLow: 0 };
    let zMax = -9, zMin = 9, xMin = 9, xMax = -9;
    const up = [];
    for (let i = 0; i < n; i += 3) {
      const x = (pos[i*3] + pos[i*3+3] + pos[i*3+6]) / 3;
      const z = (pos[i*3+2] + pos[i*3+5] + pos[i*3+8]) / 3;
      const ny = (nrm[i*3+1] + nrm[i*3+4] + nrm[i*3+7]) / 3;
      zMax = Math.max(zMax, z); zMin = Math.min(zMin, z);
      xMin = Math.min(xMin, x); xMax = Math.max(xMax, x);
      if (ny > 0.3) {
        up.push({ x, z, ny });
        if (z > 0.004) (x > 0 ? buckets.rightHigh++ : buckets.leftHigh++);
        else (x > 0 ? buckets.rightLow++ : buckets.leftLow++);
      }
    }
    const pick = (lo, hi) => {
      const sel = up.filter((u) => u.z >= lo && u.z < hi);
      const xs = sel.map((u) => u.x).sort((a, b) => a - b);
      const q = (f) => xs.length ? +xs[Math.floor((xs.length - 1) * f)].toFixed(4) : null;
      return { n: sel.length, xMin: q(0), x25: q(0.25), x50: q(0.5), x75: q(0.75), xMax: q(1) };
    };
    return JSON.stringify({
      tris: n / 3,
      bbox: { xMin: +xMin.toFixed(4), xMax: +xMax.toFixed(4), zMin: +zMin.toFixed(4), zMax: +zMax.toFixed(4) },
      buckets,
      upLow: pick(-9, 0.004),
      upHigh: pick(0.004, 9),
    }, null, 1);
  })()`);
  console.log(stats);
}

function cleanup() {
  try { ws?.close(); } catch { /* noop */ }
  try { child.kill('SIGTERM'); } catch { /* noop */ }
  setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* noop */ } try { rmSync(profile, { recursive: true, force: true }); } catch { /* noop */ } }, 300).unref();
}
process.on('exit', cleanup);
main().then(() => { cleanup(); process.exit(0); }).catch((e) => { console.error(e.message); cleanup(); process.exit(1); });
