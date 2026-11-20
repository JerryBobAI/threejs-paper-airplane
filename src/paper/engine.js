// 纸张折叠引擎（运动学重建，非物理模拟）
// 坐标：x = 纸宽，y = 纸长（+y 为机头），z = 纸面法线。
// 每次 buildSheet(progress) 都从平整矩形重建，所有折痕按进度纯函数计算。

import * as THREE from 'three';

export const PAPER = {
  W: 0.148,
  H: 0.210,
  THICK: 0.00025,   // 相纸厚度（0.25mm），供边缘芯条
  GAP: 0.00006,     // 叠层沿 +z 的间距
  CREASE_R: 0.0018, // 折痕圆角过渡带
  AUTO_SECONDS: 8.8,
};

// 三种经典折法。折的刀数、窗口、翼根线位置、上反角都不同：
// 飞镖 = 五折尖头 + 大上反角；滑翔机 = 少一折、宽平翼；宽体 = 龙骨更宽的飞镖。
export const RECIPES = {
  dart: {
    id: 'dart',
    label: '经典飞镖',
    desc: '尖头长身，上反角大，飞得最直',
    stages: [
      { key: 'corner', label: '对角', start: 0.00, end: 0.22 },
      { key: 'nose', label: '锁鼻', start: 0.22, end: 0.40 },
      { key: 'corner2', label: '再收角', start: 0.40, end: 0.62 },
      { key: 'half', label: '合身', start: 0.62, end: 0.80 },
      { key: 'wing', label: '展翼', start: 0.80, end: 1.00 },
    ],
    wingX: 0.017,
    dihedral: 0.46,
    flight: 1.0,
    // 成品机位微调（相机只叠在用户轨道上，不动 target*）：
    // 三种机型的机身高低、翼展宽窄差很多，同一个机位拍一遍总有一种读不出来。
    // dist = 推近比例，pitch = 俯角偏移，yaw = 绕机身偏转角，lookX 让画面重心
    ready: { dist: 0.46, pitch: -0.06, yaw: 0.5, lookX: -0.035 },
  },
  glider: {
    id: 'glider',
    label: '宽翼滑翔机',
    desc: '少折一道，翼面宽而平，飞得慢',
    stages: [
      { key: 'corner', label: '对角', start: 0.00, end: 0.28 },
      { key: 'nose', label: '锁鼻', start: 0.28, end: 0.50 },
      { key: 'half', label: '合身', start: 0.50, end: 0.72 },
      { key: 'wing', label: '展翼', start: 0.72, end: 1.00 },
    ],
    wingX: 0.012,
    dihedral: 0.34,
    flight: 1.18,
    // 翼展最宽：退远一点，双翼的平展开才不贴画面边缘；视点再往左让，整机才会落到画面中部
    ready: { dist: 0.34, pitch: -0.05, yaw: 0.46, lookX: -0.06 },
  },
  wide: {
    id: 'wide',
    label: '宽体飞镖',
    desc: '龙骨宽、翼展窄，重心稳',
    stages: [
      { key: 'corner', label: '对角', start: 0.00, end: 0.22 },
      { key: 'nose', label: '锁鼻', start: 0.22, end: 0.40 },
      { key: 'corner2', label: '再收角', start: 0.40, end: 0.62 },
      { key: 'half', label: '合身', start: 0.62, end: 0.80 },
      { key: 'wing', label: '展翼', start: 0.80, end: 1.00 },
    ],
    wingX: 0.024,
    dihedral: 0.44,
    flight: 0.95,
    // 机身比飞镖宽、翼展短：龙骨侧面是一整块 2.4cm 高的板，俯角一高就读成摊开的书，
    // 视角压低一点、退远看整个机身
    ready: { dist: 0.40, pitch: -0.10, yaw: 0.46, lookX: -0.07 },
  },
};

export const DEFAULT_RECIPE = 'dart';

const EPS = 1e-9;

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

