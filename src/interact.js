// 指针手势：左键拖拽蓄力 / 右键或 Alt 拖拽环视 / 双指捏合缩放
import { clamp01 } from './paper/engine.js';

export class Interaction {
  constructor({ canvas, rig, controller, onCharge }) {
    this.canvas = canvas;
    this.rig = rig;
    this.controller = controller;
    this.onCharge = onCharge;

    this.pointers = new Map();
    this.charging = false;
    this.orbiting = false;
    this.startX = 0;
    this.startY = 0;
    this.charge = 0;
    this.aim = 0;
    this.lastX = 0;
    this.lastY = 0;
    this.pinchDist = 0;

    this.bind();
  }

  bind() {
    const el = this.canvas;
    el.addEventListener('pointerdown', (e) => this.onDown(e));
    el.addEventListener('pointermove', (e) => this.onMove(e));
    el.addEventListener('pointerup', (e) => this.onUp(e));
    el.addEventListener('pointercancel', (e) => this.onCancel(e));
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    window.addEventListener('blur', () => this.cancelAll());
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.charging) this.cancelAll();
    });
  }

  beginOrbit(x, y) {
    this.orbiting = true;
    this.lastX = x;
    this.lastY = y;
  }

  onDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 2) return;
    this.canvas.setPointerCapture?.(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.canvas.style.cursor = 'grabbing';

    if (this.pointers.size === 2) {
      const pts = [...this.pointers.values()];
      this.pinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      this.charging = false;
      this.charge = 0;
      this.aim = 0;
      this.onCharge?.(0, 0);
      this.beginOrbit((pts[0].x + pts[1].x) / 2, (pts[0].y + pts[1].y) / 2);
      return;
    }

    if (this.pointers.size > 2) return;

    const wantsOrbit = e.button === 2 || e.altKey || !this.controller.canCharge();
    if (wantsOrbit) {
      this.beginOrbit(e.clientX, e.clientY);
      return;
    }

    this.charging = true;
    this.orbiting = false;
    this.startX = e.clientX;
    this.startY = e.clientY;
    this.charge = 0;
    this.aim = 0;
    this.controller.setCharge?.(0, 0);
  }

  onMove(e) {
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (this.pointers.size >= 2) {
      const pts = [...this.pointers.values()];
      const cx = (pts[0].x + pts[1].x) / 2;
      const cy = (pts[0].y + pts[1].y) / 2;
      const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (this.pinchDist > 0 && d > 0) {
        const ratio = this.pinchDist / d;
        this.rig.zoom(Math.pow(ratio, 0.55));
      }
      this.pinchDist = d;
      if (this.orbiting) {
        this.rig.orbit(cx - this.lastX, cy - this.lastY);
        this.lastX = cx;
        this.lastY = cy;
      }
      return;
    }

    if (this.charging) {
      const dx = e.clientX - this.startX;
      const dy = e.clientY - this.startY;
      this.aim = Math.max(-1, Math.min(1, dx / 210));
      const pull = Math.hypot(dx, dy) / 165;
      this.charge = clamp01(pull);
      this.controller.setCharge?.(this.charge, this.aim);
      this.onCharge?.(this.charge, this.aim);
    } else if (this.orbiting) {
      this.rig.orbit(e.clientX - this.lastX, e.clientY - this.lastY);
      this.lastX = e.clientX;
      this.lastY = e.clientY;
    }
  }

  finishCharge(launch) {
    const charge = this.charge;
    const aim = this.aim;
    this.charging = false;
    this.charge = 0;
    this.aim = 0;
    this.controller.setCharge?.(0, 0);
    this.onCharge?.(0, 0);
    if (launch && charge >= 0.1 && this.controller.canCharge()) {
      this.controller.launch(charge, aim);
    }
  }

  onUp(e) {
    this.pointers.delete(e.pointerId);
    this.canvas.releasePointerCapture?.(e.pointerId);
    if (this.pointers.size === 0) {
      this.canvas.style.cursor = 'grab';
      this.orbiting = false;
      this.finishCharge(true);
    } else if (this.pointers.size === 1) {
      const p = [...this.pointers.values()][0];
      this.orbiting = true;
      this.lastX = p.x;
      this.lastY = p.y;
      this.pinchDist = 0;
    }
  }

  onCancel(e) {
    this.pointers.delete(e.pointerId);
    if (this.pointers.size === 0) this.cancelAll();
  }

  cancelAll() {
    this.pointers.clear();
    this.charging = false;
    this.orbiting = false;
    this.charge = 0;
    this.aim = 0;
    this.pinchDist = 0;
    this.controller.setCharge?.(0, 0);
    this.onCharge?.(0, 0);
  }

  onWheel(e) {
    e.preventDefault();
    const integerWheel =
      e.deltaX === 0 && Number.isInteger(e.deltaY) && Math.abs(e.deltaY) >= 50;
    if (e.ctrlKey || integerWheel) {
      this.rig.zoom(Math.exp(e.deltaY * 0.0012));
    } else {
      this.rig.orbit(e.deltaX, e.deltaY);
    }
  }
}
