// Movement (walk / run / jump / fly) and the third-person camera.
import * as THREE from 'three';
import { groundHeight, terrainHeight, WATER_LEVEL, WORLD_RADIUS } from './terrain.js';
import { clamp } from './noise.js';

const GRAVITY = 28;
const damp = (a, b, k, dt) => a + (b - a) * (1 - Math.exp(-k * dt));
const angleDiff = (a, b) => { let d = (b - a) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2; return d; };

export class Player {
  constructor(spawn) {
    this.pos = spawn.clone();
    this.pos.y = groundHeight(spawn.x, spawn.z);
    this.vel = new THREE.Vector3();
    this.facing = Math.PI; // looking towards -Z: the lake and the peaks
    this.mode = 'ground';  // ground | air | fly
    this.lean = 0;
    this.bank = 0;
    this.turnRate = 0;
    this.hSpeed = 0;
    this.animState = 'idle';
    this.wading = false;
  }

  update(dt, inp, camYaw) {
    const fx = -Math.sin(camYaw), fz = -Math.cos(camYaw); // camera forward on the ground plane
    const rx = Math.cos(camYaw), rz = -Math.sin(camYaw);  // camera right
    const wx = fx * inp.move.y + rx * inp.move.x;
    const wz = fz * inp.move.y + rz * inp.move.x;

    if (inp.flyPressed) {
      if (this.mode === 'fly') this.mode = 'air';
      else { this.mode = 'fly'; this.vel.y = Math.max(this.vel.y, 7); }
    }

    this.wading = this.mode === 'ground' && terrainHeight(this.pos.x, this.pos.z) < WATER_LEVEL - 0.15;
    const k = (accel) => 1 - Math.exp(-accel * dt);

    if (this.mode === 'ground') {
      const speed = (inp.sprint ? 13 : 6) * (this.wading ? 0.55 : 1);
      this.vel.x += (wx * speed - this.vel.x) * k(14);
      this.vel.z += (wz * speed - this.vel.z) * k(14);
      this.vel.y = 0;
      if (inp.jumpPressed) { this.vel.y = 11; this.mode = 'air'; }
    } else if (this.mode === 'air') {
      const speed = inp.sprint ? 13 : 6;
      this.vel.x += (wx * speed - this.vel.x) * k(4);
      this.vel.z += (wz * speed - this.vel.z) * k(4);
      this.vel.y -= GRAVITY * dt;
      if (inp.jumpPressed) { this.mode = 'fly'; this.vel.y = Math.max(this.vel.y, 6); } // jump again mid-air = take off
    } else {
      const speed = inp.sprint ? 42 : 20;
      this.vel.x += (wx * speed - this.vel.x) * k(3.5);
      this.vel.z += (wz * speed - this.vel.z) * k(3.5);
      const vy = ((inp.jumpHeld ? 1 : 0) - (inp.downHeld ? 1 : 0)) * 14;
      this.vel.y += (vy - this.vel.y) * k(4);
    }

    this.pos.addScaledVector(this.vel, dt);

    // keep inside the valley and under the clouds
    const r = Math.hypot(this.pos.x, this.pos.z);
    if (r > WORLD_RADIUS) {
      const nx = this.pos.x / r, nz = this.pos.z / r;
      this.pos.x = nx * WORLD_RADIUS; this.pos.z = nz * WORLD_RADIUS;
      const out = this.vel.x * nx + this.vel.z * nz;
      if (out > 0) { this.vel.x -= nx * out; this.vel.z -= nz * out; }
    }
    if (this.pos.y > 220) { this.pos.y = 220; this.vel.y = Math.min(this.vel.y, 0); }

    const g = groundHeight(this.pos.x, this.pos.z);
    if (this.mode === 'ground') {
      if (g < this.pos.y - 0.8) { this.mode = 'air'; } // ran off a ledge
      else this.pos.y = g;
    } else if (this.pos.y <= g) {
      this.pos.y = g;
      if (this.mode === 'air') { this.mode = 'ground'; this.vel.y = 0; }
      else if (inp.downHeld || this.vel.y < -3) { this.mode = 'ground'; this.vel.y = 0; } // land
      else this.vel.y = Math.max(this.vel.y, 0); // skim along the ground
    }

    // facing, lean, bank
    this.hSpeed = Math.hypot(this.vel.x, this.vel.z);
    const prev = this.facing;
    if (this.hSpeed > 0.4) {
      const target = Math.atan2(this.vel.x, this.vel.z);
      this.facing += angleDiff(this.facing, target) * k(this.mode === 'fly' ? 5 : 12);
    }
    this.turnRate = dt > 0 ? angleDiff(prev, this.facing) / dt : 0;
    const hoverMix = Math.min(1, Math.max(0, (this.hSpeed - 1) / 5)); // 0 = hovering, 1 = flying forward
    const leanTarget = this.mode === 'fly' ? -0.16 * (1 - hoverMix) + clamp(this.hSpeed / 42, 0, 1) * 0.45 * hoverMix : this.mode === 'ground' ? clamp(this.hSpeed / 13, 0, 1) * 0.06 : 0;
    this.lean = damp(this.lean, leanTarget, 5, dt);
    const bankTarget = this.mode === 'fly' ? clamp(-this.turnRate * 0.18, -0.6, 0.6) : 0;
    this.bank = damp(this.bank, bankTarget, 4, dt);

    if (this.mode === 'ground') this.animState = this.hSpeed < 0.4 ? 'idle' : 'run';
    else if (this.mode === 'air') this.animState = this.vel.y > 0 ? 'jump' : 'fall';
    else this.animState = this.hSpeed > 3 ? 'flyMove' : 'fly';
  }