export function foldDefs(recipe = RECIPES[DEFAULT_RECIPE]) {
  const { W, H } = PAPER;
  const hw = W / 2;
  const noseY = H - hw;
  const wingX = recipe.wingX;
  return {
    cornerL: { a: v(0, H), b: v(-hw, noseY), side: -1 },
    cornerR: { a: v(0, H), b: v(hw, noseY), side: +1 },
    nose: { a: v(-W, noseY), b: v(W, noseY), side: +1 },
    corner2L: { a: v(0, noseY), b: v(-hw, H - W), side: -1 },
    corner2R: { a: v(0, noseY), b: v(hw, H - W), side: +1 },
    half: { a: v(0, -0.1), b: v(0, H + 0.1), side: -1 },
    wing: { a: v(-wingX, -0.1), b: v(-wingX, H + 0.1), side: +1 },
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
// 最后一条切线必须落在 radius 上（该处 w=1、转角已满、抬高归零）：
// 少了它，跨到平坦区的三角面会带上折痕弧的倾斜，180° 折完时整片
// 「贴着下面那层」的纸被抬到上面，压住该露出来的印花面。
function bandSplit(verts, a, b, side, radius) {
  const thresholds = [radius * 0.35, radius * 0.75, radius * 0.9995];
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

function foldMovingPoly(verts, a, b, side, axis, angle, radius, levelShift, levelFlip, tag, flags, out) {
  const bands = bandSplit(verts, a, b, side, radius);
  for (const band of bands) {
    for (const vt of band) {
      const d = Math.max(0, signedDist(vt.p, a, b, side));
      const w = smooth01(0, radius, d);
      if (Math.abs(angle) > 1e-7 && w > 1e-7) {
        vt.p.sub(a).applyAxisAngle(axis, angle * w).add(a);
      }
      if (levelFlip != null) {
        // 合页式翻面：翻过去的那半落在静止半「上面」，但它自己那叠层的上下
        // 顺序整体倒过来（翻前在最上面的折角层，翻完在那一叠的最底下）。
        // levelFlip = 移动侧最大层 + 静止侧最大层 + 1，保证整叠正好压在对面之上。
        //
        // 反转只在转过垂直（|angle| > π/2）之后生效：层号是沿世界 z 的偏移，
        // 整叠的世界高度顺序正是在 90° 处翻转的。提前反转，折到一半时底纸
        // 会被顶到整叠最上面、印花朝上，盖住本该朝镜头的纸背（实测 p≈0.30
        // 锁鼻翼整片变蓝天）。90° 时整叠侧立、正对镜头的面积为零，跳变不可见。
        const rev = Math.abs(angle) > Math.PI / 2 ? 1 : 0;
        vt.level += (levelFlip - vt.level - vt.level) * w * rev;
      } else {
        vt.level += levelShift * w;
      }
    }
    out.push({ verts: band, tag, pw: flags.pw, flap: flags.flap });
  }
}

// 折角 / 锁鼻 / 再收角：这三折翻过来的都是「要藏起来的印花」。
// 折过 90° 后折角朝镜头这侧倒（实测 p=0.14 折到 126°），印花面正好对着低机位，
// 任何机位角度都躲不掉——所以不靠几何藏，靠渲染规则：整片面打上 pw（plain
// white）标记，双面都按白纸画。没过 90° 时折不挂这个标记：折角还躺着、印花面
// 朝上，照片本来就该看得见（p=0.02 一上来就白掉才是「照片显示成白纸」）。
// 90° 时折角侧立、投影面积为零，颜色切换看不见（和层号反转同一个把戏）。
// 层偏移用固定的 +1：层号是沿 z 的偏移，逐折取最大值会指数放大。
function foldFlap(faces, def, angle, tag = 'flap') {
  return foldSheet(faces, def, angle, {
    levelShift: 1,
    pw: Math.abs(angle) > Math.PI / 2,
    flap: true,
    tag,
  });
}

// 折痕两侧各自的最高层号。合页式翻面要用它算「整叠压到对面之上」的目标层。
function sideLevelMax(faces, def) {
  const { a, b, side } = def;
  let mv = 0, fx = 0;
  for (const f of faces) {
    for (const vt of f.verts) {
      const d = signedDist(vt.p, a, b, side);
      if (d > EPS) mv = Math.max(mv, vt.level);
      else if (d < -EPS) fx = Math.max(fx, vt.level);
    }
  }
  return { mv, fx };
}

/**
 * 折一刀。
 * def: {a,b,side}
 * angle: 绝对折叠角（弧度，0..π）
 * opts.levelShift: 折完后移动侧相对静止侧的层偏移增量
 * opts.select: 只折满足条件的面（用于只折上层的机翼）
 */
export function foldSheet(faces, def, angle, opts = {}) {
  const { radius = PAPER.CREASE_R, levelShift = 0, levelFlip = null, select = null, tag = undefined, pw = undefined, flap = undefined } = opts;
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
    // 整片移动时沿用面自己的标记；pw 是粘性的（已经折过 90° 的折角层，
    // 后面再被别的折带着转也不会把印花亮回来）
    const flags = {
      pw: (pw !== undefined ? pw : false) || f.pw === true,
      flap: flap !== undefined ? flap : f.flap,
    };
    const faceTag = tag !== undefined ? tag : f.tag;
    if (!anyFixed) {
      foldMovingPoly(f.verts, a, b, side, axis, angle, radius, levelShift, levelFlip, faceTag, flags, out);
      continue;
    }
    const fixed = clipHalf(f.verts, dists, false);
    const moving = clipHalf(f.verts, dists, true);
    // 固定侧不改标记：它没被折，印花还是它自己的
    if (fixed) out.push({ verts: fixed, tag: f.tag, pw: f.pw, flap: f.flap });
    if (moving) foldMovingPoly(moving, a, b, side, axis, angle, radius, levelShift, levelFlip, faceTag, flags, out);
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

function stageProgress(R, key, p) {
  const s = R.stages.find((st) => st.key === key);
  if (!s) return 0;
  return ease((p - s.start) / (s.end - s.start));
}

// 展翼阶段：前 55% 把上层翼翻盖到龙骨上，后 45% 双翼一起张开并把整机立起来。
// 立起来的滚转量由 main.js 用同一个值驱动，保证两处同步。
export function wingOpen(R, p) {
  const ws = R.stages.find((s) => s.key === 'wing');
  if (!ws) return 0;
  const span = ws.end - ws.start;
  return ease((p - (ws.start + span * 0.55)) / (span * 0.45));
}

export function buildSheet(progress, recipeId = DEFAULT_RECIPE) {
  const p = clamp01(progress);
  const R = RECIPES[recipeId] || RECIPES[DEFAULT_RECIPE];
  const d = foldDefs(R);
  let faces = initialFaces();

  // 每折一次的层偏移固定 +1。不能写 maxLevel+1：折痕带里的层号是小数，
  // 逐折取最大值会指数放大（实测跑到 28），层间缝隙被撑成毫米级。
  // 1. 两顶角折向中线
  const tCorner = stageProgress(R, 'corner', p);
  if (tCorner > 0) {
    faces = foldFlap(faces, d.cornerL, Math.PI * tCorner);
    faces = foldFlap(faces, d.cornerR, Math.PI * tCorner);
  }

  // 2. 顶部三角向下折（锁鼻）
  const tNose = stageProgress(R, 'nose', p);
  if (tNose > 0) {
    faces = foldFlap(faces, d.nose, Math.PI * tNose);
  }

  // 3. 新顶角第二次折向中线（滑翔机没有这一折）
  const tCorner2 = stageProgress(R, 'corner2', p);
  if (tCorner2 > 0) {
    faces = foldFlap(faces, d.corner2L, Math.PI * tCorner2);
    faces = foldFlap(faces, d.corner2R, Math.PI * tCorner2);
  }

  // 4. 沿中线合拢机身。被翻过来的那一半打上 top 标签（层号不可靠，见上）
  // 合页式翻面：翻过去的那半落在静止半**上面**，但它自己那叠层的上下顺序
  // 整体倒过来。levelFlip = 移动侧最高层 + 静止侧最高层 + 1，把整叠正好压在
  // 对面之上；少了这层反转，被翻那半自带的折角层会停在印花面上，合身段照片
  // 面上冒白块；反过来把它压到下面（旧做法），折到一半就会露出本该盖住的印花。
  const tHalf = stageProgress(R, 'half', p);
  if (tHalf > 0) {
    const { mv, fx } = sideLevelMax(faces, d.half);
    // 这一折不挂 pw：没过 90° 时是印花面朝上（照片看得见，正确），过了 90°
    // 印花面朝下、白背朝上，材质自己就画白了
    faces = foldSheet(faces, d.half, Math.PI * tHalf, {
      levelFlip: mv + fx + 1,
      tag: 'top',
    });
  }

  // 5. 展翼：翼根线与上反角随折法不同。
  // 真飞镖的龙骨是竖直的：先把上层翼翻盖到龙骨上（π），再双翼一起往外张到
  // 接近垂直于龙骨（π/2 ± 上反角），同时整机绕长轴滚 90° 立起来（见 main.js）。
  // 两翼对称条件是同一 x 落点：cos(π/2−δ) = cos(3π/2+δ)。
  const ws = R.stages.find((s) => s.key === 'wing');
  if (ws) {
    // 展翼一开始就让非折角层交还给几何本身（折角层依旧白纸）。一般这里本来
    // 就没有 pw，留着当保险：成品两翼必须是照片，任何残留的 pw 都会让翼面变白。
    if (p > ws.start) {
      for (const f of faces) if (!f.flap) f.pw = false;
    }
    const span = ws.end - ws.start;
    const fFold = ease((p - ws.start) / (span * 0.55));
    const open = wingOpen(R, p);
    if (fFold > 0) {
      const isFlipped = (face) => face.tag === 'top';
      // 不能只排除 top：上一步刚给翻盖翼打了 wingTop，否则它会被再转一次
      const isStatic = (face) => face.tag !== 'top' && face.tag !== 'wingTop';
      // 相纸只印一面。合身时翻过来的那半是白背朝上，翻盖只能选这一层：
      // 折起过程里镜头看到的是白纸背，照片不会提前露出来。
      //
      // 展翼要两片印花都朝镜头：合身时两层的印花朝向相反，而对称的 V 形要求两翼
      // 绕翼根线异号折（+θ 与 −θ）。同号折会让两片落在同一侧：法线同向、位置一上
      // 一下，读过去是顶棚/摊开的书，不是飞机（三种组合都实测过）。
      // 成品角度：上反角是从龙骨平面量起的 dihedral，龙骨被 main.js 绕长轴立起来
      // 之后两翼落在水平面上方 dihedral 的位置。折角 = π−β（β = π/2−dihedral），
      // 即两翼各自越过纸面折到翼根线的**另一侧**、再抬起来——只有这一组能让两片
      // 印花法线同时朝上、水平分量左右相反（实测世界法线 (±0.34, 0.9, ∓0.29)）。
      // 两翼既然分在两侧，层号就不需要再做「翻过来那半整体下沉」——那套 drop 是
      // 为同一侧重叠消 z-fighting 而加的，留着反而把右翼压到龙骨下面。
      const beta = Math.PI / 2 - R.dihedral;
      const topAngle = Math.PI * fFold - beta * open;
      const bottomAngle = -(Math.PI - beta) * open;

      faces = foldSheet(faces, d.wing, topAngle, { levelShift: 1, select: isFlipped, tag: 'wingTop' });
      faces = foldSheet(faces, d.wing, bottomAngle, { levelShift: 1, select: isStatic, tag: 'wingBottom' });

      // 龙骨（翼折线静止侧那一条）是两层「印花对印花」贴合的纸，两个外表面
      // 本来就该是纸背。合身把翻过来那半整体沉到静止半之下后，龙骨处露出的是
      // 下层的印花面（成品末视「龙骨上有一块照片」）。这条不靠改层序修：
      // 龙骨整片走白纸通道，双面都按纸背画。
      // 必须在两刀折完之后再标记：折之前有整片横跨翼根线的面（一条边在龙骨、
      // 一条边在翼里），会被 allFixed 判成「不是龙骨」而漏掉；折完 clipHalf
      // 都已经把静止侧那块切出来了。
      for (const f of faces) {
        // 两片翼折完都跨过折线落在「静止侧」（两边各自折过 90°），只看位置会把它们
        // 误判成龙骨、整片打成白纸（实锤：静止翼 area 0.0099 被标成 pw=1 白面）。
        // 两片都是折走的翼，按标签排除。
        if (f.tag === 'wingTop' || f.tag === 'wingBottom') continue;
        let allFixed = true;
        for (const vt of f.verts) {
          if (signedDist(vt.p, d.wing.a, d.wing.b, d.wing.side) > EPS) { allFixed = false; break; }
        }
        if (allFixed) f.pw = true;
      }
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
 * 带 pw 标记的面（折叠过程中要藏印花的那几片）单独压进 white* 通道，由双面白纸
 * 材质画，正反都是白纸。
 * 返回 {position, uv, normal, color, whitePosition, whiteUv, whiteNormal, whiteColor,
 *       count, whiteCount, edgePosition, edgeNormal, edgeCount}
 */
export function buildPaperData(faces, creaseAt) {
  const position = [];
  const uv = [];
  const normal = [];
  const color = [];
  const whitePosition = [];
  const whiteUv = [];
  const whiteNormal = [];
  const whiteColor = [];
  const edgePosition = [];
  const edgeNormal = [];
  const { GAP } = PAPER;

  const pushVert = (buf, vt, n) => {
    buf.position.push(vt.p.x, vt.p.y - PAPER.H / 2, vt.p.z + vt.level * GAP);
    buf.uv.push(vt.uv.x, vt.uv.y);
    buf.normal.push(n.x, n.y, n.z);
    const crease = creaseAt ? creaseAt(vt.uv.x, vt.uv.y) : 0;
    const ao = Math.min(1, Math.max(0.55, 1 - 0.032 * Math.min(vt.level, 12)));
    // 折痕压暗：成品的两条长折痕是这个尺寸下唯一能读出「折过」的线索，
    // 0.14 太淡，照片印花的明暗会把折痕完全吃掉
    const c = ao * (1 - 0.3 * crease);
    buf.color.push(c, c, c);
  };
  const photoBuf = { position, uv, normal, color };
  const whiteBuf = { position: whitePosition, uv: whiteUv, normal: whiteNormal, color: whiteColor };

  const nInv = new THREE.Vector3();
  for (const face of faces) {
    if (face.verts.length < 3) continue;
    const n = faceNormal(face.verts);
    if (!n) continue;
    const buf = face.pw ? whiteBuf : photoBuf;

    for (let i = 1; i < face.verts.length - 1; i++) {
      pushVert(buf, face.verts[0], n);
      pushVert(buf, face.verts[i], n);
      pushVert(buf, face.verts[i + 1], n);
    }
    // 白纸通道用单面材质 + 正反两套绕序（而不是 DoubleSide）：DoubleSide 的
    // 背面着色法线是翻转的，阴影 normalBias 却按顶点法线推，采样会扎进自己
    // 这层纸里——成品白纸上全是 1mm 网格状的阴影麻点（实测 receiveShadow=false
    // 就干净）。单面材质没有背面片元，麻点随之消失，双面效果交给重复绕序补。
    if (buf === whiteBuf) {
      nInv.copy(n).negate();
      for (let i = 1; i < face.verts.length - 1; i++) {
        pushVert(buf, face.verts[0], nInv);
        pushVert(buf, face.verts[i + 1], nInv);
        pushVert(buf, face.verts[i], nInv);
      }
    }

    // 不做纸边芯条：0.25mm 的侧带在这个视距下不足 1px，只会沿边沿抖出一串
    // 白点（像缝线），还可能在龙骨底边投出一条亮针。纸边留硬轮廓更像照片。
  }

  return {
    position,
    uv,
    normal,
    color,
    whitePosition,
    whiteUv,
    whiteNormal,
    whiteColor,
    count: position.length / 3,
    whiteCount: whitePosition.length / 3,
    edgePosition,
    edgeNormal,
    edgeCount: edgePosition.length / 3,
  };
}
