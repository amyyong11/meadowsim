// Player avatar: loads any .glb, normalises its size, and animates it.
// - Models with animation clips: clips are auto-mapped to idle/walk/run/jump/fall/fly (remappable in settings).
// - Models without clips (like the pegasus pony): parts named *wing* flap and *tail* sways on hinges,
//   and the whole body gallops, rocks and hovers procedurally.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { clamp } from './noise.js';

export const SLOTS = [
  ['idle', 'Idle'], ['walk', 'Walk'], ['run', 'Run'], ['jump', 'Jump'],
  ['fall', 'Fall'], ['fly', 'Fly (hover)'], ['flyMove', 'Fly (moving)'],
];
const RULES = {
  flyMove: /(fly|flying).*(fwd|forward|move|fast)|glide|gliding|soar|swim/i,
  fly: /fly|flying|hover|float|levitat|flap/i,
  run: /run|sprint|jog|dash|gallop/i,
  walk: /walk|trot/i,
  idle: /idle|stand|breath|rest|wait/i,
  jump: /jump|leap|hop/i,
  fall: /fall|in.?air|airborne/i,
};
const FALLBACK = {
  idle: ['idle'], walk: ['walk', 'run', 'idle'], run: ['run', 'walk', 'idle'],
  jump: ['jump', 'fall', 'idle'], fall: ['fall', 'jump', 'idle'],
  fly: ['fly', 'fall', 'idle'], flyMove: ['flyMove', 'fly', 'fall', 'run', 'idle'],
};
const damp = (a, b, k, dt) => a + (b - a) * (1 - Math.exp(-k * dt));

function makeSprite() {
  const g = new THREE.Group();
  const std = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.6, ...extra });
  const add = (geo, mat, x, y, z, name) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); if (name) m.name = name; g.add(m); return m; };
  add(new THREE.CapsuleGeometry(0.32, 0.45, 8, 16), std('#b9a3f2'), 0, 0.6, 0);
  add(new THREE.SphereGeometry(0.36, 24, 16), std('#fff1e8'), 0, 1.22, 0);
  for (const s of [-1, 1]) {
    add(new THREE.SphereGeometry(0.045, 12, 8), std('#2a1f33'), s * 0.12, 1.25, 0.31);
    add(new THREE.SphereGeometry(0.06, 12, 8), std('#f7a8c8'), s * 0.2, 1.13, 0.27).scale.set(1, 0.6, 0.5);
    add(new THREE.SphereGeometry(0.1, 12, 8), std('#8c74d0'), s * 0.14, 0.1, 0.05);
    const wing = new THREE.Shape();
    wing.moveTo(0, 0);
    wing.bezierCurveTo(0.25, 0.35, 0.7, 0.45, 0.75, 0.1);
    wing.bezierCurveTo(0.7, -0.15, 0.3, -0.2, 0, 0);
    const wg = new THREE.ShapeGeometry(wing, 12);
    if (s < 0) wg.scale(-1, 1, 1);
    wg.translate(s * 0.05, 0.85, -0.28);
    add(wg, std('#ffc4e1', { transparent: true, opacity: 0.8, side: THREE.DoubleSide, emissive: '#ff9ccc', emissiveIntensity: 0.4 }), 0, 0, 0, s < 0 ? 'Wing_Left' : 'Wing_Right');
  }
  const leaf = add(new THREE.ConeGeometry(0.07, 0.25, 8), std('#6fa34a'), 0.05, 1.65, 0);
  leaf.rotation.z = -0.4;
  g.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  return g;
}

export class Character {
  constructor(scene) {
    this.root = new THREE.Group();   // at the feet, yaw = facing
    this.pivot = new THREE.Group();  // at body centre: lean / bank
    this.inner = new THREE.Group();  // back at feet: model yaw offset
    this.motion = new THREE.Group(); // procedural bob / rock
    this.root.add(this.pivot);
    this.pivot.add(this.inner);
    this.inner.add(this.motion);
    scene.add(this.root);

    this.baseHeight = 1.7;
    this.sizeMul = 1;
    this.yawOffset = 0;
    this.height = 1.6;
    this.t = 0;
    this.phase = 0;
    this.flap = 0;
    this.wingAmt = 0;
    this.rock = 0;
    this.mixer = null;
    this.clips = [];
    this.map = {};
    this.current = null;
    this.currentIdx = -1;

    this.loader = new GLTFLoader();
    const draco = new DRACOLoader();
    draco.setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.7/');
    this.loader.setDRACOLoader(draco);
    this.loader.setMeshoptDecoder(MeshoptDecoder);

    this.usePlaceholder();
  }

