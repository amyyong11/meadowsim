// Unified input: on-screen control pad (joystick + buttons), keyboard + mouse, and physical gamepads.
export class Input {
  constructor(canvas) {
    this.keys = new Set();
    this.look = { x: 0, y: 0 };
    this.zoom = 1; // multiplicative zoom since the last frame
    this.edges = { jump: false, fly: false };
    this.touch = { jump: false, down: false };
    this.sprintToggle = false;
    this.joy = { x: 0, y: 0, active: false };
    this.prevButtons = [];
    this.onSprintChange = null;

    addEventListener('keydown', (e) => {
      if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
      if (e.repeat) return;
      this.keys.add(e.code);
      if (e.code === 'Space') this.edges.jump = true;
      if (e.code === 'KeyF') this.edges.fly = true;
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());

    // one finger / mouse drag on the world = look around; two fingers = pinch to zoom
    const pts = new Map();
    let pinchDist = 0;
    const spread = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
    canvas.addEventListener('pointerdown', (e) => {
      if (pts.size >= 2) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      canvas.setPointerCapture(e.pointerId);
      pinchDist = pts.size === 2 ? spread() : 0;
    });
    canvas.addEventListener('pointermove', (e) => {
      const p = pts.get(e.pointerId);
      if (!p) return;
      if (pts.size === 1) {
        this.look.x += e.clientX - p.x; this.look.y += e.clientY - p.y;
        p.x = e.clientX; p.y = e.clientY;
      } else {
        p.x = e.clientX; p.y = e.clientY;
        const d = spread();
        if (pinchDist > 0 && d > 0) this.zoom *= pinchDist / d; // fingers apart = zoom in
        pinchDist = d;
      }
    });
    const end = (e) => {
      if (!pts.delete(e.pointerId)) return;
      pinchDist = pts.size === 2 ? spread() : 0;
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    // Wheel events: trackpad pinch arrives as ctrl+wheel → zoom; two-finger trackpad swipes (small,
    // fractional, often sideways deltas) → orbit the camera; a regular mouse wheel (big notches) → zoom.
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      const dx = e.deltaX * unit, dy = e.deltaY * unit;
      if (e.ctrlKey) { this.zoom *= Math.exp(dy * 0.012); return; }
      const trackpad = e.deltaMode === 0 && (dx !== 0 || !Number.isInteger(dy) || Math.abs(dy) < 40);
      if (trackpad) { this.look.x += dx * 0.9; this.look.y += dy * 0.6; }
      else this.zoom *= Math.exp(dy * 0.0015);
    }, { passive: false });
    // Safari's native trackpad / touch pinch gestures: zoom, and stop the browser zooming the page
    let gScale = 1;
    document.addEventListener('gesturestart', (e) => { e.preventDefault(); gScale = e.scale || 1; });
    document.addEventListener('gesturechange', (e) => {
      e.preventDefault();
      if (pts.size < 2 && e.scale) this.zoom *= gScale / e.scale;
      gScale = e.scale || 1;
    });
    document.addEventListener('gestureend', (e) => e.preventDefault());
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  bindJoystick(el, knob) {
    let id = null;
    const set = (e) => {
      const r = el.getBoundingClientRect();
      const rad = r.width / 2;
      let dx = e.clientX - (r.left + rad), dy = e.clientY - (r.top + rad);
      const len = Math.hypot(dx, dy);
      if (len > rad) { dx *= rad / len; dy *= rad / len; }
      knob.style.transform = `translate(${dx}px, ${dy}px)`;
      this.joy.x = dx / rad; this.joy.y = -dy / rad;
    };
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      id = e.pointerId; el.setPointerCapture(id);
      this.joy.active = true; el.classList.add('active'); set(e);
    });
    el.addEventListener('pointermove', (e) => { if (e.pointerId === id) set(e); });
    const end = (e) => {
      if (e.pointerId !== id) return;
      id = null; this.joy.active = false; this.joy.x = this.joy.y = 0;
      knob.style.transform = ''; el.classList.remove('active');
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }

  bindButton(el, action) {
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      el.classList.add('pressed');
      if (action === 'jump') { this.touch.jump = true; this.edges.jump = true; }
      if (action === 'down') this.touch.down = true;
      if (action === 'fly') this.edges.fly = true;
      if (action === 'sprint') this.setSprint(!this.sprintToggle);
    });
    const end = () => {
      el.classList.remove('pressed');
      if (action === 'jump') this.touch.jump = false;
      if (action === 'down') this.touch.down = false;
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('lostpointercapture', end);
  }

  setSprint(on) { this.sprintToggle = on; if (this.onSprintChange) this.onSprintChange(on); }

  poll(dt) {
    const k = this.keys;
    let mx = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    let my = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    let jumpHeld = k.has('Space') || this.touch.jump;
    let downHeld = k.has('KeyC') || k.has('KeyQ') || k.has('ControlLeft') || this.touch.down;
    let sprint = k.has('ShiftLeft') || k.has('ShiftRight') || this.sprintToggle;
    let jumpPressed = this.edges.jump, flyPressed = this.edges.fly;
    if (this.joy.active) { mx = this.joy.x; my = this.joy.y; }
    let lookX = this.look.x * 0.005, lookY = this.look.y * 0.004;

    let gp = null;
    for (const p of (navigator.getGamepads ? navigator.getGamepads() : [])) if (p && p.connected) { gp = p; break; }
    if (gp) {
      const dz = (v = 0) => (Math.abs(v) < 0.15 ? 0 : (v - Math.sign(v) * 0.15) / 0.85);
      const b = (i) => !!(gp.buttons[i] && gp.buttons[i].pressed);
      const pressed = (i) => b(i) && !this.prevButtons[i];
      const ax = dz(gp.axes[0]), ay = dz(gp.axes[1]);
      if (ax || ay) { mx = ax; my = -ay; }
      if (b(12)) my = 1; if (b(13)) my = -1; if (b(14)) mx = -1; if (b(15)) mx = 1;
      lookX += dz(gp.axes[2]) * 2.6 * dt;
      lookY += dz(gp.axes[3]) * 1.8 * dt;
      if (b(0)) jumpHeld = true;
      if (pressed(0)) jumpPressed = true;
      if (b(1) || b(6)) downHeld = true;
      if (pressed(2) || pressed(3)) flyPressed = true;
      if (b(5) || b(7) || b(10)) sprint = true;
      this.prevButtons = gp.buttons.map((x) => x.pressed);
    }

    const len = Math.hypot(mx, my);
    if (len > 1) { mx /= len; my /= len; }
    const out = { move: { x: mx, y: my }, look: { x: lookX, y: lookY }, zoom: this.zoom, jumpHeld, jumpPressed, downHeld, sprint, flyPressed, gamepad: gp ? gp.id : null };
    this.look.x = this.look.y = 0; this.zoom = 1;
    this.edges.jump = this.edges.fly = false;
    return out;
  }
}
