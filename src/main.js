import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { createWorld, SPAWN } from './world.js';
import { Character, SLOTS } from './character.js';
import { Input } from './input.js';
import { Player, CameraRig } from './player.js';
import { groundHeight } from './terrain.js';

const $ = (id) => document.getElementById(id);
const canvas = $('c');

// ---------------------------------------------------------------- renderer
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 3200);

const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
const composer = new EffectComposer(renderer, rt);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.28, 0.55, 0.82);
composer.addPass(bloom);
composer.addPass(new OutputPass());

// ---------------------------------------------------------------- UI helpers
let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

// tiny IndexedDB store so an uploaded character survives reloads
const idb = () => new Promise((res, rej) => {
  const r = indexedDB.open('meadowsim', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('files');
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
async function store(mode, fn) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction('files', mode);
    const req = fn(tx.objectStore('files'));
    tx.oncomplete = () => res(req && req.result);
    tx.onerror = () => rej(tx.error);
  });
}
const saveUpload = (buf, name) => store('readwrite', (s) => s.put({ buf, name }, 'character')).catch(() => {});
const loadUpload = () => store('readonly', (s) => s.get('character')).catch(() => null);
const clearUpload = () => store('readwrite', (s) => s.delete('character')).catch(() => {});

const SETTINGS_KEY = 'meadowsim.character';
const prefs = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
const savePrefs = () => localStorage.setItem(SETTINGS_KEY, JSON.stringify(prefs));

// ---------------------------------------------------------------- boot
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));

