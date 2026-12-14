// Analytic world shape: terrain height, the lake and the dirt path.
// Everything that needs to sit on the ground (grass, trees, the player) calls these.
import * as THREE from 'three';
import { fbm, smoothstep, lerp } from './noise.js';

export const WATER_LEVEL = 0;
export const WORLD_RADIUS = 300;

// ---- Lake: a wobbly rotated ellipse in front of the mountains ----
export const LAKE = { x: 32, z: -62, rx: 54, rz: 31, rot: 0.18 };
const lc = Math.cos(LAKE.rot), ls = Math.sin(LAKE.rot);
const lakeWobble = (a) => 1 + 0.11 * Math.sin(a * 3 + 1.3) + 0.06 * Math.sin(a * 5 + 0.4) + 0.03 * Math.sin(a * 9 + 2.0);

/** ~1.0 at the shoreline, <1 inside the lake. */
export function lakeDist(x, z) {
  const dx = x - LAKE.x, dz = z - LAKE.z;
  const u = (dx * lc - dz * ls) / LAKE.rx;
  const v = (dx * ls + dz * lc) / LAKE.rz;
  return Math.hypot(u, v) / lakeWobble(Math.atan2(v, u));
}

export function lakeOutline(k = 1.15, n = 128) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const w = lakeWobble(a) * k;
    const U = Math.cos(a) * w * LAKE.rx, V = Math.sin(a) * w * LAKE.rz;
    pts.push([LAKE.x + lc * U + ls * V, LAKE.z - ls * U + lc * V]);
  }
  return pts;
}

// ---- Path: winds from the back of the meadow down to the lake shore ----
const curve = new THREE.CatmullRomCurve3(
  [[-6, 125], [-2, 100], [-10, 78], [0, 55], [-7, 34], [4, 13], [11, -5], [18, -20], [23, -31]]
    .map(([x, z]) => new THREE.Vector3(x, 0, z)),
  false, 'catmullrom', 0.5,
);
export const PATH = curve.getSpacedPoints(180).map((v) => [v.x, v.z]);
let bx0 = Infinity, bx1 = -Infinity, bz0 = Infinity, bz1 = -Infinity;
for (const [x, z] of PATH) { bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x); bz0 = Math.min(bz0, z); bz1 = Math.max(bz1, z); }

export function pathDist(x, z) {
  if (x < bx0 - 6 || x > bx1 + 6 || z < bz0 - 6 || z > bz1 + 6) return 99;
  let best = Infinity;
  for (let i = 0; i < PATH.length - 1; i++) {
    const [ax, az] = PATH[i], [cx, cz] = PATH[i + 1];
    const ex = cx - ax, ez = cz - az;
    let t = ((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez);
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const dx = x - (ax + ex * t), dz = z - (az + ez * t);
    const d = dx * dx + dz * dz;
    if (d < best) best = d;
  }
  // gentle meander in width
  return Math.sqrt(best) * (1 + 0.25 * Math.sin(x * 0.3 + z * 0.17));
}

export function terrainHeight(x, z) {
  let h = 2.2 + fbm(x * 0.0065, z * 0.0065, 4) * 5.0 + fbm(x * 0.03 + 13.1, z * 0.03 - 7.7, 3) * 0.8;
  const r = Math.hypot(x, z);
  if (r > 100) {
    const rise = smoothstep(100, 350, r);
    const toward = -z / r; // 1 = facing the big mountain massif
    const amp = 58 * (1 - 0.45 * smoothstep(0.1, 0.9, toward));
    h += rise * rise * amp * (0.75 + 0.5 * fbm(x * 0.012 + 5, z * 0.012 + 9, 3));
  }
  const ld = lakeDist(x, z);
  if (ld < 1.75) {
    const target = lerp(-3.4, 0.8, smoothstep(0.1, 1.12, ld));
    h = lerp(h, target, smoothstep(1.75, 1.05, ld));
  }
  const pd = pathDist(x, z);
  if (pd < 2.2) h -= 0.14 * smoothstep(2.2, 0.5, pd);
  return h;
}

/** Where feet rest: terrain, or a little under the lake surface (wading). */
export function groundHeight(x, z) {
  return Math.max(terrainHeight(x, z), WATER_LEVEL - 0.55);
}
