// 纸张折叠引擎（运动学重建，非物理模拟）
// 坐标：x = 纸宽，y = 纸长（+y 为机头），z = 纸面法线。
// 每次 buildSheet(progress) 都从平整矩形重建，所有折痕按进度纯函数计算。

import * as THREE from 'three';

export const PAPER = {
  W: 0.148,
  H: 0.210,
  THICK: 0.00012,   // 相纸厚度，供边缘芯条
  GAP: 0.00006,     // 叠层沿 +z 的间距
  CREASE_R: 0.0018, // 折痕圆角过渡带
  AUTO_SECONDS: 8.8,
  STAGES: [
    { key: 'corner', start: 0.00, end: 0.22 },
    { key: 'nose', start: 0.22, end: 0.40 },
    { key: 'corner2', start: 0.40, end: 0.62 },
    { key: 'half', start: 0.62, end: 0.80 },
    { key: 'wing', start: 0.80, end: 1.00 },
  ],
};

const EPS = 1e-9;
// 翼根线：离中线 13mm 的那条折痕，剩下的窄条就是机身龙骨
const WING_X = 0.013;
const WING_DIHEDRAL = 0.30;

export const clamp01 = (n) => Math.min(1, Math.max(0, n));

export function smooth01(a, b, x) {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

const ease = (x) => smooth01(0, 1, x);

function v(x, y, z = 0) {
  return new THREE.Vector3(x, y, z);
}

function initialFaces() {
  const { W, H } = PAPER;
  const hw = W / 2;
  const verts = [
    { p: v(-hw, 0), uv: new THREE.Vector2(0, 0), cut: true, level: 0 },
    { p: v(hw, 0), uv: new THREE.Vector2(1, 0), cut: true, level: 0 },
    { p: v(hw, H), uv: new THREE.Vector2(1, 1), cut: true, level: 0 },
    { p: v(-hw, H), uv: new THREE.Vector2(0, 1), cut: true, level: 0 },
  ];
  return [{ verts }];
}

export function foldDefs() {
  const { W, H } = PAPER;
  const hw = W / 2;
  const noseY = H - hw;
  return {
    cornerL: { a: v(0, H), b: v(-hw, noseY), side: -1 },
    cornerR: { a: v(0, H), b: v(hw, noseY), side: +1 },
    nose: { a: v(-W, noseY), b: v(W, noseY), side: +1 },
    corner2L: { a: v(0, noseY), b: v(-hw, H - W), side: -1 },
    corner2R: { a: v(0, noseY), b: v(hw, H - W), side: +1 },
    half: { a: v(0, -0.1), b: v(0, H + 0.1), side: -1 },
    wing: { a: v(-WING_X, -0.1), b: v(-WING_X, H + 0.1), side: +1 },
  };
}

// 必须除以折痕长度：否则返回值是「叉积面积」，折痕越长过渡带越宽
// （不归一化时 1.8mm 的圆角会铺成 17mm，整片纸卷成帐篷）
function signedDist(p, a, b, side) {
  const ax = b.x - a.x;
  const ay = b.y - a.y;
  const len = Math.hypot(ax, ay) || 1;
  return ((ax * (p.y - a.y) - ay * (p.x - a.x)) / len) * side;
}

function lerpVert(a, b, t) {
  return {
    p: a.p.clone().lerp(b.p, t),
    uv: a.uv.clone().lerp(b.uv, t),
    cut: a.cut && b.cut,
    level: a.level + (b.level - a.level) * t,
  };
}

function pushUnique(out, vert) {
  if (out.length) {
    const last = out[out.length - 1];
    if (last.p.distanceToSquared(vert.p) < 1e-18 &&
        Math.abs(last.level - vert.level) < 1e-9) return;
  }
  out.push(vert);
}

function clipHalf(verts, dists, keepPositive) {
  const out = [];
  const n = verts.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const da = dists[i];
    const db = dists[j];
    const ina = keepPositive ? da >= -EPS : da <= EPS;
    const inb = keepPositive ? db >= -EPS : db <= EPS;
    if (ina) pushUnique(out, verts[i]);
    if (ina !== inb) {
      const denom = da - db;
      const t = Math.abs(denom) < 1e-15 ? 0.5 : clamp01(da / denom);
      pushUnique(out, lerpVert(verts[i], verts[j], t));
    }
  }
  return out.length >= 3 ? out : null;
}

// 把折痕附近的移动面切成几条带，让旋转按 smoothstep 过渡，形成圆角折痕。
function bandSplit(verts, a, b, side, radius) {
  const thresholds = [radius * 0.35, radius * 0.75];
  let bands = [verts];
  for (const t of thresholds) {
    const next = [];
    for (const poly of bands) {
      const dists = poly.map((vt) => signedDist(vt.p, a, b, side) - t);
      const lo = clipHalf(poly, dists, false);
      const hi = clipHalf(poly, dists, true);
      if (lo) next.push(lo);
      if (hi) next.push(hi);
    }
    bands = next;
  }
  return bands;
}