  _clear() {
    if (this.mixer) this.mixer.stopAllAction();
    this.mixer = null;
    this.clips = [];
    this.map = {};
    this.current = null;
    this.currentIdx = -1;
    this.wings = [];
    this.tail = null;
    for (const c of [...this.motion.children]) {
      this.motion.remove(c);
      c.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) [].concat(o.material).forEach((m) => { for (const v of Object.values(m)) if (v && v.isTexture) v.dispose(); m.dispose(); });
      });
    }
  }

  usePlaceholder() {
    this._clear();
    const wrap = new THREE.Group();
    wrap.add(makeSprite());
    this._rig(wrap);
    this.model = wrap;
    this.natural = 1.6;
    this.isPlaceholder = true;
    this.name = 'Meadow Sprite';
    this.motion.add(wrap);
    this.layout();
  }

  parse(buffer, name) {
    return new Promise((resolve, reject) => {
      this.loader.parse(buffer, '', (gltf) => {
        try { this._install(gltf, name); resolve(); } catch (e) { reject(e); }
      }, reject);
    });
  }

  _install(gltf, name) {
    const model = gltf.scene || (gltf.scenes && gltf.scenes[0]);
    if (!model) throw new Error('That file has no 3D scene in it.');
    model.traverse((o) => {
      if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false; }
      if (o.isLight) o.visible = false;
    });
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model, true);
    const size = box.getSize(new THREE.Vector3());
    if (!isFinite(size.y) || size.y <= 0) throw new Error('Could not measure that model.');
    const center = box.getCenter(new THREE.Vector3());
    model.position.sub(new THREE.Vector3(center.x, box.min.y, center.z));

    this._clear();
    const wrap = new THREE.Group();
    wrap.add(model);
    wrap.updateMatrixWorld(true);
    this.clips = gltf.animations || [];
    if (this.clips.length) {
      stripRootMotion(this.clips);
      this.mixer = new THREE.AnimationMixer(model);
      this.autoMap();
    } else {
      this._rig(wrap);
    }
    this.model = wrap;
    this.natural = size.y;
    this.isPlaceholder = false;
    this.name = name;
    this.motion.add(wrap);
    this.layout();
  }

  /** Put wing / tail meshes on hinge pivots so they can be animated without a skeleton. */
  _rig(wrap) {
    this.wings = [];
    this.tail = null;
    this.tailSegs = [];
    wrap.updateMatrixWorld(true);
    const wingMeshes = [], tailMeshes = [];
    wrap.traverse((o) => {
      if (!o.isMesh) return;
      if (/wing/i.test(o.name)) wingMeshes.push(o);
      else if (/tail/i.test(o.name)) tailMeshes.push(o);
    });
    const verts = (meshes) => {
      const out = [], v = new THREE.Vector3();
      for (const m of meshes) {
        const p = m.geometry.attributes.position;
        const step = Math.max(1, Math.floor(p.count / 4000));
        for (let i = 0; i < p.count; i += step) out.push(v.fromBufferAttribute(p, i).applyMatrix4(m.matrixWorld).clone());
      }
      return out;
    };
    const hingeAt = (pts, axis, pick) => { // average of points near the extreme `pick` (min|max) along `axis`
      let lo = Infinity, hi = -Infinity;
      for (const p of pts) { lo = Math.min(lo, p[axis]); hi = Math.max(hi, p[axis]); }
      const edge = pick === 'max' ? hi : lo, band = (hi - lo) * 0.12;
      const h = new THREE.Vector3(); let n = 0;
      for (const p of pts) if (Math.abs(p[axis] - edge) <= band) { h.add(p); n++; }
      return h.divideScalar(Math.max(n, 1));
    };
    const mount = (meshes, hinge) => {
      const pivot = new THREE.Group();
      pivot.position.copy(hinge);
      wrap.add(pivot);
      pivot.updateMatrixWorld(true);
      for (const m of meshes) pivot.attach(m);
      return pivot;
    };
    for (const w of wingMeshes) {
      const pts = verts([w]);
      if (!pts.length) continue;
      const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
      const side = cx < 0 ? -1 : 1;
      const hinge = hingeAt(pts, 'x', side < 0 ? 'max' : 'min');
      let tip = hinge, best = 0;
      for (const p of pts) { const d = p.distanceToSquared(hinge); if (d > best) { best = d; tip = p; } }
      // 0 = wingtip straight up, PI/2 = straight out sideways
      const rest = Math.atan2(Math.abs(tip.x - hinge.x), tip.y - hinge.y);
      const pivot = mount([w], hinge);
      this.wings.push({ pivot, side, rest, segs: this._skinWing(w, hinge, tip), segOut: [0, 0] });
    }
    if (tailMeshes.length) {
      const pts = verts(tailMeshes);
      if (pts.length) {
        const hinge = hingeAt(pts, 'z', 'max');
        this.tail = mount(tailMeshes, hinge);
        // make the tail flexible too: one bone chain per tail mesh, from the root to its farthest point
        this.tailSegs = [];
        for (const m of [...this.tail.children]) {
          if (!m.isMesh) continue;
          const mp = verts([m]);
          let tip = hinge, best = 0;
          for (const p of mp) { const d = p.distanceToSquared(hinge); if (d > best) { best = d; tip = p; } }
          const segs = this._skinWing(m, hinge, tip);
          if (segs.length) this.tailSegs.push(segs);
        }
        this.tailBase = { x: 0, y: 0 };
      }
    }
    this._rigLegs(wrap);
  }

  /**
   * Make a rigid wing flexible: skin it to a 3-bone chain running from the hinge to the tip,
   * so the outer wing can lag behind the root and bend through each wingbeat.
   * Returns the two outer bones (the root bone stays at the hinge).
   */
  _skinWing(mesh, hingeW, tipW) {
    if (!mesh.geometry || mesh.isSkinnedMesh) return [];
    mesh.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(mesh.matrixWorld).invert();
    const h = hingeW.clone().applyMatrix4(inv), tip = tipW.clone().applyMatrix4(inv);
    const span = tip.clone().sub(h), L = span.length();
    if (L < 1e-4) return [];
    const dir = span.divideScalar(L);
    const geo = mesh.geometry, P = geo.attributes.position, N = P.count;
    const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    const idx = new Uint16Array(N * 4), wts = new Float32Array(N * 4), v = new THREE.Vector3();
    for (let i = 0; i < N; i++) {
      const t = v.fromBufferAttribute(P, i).sub(h).dot(dir) / L;
      const w1 = sm(0.22, 0.48, t), w2 = sm(0.55, 0.82, t);
      idx.set([0, 1, 2, 0], i * 4);
      wts.set([1 - w1, w1 - w2, w2, 0], i * 4);
    }
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4));
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(wts, 4));
    const b0 = new THREE.Bone(), b1 = new THREE.Bone(), b2 = new THREE.Bone();
    b0.position.copy(h);
    b1.position.copy(dir).multiplyScalar(L * 0.35); b0.add(b1);
    b2.position.copy(dir).multiplyScalar(L * 0.35); b1.add(b2);
    const sk = new THREE.SkinnedMesh(geo, mesh.material);
    sk.name = mesh.name;
    sk.position.copy(mesh.position); sk.quaternion.copy(mesh.quaternion); sk.scale.copy(mesh.scale);
    sk.castShadow = true; sk.receiveShadow = mesh.receiveShadow; sk.frustumCulled = false;
    const parent = mesh.parent;
    parent.add(sk); parent.remove(mesh);
    sk.add(b0);
    sk.updateMatrixWorld(true);
    sk.bind(new THREE.Skeleton([b0, b1, b2]));
    return [b1, b2];
  }

  /**
   * Quadruped auto-rig: find the four leg columns at the bottom of the body mesh, then turn the body
   * into a SkinnedMesh with a shoulder/hip bone and a knee bone per leg. Small meshes on the legs
   * (anklets, socks…) are parented to the matching bone.
   */
  _rigLegs(wrap) {
    this.legs = null;
    let body = null;
    wrap.traverse((o) => {
      if (o.isMesh && !o.isSkinnedMesh && /body|torso|horse|pony/i.test(o.name)) {
        if (!body || o.geometry.attributes.position.count > body.geometry.attributes.position.count) body = o;
      }
    });
    if (!body || body.geometry.morphAttributes.position) return;
    const geo = body.geometry, P = geo.attributes.position, N = P.count;
    let minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < N; i++) { const y = P.getY(i); if (y < minY) minY = y; if (y > maxY) maxY = y; }
    const H = maxY - minY, band = minY + H * 0.08;

    // leg centres from the lowest slice, split into quadrants
    let mx = 0, mz = 0, mn = 0;
    for (let i = 0; i < N; i++) if (P.getY(i) < band) { mx += P.getX(i); mz += P.getZ(i); mn++; }
    if (mn < 80) return;
    mx /= mn; mz /= mn;
    const quads = {};
    for (let i = 0; i < N; i++) {
      if (P.getY(i) >= band) continue;
      const k = (P.getZ(i) > mz ? 'F' : 'B') + (P.getX(i) < mx ? 'L' : 'R');
      const q = (quads[k] ||= { x: 0, z: 0, n: 0, r: 0 });
      q.x += P.getX(i); q.z += P.getZ(i); q.n++;
    }
    if (Object.keys(quads).length !== 4) return;
    for (const q of Object.values(quads)) { q.x /= q.n; q.z /= q.n; }
    for (let i = 0; i < N; i++) {
      if (P.getY(i) >= band) continue;
      const k = (P.getZ(i) > mz ? 'F' : 'B') + (P.getX(i) < mx ? 'L' : 'R');
      quads[k].r = Math.max(quads[k].r, Math.hypot(P.getX(i) - quads[k].x, P.getZ(i) - quads[k].z));
    }
    const legs = Object.entries(quads).map(([k, q]) => ({ key: k, front: k[0] === 'F', left: k[1] === 'L', ...q }));
    const r = legs.reduce((s, l) => s + l.r, 0) / 4;
    if (Math.abs(quads.FL.z - quads.BL.z) < r * 3 || Math.abs(quads.FL.x - quads.FR.x) < r * 1.2) return;

    const nearest = (x, z) => {
      let bi = 0, bd = Infinity;
      legs.forEach((l, i) => { const d = Math.hypot(x - l.x, z - l.z); if (d < bd) { bd = d; bi = i; } });
      return [bi, bd];
    };
    // where the torso starts: first slice with vertices well away from every leg
    let yT = null;
    const step = H * 0.01;
    for (let y = band; y < minY + H * 0.6 && yT === null; y += step) {
      let c = 0;
      for (let i = 0; i < N; i++) {
        const vy = P.getY(i);
        if (vy >= y && vy < y + step && nearest(P.getX(i), P.getZ(i))[1] > r * 2.2) c++;
      }
      if (c > 3) yT = y;
    }
    if (yT === null) return;
    const legLen = yT - minY, hipY = yT + legLen * 0.15, fetY = minY + legLen * 0.2;
    // front knee sits about halfway down; the hind hock sits lower, about 40% up from the ground
    for (const l of legs) l.kneeY = minY + legLen * (l.front ? 0.5 : 0.4);

    // skin weights
    const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    const skinIndex = new Uint16Array(N * 4), skinWeight = new Float32Array(N * 4);
    for (let i = 0; i < N; i++) {
      const x = P.getX(i), y = P.getY(i), z = P.getZ(i);
      const [li, d] = nearest(x, z);
      const wLeg = sm(yT + legLen * 0.25, yT - legLen * 0.12, y) * sm(r * 2.1, r * 1.4, d);
      const kneeY = legs[li].kneeY;
      const wLow = sm(kneeY + legLen * 0.035, kneeY - legLen * 0.035, y);
      const wFet = sm(fetY + legLen * 0.03, fetY - legLen * 0.03, y);
      skinIndex.set([0, 1 + li * 3, 2 + li * 3, 3 + li * 3], i * 4);
      skinWeight.set([1 - wLeg, wLeg * (1 - wLow), wLeg * wLow * (1 - wFet), wLeg * wLow * wFet], i * 4);
    }
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4));
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeight, 4));

    const root = new THREE.Bone();
    const bones = [root];
    for (const l of legs) {
      l.upper = new THREE.Bone(); l.upper.position.set(l.x, hipY, l.z); root.add(l.upper);
      l.lower = new THREE.Bone(); l.lower.position.set(0, l.kneeY - hipY, 0); l.upper.add(l.lower);
      l.fet = new THREE.Bone(); l.fet.position.set(0, fetY - l.kneeY, 0); l.lower.add(l.fet);
      l.hip = 0; l.knee = 0; l.fetA = 0;
      bones.push(l.upper, l.lower, l.fet);
    }
    const skinned = new THREE.SkinnedMesh(geo, body.material);
    skinned.name = body.name;
    skinned.position.copy(body.position); skinned.quaternion.copy(body.quaternion); skinned.scale.copy(body.scale);
    skinned.castShadow = skinned.receiveShadow = true;
    skinned.frustumCulled = false;
    const parent = body.parent;
    parent.add(skinned);
    parent.remove(body);
    skinned.add(root);
    wrap.updateMatrixWorld(true);
    skinned.bind(new THREE.Skeleton(bones));

    // accessories sitting on a leg follow that leg
    const inv = new THREE.Matrix4().copy(skinned.matrixWorld).invert();
    const extras = [];
    wrap.traverse((o) => { if (o.isMesh && o !== skinned && !o.isSkinnedMesh) extras.push(o); });
    for (const o of extras) {
      const c = new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3()).applyMatrix4(inv);
      if (c.y > yT) continue;
      const [li, d] = nearest(c.x, c.z);
      if (d > r * 2) continue;
      (c.y < legs[li].kneeY ? legs[li].lower : legs[li].upper).attach(o);
    }
    this.legs = legs;
  }

  autoMap() {
    const used = new Set();
    this.map = {};
    for (const slot of ['flyMove', 'fly', 'run', 'walk', 'idle', 'jump', 'fall']) {
      const i = this.clips.findIndex((c, k) => !used.has(k) && RULES[slot].test(c.name));
      this.map[slot] = i;
      if (i >= 0) used.add(i);
    }
    if (this.map.idle < 0 && this.clips.length) {
      const i = this.clips.findIndex((c, k) => !used.has(k));
      this.map.idle = i >= 0 ? i : 0;
    }
  }

  setClip(slot, idx) { this.map[slot] = idx; this.currentIdx = -2; }

  layout() {
    const scale = this.isPlaceholder ? this.sizeMul : (this.baseHeight * this.sizeMul) / this.natural;
    this.model.scale.setScalar(scale);
    this.height = this.natural * scale;
    this.pivot.position.y = this.height * 0.5;
    this.inner.position.y = -this.height * 0.5;
    this.inner.rotation.y = this.yawOffset;
  }

  _resolve(slot) {
    for (const s of FALLBACK[slot]) if (this.map[s] >= 0) return { idx: this.map[s], via: s };
    return { idx: this.clips.length ? 0 : -1, via: 'idle' };
  }

  _playClips(slot, hv) {
    const { idx, via } = this._resolve(slot);
    if (idx < 0) return;
    let ts = 1;
    if (slot === 'walk') ts = via === 'run' ? 0.7 : clamp(hv / 5.5, 0.6, 1.5);
    if (slot === 'run') ts = via === 'walk' ? 1.7 : clamp(hv / 12, 0.8, 1.4);
    if (slot === 'flyMove' && via === 'run') ts = 0.6;
    if (idx !== this.currentIdx) {
      const a = this.mixer.clipAction(this.clips[idx]);
      a.reset();
      a.setLoop(slot === 'jump' ? THREE.LoopOnce : THREE.LoopRepeat, Infinity);
      a.clampWhenFinished = true;
      a.fadeIn(0.22).play();
      if (this.current && this.current !== a) this.current.fadeOut(0.22);
      this.current = a;
      this.currentIdx = idx;
    }
    this.current.timeScale = ts;
  }

  update(dt, player) {
    this.t += dt;
    this.root.position.copy(player.pos);
    this.root.rotation.y = player.facing;
    this.pivot.rotation.set(player.lean, 0, player.bank);

    const hv = player.hSpeed, state = player.animState, mode = player.mode;
    if (this.mixer) {
      this._playClips(state, hv);
      this.mixer.update(dt);
    }

    // --- procedural layer (always gentle; full body language when the model has no clips) ---
    const strong = !this.mixer;
    const scale = this.height / 1.7;
    const k = (rate) => 1 - Math.exp(-rate * dt);
    const ground = mode === 'ground';
    const moving = ground && hv > 0.4;

    // the pony only gallops (no walk / trot); the walk & trot weights stay at 0
    const wWalk = 0, wTrot = 0, wGallop = 1;
    this.gw = this.gw || { walk: 0, trot: 0, gallop: 1, move: 0 };
    const gw = this.gw;
    gw.walk += (wWalk - gw.walk) * k(5); gw.trot += (wTrot - gw.trot) * k(5); gw.gallop += (wGallop - gw.gallop) * k(5);
    const moveTarget = moving ? smoothstepJS(0.3, 2, hv) : mode === 'fly' ? smoothstepJS(2, 6, hv) : 0;
    gw.move += (moveTarget - gw.move) * k(6);

    if (moving) {
      // walk/trot cadence follows ground speed; the gallop uses the same smooth cadence as flying
      this.phase += (1.3 + Math.min(hv, 20) / 40) * dt; // ~1.45–1.6 long, bounding strides per second
    }
    const ph = this.phase * Math.PI * 2;

    let bob = 0, rockTarget = 0;
    if (mode === 'fly') {
      bob = Math.sin(this.t * 2.2) * 0.08 * scale;
      rockTarget = strong ? Math.sin(ph) * 0.05 * gw.move : 0;
    } else if (strong && moving) {
      // highest in the moment of suspension, lowest as the front legs take the weight;
      // nose lifts when the hind legs land, dips when the front legs land
      const m = gw.move;
      bob = (0.5 + 0.5 * Math.cos(ph - 0.86 * Math.PI * 2)) * 0.13 * scale * m;
      rockTarget = -0.11 * Math.cos(ph - 0.12 * Math.PI * 2) * m;
    } else if (strong && mode === 'air') {
      rockTarget = player.vel.y > 0 ? -0.28 : 0.12;
    } else if (strong) {
      bob = Math.sin(this.t * 1.6) * 0.012 * scale; // breathing
    }
    this.rock += (rockTarget - this.rock) * k(moving ? 20 : 8);
    this.motion.position.y = bob;
    this.motion.rotation.x = this.rock;

    // legs
    if (this.legs && strong) {
      // transverse gallop footfalls: trailing hind, leading hind, trailing fore, leading fore, then suspension
      const OFF = { BL: 0, BR: 0.1, FL: 0.3, FR: 0.42 };
      const flyMix = mode === 'fly' ? gw.move : 0; // 0 = hovering, 1 = flying forward
      for (const l of this.legs) {
        let hip, knee, fet;
        if (mode === 'air') { // tuck for the jump
          hip = l.front ? -0.55 : 0.45;
          knee = l.front ? 1.5 : -0.5;
          fet = 0.6;
        } else if (mode === 'fly') {
          // hover: legs hang relaxed with a gentle sway
          const sway = Math.sin(this.t * 2.2 + (l.front ? 0 : 1.2)) * 0.06;
          const hHip = (l.front ? -0.12 : 0.15) + sway, hKnee = l.front ? 0.3 : -0.12, hFet = 0.25;
          // forward flight: streamlined, legs swept back under the body with a little trailing flutter
          const flutter = Math.sin(this.t * 7 + (l.front ? 0 : 1.5) + (l.left ? 0.6 : 0)) * 0.035;
          const sHip = (l.front ? 1.0 : 1.15) + flutter, sKnee = l.front ? 0.55 : -0.05, sFet = 0.35;
          hip = hHip + (sHip - hHip) * flyMix;
          knee = hKnee + (sKnee - hKnee) * flyMix;
          fet = hFet + (sFet - hFet) * flyMix;
        } else {
          const p = (((this.phase - OFF[l.key]) % 1) + 1) % 1; // 0 = this hoof strikes the ground
          const [h, kn, f] = sampleCycle(l.front ? FORE_GALLOP : HIND_GALLOP, p);
          const m = gw.move;
          const reach = 0.85 + 0.3 * smoothstepJS(4, 13, hv); // longer strides at full speed
          hip = h * m * reach; knee = kn * m; fet = f * m;
        }
        const rate = mode === 'ground' && moving ? 40 : 7;
        l.hip += (hip - l.hip) * k(rate);
        l.knee += (knee - l.knee) * k(rate);
        l.fetA += (fet - l.fetA) * k(rate);
        l.upper.rotation.x = l.hip;
        l.lower.rotation.x = l.knee;
        l.fet.rotation.x = l.fetA;
      }
    }

    // wings: flap up and down on the outside of the body, never folding across each other
    if (this.wings.length) {
      const flying = mode === 'fly', air = mode === 'air';
      const speed = flying ? (hv > 3 ? 8 : 10.5) : air ? 9 : 2;
      this.flap += speed * dt;
      const stroke = (f) => Math.sin(f + 0.45 * Math.sin(f)); // quicker downstroke
      // target angle of the wingtip from vertical (0 = up, PI/2 = straight out)
      let open = null, amp = 0;
      if (flying) { open = 1.25; amp = 0.8; }
      else if (air) { open = 1.05; amp = 0.55; }
      const LAG = 0.6; // how far (radians of the beat) each outer wing segment trails the one before
      for (const w of this.wings) {
        const restBreath = Math.sin(this.t * 1.6) * 0.03 + (moving ? 0.06 * gw.gallop * (0.5 + 0.5 * Math.sin(ph)) : 0);
        const angleAt = (f) => Math.max(0.42, open - amp * stroke(f)) - w.rest;
        const target = open === null ? restBreath : angleAt(this.flap);
        w.out = (w.out || 0) + (target - (w.out || 0)) * k(open === null ? 5 : 30);
        w.pivot.rotation.z = -w.side * w.out;
        w.pivot.rotation.y = flying ? w.side * 0.12 * Math.cos(this.flap) : 0;
        // flexible wing: each outer segment follows a slightly delayed copy of the beat, so the wing
        // curls and whips through the stroke instead of moving as one stiff plate
        w.segs.forEach((bone, i) => {
          let bend;
          if (open === null) {
            bend = Math.sin(this.t * 1.6 - (i + 1) * 0.5) * 0.025; // gentle ripple at rest
          } else {
            bend = (angleAt(this.flap - LAG * (i + 1)) - angleAt(this.flap - LAG * i)) * 0.9;
          }
          w.segOut[i] += (bend - w.segOut[i]) * k(open === null ? 5 : 25);
          bone.rotation.z = -w.side * w.segOut[i];
          bone.rotation.x = flying ? 0.08 * (i + 1) * Math.sin(this.flap - LAG * (i + 1)) : 0; // feather twist
        });
      }
    }
    if (this.tail) {
      // +x lifts the tail, +y swings it sideways. The base pose eases in; the wave rides on top of it
      // so it is not smoothed away. Outer segments follow a delayed copy of the wave, so the tail whips.
      const flying = mode === 'fly', air = mode === 'air';
      const run = moving ? gw.move : 0, fwd = flying ? gw.move : 0;
      let liftBase = 0, swishBase = -player.turnRate * 0.08, waveF, waveX, waveY;
      if (flying) {
        liftBase = 0.25 + 0.35 * fwd; // streams out behind, higher the faster it flies
        waveF = this.flap;            // ripples with the wingbeat
        waveX = 0.06 + 0.06 * fwd;
        waveY = 0.12 - 0.04 * fwd;
      } else if (air) {
        liftBase = player.vel.y > 0 ? -0.2 : 0.35; // trails down on the way up, flies up on the way down
        waveF = this.t * 6; waveX = 0.05; waveY = 0.08;
      } else {
        liftBase = (0.15 + 0.25 * smoothstepJS(4, 13, hv)) * run; // carried higher at full gallop
        waveF = ph - 0.9;  // bounces once per stride, just after the body
        waveX = 0.18 * run;
        waveY = 0.22 * (1 - run) + 0.1 * run;
      }
      const tb = this.tailBase;
      tb.x += (liftBase - tb.x) * k(5);
      tb.y += (swishBase - tb.y) * k(5);
      this.tailAmp = this.tailAmp || { x: 0, y: 0 };
      this.tailAmp.x += (waveX - this.tailAmp.x) * k(5);
      this.tailAmp.y += (waveY - this.tailAmp.y) * k(5);
      const idleF = this.t * 1.7;
      const swishF = (f) => (moving || flying || air ? f * 0.5 : idleF); // side swish at half the bounce rate
      this.tail.rotation.x = tb.x + this.tailAmp.x * Math.sin(waveF);
      this.tail.rotation.y = tb.y + this.tailAmp.y * Math.sin(swishF(waveF));
      const LAG = 0.7;
      for (const segs of this.tailSegs) {
        segs.forEach((bone, i) => {
          const d = LAG * (i + 1);
          bone.rotation.x = this.tailAmp.x * 0.8 * (Math.sin(waveF - d) - Math.sin(waveF - d + LAG));
          bone.rotation.y = this.tailAmp.y * 0.8 * (Math.sin(swishF(waveF - d)) - Math.sin(swishF(waveF - d + LAG)));
        });
      }
    }
  }
}

