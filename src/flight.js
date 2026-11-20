// 放飞：三次贝塞尔轨迹 + 切线姿态，返回时原地弹回
import * as THREE from 'three';

// 航迹朝窗户飞出去：经过窗洞（x∈[-0.5,0.5]、y>-0.08）穿到窗外的远景里。
// 终点要留在景片（z=-12）之前、但足够远：飞机得飞到只剩一个小点再淡出，
// 不能停在绿意前当摆设。
const P0 = new THREE.Vector3(0, 0.004, 0);
const C1 = new THREE.Vector3(0.02, 0.07, -0.16);
const C2 = new THREE.Vector3(-0.34, 0.16, -0.62);
const P1 = new THREE.Vector3(-1.7, 0.95, -9.5);
// 取回段的终点姿态是常量，别在逐帧循环里每次 new
const ORIGIN = new THREE.Vector3(0, 0, 0);
const IDENTITY_Q = new THREE.Quaternion();

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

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
    this.duration = 2.6;
    this.speed = 1;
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
    this.group.visible = true;
  }

  /**
   * speed: 机型系数（滑翔机飞得慢、飞镖快），只改时长不改航迹。
   */
  start(speed = 1) {
    this.mode = 'flying';
    this.speed = clamp(speed, 0.6, 1.6);
    this.t = 0;
    this.duration = 2.6 / this.speed;
    this.group.visible = true;
    this.group.position.set(0, 0, 0);
    // 保留桌面上的停放朝向，起飞后用四元数插值并入航迹切线，避免朝向硬切
    this._q0.copy(this.group.quaternion);
    this.group.scale.setScalar(1);
  }

  get active() {
    return this.mode === 'flying';
  }

  /** 越飞越淡：按真实纵深淡出（不是按时间），飞机先缩成小点，再融进远景 */
  get opacity() {
    if (this.mode === 'flying') return 1 - smoothstep(4.5, 8.8, -this.group.position.z);
    if (this.mode === 'done') return 0;
    if (this.mode === 'returning') return smoothstep(0, 0.4, this._returnT);
    return 1;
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
      this.group.position.copy(this._p);

      bezierTangent(P0, C1, C2, P1, Math.min(0.999, e), this._tan);
      const tx = this._tan.x;
      const tz = this._tan.z;
      const ty = this._tan.y;
      const pitch = Math.asin(clamp(ty, -0.9, 0.9));
      const yaw = Math.atan2(-tx, -tz);
      // 出手的一下带一点自然的滚转，后半程收平
      const roll = Math.sin(u * Math.PI * 1.7) * 0.09 * (1 - u);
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
      this.group.position.lerpVectors(this._startPos, ORIGIN, e);
      this.group.quaternion.slerpQuaternions(this._startQuat, IDENTITY_Q, e);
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