function foldMovingPoly(verts, a, b, side, axis, angle, radius, levelShift, tag, out) {
  const bands = bandSplit(verts, a, b, side, radius);
  for (const band of bands) {
    for (const vt of band) {
      const d = Math.max(0, signedDist(vt.p, a, b, side));
      const w = smooth01(0, radius, d);
      if (Math.abs(angle) > 1e-7 && w > 1e-7) {
        vt.p.sub(a).applyAxisAngle(axis, angle * w).add(a);
      }
      vt.level += levelShift * w;
    }
    out.push({ verts: band, tag });
  }
}

/**
 * 折一刀。
 * def: {a,b,side}
 * angle: 绝对折叠角（弧度，0..π）
 * opts.levelShift: 折完后移动侧相对静止侧的层偏移增量
 * opts.select: 只折满足条件的面（用于只折上层的机翼）
 */
export function foldSheet(faces, def, angle, opts = {}) {
  const { radius = PAPER.CREASE_R, levelShift = 0, select = null, tag = undefined } = opts;
  const { a, b, side } = def;
  if (Math.abs(angle) < 1e-7) return faces;

  const axis = new THREE.Vector3(b.x - a.x, b.y - a.y, 0);
  if (axis.lengthSq() < 1e-14) return faces;
  axis.normalize();

  // 让移动侧在小角度时朝 +z 抬起；整 π 时方向无关，但部分折叠需要这个符号。
  let sample = null;
  for (const f of faces) {
    if (select && !select(f)) continue;
    for (const vt of f.verts) {
      const d = signedDist(vt.p, a, b, side);
      if (d > radius * 1.2 && (!sample || d > sample.d)) sample = { p: vt.p, d };
    }
  }
  if (sample) {
    const cz = axis.x * (sample.p.y - a.y) - axis.y * (sample.p.x - a.x);
    if (cz < 0) axis.negate();
  }

  const out = [];
  for (const f of faces) {
    if (select && !select(f)) {
      out.push(f);
      continue;
    }
    const dists = f.verts.map((vt) => signedDist(vt.p, a, b, side));
    let anyMoving = false;
    let anyFixed = false;
    for (const d of dists) {
      if (d > EPS) anyMoving = true;
      if (d < -EPS) anyFixed = true;
    }
    if (!anyMoving) {
      out.push(f);
      continue;
    }
    if (!anyFixed) {
      foldMovingPoly(f.verts, a, b, side, axis, angle, radius, levelShift, tag, out);
      continue;
    }
    const fixed = clipHalf(f.verts, dists, false);
    const moving = clipHalf(f.verts, dists, true);
    if (fixed) out.push({ verts: fixed, tag: f.tag });
    if (moving) foldMovingPoly(moving, a, b, side, axis, angle, radius, levelShift, tag, out);
  }
  return out;
}

export function maxLevel(faces) {
  let m = 0;
  for (const f of faces) for (const vt of f.verts) if (vt.level > m) m = vt.level;
  return m;
}

function faceLevelMax(face) {
  let m = -Infinity;
  for (const vt of face.verts) if (vt.level > m) m = vt.level;
  return m;
}

export function buildSheet(progress) {
  const p = clamp01(progress);
  const d = foldDefs();
  let faces = initialFaces();

  // 每折一次的层偏移固定 +1。不能写 maxLevel+1：折痕带里的层号是小数，
  // 逐折取最大值会指数放大（实测跑到 28），层间缝隙被撑成毫米级。
  // 1. 两顶角折向中线
  let t = ease((p - 0.0) / 0.22);
  if (t > 0) {
    faces = foldSheet(faces, d.cornerL, Math.PI * t, { levelShift: 1 });
    faces = foldSheet(faces, d.cornerR, Math.PI * t, { levelShift: 1 });
  }

  // 2. 顶部三角向下折（锁鼻）
  t = ease((p - 0.22) / 0.18);
  if (t > 0) {
    faces = foldSheet(faces, d.nose, Math.PI * t, { levelShift: 1 });
  }

  // 3. 新顶角第二次折向中线
  t = ease((p - 0.40) / 0.22);
  if (t > 0) {
    faces = foldSheet(faces, d.corner2L, Math.PI * t, { levelShift: 1 });
    faces = foldSheet(faces, d.corner2R, Math.PI * t, { levelShift: 1 });
  }

  // 4. 沿中线合拢机身。被翻过来的那一半打上 top 标签（层号不可靠，见上）
  t = ease((p - 0.62) / 0.18);
  if (t > 0) {
    faces = foldSheet(faces, d.half, Math.PI * t, { levelShift: 1, tag: 'top' });
  }

  // 5. 折翼：两片机翼都从龙骨两侧翻起来。
  // 上层是折中线翻过来的那一半（照片朝下），要再翻越龙骨 π−θ 才回到照片朝上；
  // 下层原地抬起 θ，两翼对称、龙骨夹在中间。
  const fFold = ease((p - 0.80) / 0.12);
  const open = ease((p - 0.92) / 0.08);
  if (fFold > 0) {
    const isTop = (face) => face.tag === 'top';
    const isBottom = (face) => face.tag !== 'top';
    const wingAngle = Math.PI * fFold - WING_DIHEDRAL * open;
    faces = foldSheet(faces, d.wing, wingAngle, { levelShift: 1, select: isTop, tag: 'wingTop' });
    if (open > 0) {
      faces = foldSheet(faces, d.wing, WING_DIHEDRAL * open, { levelShift: 1, select: isBottom });
    }
  }

  return faces;
}