// Gallop keyframes for one leg, [time in stride (0 = hoof strike), hip, knee, fetlock] in radians.
// +hip swings the hoof back, +knee folds the lower leg back (fore knee), −knee folds it forward (hind hock),
// +fetlock flicks the hoof up behind, −fetlock is the pastern giving under load.
const FORE_GALLOP = [
  [0.00, -1.05, 0.00, 0.10],  // strike: leg straight, reaching far out in front
  [0.12, -0.45, 0.00, -0.15], // loading, leg stays straight
  [0.22, 0.25, 0.00, -0.25],  // sweeping back under the shoulder
  [0.33, 0.95, 0.05, 0.20],   // push off, leg stretched far out behind
  [0.43, 0.80, 1.20, 0.80],   // lift: knee folds, hoof flicks up
  [0.58, 0.00, 1.65, 0.60],   // swing forward folded, knee high
  [0.72, -0.95, 0.85, 0.20],  // knee leads the long reach, lower leg unfolding
  [0.86, -1.20, 0.05, 0.00],  // fully extended forward, about to strike
];
// Hind leg, modelled on a real gallop. The hock (the mid joint, pointing backwards) folds by swinging the
// lower leg forward (−), the fetlock flips the hoof up behind (+) or sinks under load (−).
const HIND_GALLOP = [
  [0.00, -0.85, -0.25, 0.05], // strike: hoof lands far forward under the belly, hock slightly bent
  [0.10, -0.45, -0.45, -0.35],// loading: hindquarters sink, hock compresses, fetlock drops
  [0.22, 0.15, -0.30, -0.30], // propulsion begins, leg passing under the hip
  [0.32, 0.85, -0.05, 0.00],  // powerful push: hip and hock straighten, leg drives back
  [0.38, 1.05, 0.00, 0.55],   // toe-off: leg fully extended behind, hoof flips sole-up
  [0.48, 0.80, -0.75, 0.90],  // early swing: lower leg folds, hoof rises up behind
  [0.62, 0.05, -1.15, 0.55],  // mid swing: leg tucked compactly under the belly
  [0.76, -0.70, -0.70, 0.15], // late swing: hock opens, reaching forward
  [0.88, -0.95, -0.30, 0.00], // about to strike
];

