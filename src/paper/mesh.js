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
  constructor(printTexture, printBackTexture, fiber) {
    this.group = new THREE.Group();
    this.geometry = makeGeometry(VERT_CAP);
    this.edgeGeometry = makeEdgeGeometry(EDGE_CAP);
    this.capacity = VERT_CAP;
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
    // 折好的飞机两侧都朝外：纸背也印同一张照片（横向镜像），
    // 否则总有一整片机翼是白纸，读起来像「只折了一半」。
    const backMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xffffff),
      map: printBackTexture,
      normalMap: fiber.normalMap,
      normalScale: new THREE.Vector2(0.35, 0.35),
      roughnessMap: fiber.roughnessMap,
      roughness: 0.94,
      metalness: 0,
      side: THREE.BackSide,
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
    this.edge = new THREE.Mesh(this.edgeGeometry, edgeMat);
    for (const m of [this.front, this.back, this.edge]) {
      m.frustumCulled = false;
      m.castShadow = true;
      m.receiveShadow = true;
      this.group.add(m);
    }
    this.front.renderOrder = 0;
    this.back.renderOrder = 0;
    this.edge.renderOrder = 1;
    this.frontMat = frontMat;
    this.backMat = backMat;
    this.edgeMat = edgeMat;
  }

  setPrintTexture(tex, backTex) {
    this.frontMat.map = tex;
    this.frontMat.needsUpdate = true;
    if (backTex) {
      this.backMat.map = backTex;
      this.backMat.needsUpdate = true;
    }
  }

  /** 点击拾取用：正反面 + 边缘条一起算命中 */
  pickTargets() {
    return [this.front, this.back, this.edge];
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

    const epos = this.edgeGeometry.getAttribute('position');
    const enor = this.edgeGeometry.getAttribute('normal');
    epos.array.set(data.edgePosition, 0);
    enor.array.set(data.edgeNormal, 0);
    epos.addUpdateRange(0, data.edgeCount * 3);
    enor.addUpdateRange(0, data.edgeCount * 3);
    epos.needsUpdate = true;
    enor.needsUpdate = true;
    this.edgeGeometry.setDrawRange(0, data.edgeCount);

    return { verts: data.count, edgeVerts: data.edgeCount };
  }
}
