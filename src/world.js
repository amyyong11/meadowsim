// The meadow world: sky, alpenglow mountains, mirror lake, grass, lupines, pines, rocks, pollen.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { fbm, noise2, ridged, smoothstep, lerp, mulberry32 } from './noise.js';
import { terrainHeight, lakeDist, lakeOutline, pathDist, PATH, WATER_LEVEL, LAKE } from './terrain.js';

export const SUN_DIR = new THREE.Vector3(0.35, 0.2, 1).normalize();
export const SPAWN = new THREE.Vector3(-4, 0, 60);

const shared = { uTime: { value: 0 }, uPlayer: { value: new THREE.Vector3() } };
const rnd = mulberry32(7);
const col = (hex) => new THREE.Color(hex);

// ---------------------------------------------------------------- wind shader patch
function addWind(material, { height, amp = 0.25, baseShade = 0.45, push = false }) {
  material.customProgramCacheKey = () => `wind-${height}-${amp}-${baseShade}-${push}`;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = shared.uTime;
    shader.uniforms.uPlayer = shared.uPlayer;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
uniform float uTime; uniform vec3 uPlayer; varying float vH;`)
      .replace('#include <project_vertex>', `
vec4 wp = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
wp = instanceMatrix * wp;
#endif
wp = modelMatrix * wp;
float hgt = clamp(position.y / ${height.toFixed(3)}, 0.0, 1.0);
vH = hgt;
float bend = hgt * hgt;
float wave = sin(uTime * 1.25 + wp.x * 0.06 + wp.z * 0.045) * 0.6
           + sin(uTime * 2.1 + wp.x * 0.21 - wp.z * 0.17) * 0.3
           + sin(uTime * 3.9 + wp.x * 0.83 + wp.z * 0.71) * 0.12;
wp.x += (wave + 0.35) * bend * ${amp.toFixed(3)};
wp.z += wave * bend * ${(amp * 0.5).toFixed(3)};
${push ? `
vec2 dp = wp.xz - uPlayer.xz;
float dl = length(dp);
float pf = (1.0 - smoothstep(0.3, 1.8, dl)) * (1.0 - smoothstep(0.5, 2.5, uPlayer.y - wp.y));
wp.xz += (dp / max(dl, 0.001)) * pf * bend * 0.8;
wp.y -= pf * bend * 0.3;` : ''}
vec4 mvPosition = viewMatrix * wp;
gl_Position = projectionMatrix * mvPosition;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying float vH;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
diffuseColor.rgb *= mix(${baseShade.toFixed(3)}, 1.0, vH);`);
  };
}

// ---------------------------------------------------------------- sky
const skyFrag = /* glsl */ `
uniform vec3 uSunDir; uniform float uTime;
varying vec3 vDir;
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);
  return mix(mix(hash(i), hash(i+vec2(1,0)), u.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), u.x), u.y); }
