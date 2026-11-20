// 窗边书桌：桌面、双墙、窗框、窗外、道具、光照与接触阴影
import * as THREE from 'three';
import {
  makeWoodTextures,
  makePlasterTexture,
  makeContactShadow,
} from '../paper/texture.js';
import { THEMES, makeOutsideTexture } from './themes.js';

const TABLE = { w: 1.2, d: 1.0, t: 0.035 };
// 窗在书桌正后方（-z），相机从 +z 看纸，窗外绿意落在画面背景
const WALL = { z: -0.7, thickness: 0.08 };
// 落地高窗：窗台压到桌面以下，低俯角机位才能在画面上沿看见窗外绿意
const WIN = { y0: -0.08, y1: 1.7, x0: -0.5, x1: 0.5 };

function roundedRectShape(w, d, r) {
  const s = new THREE.Shape();
  const x = -w / 2;
  const y = -d / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + d - r);
  s.quadraticCurveTo(x + w, y + d, x + w - r, y + d);
  s.lineTo(x + r, y + d);
  s.quadraticCurveTo(x, y + d, x, y + d - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

function box(w, h, d, mat, x, y, z) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

function makePropPrintTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 360;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#f7f1e4';
  ctx.fillRect(0, 0, 256, 360);
  ctx.fillStyle = '#dcd4c3';
  ctx.fillRect(18, 18, 220, 286);
  const g = ctx.createLinearGradient(18, 18, 238, 304);
  g.addColorStop(0, '#9a8f7c');
  g.addColorStop(0.5, '#c2b6a0');
  g.addColorStop(1, '#7d7466');
  ctx.fillStyle = g;
  ctx.fillRect(22, 22, 212, 278);
  ctx.fillStyle = 'rgba(60,54,44,0.5)';
  ctx.fillRect(18, 304, 220, 1.5);
  ctx.fillStyle = '#8b8173';
  ctx.font = '13px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.fillText('JUNE  ·  2026', 128, 331);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeLightPatchTexture() {
  const S = 512;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, S, S);
  const pad = S * 0.14;
  const g = ctx.createLinearGradient(pad, pad, S - pad, S - pad);
  g.addColorStop(0, 'rgba(255,236,200,0.0)');
  g.addColorStop(0.35, 'rgba(255,240,208,0.55)');
  g.addColorStop(0.7, 'rgba(255,232,190,0.42)');
  g.addColorStop(1, 'rgba(255,226,180,0.0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.roundRect(pad, pad, S - pad * 2, S - pad * 2, S * 0.06);
  ctx.fill();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function buildRoom(scene, envMap, themeId = 'desk') {
  const T0 = THEMES[themeId] || THEMES.desk;
  const wood = makeWoodTextures();
  const plaster = makePlasterTexture();
  const outside = makeOutsideTexture(T0.id);

  const deskMat = new THREE.MeshStandardMaterial({
    map: wood.map,
    roughnessMap: wood.roughnessMap,
    color: new THREE.Color(T0.deskTint),
    roughness: 0.62,
    metalness: 0,
    envMapIntensity: T0.deskEnv,
  });
  const wallMat = new THREE.MeshStandardMaterial({
    map: plaster,
    color: new THREE.Color(T0.wall),
    roughness: 0.94,
    metalness: 0,
    envMapIntensity: T0.wallEnv,
  });
  const frameMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(0xefe8da),
    roughness: 0.52,
    metalness: 0,
    envMapIntensity: 0.5,
  });

  // 桌面
  const shape = roundedRectShape(TABLE.w, TABLE.d, 0.035);
  const tableGeo = new THREE.ExtrudeGeometry(shape, {
    depth: TABLE.t,
    bevelEnabled: true,
    bevelThickness: 0.003,
    bevelSize: 0.003,
    bevelSegments: 3,
    curveSegments: 8,
  });
  const table = new THREE.Mesh(tableGeo, deskMat);
  table.rotation.x = Math.PI / 2;
  table.position.y = -0.003;
  table.castShadow = true;
  table.receiveShadow = true;
  scene.add(table);

  // 桌腿（画面外，只负责投影逻辑完整）
  const legMat = new THREE.MeshStandardMaterial({ color: 0x8a6a4c, roughness: 0.8 });
  for (const [lx, lz] of [[-0.52, -0.42], [0.52, -0.42], [-0.52, 0.42], [0.52, 0.42]]) {
    const leg = box(0.05, 0.72, 0.05, legMat, lx, -0.39, lz);
    scene.add(leg);
  }

  // 墙：窗墙（-z，纸的正后方）+ 两侧 + 顶，环绕时不露空
  const wz = WALL.z - WALL.thickness / 2;
  const winMidY = (WIN.y0 + WIN.y1) / 2;
  scene.add(box(2.6, WIN.y0 + 0.75, WALL.thickness, wallMat, 0, (WIN.y0 - 0.75) / 2, wz));
  scene.add(box(2.6, 2.05 - WIN.y1, WALL.thickness, wallMat, 0, (WIN.y1 + 2.05) / 2, wz));
  scene.add(box(1.3 - Math.abs(WIN.x0), WIN.y1 - WIN.y0, WALL.thickness, wallMat, (WIN.x0 - 1.3) / 2, winMidY, wz));
  scene.add(box(1.3 - WIN.x1, WIN.y1 - WIN.y0, WALL.thickness, wallMat, (WIN.x1 + 1.3) / 2, winMidY, wz));
  scene.add(box(0.08, 2.8, 2.0, wallMat, -1.34, 0.65, 0.1));
  scene.add(box(0.08, 2.8, 2.0, wallMat, 1.34, 0.65, 0.1));
  scene.add(box(2.8, 0.08, 2.4, wallMat, 0, 2.02, -0.2));

  const floorMat = new THREE.MeshStandardMaterial({ color: 0x7a5c44, roughness: 0.86, metalness: 0 });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.75;
  floor.receiveShadow = true;
  scene.add(floor);

  // 窗框（贴在墙内侧）
  const frameZ = WALL.z + 0.012;
  const fw = 0.04;
  const fd = 0.05;
  const winW = WIN.x1 - WIN.x0;
  const winH = WIN.y1 - WIN.y0;
  scene.add(box(fw, winH + 0.04, fd, frameMat, WIN.x0, winMidY, frameZ));
  scene.add(box(fw, winH + 0.04, fd, frameMat, WIN.x1, winMidY, frameZ));
  scene.add(box(winW + 0.04, fw, fd, frameMat, 0, WIN.y0, frameZ));
  scene.add(box(winW + 0.04, fw, fd, frameMat, 0, WIN.y1, frameZ));
  scene.add(box(fw * 0.8, winH, fd, frameMat, 0, winMidY, frameZ));
  scene.add(box(winW, fw * 0.8, fd, frameMat, 0, WIN.y0 + winH * 0.56, frameZ));
  // 窗台
  scene.add(box(winW + 0.12, 0.03, 0.11, frameMat, 0, WIN.y0 - 0.015, frameZ + 0.03));

  // 玻璃：只做一点点反射
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    roughness: 0.06,
    metalness: 0,
    transparent: true,
    opacity: 0.05,
    side: THREE.DoubleSide,
    depthWrite: false,
    envMapIntensity: 0.8,
  });
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(winW, winH), glassMat);
  glass.position.set(0, winMidY, frameZ - 0.004);
  scene.add(glass);

  // 窗外：绿意与天光。景片要放到 12m 外、尺寸按透视等比放大：
  // 飞机得飞远到消失，近处的景片（原来 z=-1.5）会把它挡在半空当摆设。
  // 放远后穿过窗洞看出去画幅基本不变，还多了一点视差纵深。
  // 中心沿基础机位的视线平移到景片所在深度（居中会把窗景整体挪位）。
  const outMat = new THREE.MeshBasicMaterial({ map: outside });
  const out = new THREE.Mesh(new THREE.PlaneGeometry(20, 16), outMat);
  out.position.set(-1.6, 0.96, -12);
  scene.add(out);

  // 道具：两张小相片 + 铅笔
  const printMat = new THREE.MeshStandardMaterial({
    map: makePropPrintTexture(),
    roughness: 0.9,
    metalness: 0,
    side: THREE.DoubleSide,
  });
  const cardGeo = new THREE.PlaneGeometry(0.096, 0.134);
  const card1 = new THREE.Mesh(cardGeo, printMat);
  card1.rotation.x = -Math.PI / 2;
  card1.rotation.z = 0.14;
  card1.position.set(0.225, 0.0012, -0.14);
  card1.receiveShadow = true;
  scene.add(card1);
  const card2 = new THREE.Mesh(cardGeo, printMat);
  card2.rotation.x = -Math.PI / 2;
  card2.rotation.z = -0.07;
  card2.position.set(0.255, 0.0016, -0.02);
  card2.receiveShadow = true;
  scene.add(card2);

  const pencil = new THREE.Mesh(
    new THREE.CylinderGeometry(0.0038, 0.0038, 0.17, 12),
    new THREE.MeshStandardMaterial({ color: 0xc79a3e, roughness: 0.55, metalness: 0.05 })
  );
  pencil.rotation.z = Math.PI / 2;
  pencil.rotation.y = 0.42;
  pencil.position.set(-0.155, 0.0042, 0.235);
  pencil.castShadow = true;
  pencil.receiveShadow = true;
  scene.add(pencil);
  const tip = new THREE.Mesh(
    new THREE.ConeGeometry(0.0038, 0.018, 12),
    new THREE.MeshStandardMaterial({ color: 0x2a2521, roughness: 0.7 })
  );
  tip.rotation.z = -Math.PI / 2;
  tip.rotation.y = 0.42;
  tip.position.set(-0.155 + Math.cos(0.42) * 0.094, 0.0042, 0.235 - Math.sin(0.42) * 0.094);
  scene.add(tip);

  // 接触阴影
  const shadowTex = makeContactShadow();
  const shadowMat = new THREE.MeshBasicMaterial({
    map: shadowTex,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
    color: 0x000000,
  });
  const contact = new THREE.Mesh(new THREE.PlaneGeometry(0.44, 0.56), shadowMat);
  contact.rotation.x = -Math.PI / 2;
  contact.position.set(-0.01, 0.0011, -0.02);
  contact.renderOrder = 2;
  scene.add(contact);

  // 窗光落在地上的一点暖色
  const patchMat = new THREE.MeshBasicMaterial({
    map: makeLightPatchTexture(),
    color: new THREE.Color(T0.patch),
    transparent: true,
    opacity: 0.32,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const patch = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 1.0), patchMat);
  patch.rotation.x = -Math.PI / 2;
  patch.position.set(0.0, 0.0013, 0.1);
  patch.material.opacity = 0.12;
  scene.add(patch);

  // 光照：主题决定色温与角度（窗在纸后方，逆光）
  const sun = new THREE.DirectionalLight(new THREE.Color(T0.sun.color), T0.sun.intensity);
  sun.position.set(...T0.sun.pos);
  sun.target.position.set(0, 0, 0.05);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -1.1;
  sun.shadow.camera.right = 1.1;
  sun.shadow.camera.top = 1.1;
  sun.shadow.camera.bottom = -1.1;
  sun.shadow.camera.near = 0.1;
  sun.shadow.camera.far = 6.0;
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.00015;
  sun.shadow.normalBias = 0.0015;
  sun.shadow.radius = 3;
  scene.add(sun);
  scene.add(sun.target);

  const hemi = new THREE.HemisphereLight(T0.hemi.sky, T0.hemi.ground, T0.hemi.intensity);
  scene.add(hemi);

  const fill = new THREE.DirectionalLight(new THREE.Color(T0.fill.color), T0.fill.intensity);
  fill.position.set(-0.6, 0.9, 1.4);
  scene.add(fill);

  scene.environment = envMap;

  // 换背景：只改参数不重建几何。envMap 由 main.js 按主题重建后写回 scene.environment
  function setTheme(id) {
    const T = THEMES[id] || THEMES.desk;
    if (scene.background && scene.background.isColor) scene.background.setHex(T.background);
    wallMat.color.setHex(T.wall);
    deskMat.color.setHex(T.deskTint);
    deskMat.envMapIntensity = T.deskEnv;
    wallMat.envMapIntensity = T.wallEnv;
    sun.color.setHex(T.sun.color);
    sun.intensity = T.sun.intensity;
    sun.position.set(...T.sun.pos);
    hemi.color.setHex(T.hemi.sky);
    hemi.groundColor.setHex(T.hemi.ground);
    hemi.intensity = T.hemi.intensity;
    fill.color.setHex(T.fill.color);
    fill.intensity = T.fill.intensity;
    patchMat.color.setHex(T.patch);
    const tex = makeOutsideTexture(T.id);
    if (outMat.map !== tex) {
      outMat.map = tex;
      outMat.needsUpdate = true;
    }
    return T;
  }

  return {
    sun,
    hemi,
    fill,
    table,
    contactShadow: contact,
    lightPatch: patch,
    windowRect: WIN,
    tableRect: TABLE,
    setTheme,
  };
}
