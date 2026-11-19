// 相机：基础构图 + 观察轨道 + 蓄力预兆 + 放飞跟随（全部走低通）
import * as THREE from 'three';

const damp = (cur, target, lambda, dt) => cur + (target - cur) * (1 - Math.exp(-lambda * dt));

export class CameraRig {
  constructor(spec) {
    this.camera = new THREE.PerspectiveCamera(
      spec.camera.vFovDeg,
      1,
      0.02,
      20
    );
    this.baseFov = spec.camera.vFovDeg;
    this.baseTarget = new THREE.Vector3(...spec.camera.target);
    this.basePos = new THREE.Vector3(...spec.camera.position);
    this.baseOffset = this.basePos.clone().sub(this.baseTarget);
    this.baseDist = this.baseOffset.length();
    this.baseYaw = Math.atan2(this.baseOffset.x, this.baseOffset.z);
    this.basePitch = Math.asin(this.baseOffset.y / this.baseDist);

    this.yaw = this.baseYaw;
    this.pitch = this.basePitch;
    this.dist = this.baseDist;
    this.targetYaw = this.baseYaw;
    this.targetPitch = this.basePitch;
    this.targetDist = this.baseDist;

    this.pos = this.basePos.clone();
    this.look = this.baseTarget.clone();
    this.focus = spec.camera.focusDistance;
    this.fov = spec.camera.vFovDeg;
    this._desiredPos = new THREE.Vector3();
    this._desiredLook = new THREE.Vector3();
    this._tmp = new THREE.Vector3();

    this.camera.position.copy(this.pos);
    this.camera.lookAt(this.look);
  }

  orbit(dx, dy) {
    this.targetYaw -= dx * 0.0042;
    this.targetPitch = Math.min(this.basePitch + 0.62, Math.max(0.12, this.targetPitch + dy * 0.0032));
  }

  zoom(factor) {
    this.targetDist = Math.min(1.15, Math.max(0.26, this.targetDist * factor));
  }

  resetOrbit() {
    this.targetYaw = this.baseYaw;
    this.targetPitch = this.basePitch;
    this.targetDist = this.baseDist;
  }

  update(dt, state) {
    const { planePos, flightActive, charge, mode } = state;
    const k = 1 - Math.exp(-9 * dt);

    this.yaw += (this.targetYaw - this.yaw) * k;
    this.pitch += (this.targetPitch - this.pitch) * k;
    this.dist += (this.targetDist - this.dist) * k;

    // 成品阶段自动推近并略转成 3/4 视角，给出「这是一架飞机」的读法；
    // 只叠在用户轨道之上，不覆盖 targetYaw/targetPitch/targetDist
    this.readyMix = damp(this.readyMix || 0, mode === 'ready' ? 1 : 0, 3.2, dt);
    const mix = this.readyMix;
    const pitch = this.pitch + 0.09 * mix;
    const yaw = this.yaw - 0.12 * mix;
    const dist = this.dist * (1 - 0.26 * mix);
    const cosP = Math.cos(pitch);
    const orbitPos = this._tmp.set(
      Math.sin(yaw) * cosP,
      Math.sin(pitch),
      Math.cos(yaw) * cosP
    ).multiplyScalar(dist).add(this.baseTarget);

    // 蓄力时轻微后撤，给出手感上的“绷紧”
    const pull = charge * 0.055;
    orbitPos.addScaledVector(orbitPos.clone().sub(this.baseTarget).normalize(), pull);
    orbitPos.y += charge * 0.018;

    this._desiredPos.copy(orbitPos);
    this._desiredLook.copy(this.baseTarget);

    if (flightActive && planePos) {
      // 后拉 + 抬高，把桌面和整扇窗一起框进画面；跟拍只留一点，
      // 全跟会把镜头甩到窗外的绿墙前，桌面和纸飞机就都没了
      this._desiredPos.set(0.42, 0.44, 0.77);
      this._desiredLook.set(-0.10, 0.22, -0.55).lerp(planePos, 0.25);
    } else if (mode === 'away') {
      // 停在放飞机位上：窗外还看得见那一小点，退回桌面取景会把它藏掉
      this._desiredPos.set(0.42, 0.44, 0.77);
      this._desiredLook.set(-0.10, 0.22, -0.55);
    }

    const posLambda = flightActive ? 5.2 : 8.5;
    const kp = 1 - Math.exp(-posLambda * dt);
    this.pos.lerp(this._desiredPos, kp);
    this.look.lerp(this._desiredLook, 1 - Math.exp(-7.5 * dt));

    this.camera.position.copy(this.pos);
    this.camera.lookAt(this.look);

    const focusTarget = Math.max(0.22, this.pos.distanceTo(this.look));
    this.focus = damp(this.focus, focusTarget, 6, dt);
  }

  resize(aspect) {
    this.camera.aspect = aspect;
    // 竖屏时水平视角会塌到底（纸飞机被裁掉）：按水平视角 34° 抬高垂直视角，封顶 66°
    const need = (2 * Math.atan(Math.tan((17 * Math.PI) / 180) / aspect) * 180) / Math.PI;
    this.camera.fov = Math.min(66, Math.max(this.baseFov, need));
    this.camera.updateProjectionMatrix();
  }
}
