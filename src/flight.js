// 放飞：三次贝塞尔轨迹 + 切线姿态，返回时原地弹回
import * as THREE from 'three';

// 航迹朝窗户飞出去：经过窗洞（x∈[-0.5,0.5]、y>-0.08）穿到窗外绿意里
const P0 = new THREE.Vector3(0, 0.004, 0);
const C1 = new THREE.Vector3(0.02, 0.07, -0.16);
const C2 = new THREE.Vector3(-0.34, 0.16, -0.62);
const P1 = new THREE.Vector3(-0.42, 0.20, -1.45);

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function bezier(p0, c1, c2, p1, t, out) {
  const it = 1 - t;
  const a = it * it * it;
  const b = 3 * it * it * t;
  const c = 3 * it * t * t;
  const d = t * t * t;
  out.set(
    p0.x * a + c1.x * b + c2.x * c + p1.x * d,
    p0.y * a + c1.y * b + c2.y * c + p1.y * d,
    p0.z * a + c1.z * b + c2.z * c + p1.z * d
  );
  return out;
}

function bezierTangent(p0, c1, c2, p1, t, out) {
  const it = 1 - t;
  out.set(
    3 * it * it * (c1.x - p0.x) + 6 * it * t * (c2.x - c1.x) + 3 * t * t * (p1.x - c2.x),
    3 * it * it * (c1.y - p0.y) + 6 * it * t * (c2.y - c1.y) + 3 * t * t * (p1.y - c2.y),
    3 * it * it * (c1.z - p0.z) + 6 * it * t * (c2.z - c1.z) + 3 * t * t * (p1.z - c2.z)
  );
  return out.normalize();
}

export class Flight {
  constructor(outerGroup) {
    this.group = outerGroup;
    this.mode = 'idle';
    this.t = 0;
    this.duration = 1.8;
    this.aim = 0;
    this.charge = 0;
    this.roll = 0;
    this._p = new THREE.Vector3();
    this._tan = new THREE.Vector3();
    this._startPos = new THREE.Vector3();
    this._startQuat = new THREE.Quaternion();
    this._q0 = new THREE.Quaternion();
    this._qTarget = new THREE.Quaternion();
    this._euler = new THREE.Euler(0, 0, 0, 'YXZ');
    this._returnT = 0;
    this._endCallback = null;
    this.yawOffset = 0;
    this.group.visible = true;
  }

  start(charge, aim) {
    this.mode = 'flying';
    this.charge = clamp(charge, 0.1, 1);
    this.aim = clamp(aim, -1, 1);
    this.t = 0;
    this.duration = 2.5 + this.charge * 0.9;
    this.yawOffset = this.aim * 0.45;
    this.group.visible = true;
    this.group.position.set(0, 0, 0);
    // 保留桌面上的停放朝向，起飞后用四元数插值并入航迹切线，避免朝向硬切
    this._q0.copy(this.group.quaternion);
    this.group.scale.setScalar(1);
  }

  get active() {
    return this.mode === 'flying';
  }

  get position() {
    return this.mode === 'flying' ? this.group.position : null;
  }

  update(dt) {
    if (this.mode === 'flying') {
      this.t += dt / this.duration;
      const u = Math.min(1, this.t);
      const e = 1 - Math.pow(1 - u, 2.3);
      bezier(P0, C1, C2, P1, e, this._p);
      // 绕 Y 轴的瞄准偏转
      const cy = Math.cos(this.yawOffset);
      const sy = Math.sin(this.yawOffset);
      const px = this._p.x * cy - this._p.z * sy;
      const pz = this._p.x * sy + this._p.z * cy;
      this.group.position.set(px, this._p.y, pz);

      bezierTangent(P0, C1, C2, P1, Math.min(0.999, e), this._tan);
      const tx = this._tan.x * cy - this._tan.z * sy;
      const tz = this._tan.x * sy + this._tan.z * cy;
      const ty = this._tan.y;
      const pitch = Math.asin(clamp(ty, -0.9, 0.9));
      const yaw = Math.atan2(-tx, -tz);
      const roll =
        this.aim * 0.5 * (1 - u * 0.4) +
        Math.sin(u * Math.PI * 2.4) * 0.1 * (1 - u);
      this.roll = roll;
      this._euler.set(pitch, yaw, roll, 'YXZ');
      this._qTarget.setFromEuler(this._euler);
      // 前 0.25 的航程里把停放朝向并入切线姿态
      const b = Math.min(1, u / 0.25);
      this.group.quaternion.copy(this._q0).slerp(this._qTarget, b * b * (3 - 2 * b));

      // 起飞瞬间的抬升感
      this.group.position.y += Math.sin(Math.min(1, u * 3) * Math.PI * 0.5) * 0.012;

      if (this.t >= 1) {
        this.mode = 'done';
        // 不隐藏：停在窗外那一小点上，取回时才有来处
        this.group.visible = true;
        this._endCallback?.();
      }
    } else if (this.mode === 'returning') {
      this._returnT += dt / 0.55;
      const u = Math.min(1, this._returnT);
      const e = u * u * (3 - 2 * u);
      this.group.visible = true;
      this.group.position.lerpVectors(this._startPos, new THREE.Vector3(0, 0, 0), e);
      this.group.quaternion.slerpQuaternions(this._startQuat, new THREE.Quaternion(), e);
      this.group.scale.setScalar(0.6 + 0.4 * e);
      if (u >= 1) {
        this.mode = 'idle';
        this.group.position.set(0, 0, 0);
        this.group.rotation.set(0, 0, 0);
        this.group.scale.setScalar(1);
      }
    }
  }

  onEnd(cb) {
    this._endCallback = cb;
  }

  reset() {
    this.mode = 'idle';
    this.t = 0;
    this.group.visible = true;
    this.group.position.set(0, 0, 0);
    this.group.rotation.set(0, 0, 0);
    this.group.scale.setScalar(1);
  }

  retrieve() {
    if (this.mode === 'idle') return;
    this.mode = 'returning';
    this._returnT = 0;
    this._startPos.copy(this.group.position);
    this._startQuat.copy(this.group.quaternion);
  }
}