float fbm(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++){ s += a*vnoise(p); p = p*2.03 + vec2(17.1, 9.2); a *= 0.5; } return s; }
vec3 lin(vec3 c){ return pow(c, vec3(2.2)); }
void main(){
  vec3 d = normalize(vDir);
  float h = d.y;
  vec3 col = mix(lin(vec3(1.0, 0.78, 0.74)), lin(vec3(0.95, 0.62, 0.80)), smoothstep(0.0, 0.12, h));
  col = mix(col, lin(vec3(0.66, 0.52, 0.86)), smoothstep(0.1, 0.38, h));
  col = mix(col, lin(vec3(0.36, 0.33, 0.66)), smoothstep(0.32, 0.95, h));
  col = mix(col, lin(vec3(0.86, 0.66, 0.78)), smoothstep(0.0, -0.15, h));
  float sd = max(dot(d, uSunDir), 0.0);
  col += lin(vec3(1.0, 0.62, 0.45)) * pow(sd, 6.0) * 0.55;
  col += lin(vec3(1.0, 0.86, 0.72)) * pow(sd, 500.0) * 3.0;
  if (h > 0.0) {
    vec2 uv = d.xz / (h + 0.08);
    uv *= vec2(0.45, 0.9);
    uv += vec2(uTime * 0.006, uTime * 0.002);
    float n = fbm(uv);
    float n2 = fbm(uv * 2.3 + 4.0);
    float cov = smoothstep(0.42, 0.72, n * 0.75 + n2 * 0.35);
    cov *= smoothstep(0.0, 0.1, h) * (1.0 - 0.5 * smoothstep(0.7, 1.0, h));
    vec3 cc = mix(lin(vec3(0.58, 0.45, 0.76)), lin(vec3(1.0, 0.62, 0.80)), smoothstep(0.3, 0.85, n2));
    cc = mix(cc, lin(vec3(1.0, 0.80, 0.68)), pow(sd, 3.0) * 0.6 + smoothstep(0.25, 0.0, h) * 0.3);
    col = mix(col, cc, cov * 0.9);
  }
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function makeSkyMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uSunDir: { value: SUN_DIR }, uTime: shared.uTime },
    vertexShader: `varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: skyFrag,
    side: THREE.BackSide, depthWrite: false, fog: false,
  });
}

// ---------------------------------------------------------------- terrain
function buildTerrain() {
  const size = 760, seg = 320;
  const geo = new THREE.PlaneGeometry(size, size, seg, seg);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const C = {
    grass: col('#6a9c40'), light: col('#b0c25c'), dark: col('#3d6a32'), hill: col('#2d4f32'),
    path: col('#d9b58c'), mud: col('#5a5444'), bloom: col('#8d6aa8'),
  };
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    const h = terrainHeight(x, z);
    pos.setY(i, h);
    const n = fbm(x * 0.02, z * 0.02, 3);
    c.copy(C.grass).lerp(C.light, smoothstep(-0.2, 0.6, n) * 0.75);
    c.lerp(C.dark, smoothstep(0.1, -0.5, fbm(x * 0.05 + 40, z * 0.05, 2)) * 0.5);
    c.lerp(C.bloom, smoothstep(0.35, 0.7, fbm(x * 0.06 - 9, z * 0.06 + 3, 2)) * 0.25);
    c.lerp(C.hill, smoothstep(110, 260, Math.hypot(x, z)) * 0.7);
    const pd = pathDist(x, z);
    c.lerp(C.path, smoothstep(2.0, 0.8, pd + noise2(x * 0.8, z * 0.8) * 0.35));
    if (h < 0.5 && lakeDist(x, z) < 1.5) c.lerp(C.mud, smoothstep(0.5, -0.3, h));
    colors.set([c.r, c.g, c.b], i * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true }));
  mesh.receiveShadow = true;
  return mesh;
}

// ---------------------------------------------------------------- mountains
function buildMountains() {
  const aSeg = 512, rSeg = 90, r0 = 330, r1 = 1400;
  const edge = new Float32Array(aSeg + 1);
  for (let ia = 0; ia <= aSeg; ia++) {
    const a = (ia / aSeg) * Math.PI * 2;
    edge[ia] = terrainHeight(Math.cos(a) * 335, Math.sin(a) * 335) - 6;
  }
  const count = (aSeg + 1) * (rSeg + 1);
  const positions = new Float32Array(count * 3);
  const rel = new Float32Array(count);
  for (let ir = 0; ir <= rSeg; ir++) {
    const r = r0 + (r1 - r0) * Math.pow(ir / rSeg, 1.35);
    for (let ia = 0; ia <= aSeg; ia++) {
      const a = (ia / aSeg) * Math.PI * 2;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      const toward = -z / r;
      const massif = 0.3 + 0.7 * smoothstep(-0.25, 0.8, toward);
      const prof = smoothstep(r0, 760, r) * (1 - 0.4 * smoothstep(900, 1400, r));
      const rid = ridged(x * 0.0024, z * 0.0024, 6);
      const hm = prof * massif * (30 + 210 * Math.pow(rid, 1.5)) + prof * fbm(x * 0.008, z * 0.008, 3) * 14;
      const k = ir * (aSeg + 1) + ia;
      positions.set([x, edge[ia] + hm, z], k * 3);
      rel[k] = hm;
    }
  }
  const index = [];
  for (let ir = 0; ir < rSeg; ir++) {
    for (let ia = 0; ia < aSeg; ia++) {
      const a = ir * (aSeg + 1) + ia, b = a + 1, c = a + aSeg + 1, d = c + 1;
      index.push(a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(index);
  geo.computeVertexNormals();

  const nrm = geo.attributes.normal;
  const colors = new Float32Array(count * 3);
  const forest = col('#25433a'), rock = col('#a27183'), rockDark = col('#5e4a62'), snow = col('#fff0f6');
  const c = new THREE.Color();
  for (let k = 0; k < count; k++) {
    const x = positions[k * 3], z = positions[k * 3 + 2];
    const hr = rel[k], ny = nrm.getY(k);
    const n = fbm(x * 0.02, z * 0.02, 2);
    c.copy(rock).lerp(rockDark, smoothstep(-0.3, 0.5, n) * 0.6);
    c.lerp(forest, smoothstep(60 + 20 * n, 25, hr) * smoothstep(0.5, 0.8, ny));
    const s = smoothstep(95 + 30 * n, 125 + 30 * n, hr) * smoothstep(0.3, 0.55, ny) + smoothstep(170, 220, hr) * 0.45;
    c.lerp(snow, Math.min(1, s));
    colors.set([c.r, c.g, c.b], k * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.92, metalness: 0 }));
}

// ---------------------------------------------------------------- lake
const LakeShader = {
  name: 'LakeShader',
  uniforms: {
    color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null },
    uTime: { value: 0 }, uPlayer: { value: new THREE.Vector3() },
  },
  vertexShader: /* glsl */ `
    uniform mat4 textureMatrix; varying vec4 vUv; varying vec3 vWorld;
    #include <common>
    #include <logdepthbuf_pars_vertex>
    void main(){
      vUv = textureMatrix * vec4(position, 1.0);
      vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      #include <logdepthbuf_vertex>
    }`,
  fragmentShader: /* glsl */ `
    uniform vec3 color; uniform sampler2D tDiffuse; uniform float uTime; uniform vec3 uPlayer;
    varying vec4 vUv; varying vec3 vWorld;
    #include <logdepthbuf_pars_fragment>
    void main(){
      #include <logdepthbuf_fragment>
      vec2 w = vWorld.xz;
      float n = sin(w.x*0.35 + uTime*0.8) * sin(w.y*0.45 - uTime*0.6)
              + 0.5*sin(w.x*1.1 - uTime*1.6 + w.y*0.7)
              + 0.25*sin(w.x*2.7 + w.y*2.1 + uTime*2.3);
      float dp = distance(w, uPlayer.xz);
      float near = 1.0 - smoothstep(0.3, 4.0, uPlayer.y - ${WATER_LEVEL.toFixed(1)});
      float ring = sin(dp*5.0 - uTime*5.0) * exp(-dp*0.35) * near;
      vec4 uv = vUv;
      uv.xy += vec2(n*0.004 + ring*0.012, n*0.003 + ring*0.012) * uv.w;
      vec3 refl = texture2DProj(tDiffuse, uv).rgb;
      vec3 c = refl * vec3(0.80, 0.84, 0.93) + vec3(0.012, 0.02, 0.04);
      c += vec3(1.0, 0.8, 0.88) * pow(max(n, 0.0) * 0.6, 6.0) * 0.35;
      gl_FragColor = vec4(c, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
};

function buildLake(renderer) {
  const shape = new THREE.Shape(lakeOutline(1.18, 160).map(([x, z]) => new THREE.Vector2(x, -z)));
  const geo = new THREE.ShapeGeometry(shape, 1);
  const pr = renderer.getPixelRatio();
  const lake = new Reflector(geo, {
    clipBias: 0.003,
    textureWidth: Math.round(innerWidth * pr * 0.5),
    textureHeight: Math.round(innerHeight * pr * 0.5),
    color: 0xffffff, shader: LakeShader, multisample: 0,
  });
  lake.rotation.x = -Math.PI / 2;
  lake.position.y = WATER_LEVEL;
  return lake;
}

// ---------------------------------------------------------------- helpers
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler();
const _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color();
function place(mesh, i, x, y, z, rx, ry, rz, sx, sy, sz) {
  _e.set(rx, ry, rz); _q.setFromEuler(_e);
  _m.compose(_p.set(x, y, z), _q, _s.set(sx, sy, sz));
  mesh.setMatrixAt(i, _m);
}
function gauss() { return Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(2 * Math.PI * rnd()); }
function paint(geo, fn) {
  const p = geo.attributes.position, arr = new Float32Array(p.count * 3), c = new THREE.Color();
  for (let i = 0; i < p.count; i++) { fn(c, p.getX(i), p.getY(i), p.getZ(i)); arr.set([c.r, c.g, c.b], i * 3); }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}
const onLand = (x, z, h) => h > WATER_LEVEL + 0.25 && lakeDist(x, z) > 1.0;

// ---------------------------------------------------------------- grass
// A dense field of blades that travels with the player (positions wrap around them in the shader).
// Height, density and dryness come from a baked terrain texture so the blades hug the ground anywhere.
const FIELD = 76, HMAP_WORLD = 760, HMAP_RES = 640;

function bakeGroundTexture() {
  const N = HMAP_RES, data = new Uint16Array(N * N * 4), toHalf = THREE.DataUtils.toHalfFloat;
  for (let j = 0; j < N; j++) {
    const z = ((j + 0.5) / N - 0.5) * HMAP_WORLD;
    for (let i = 0; i < N; i++) {
      const x = ((i + 0.5) / N - 0.5) * HMAP_WORLD;
      const h = terrainHeight(x, z);
      const r = Math.hypot(x, z);
      let dens = h < WATER_LEVEL + 0.2 ? 0 : 0.6 + 0.4 * smoothstep(-0.3, 0.3, fbm(x * 0.03 - 4, z * 0.03 + 8, 2));
      dens *= smoothstep(1.0, 1.8, pathDist(x, z)) * (1 - 0.5 * smoothstep(200, 300, r));
      const tall = 0.75 + 0.7 * smoothstep(-0.2, 0.6, fbm(x * 0.04 + 3, z * 0.04 - 2, 2));
      const dry = smoothstep(-0.1, 0.6, fbm(x * 0.02, z * 0.02, 2));
      const k = (j * N + i) * 4;
      data[k] = toHalf(h); data[k + 1] = toHalf(dens); data[k + 2] = toHalf(tall); data[k + 3] = toHalf(dry);
    }
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function buildGrass(count) {
  const blade = new THREE.PlaneGeometry(0.11, 1, 1, 4);
  blade.translate(0, 0.5, 0);
  const p = blade.attributes.position, nrm = blade.attributes.normal;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    p.setX(i, p.getX(i) * (1 - y * 0.9));
    p.setZ(i, y * y * 0.2);
    nrm.setXYZ(i, 0, 1, 0);
  }
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = blade.index;
  geo.setAttribute('position', blade.attributes.position);
  geo.setAttribute('normal', blade.attributes.normal);
  geo.setAttribute('uv', blade.attributes.uv);
  const off = new Float32Array(count * 2), rand = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    off[i * 2] = rnd() * FIELD; off[i * 2 + 1] = rnd() * FIELD;
    rand.set([rnd(), 0.28 + rnd() * 0.36, 0.8 + rnd() * 0.7, rnd()], i * 4);
  }
  geo.setAttribute('aOffset', new THREE.InstancedBufferAttribute(off, 2));
  geo.setAttribute('aRand', new THREE.InstancedBufferAttribute(rand, 4));
  geo.instanceCount = count;

  const uniforms = { uGround: { value: bakeGroundTexture() }, uCenter: { value: new THREE.Vector2() } };
  const mat = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
  mat.customProgramCacheKey = () => 'grass-field';
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms, { uTime: shared.uTime, uPlayer: shared.uPlayer });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
uniform float uTime; uniform vec3 uPlayer; uniform sampler2D uGround; uniform vec2 uCenter;
attribute vec2 aOffset; attribute vec4 aRand;
varying float vH; varying vec3 vTint;`)
      .replace('#include <project_vertex>', `
const float FIELD = ${FIELD.toFixed(1)};
vec2 rel = mod(aOffset - uCenter + FIELD * 0.5, FIELD) - FIELD * 0.5;
vec2 wxz = uCenter + rel;
vec4 g = texture2D(uGround, wxz / ${HMAP_WORLD.toFixed(1)} + 0.5);
float fade = 1.0 - smoothstep(FIELD * 0.3, FIELD * 0.5, length(rel));
float keep = step(aRand.w, g.g) * fade;
float ang = aRand.x * 6.2832;
vec3 p = transformed;
p.x *= aRand.z;
p.y *= aRand.y * g.b * keep;
p.z *= keep;
p = vec3(p.x * cos(ang) - p.z * sin(ang), p.y, p.x * sin(ang) + p.z * cos(ang));
vec4 wp = vec4(wxz.x + p.x, g.r - 0.04 + p.y, wxz.y + p.z, 1.0);
float hgt = clamp(position.y, 0.0, 1.0);
vH = hgt;
float bend = hgt * hgt;
float wave = sin(uTime * 1.25 + wp.x * 0.06 + wp.z * 0.045) * 0.6
           + sin(uTime * 2.1 + wp.x * 0.21 - wp.z * 0.17) * 0.3
           + sin(uTime * 3.9 + wp.x * 0.83 + wp.z * 0.71) * 0.12;
wp.x += (wave + 0.35) * bend * 0.3;
wp.z += wave * bend * 0.15;
float r = fract(aRand.x * 7.13 + aRand.w * 3.7);
vTint = mix(vec3(0.30, 0.55, 0.16), vec3(0.55, 0.70, 0.20), r);
vTint = mix(vTint, vec3(0.72, 0.70, 0.30), g.a * 0.35 * fract(aRand.y * 9.1));
vec4 mvPosition = viewMatrix * wp;
gl_Position = projectionMatrix * mvPosition;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying float vH; varying vec3 vTint;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
diffuseColor.rgb *= vTint * mix(0.4, 1.15, vH);`);
  };
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.userData.field = uniforms;
  mesh.userData.max = count;
  return mesh;
}

// ---------------------------------------------------------------- lupines
function lupineGeometries() {
  const spike = new THREE.ConeGeometry(0.09, 0.66, 8, 12);
  spike.translate(0, 0.33, 0);
  const sp = spike.attributes.position;
  for (let i = 0; i < sp.count; i++) {
    const x = sp.getX(i), y = sp.getY(i), z = sp.getZ(i);
    const a = Math.atan2(z, x), t = y / 0.66;
    const k = (0.7 + 0.45 * Math.abs(Math.sin(a * 2.5 + y * 44))) * (1 + 0.2 * Math.sin(t * Math.PI));
    sp.setXYZ(i, x * k, y, z * k);
  }
  spike.translate(0, 0.5, 0);
  spike.computeVertexNormals();
  paint(spike, (c, x, y) => { const t = (y - 0.5) / 0.66; const s = 0.6 + 0.6 * t; c.setRGB(s, s, s * 1.03); });

  const parts = [];
  const stem = new THREE.CylinderGeometry(0.014, 0.022, 0.55, 4, 1);
  stem.translate(0, 0.275, 0);
  parts.push(stem);
  for (let k = 0; k < 7; k++) {
    const leaf = new THREE.PlaneGeometry(0.05, 0.22);
    leaf.translate(0, 0.11, 0);
    leaf.rotateX(1.15);
    leaf.rotateY((k / 7) * Math.PI * 2);
    leaf.translate(0, 0.14, 0);
    parts.push(leaf);
  }
  const stems = mergeGeometries(parts.map((g) => { g.deleteAttribute('uv'); return g.toNonIndexed(); }));
  return { spike, stems };
}

function buildLupines(count) {
  const { spike, stems } = lupineGeometries();
  const spikeMat = new THREE.MeshLambertMaterial({ vertexColors: true, emissive: col('#3a1a5a'), emissiveIntensity: 0.35 });
  addWind(spikeMat, { height: 1.12, amp: 0.12, baseShade: 0.8 });
  const stemMat = new THREE.MeshLambertMaterial({ color: '#4f7d3a', side: THREE.DoubleSide });
  addWind(stemMat, { height: 1.12, amp: 0.12, baseShade: 0.6 });
  const spikes = new THREE.InstancedMesh(spike, spikeMat, count);
  const stemMesh = new THREE.InstancedMesh(stems, stemMat, count);
  spikes.castShadow = true;

  const palettes = {
    purple: ['#6b45c9', '#7d52d8', '#8f62e3', '#a27bf0', '#5d3fb8'].map(col),
    pink: ['#e48bc4', '#f0a6d2', '#d36fae', '#f5c1e0'].map(col),
    pale: ['#d9c4f5', '#f3e6fb', '#c4a8ef'].map(col),
  };
  let n = 0;
  for (let k = 0; k < 340 && n < count; k++) {
    let cx, cz;
    if (k < 90) { // hug the path, especially in the foreground
      const [px, pz] = PATH[(rnd() * PATH.length * 0.75) | 0];
      const side = rnd() < 0.5 ? -1 : 1;
      cx = px + side * (3 + rnd() * 12); cz = pz + (rnd() - 0.5) * 8;
    } else {
      const r = 210 * Math.sqrt(rnd()), a = rnd() * Math.PI * 2;
      cx = Math.cos(a) * r; cz = Math.sin(a) * r;
    }
    const roll = rnd();
    const pal = roll < 0.6 ? palettes.purple : roll < 0.88 ? palettes.pink : palettes.pale;
    const spread = 2 + rnd() * 5, num = 15 + ((rnd() * 40) | 0);
    for (let f = 0; f < num && n < count; f++) {
      const x = cx + gauss() * spread, z = cz + gauss() * spread;
      const h = terrainHeight(x, z);
      if (!onLand(x, z, h) || pathDist(x, z) < 1.2) continue;
      const s = 0.65 + rnd() * 0.7;
      const rx = (rnd() - 0.5) * 0.2, ry = rnd() * 6.28, rz = (rnd() - 0.5) * 0.2;
      place(spikes, n, x, h - 0.05, z, rx, ry, rz, s, s, s);
      place(stemMesh, n, x, h - 0.05, z, rx, ry, rz, s, s, s);
      _c.copy(pal[(rnd() * pal.length) | 0]).multiplyScalar(0.9 + rnd() * 0.2);
      spikes.setColorAt(n, _c);
      n++;
    }
  }
  spikes.count = stemMesh.count = n;
  spikes.userData.max = stemMesh.userData.max = n;
  spikes.frustumCulled = stemMesh.frustumCulled = false;
  return [spikes, stemMesh];
}

function buildSmallFlowers(count) {
  const geo = new THREE.CircleGeometry(0.06, 7);
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, 0.38, 0);
  const mat = new THREE.MeshLambertMaterial({ emissive: col('#ffffff'), emissiveIntensity: 0.08 });
  addWind(mat, { height: 0.45, amp: 0.2, baseShade: 1.0 });
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  const palette = ['#fbf6ff', '#f7f1e6', '#f2d45c', '#f6c4dd', '#e9e2ff'].map(col);
  let n = 0, tries = 0;
  while (n < count && tries < count * 6) {
    tries++;
    const r = 210 * Math.sqrt(rnd()), a = rnd() * Math.PI * 2;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (fbm(x * 0.05 + 70, z * 0.05, 2) < 0.05) continue;
    const h = terrainHeight(x, z);
    if (!onLand(x, z, h) || pathDist(x, z) < 1) continue;
    const s = 0.7 + rnd() * 0.7;
    place(mesh, n, x, h, z, (rnd() - 0.5) * 0.5, 0, (rnd() - 0.5) * 0.5, s, s * (0.8 + rnd() * 0.6), s);
    mesh.setColorAt(n, palette[(rnd() * palette.length) | 0]);
    n++;
  }
  mesh.count = n; mesh.userData.max = n; mesh.frustumCulled = false;
  return mesh;
}

// ---------------------------------------------------------------- trees & rocks
function pineGeometry() {
  const parts = [];
  const trunk = new THREE.CylinderGeometry(0.22, 0.36, 2.4, 6);
  trunk.translate(0, 1.2, 0);
  parts.push(paint(trunk, (c) => c.set('#4b3527')));
  const dark = col('#1f3d2c'), light = col('#3d6a45');
  for (let k = 0; k < 5; k++) {
    const rad = 2.5 * (1 - k * 0.17), hgt = 3.0 - k * 0.2, base = 1.7 + k * 1.45;
    const cone = new THREE.ConeGeometry(rad, hgt, 9);
    cone.translate(0, base + hgt / 2, 0);
    parts.push(paint(cone, (c, x, y) => c.copy(dark).lerp(light, 0.15 * k + 0.35 * smoothstep(base, base + hgt, y))));
  }
  return mergeGeometries(parts.map((g) => g.toNonIndexed()));
}

function buildTrees(max) {
  const mesh = new THREE.InstancedMesh(pineGeometry(), new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }), max);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  // keep the classic view from the spawn point towards the lake & peaks open
  const ax = SPAWN.x, az = SPAWN.z, bx = LAKE.x, bz = LAKE.z - 40;
  const corridor = (x, z) => {
    const ex = bx - ax, ez = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez)));
    return Math.hypot(x - ax - ex * t, z - az - ez * t);
  };
  let n = 0, tries = 0;
  while (n < max && tries < 60000) {
    tries++;
    const r = 55 + rnd() * 300, a = rnd() * Math.PI * 2;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (lakeDist(x, z) < 1.35 || pathDist(x, z) < 7) continue;
    if (r < 150 && corridor(x, z) < 38) continue;
    const dens = fbm(x * 0.012 + 50, z * 0.012 - 20, 3);
    const p = smoothstep(140, 250, r) * 0.95 + 0.02 + dens * (r < 140 ? 0.25 : 0.7);
    if (rnd() > p) continue;
    const h = terrainHeight(x, z);
    if (h < 0.5) continue;
    const s = (0.7 + rnd() * 0.8) * (1 + smoothstep(150, 320, r) * 0.6);
    place(mesh, n, x, h - 0.3, z, 0, rnd() * 6.28, 0, s, s * (0.85 + rnd() * 0.35), s);
    const v = 0.75 + rnd() * 0.4;
    mesh.setColorAt(n, _c.setRGB(v, v * (0.95 + rnd() * 0.1), v));
    n++;
  }
  mesh.count = n;
  mesh.frustumCulled = false;
  return mesh;
}

function buildRocks(count) {
  const geo = new THREE.IcosahedronGeometry(1, 1);
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const k = 1 + 0.28 * noise2(x * 1.7 + y * 0.9, z * 1.7 - y);
    p.setXYZ(i, x * k, y * k * 0.62, z * k);
  }
  geo.computeVertexNormals();
  const mesh = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color: '#a096a8', flatShading: true }), count);
  mesh.castShadow = mesh.receiveShadow = true;
  let n = 0, tries = 0;
  while (n < count && tries < 20000) {
    tries++;
    let x, z;
    if (n < count * 0.55) { // scattered along the shore
      const a = rnd() * Math.PI * 2;
      const pts = lakeOutline(1.0 + rnd() * 0.3, 64);
      [x, z] = pts[(a / (Math.PI * 2) * 64) | 0];
    } else {
      const r = 220 * Math.sqrt(rnd()), a = rnd() * Math.PI * 2;
      x = Math.cos(a) * r; z = Math.sin(a) * r;
    }
    if (pathDist(x, z) < 2) continue;
    const h = terrainHeight(x, z);
    const s = 0.25 + Math.pow(rnd(), 2) * 1.8;
    place(mesh, n, x, h - s * 0.25, z, rnd() * 0.4, rnd() * 6.28, rnd() * 0.4, s * (0.8 + rnd() * 0.6), s, s * (0.8 + rnd() * 0.6));
    const v = 0.8 + rnd() * 0.35;
    mesh.setColorAt(n, _c.setRGB(v, v * 0.97, v));
    n++;
  }
  mesh.count = n;
  mesh.frustumCulled = false;
  return mesh;
}

// ---------------------------------------------------------------- floating pollen / fireflies
function buildPollen(count) {
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(count * 3), seed = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    pos.set([rnd() * 140, rnd() * 26, rnd() * 140], i * 3);
    seed[i] = rnd();
  }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: shared.uTime, uCenter: { value: new THREE.Vector3() }, uScale: { value: innerHeight } },
    vertexShader: /* glsl */ `
      uniform float uTime; uniform vec3 uCenter; uniform float uScale;
      attribute float aSeed; varying float vA;
      void main(){
        vec3 box = vec3(140.0, 26.0, 140.0);
        vec3 p = position;
        p.x += sin(uTime*0.3 + aSeed*10.0) * 2.0;
        p.y += sin(uTime*0.5 + aSeed*7.0) * 1.5;
        p.z += cos(uTime*0.27 + aSeed*5.0) * 2.0;
        vec3 c = uCenter + vec3(0.0, 8.0, 0.0);
        vec3 rel = mod(p - c + box*0.5, box) - box*0.5;
        vec4 mv = modelViewMatrix * vec4(c + rel, 1.0);
        vA = (0.45 + 0.55*sin(uTime*2.0 + aSeed*30.0)) * (1.0 - smoothstep(0.3, 0.5, max(abs(rel.x)/box.x, abs(rel.z)/box.z)));
        gl_PointSize = (0.5 + aSeed) * uScale * 0.12 / -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      varying float vA;
      void main(){
        float d = length(gl_PointCoord - 0.5);
        float a = smoothstep(0.5, 0.0, d);
        gl_FragColor = vec4(vec3(1.6, 1.25, 1.0) * a * a * vA, 1.0);
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  return pts;
}

// ---------------------------------------------------------------- assemble
export function createWorld(renderer, scene) {
  scene.fog = new THREE.Fog('#d7a9cf', 90, 1700);
  scene.background = new THREE.Color('#d7a9cf');

  const skyMat = makeSkyMaterial();
  const sky = new THREE.Mesh(new THREE.SphereGeometry(2400, 48, 24), skyMat);
  sky.renderOrder = -1;
  scene.add(sky);

  // image-based light from the sky so PBR characters pick up the dusk colours
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.add(new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), skyMat));
  const envRT = pmrem.fromScene(envScene, 0.04);
  scene.environment = envRT.texture;
  scene.environmentIntensity = 0.55;
  pmrem.dispose();

  const hemi = new THREE.HemisphereLight('#c9b0f5', '#4a6a3c', 1.25);
  const sun = new THREE.DirectionalLight('#ffc2a8', 2.4);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -70, right: 70, top: 70, bottom: -70, near: 10, far: 420 });
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.04;
  scene.add(hemi, sun, sun.target);

  scene.add(buildTerrain());
  scene.add(buildMountains());
  const grass = buildGrass(200000);
  const [lupines, stems] = buildLupines(9000);
  const daisies = buildSmallFlowers(14000);
  scene.add(grass, lupines, stems, daisies, buildTrees(1700), buildRocks(140));
  const pollen = buildPollen(700);
  scene.add(pollen);

  const lake = buildLake(renderer);
  scene.add(lake);
  // skip the dense grass inside the reflection pass — it's barely visible there and costs a lot
  const reflectHidden = [grass, daisies];
  const origBefore = lake.onBeforeRender;
  lake.onBeforeRender = function (r, s, c) {
    reflectHidden.forEach((o) => (o.visible = false));
    origBefore.call(this, r, s, c);
    reflectHidden.forEach((o) => (o.visible = true));
  };

  const density = [lupines, stems, daisies];

  return {
    sun,
    setDensity(f) {
      for (const m of density) m.count = Math.floor(m.userData.max * f);
      grass.geometry.instanceCount = Math.floor(grass.userData.max * f);
    },
    resize(w, h) {
      const pr = renderer.getPixelRatio();
      lake.getRenderTarget().setSize(Math.round(w * pr * 0.5), Math.round(h * pr * 0.5));
      pollen.material.uniforms.uScale.value = h * pr;
    },
    update(t, playerPos, camera) {
      shared.uTime.value = t;
      shared.uPlayer.value.copy(playerPos);
      grass.userData.field.uCenter.value.set(playerPos.x, playerPos.z);
      lake.material.uniforms.uTime.value = t;
      lake.material.uniforms.uPlayer.value.copy(playerPos);
      pollen.material.uniforms.uCenter.value.copy(playerPos);
      sky.position.copy(camera.position);
      // shadows follow the player
      sun.target.position.copy(playerPos);
      sun.position.copy(playerPos).addScaledVector(SUN_DIR, 200);
    },
  };
}