function faceNormal(verts) {
  const n = new THREE.Vector3();
  for (let i = 0; i < verts.length; i++) {
    const a = verts[i].p;
    const b = verts[(i + 1) % verts.length].p;
    n.x += (a.y - b.y) * (a.z + b.z);
    n.y += (a.z - b.z) * (a.x + b.x);
    n.z += (a.x - b.x) * (a.y + b.y);
  }
  const len = n.length();
  return len > 1e-10 ? n.multiplyScalar(1 / len) : null;
}

function edgeKey(a, b) {
  const q = (p) => `${Math.round(p.x * 1e5)},${Math.round(p.y * 1e5)},${Math.round(p.z * 1e5)}`;
  const ka = q(a);
  const kb = q(b);
  return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
}

/**
 * 把面数据压成渲染缓冲。creaseAt(u,v) 返回 0..1 的折痕强度（用于顶点级别的折痕压暗）。
 * 返回 {position, uv, normal, color, edgePosition, edgeNormal, count, edgeCount}
 */
export function buildPaperData(faces, creaseAt) {
  const position = [];
  const uv = [];
  const normal = [];
  const color = [];
  const edgePosition = [];
  const edgeNormal = [];
  const seen = new Set();
  const { GAP, THICK } = PAPER;

  const pushVert = (vt, n) => {
    position.push(vt.p.x, vt.p.y - PAPER.H / 2, vt.p.z + vt.level * GAP);
    uv.push(vt.uv.x, vt.uv.y);
    normal.push(n.x, n.y, n.z);
    const crease = creaseAt ? creaseAt(vt.uv.x, vt.uv.y) : 0;
    const ao = Math.min(1, Math.max(0.55, 1 - 0.032 * Math.min(vt.level, 12)));
    const c = ao * (1 - 0.14 * crease);
    color.push(c, c, c);
  };

  for (const face of faces) {
    if (face.verts.length < 3) continue;
    const n = faceNormal(face.verts);
    if (!n) continue;

    for (let i = 1; i < face.verts.length - 1; i++) {
      pushVert(face.verts[0], n);
      pushVert(face.verts[i], n);
      pushVert(face.verts[i + 1], n);
    }

    const h = THICK * 0.5;
    for (let i = 0; i < face.verts.length; i++) {
      const va = face.verts[i];
      const vb = face.verts[(i + 1) % face.verts.length];
      if (!va.cut || !vb.cut) continue;
      const key = edgeKey(va.p, vb.p);
      if (seen.has(key)) continue;
      seen.add(key);

      const za = va.level * GAP;
      const zb = vb.level * GAP;
      const ox = n.x * h;
      const oy = n.y * h;
      const oz = n.z * h;
      const p0 = [va.p.x + ox, va.p.y + oy - PAPER.H / 2, va.p.z + oz + za];
      const p1 = [vb.p.x + ox, vb.p.y + oy - PAPER.H / 2, vb.p.z + oz + zb];
      const p2 = [vb.p.x - ox, vb.p.y - oy - PAPER.H / 2, vb.p.z - oz + zb];
      const p3 = [va.p.x - ox, va.p.y - oy - PAPER.H / 2, va.p.z - oz + za];
      const quad = [p0, p1, p2, p0, p2, p3];
      for (const p of quad) {
        edgePosition.push(p[0], p[1], p[2]);
        edgeNormal.push(n.x, n.y, n.z);
      }
    }
  }

  return {
    position,
    uv,
    normal,
    color,
    edgePosition,
    edgeNormal,
    count: position.length / 3,
    edgeCount: edgePosition.length / 3,
  };
}