async function boot() {
  await nextFrame();
  const world = createWorld(renderer, scene, camera);
  const character = new Character(scene);
  const player = new Player(SPAWN);
  const rig = new CameraRig(camera);
  const input = new Input(canvas);
  if (import.meta.env.DEV) window.__meadow = { character, player, rig, scene };

  // ---- controls wiring
  input.bindJoystick($('joystick'), document.querySelector('#joystick .knob'));
  document.querySelectorAll('#pad button').forEach((b) => input.bindButton(b, b.dataset.action));
  input.onSprintChange = (on) => document.querySelector('#pad .sprint').classList.toggle('on', on);
  addEventListener('gamepadconnected', (e) => toast(`🎮 Controller connected: ${e.gamepad.id.split('(')[0].trim()}`));
  addEventListener('gamepaddisconnected', () => toast('Controller disconnected'));

  // ---- character settings
  const applyPrefs = () => {
    const p = prefs[character.name] || {};
    character.sizeMul = p.size ?? 1;
    character.yawOffset = p.yaw ?? 0;
    if (p.map && character.clips.length) Object.assign(character.map, p.map);
    character.layout();
    $('set-size').value = character.sizeMul;
    $('char-name').textContent = character.name;
    renderAnimSlots();
  };
  const myPrefs = () => (prefs[character.name] ||= {});

  function renderAnimSlots() {
    const box = $('anim-slots');
    box.innerHTML = '';
    const clips = character.clips;
    if (!clips.length) {
      $('anim-note').textContent = character.wings.length || character.tail
        ? 'No animation clips in this model — wings, tail and gallop are animated procedurally.'
        : 'No animation clips in this model — it bobs and leans procedurally.';
      return;
    }
    $('anim-note').textContent = `${clips.length} clip${clips.length > 1 ? 's' : ''} found. Match them to moves:`;
    for (const [slot, label] of SLOTS) {
      const row = document.createElement('label');
      row.textContent = label;
      const sel = document.createElement('select');
      sel.innerHTML = `<option value="-1">— auto —</option>` + clips.map((c, i) => `<option value="${i}">${c.name || 'clip ' + i}</option>`).join('');
      sel.value = String(character.map[slot] ?? -1);
      sel.onchange = () => {
        character.setClip(slot, +sel.value);
        (myPrefs().map ||= {})[slot] = +sel.value;
        savePrefs();
      };
      row.appendChild(sel);
      box.appendChild(row);
    }
  }

  $('set-size').oninput = (e) => { character.sizeMul = +e.target.value; character.layout(); myPrefs().size = character.sizeMul; savePrefs(); };
  $('set-turn').onclick = () => { character.yawOffset = (character.yawOffset + Math.PI) % (Math.PI * 2); character.layout(); myPrefs().yaw = character.yawOffset; savePrefs(); };
  $('set-reset').onclick = async () => { await clearUpload(); character.usePlaceholder(); applyPrefs(); toast('Back to the meadow sprite'); };
  $('set-density').oninput = (e) => world.setDensity(+e.target.value);
  $('btn-settings').onclick = () => { $('settings').hidden = !$('settings').hidden; };
  const help = $('help');
  $('btn-help').onclick = () => help.classList.toggle('hide');
  $('help-close').onclick = () => help.classList.add('hide');
  setTimeout(() => help.classList.add('hide'), 12000);
  addEventListener('keydown', (e) => { if (e.code === 'KeyH') help.classList.toggle('hide'); });

  // ---- loading characters
  async function loadBuffer(buf, name, persist) {
    try {
      await character.parse(buf, name);
      applyPrefs();
      if (persist) saveUpload(buf, name);
      toast(`✨ ${name} has entered the meadow`);
      return true;
    } catch (err) {
      console.error(err);
      toast(`Couldn't load ${name}: ${err.message || err}`, 5000);
      return false;
    }
  }
  const prettyName = (f) => f.replace(/\.(glb|gltf)$/i, '').replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  const loadFile = async (file) => loadBuffer(await file.arrayBuffer(), prettyName(file.name), true);

  $('btn-load').onclick = () => $('file').click();
  $('file').onchange = (e) => { const f = e.target.files[0]; if (f) loadFile(f); e.target.value = ''; };
  let dragDepth = 0;
  addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; $('drop').hidden = false; });
  addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('drop').hidden = true; } });
  addEventListener('dragover', (e) => e.preventDefault());
  addEventListener('drop', (e) => {
    e.preventDefault(); dragDepth = 0; $('drop').hidden = true;
    const f = [...e.dataTransfer.files].find((x) => /\.(glb|gltf)$/i.test(x.name));
    if (f) loadFile(f); else toast('Please drop a .glb file');
  });

  // Startup: last uploaded character → public/models/character.glb → built-in sprite
  $('loading-text').textContent = 'Waking your character…';
  let loaded = false;
  const saved = await loadUpload();
  if (saved && saved.buf) loaded = await loadBuffer(saved.buf, saved.name, false);
  if (!loaded) {
    try {
      const res = await fetch('models/character.glb');
      const buf = res.ok ? await res.arrayBuffer() : null;
      const magic = buf && new TextDecoder().decode(new Uint8Array(buf, 0, 4));
      if (magic === 'glTF') loaded = await loadBuffer(buf, 'Chibi White Pegasus Pony', false);
    } catch { /* no bundled model */ }
  }
  if (!loaded) applyPrefs();

  // ---- resize
  function resize() {
    const w = innerWidth, h = innerHeight;
    renderer.setSize(w, h);
    composer.setSize(w, h);
    bloom.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    world.resize(w, h);
  }
  addEventListener('resize', resize);
  resize();

  // ---- loop
  const timer = new THREE.Timer();
  timer.connect(document);
  let t = 0, hudTimer = 0, lastMode = '';
  const lblJump = $('lbl-jump'), lblFly = $('lbl-fly'), modeEl = $('mode'), altEl = $('alt'), padInd = $('pad-ind');
  renderer.setAnimationLoop(() => {
    timer.update();
    const dt = Math.min(timer.getDelta(), 0.05);
    t += dt;
    const inp = input.poll(dt);
    player.update(dt, inp, rig.yaw);
    character.update(dt, player);
    rig.update(dt, player, inp, character.height);
    world.update(t, player.pos, camera);

    if (player.mode !== lastMode) {
      lastMode = player.mode;
      lblJump.textContent = player.mode === 'fly' ? 'Up' : 'Jump';
      lblFly.textContent = player.mode === 'fly' ? 'Land' : 'Fly';
    }
    if ((hudTimer -= dt) <= 0) {
      hudTimer = 0.15;
      modeEl.textContent = player.label;
      altEl.textContent = `${Math.max(0, player.pos.y - groundHeight(player.pos.x, player.pos.z)).toFixed(0)} m`;
      padInd.hidden = !inp.gamepad;
    }

    renderer.shadowMap.needsUpdate = true;
    composer.render();
  });

  $('loading').classList.add('done');
  setTimeout(() => $('loading').remove(), 1000);
}

boot().catch((err) => {
  console.error(err);
  $('loading-text').textContent = `Something went wrong: ${err.message}`;
});