  get label() {
    if (this.mode === 'fly') return 'Flying';
    if (this.mode === 'air') return 'Jumping';
    if (this.wading) return 'Wading';
    return this.hSpeed > 0.4 ? 'Galloping' : 'Resting';
  }
}

export class CameraRig {
  constructor(camera) {
    this.camera = camera;
    this.yaw = 0;
    this.pitch = 0.18;
    this.dist = 8;
    this.distTarget = 8;
    this.target = new THREE.Vector3();
    this.ahead = new THREE.Vector3();
    this.lookAt = new THREE.Vector3();
    this.sinceLook = 99; // seconds since the player last looked around by hand
    this.ready = false;
  }

  update(dt, player, inp, charHeight) {
    const manual = Math.abs(inp.look.x) + Math.abs(inp.look.y) > 1e-4;
    this.sinceLook = manual ? 0 : this.sinceLook + dt;
    this.yaw -= inp.look.x;
    this.pitch = clamp(this.pitch + inp.look.y, -0.45, 1.25);
    this.distTarget = clamp(this.distTarget * inp.zoom, 1.2, 30);
    const extra = player.mode === 'fly' ? 4 : 0;
    this.dist = damp(this.dist, this.distTarget * Math.max(1, charHeight / 1.7) + extra, 4, dt);

    // Travel view: while galloping or flying, swing round behind the pony so the view faces where it's
    // heading, and level out to see the way ahead. Hand-looking pauses this for a moment.
    const moving = smoothstepJS(0.6, 4, player.hSpeed);
    const handsOff = smoothstepJS(0.8, 1.6, this.sinceLook);
    // follow from a little off to one side (whichever side the camera is already on) rather than dead
    // behind, so the legs aren't hidden behind the body
    let side = (this.yaw - (player.facing + Math.PI)) % (Math.PI * 2);
    if (side > Math.PI) side -= Math.PI * 2;
    if (side < -Math.PI) side += Math.PI * 2;
    if (Math.abs(side) > 0.08) this.side = Math.sign(side);
    const offset = (this.side || 1) * (player.mode === 'fly' ? 0.3 : 0.42);
    const behind = player.facing + Math.PI + offset;
    let diff = (behind - this.yaw) % (Math.PI * 2);
    if (diff > Math.PI) diff -= Math.PI * 2;
    if (diff < -Math.PI) diff += Math.PI * 2;
    const towardCamera = smoothstepJS(2.75, 2.35, Math.abs(diff)); // don't spin round when heading straight at the camera
    const follow = moving * handsOff * towardCamera;
    if (follow > 0) {
      const rate = player.mode === 'fly' ? 2.6 : 3.2;
      this.yaw += diff * (1 - Math.exp(-rate * follow * dt));
      const levelPitch = player.mode === 'fly' ? 0.22 : 0.2;
      this.pitch += (levelPitch - this.pitch) * (1 - Math.exp(-1.5 * follow * dt));
    }

    const desired = new THREE.Vector3(player.pos.x, player.pos.y + charHeight * 0.75, player.pos.z);
    if (!this.ready) { this.target.copy(desired); this.lookAt.copy(desired); this.ready = true; }
    else this.target.lerp(desired, 1 - Math.exp(-12 * dt));

    // aim a little ahead of the pony when travelling, so more of what's in front is on screen
    const lead = moving * Math.min(6, 1.5 + player.hSpeed * 0.15) * Math.max(1, charHeight / 1.7);
    // and aim lower, so the pony sits higher in the frame with its legs on screen
    const drop = -moving * charHeight * (player.mode === 'fly' ? 0.15 : 0.4);
    this.ahead.set(Math.sin(player.facing) * lead, drop, Math.cos(player.facing) * lead);
    this.lookAt.lerp(this.ahead.add(this.target), 1 - Math.exp(-4 * dt));

    const cp = Math.cos(this.pitch);
    const cam = this.camera.position;
    cam.set(
      this.target.x + Math.sin(this.yaw) * cp * this.dist,
      this.target.y + Math.sin(this.pitch) * this.dist,
      this.target.z + Math.cos(this.yaw) * cp * this.dist,
    );
    const floor = Math.max(groundHeight(cam.x, cam.z) + 0.5, WATER_LEVEL + 0.4);
    if (cam.y < floor) cam.y = floor;
    this.camera.lookAt(this.lookAt);
  }
}

function smoothstepJS(a, b, x) { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }
