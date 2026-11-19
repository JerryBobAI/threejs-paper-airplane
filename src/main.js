// 入口：探测 → 建场 → 折纸 → 交互 → 后期
import * as THREE from 'three';
import { buildSheet, PAPER, clamp01 } from './paper/engine.js';
import {
  makePrintCanvas,
  makePrintTexture,
  makePaperFiber,
  makeCreaseMap,
} from './paper/texture.js';
import { PaperMesh } from './paper/mesh.js';
import { buildEnvironment } from './scene/env.js';
import { buildRoom } from './scene/room.js';
import { buildDust } from './scene/dust.js';
import { Pipeline } from './render/pipeline.js';
import { CameraRig } from './camera.js';
import { Interaction } from './interact.js';
import { Flight } from './flight.js';
import { createUI } from './ui.js';

const params = new URLSearchParams(location.search);
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function loadImage(src, timeoutMs = 2600) {
  return new Promise((resolve) => {
    const img = new Image();
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      resolve(v);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    img.onload = () => {
      clearTimeout(timer);
      finish(img);
    };
    img.onerror = () => {
      clearTimeout(timer);
      finish(null);
    };
    img.src = src;
  });
}

async function init() {
  const spec = await fetch('./spec.json').then((r) => r.json());
  const canvas = document.getElementById('stage');

  const lowQuality = params.get('quality') === 'low';
  const baseDpr = Math.min(window.devicePixelRatio || 1, lowQuality ? 1 : 2);
  let renderScale = lowQuality ? 0.85 : 1;

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: false,
    alpha: false,
    stencil: false,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(baseDpr * renderScale);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xe8dcc6);

  const envMap = buildEnvironment(renderer);
  const room = buildRoom(scene, envMap);
  const dust = buildDust();
  scene.add(dust.points);

  const rig = new CameraRig(spec);
  rig.resize(window.innerWidth / window.innerHeight);

  const pipeline = new Pipeline(renderer, spec);

  // ---- 纸张 ----
  const defaultImg = await loadImage('./assets/default-photo.jpg');
  let fitMode = 'cover';
  let printTex = makePrintTexture(makePrintCanvas(defaultImg, fitMode, 17));
  const fiber = makePaperFiber();
  const crease = makeCreaseMap(PAPER);
  const paper = new PaperMesh(printTex, fiber);

  const flightGroup = new THREE.Group();
  const paperGroup = new THREE.Group();
  paperGroup.rotation.x = -Math.PI / 2;
  paperGroup.position.set(0, 0.002, 0);
  paperGroup.add(paper.group);
  flightGroup.add(paperGroup);
  scene.add(flightGroup);

  const flight = new Flight(flightGroup);
  // 停放朝向：机头朝镜头偏左 40°，把机头与双翼的 V 形给到画面
  const PARK_YAW = Math.PI - 0.7;

  // ---- 状态 ----
  let progress = 0;
  let auto = false;
  let state = 'photo';
  let charge = 0;
  let aim = 0;
  let lastBuilt = -1;
  let readyFrames = 0;
  let readyMarked = false;

  function applyProgress(force = false) {
    progress = clamp01(progress);
    if (!force && Math.abs(progress - lastBuilt) < 1e-4) return;
    lastBuilt = progress;
    const faces = buildSheet(progress);
    paper.update(faces, crease.at);
    room.contactShadow.scale.setScalar(1 - 0.16 * progress);
    room.contactShadow.material.opacity = 0.55 - 0.14 * progress;
    ui.setProgress(progress);
    window.__progress = progress;
  }

  const ui = createUI({
    onFold: () => startFold(),
    onSeek: (p) => seek(p),
    onSeekStart: () => {
      auto = false;
    },
    onUpload: (file) => handleUpload(file),
    onFit: (mode) => {
      fitMode = mode;
      rebuildPrint(defaultImg);
    },
    onRetrieve: () => retrieve(),
    onRefly: () => refly(),
  });

  // UI 内部的 fit 初值是 contain，这里对齐实际默认值，否则按钮文案与实际模式相反
  ui.setFit(fitMode);

  function setState(next) {
    state = next;
    ui.setState(next);
  }

  function startFold() {
    if (state === 'flying' || state === 'folding') return;
    if (state === 'ready' || state === 'away') {
      flight.reset();
      progress = 0;
      lastBuilt = -1;
      applyProgress(true);
    }
    if (reduced) {
      auto = false;
      progress = 1;
      applyProgress(true);
      setState('ready');
      return;
    }
    auto = true;
    setState('folding');
  }

  function seek(p) {
    if (state === 'flying') return;
    auto = false;
    progress = clamp01(p);
    applyProgress(true);
    if (progress >= 0.9995) setState('ready');
    else setState('photo');
  }

  function launch(c, a) {
    if (state !== 'ready' || flight.mode !== 'idle') return;
    flight.start(c, a);
    setState('flying');
    ui.setCharge(0, 0);
  }

  function retrieve() {
    if (state !== 'away') return;
    flight.retrieve();
    setState('ready');
  }

  function refly() {
    if (state !== 'away') return;
    flight.reset();
    setState('ready');
    launch(0.85, 0);
  }

  flight.onEnd(() => {
    setState('away');
  });

  function rebuildPrint(img) {
    const tex = makePrintTexture(makePrintCanvas(img, fitMode, 17));
    paper.setPrintTexture(tex);
    const old = printTex;
    printTex = tex;
    old?.dispose();
  }

  async function handleUpload(file) {
    if (!file) return;
    if (file.size > 15 * 1024 * 1024) {
      ui.toast('照片太大了，换一张 15MB 以内的。');
      return;
    }
    try {
      const url = URL.createObjectURL(file);
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = url;
      });
      URL.revokeObjectURL(url);
      // 换完不弹提示：纸面自己会变，每选一张都弹同一句会被读成「没换」
      rebuildPrint(img);
    } catch {
      ui.toast('这张图读不出来，换一张试试。');
    }
  }

  const controller = {
    canCharge: () => state === 'ready' && flight.mode === 'idle',
    setCharge: (c, a) => {
      charge = c;
      aim = a;
    },
    launch: (c, a) => launch(c, a),
  };

  const interaction = new Interaction({
    canvas,
    rig,
    controller,
    onCharge: (c, a) => ui.setCharge(c, a),
  });

  // ---- 尺寸 ----
  function resize() {
    const w = Math.max(320, window.innerWidth);
    const h = Math.max(240, window.innerHeight);
    renderer.setPixelRatio(baseDpr * renderScale);
    renderer.setSize(w, h, false);
    pipeline.setSize(w, h);
    rig.resize(w / h);
  }
  window.addEventListener('resize', resize);
  window.visualViewport?.addEventListener('resize', resize);
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) resize();
  });
  resize();

  // 初始进度
  const p0 = params.has('p') ? clamp01(Number(params.get('p'))) : 0;
  progress = p0;
  applyProgress(true);
  if (p0 >= 0.9995) setState('ready');
  else setState('photo');
  ui.setCharge(0, 0);

  if (params.get('ui') === '0') document.getElementById('ui').style.display = 'none';

  // ---- 循环 ----
  const clock = new THREE.Clock();
  let time = 0;
  let frameMs = 0;
  let slowStreak = 0;
  let checkedFrames = 0;

  function tick() {
    requestAnimationFrame(tick);
    const rawDt = clock.getDelta();
    const dt = Math.min(0.05, rawDt);
    time += dt;

    if (auto) {
      progress = Math.min(1, progress + dt / PAPER.AUTO_SECONDS);
      applyProgress();
      if (progress >= 1) {
        auto = false;
        setState('ready');
      }
    }

    if (flight.mode === 'flying' || flight.mode === 'returning') flight.update(dt);

    // 蓄力时的机头朝向与轻微离桌
    if (flight.mode === 'idle') {
      const k = 1 - Math.exp(-8 * dt);
      const targetYaw = state === 'ready' ? PARK_YAW - aim * 0.22 : 0;
      const targetLift = state === 'ready' ? charge * 0.004 : 0;
      flightGroup.rotation.y += (targetYaw - flightGroup.rotation.y) * k;
      flightGroup.rotation.x += (0 - flightGroup.rotation.x) * k;
      flightGroup.rotation.z += (0 - flightGroup.rotation.z) * k;
      flightGroup.position.y += (targetLift - flightGroup.position.y) * k;
    }

    rig.update(dt, {
      planePos: flight.mode === 'flying' ? flight.group.position : null,
      flightActive: flight.mode === 'flying',
      charge: state === 'ready' ? charge : 0,
      mode: state,
    });
    pipeline.setFocus(rig.focus);
    dust.update(time, renderer.getPixelRatio());

    pipeline.render(scene, rig.camera, time);

    frameMs = frameMs * 0.92 + rawDt * 1000 * 0.08;
    checkedFrames++;
    if (checkedFrames > 90) {
      if (frameMs > 24 && renderScale > 0.62) slowStreak++;
      else slowStreak = 0;
      if (slowStreak >= 2) {
        renderScale = Math.max(0.62, renderScale - 0.14);
        slowStreak = 0;
        resize();
      }
      checkedFrames = 0;
    }

    if (!readyMarked) {
      readyFrames++;
      if (readyFrames >= 2) {
        readyMarked = true;
        window.__ready = true;
        ui.ready();
      }
    }
  }

  window.__page = {
    scene,
    renderer,
    pipeline,
    rig,
    flight,
    get state() {
      return state;
    },
    get progress() {
      return progress;
    },
    get charge() {
      return charge;
    },
    setProgress: seek,
    startFold,
    launch,
    paper,
  };
  window.__setProgress = seek;
  window.__progress = progress;

  tick();
}

init().catch((err) => {
  console.error(err);
  const loader = document.getElementById('loader');
  if (!loader) return;
  loader.textContent = '';
  const line1 = document.createElement('div');
  line1.textContent = '这个浏览器暂时开不了这场折叠。';
  const line2 = document.createElement('div');
  line2.style.cssText = 'font-size:11px;opacity:.6;letter-spacing:.08em;margin-top:10px;max-width:70vw;text-align:center';
  line2.textContent = err && err.message ? String(err.message).slice(0, 120) : 'WebGL / 资源加载失败';
  loader.append(line1, line2);
});
