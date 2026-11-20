// 纸张网格：正反两面 + 边缘芯条，预分配缓冲，逐帧只改 drawRange
import * as THREE from 'three';
import { buildPaperData } from './engine.js';

const VERT_CAP = 60000;
const EDGE_CAP = 40000;

function makeGeometry(cap) {
  const geo = new THREE.BufferGeometry();
  const position = new Float32Array(cap * 3);
  const uv = new Float32Array(cap * 2);
  const normal = new Float32Array(cap * 3);
  const color = new Float32Array(cap * 3);
  geo.setAttribute('position', new THREE.BufferAttribute(position, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('normal', new THREE.BufferAttribute(normal, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('color', new THREE.BufferAttribute(color, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setDrawRange(0, 0);
  return geo;
}

function makeEdgeGeometry(cap) {
  const geo = new THREE.BufferGeometry();
  const position = new Float32Array(cap * 3);
  const normal = new Float32Array(cap * 3);
  geo.setAttribute('position', new THREE.BufferAttribute(position, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('normal', new THREE.BufferAttribute(normal, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setDrawRange(0, 0);
  return geo;
}

function grow(geo, name, cap, itemSize) {
  const attr = new THREE.BufferAttribute(new Float32Array(cap * itemSize), itemSize);
  attr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute(name, attr);
  return attr;
}

export class PaperMesh {
  constructor(printTexture, fiber) {
    this.group = new THREE.Group();
    this.geometry = makeGeometry(VERT_CAP);
    this.whiteGeometry = makeGeometry(VERT_CAP);
    this.edgeGeometry = makeEdgeGeometry(EDGE_CAP);
    this.capacity = VERT_CAP;
    this.whiteCapacity = VERT_CAP;
    this.edgeCapacity = EDGE_CAP;

    const frontMat = new THREE.MeshPhysicalMaterial({
      map: printTexture,
      normalMap: fiber.normalMap,
      normalScale: new THREE.Vector2(0.35, 0.35),
      roughnessMap: fiber.roughnessMap,
      roughness: 0.92,
      metalness: 0,
      sheen: 0.32,
      sheenColor: new THREE.Color(0xfff2dd),
      sheenRoughness: 0.85,
      side: THREE.FrontSide,
      vertexColors: true,
      envMapIntensity: 0.55,
    });
    // 相纸只印一面：纸背是白纸底，只有纤维和折痕，不挂印花。
    // 折法（见 engine.js 的「合身」山折）保证印花面留在成品朝外的一侧。
    const backMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xf7f3ea),
      normalMap: fiber.normalMap,
      normalScale: new THREE.Vector2(0.35, 0.35),
      roughnessMap: fiber.roughnessMap,
      roughness: 0.94,
      metalness: 0,
      side: THREE.BackSide,
      vertexColors: true,
      envMapIntensity: 0.45,
    });
    // 折叠过程中要藏印花的纸片（折角/锁鼻/再收角）+ 龙骨：正反都画白纸。
    // 折过 90° 的折角会朝镜头这侧倒，印花面正对低机位，几何上藏不住。
    // 必须用 FrontSide：DoubleSide 的背面片元着色法线是翻的，阴影 normalBias
    // 却按顶点法线推，会在这层纸上打出 1mm 网格状的阴影麻点。双面靠白纸缓冲
    // 里正反两套绕序（见 engine.js 的 buildPaperData）实现。
    const whiteMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xf7f3ea),
      normalMap: fiber.normalMap,
      normalScale: new THREE.Vector2(0.35, 0.35),
      roughnessMap: fiber.roughnessMap,
      roughness: 0.94,
      metalness: 0,
      side: THREE.FrontSide,
      vertexColors: true,
      envMapIntensity: 0.45,
    });
    const edgeMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xefe6d3),
      roughness: 0.95,
      metalness: 0,
      side: THREE.DoubleSide,
    });

    this.front = new THREE.Mesh(this.geometry, frontMat);
    this.back = new THREE.Mesh(this.geometry, backMat);
    this.white = new THREE.Mesh(this.whiteGeometry, whiteMat);
    this.edge = new THREE.Mesh(this.edgeGeometry, edgeMat);
    for (const m of [this.front, this.back, this.white, this.edge]) {
      m.frustumCulled = false;
      m.castShadow = true;
      m.receiveShadow = true;
      this.group.add(m);
    }
    this.front.renderOrder = 0;
    this.back.renderOrder = 0;
    this.white.renderOrder = 0;
    this.edge.renderOrder = 1;
    this.frontMat = frontMat;
    this.backMat = backMat;
    this.whiteMat = whiteMat;
    this.edgeMat = edgeMat;
  }

  setPrintTexture(tex) {
    this.frontMat.map = tex;
    this.frontMat.needsUpdate = true;
  }

  /** 放飞淡出用：1 为常态；小于 1 时走透明混合，接近 0 时不再写深度 */
  setOpacity(o) {
    if (this._opacity === o) return;
    this._opacity = o;
    const transparent = o < 0.999;
    for (const m of [this.frontMat, this.backMat, this.whiteMat, this.edgeMat]) {
      m.transparent = transparent;
      m.opacity = o;
      m.depthWrite = !transparent || o > 0.95;
    }
  }

  /** 点击拾取用：正反面 + 白纸片 + 边缘条一起算命中 */
  pickTargets() {
    return [this.front, this.back, this.white, this.edge];
  }

  update(faces, creaseAt) {
    const data = buildPaperData(faces, creaseAt);

    if (data.count > this.capacity) {
      this.capacity = Math.ceil(data.count / 8192) * 8192 + 8192;
      grow(this.geometry, 'position', this.capacity, 3);
      grow(this.geometry, 'uv', this.capacity, 2);
      grow(this.geometry, 'normal', this.capacity, 3);
      grow(this.geometry, 'color', this.capacity, 3);
    }
    if (data.whiteCount > this.whiteCapacity) {
      this.whiteCapacity = Math.ceil(data.whiteCount / 8192) * 8192 + 8192;
      grow(this.whiteGeometry, 'position', this.whiteCapacity, 3);
      grow(this.whiteGeometry, 'uv', this.whiteCapacity, 2);
      grow(this.whiteGeometry, 'normal', this.whiteCapacity, 3);
      grow(this.whiteGeometry, 'color', this.whiteCapacity, 3);
    }
    if (data.edgeCount > this.edgeCapacity) {
      this.edgeCapacity = Math.ceil(data.edgeCount / 8192) * 8192 + 8192;
      grow(this.edgeGeometry, 'position', this.edgeCapacity, 3);
      grow(this.edgeGeometry, 'normal', this.edgeCapacity, 3);
    }

    const pos = this.geometry.getAttribute('position');
    const uv = this.geometry.getAttribute('uv');
    const nor = this.geometry.getAttribute('normal');
    const col = this.geometry.getAttribute('color');
    pos.array.set(data.position, 0);
    uv.array.set(data.uv, 0);
    nor.array.set(data.normal, 0);
    col.array.set(data.color, 0);
    pos.addUpdateRange(0, data.count * 3);
    uv.addUpdateRange(0, data.count * 2);
    nor.addUpdateRange(0, data.count * 3);
    col.addUpdateRange(0, data.count * 3);
    pos.needsUpdate = true;
    uv.needsUpdate = true;
    nor.needsUpdate = true;
    col.needsUpdate = true;
    this.geometry.setDrawRange(0, data.count);

    const wpos = this.whiteGeometry.getAttribute('position');
    const wuv = this.whiteGeometry.getAttribute('uv');
    const wnor = this.whiteGeometry.getAttribute('normal');
    const wcol = this.whiteGeometry.getAttribute('color');
    wpos.array.set(data.whitePosition, 0);
    wuv.array.set(data.whiteUv, 0);
    wnor.array.set(data.whiteNormal, 0);
    wcol.array.set(data.whiteColor, 0);
    wpos.addUpdateRange(0, data.whiteCount * 3);
    wuv.addUpdateRange(0, data.whiteCount * 2);
    wnor.addUpdateRange(0, data.whiteCount * 3);
    wcol.addUpdateRange(0, data.whiteCount * 3);
    wpos.needsUpdate = true;
    wuv.needsUpdate = true;
    wnor.needsUpdate = true;
    wcol.needsUpdate = true;
    this.whiteGeometry.setDrawRange(0, data.whiteCount);

    const epos = this.edgeGeometry.getAttribute('position');
    const enor = this.edgeGeometry.getAttribute('normal');
    epos.array.set(data.edgePosition, 0);
    enor.array.set(data.edgeNormal, 0);
    epos.addUpdateRange(0, data.edgeCount * 3);
    enor.addUpdateRange(0, data.edgeCount * 3);
    epos.needsUpdate = true;
    enor.needsUpdate = true;
    this.edgeGeometry.setDrawRange(0, data.edgeCount);

    return { verts: data.count, whiteVerts: data.whiteCount, edgeVerts: data.edgeCount };
  }
}