function sampleCycle(keys, t) {
  const n = keys.length;
  let i = n - 1;
  for (let j = 0; j < n; j++) if (keys[j][0] <= t) i = j;
  const a = keys[i], b = keys[(i + 1) % n], p0 = keys[(i - 1 + n) % n], p3 = keys[(i + 2) % n];
  const t0 = a[0], t1 = i + 1 < n ? b[0] : b[0] + 1;
  const u = (t - t0) / (t1 - t0);
  const out = [0, 0, 0];
  for (let c = 1; c <= 3; c++) { // Catmull-Rom through the keys for smooth, continuous motion
    const P0 = p0[c], P1 = a[c], P2 = b[c], P3 = p3[c];
    out[c - 1] = 0.5 * (2 * P1 + (-P0 + P2) * u + (2 * P0 - 5 * P1 + 4 * P2 - P3) * u * u + (-P0 + 3 * P1 - 3 * P2 + P3) * u * u * u);
  }
  return out;
}

function smoothstepJS(a, b, x) { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }

/** Freeze horizontal hip/root translation so clips with root motion don't drift away from the controller. */
function stripRootMotion(clips) {
  for (const clip of clips) {
    for (const track of clip.tracks) {
      if (!track.name.endsWith('.position')) continue;
      const node = track.name.slice(0, -'.position'.length);
      if (!/hips|pelvis|root/i.test(node)) continue;
      const v = track.values;
      if (v.length !== track.times.length * 3) continue; // skip cubic-spline tracks
      const x0 = v[0], z0 = v[2];
      for (let i = 0; i < v.length; i += 3) { v[i] = x0; v[i + 2] = z0; }
    }
  }
}
