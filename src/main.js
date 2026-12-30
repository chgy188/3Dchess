// 象棋·战场 — main game module
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { createPiece, buildBattlefield, heightAt, updateFlag, setOutlineWidth, SK, MAT, PAL, labelTexture, NAMES } from './models.js';
import { Sfx } from './audio.js';
import { HybridTransport, newRoomCode, normalizeRoomCode, errorText } from './net.js';
import { createBoard2D } from './board2d.js';

const XQ = window.XQ, AIlib = window.XQAI;
const { Position, mvFrom, mvTo, RED, BLACK } = XQ;
const $ = (s) => document.querySelector(s);
const isMobile = matchMedia('(pointer: coarse)').matches || innerWidth < 760;
const params = new URLSearchParams(location.search);

// ============ renderer / scene ============
const canvas = $('#c');
// WebGL detection: fall back to the 2D Canvas board when WebGL2 is unavailable, the renderer throws, or ?renderer=2d
let renderer = null, fallbackReason = '';
if (params.get('renderer') === '2d') fallbackReason = 'param';
else {
  try {
    const probe = document.createElement('canvas');
    if (!probe.getContext('webgl2')) throw new Error('no webgl2');
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  } catch (e) { console.warn('WebGL unavailable, using 2D board:', e && e.message); renderer = null; fallbackReason = 'nowebgl'; }
}
const MODE2D = !renderer;
const DPR = Math.min(devicePixelRatio || 1, isMobile ? 1.75 : 2);
if (renderer) {
  renderer.setPixelRatio(DPR); SK.uDpr.value = DPR;
  renderer.setSize(innerWidth, innerHeight);
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
}
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(38, innerWidth / innerHeight, 0.1, 200);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true; controls.dampingFactor = 0.08; controls.minDistance = 6; controls.maxDistance = 20;
controls.maxPolarAngle = 1.05; controls.minPolarAngle = 0.0; controls.enablePan = true; controls.screenSpacePanning = false; controls.panSpeed = 0.6;
controls.target.set(0, 0, 0.4);
const rt = new THREE.WebGLRenderTarget(innerWidth * DPR, innerHeight * DPR, { type: THREE.HalfFloatType, samples: 4 });
const composer = renderer ? new EffectComposer(renderer, rt) : null;
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.35, 0.5, 1.15);
if (composer) { composer.addPass(new RenderPass(scene, camera)); composer.addPass(bloom); composer.addPass(new OutputPass()); }

const hemi = new THREE.HemisphereLight('#e8f0ff', '#b39a72', 1.1); scene.add(hemi);
const sun = new THREE.DirectionalLight('#fff1d6', 2.4); sun.castShadow = true;
sun.shadow.mapSize.set(isMobile ? 1024 : 2048, isMobile ? 1024 : 2048); const sc = sun.shadow.camera; sc.left = -7.5; sc.right = 7.5; sc.top = 7.5; sc.bottom = -7.5; sc.near = 1; sc.far = 40;
sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.025; sun.shadow.radius = 5.5;
scene.add(sun, sun.target);
// cold rim/back light: opposite the sun, camera-side, so metal edges and silhouettes separate from the
// sand. Cheap (no shadow) but it is what makes the PBR pieces read as three-dimensional.
const rim = new THREE.DirectionalLight('#9fc4ff', 0.35); rim.position.set(-8, 7, -11); scene.add(rim);
// slimmer ink outline: at 0.0105 the hull swallowed the PBR shading and pushed the pieces back to flat toon
setOutlineWidth(0.008);
const field = MODE2D ? null : buildBattlefield(scene);

// ============ lighting presets ============
function gradTex(top, bottom, stars) {
  const c = document.createElement('canvas'); c.width = 16; c.height = 256; const x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, 0, 256); g.addColorStop(0, top); g.addColorStop(1, bottom); x.fillStyle = g; x.fillRect(0, 0, 16, 256);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const PRESETS = {
  morning: { name: '晨光', bg: ['#a9cbe0', '#efe6d2'], hemi: ['#eef4ff', '#b49c74', 1.15], sun: ['#fff0d2', 2.5, [-7, 13, 9]], fire: 0.6, water: 1.0, bloom: 0.28, exp: 1.0, fog: '#e7e0cf', env: 0.42, rim: 0.22, rimC: '#a8c8ff' },
  dusk: { name: '黄昏', bg: ['#f0a066', '#5d4468'], hemi: ['#ffc8a0', '#4a3450', 0.8], sun: ['#ff9248', 2.4, [10, 5.5, -3]], fire: 2.5, water: 0.85, bloom: 0.45, exp: 1.05, fog: '#b97a66', env: 0.4, rim: 0.3, rimC: '#7f9fe0' },
  night: { name: '夜战', bg: ['#0b1222', '#22314a'], hemi: ['#5a70a0', '#181218', 0.5], sun: ['#a9bcff', 0.75, [6, 12, -7]], fire: 6, water: 0.5, bloom: 0.9, exp: 1.15, fog: '#121a2a', env: 0.3, rim: 0.42, rimC: '#6f8fd0' },
};
// ---- IBL: a tinted sky sphere + a bright quad where the sun is, run through PMREM, cached per preset ----
// Terrain keeps the toon look; this only feeds MAT.unit (pieces), so their metal and lacquer pick up a
// believable sky/ground reflection instead of reading flat.
const pmrem = renderer ? new THREE.PMREMGenerator(renderer) : null;
const envCache = new Map();
function envFor(p, key) {
  if (!pmrem) return null;
  if (envCache.has(key)) return envCache.get(key);
  const s = new THREE.Scene();
  const sky = new THREE.Mesh(new THREE.SphereGeometry(24, 24, 16),
    new THREE.MeshBasicMaterial({ map: gradTex(p.bg[0], p.bg[1]), side: THREE.BackSide, toneMapped: false }));
  s.add(sky);
  const glow = new THREE.Mesh(new THREE.CircleGeometry(4.5, 20),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(p.sun[0]).multiplyScalar(2.2), toneMapped: false }));
  glow.position.set(...p.sun[2]).setLength(18); glow.lookAt(0, 0, 0); s.add(glow);
  const bounce = new THREE.Mesh(new THREE.CircleGeometry(9, 24),
    new THREE.MeshBasicMaterial({ color: '#cbb083', toneMapped: false }));
  bounce.position.y = -6; bounce.rotation.x = Math.PI / 2; s.add(bounce);
  const tex = pmrem.fromScene(s, 0.03).texture;
  s.traverse((o) => { o.geometry && o.geometry.dispose(); if (o.material) { o.material.map && o.material.map.dispose(); o.material.dispose(); } });
  envCache.set(key, tex); return tex;
}
const view = { light: localStorage.getItem('xqbf-light') || 'morning', sketch: false, mode2d: false, labels: false, side: RED };
function applyLight() {
  const p = PRESETS[view.light] || PRESETS.morning;
  if (MODE2D) { document.body.dataset.light = 'morning'; return; }
  if (view.sketch) {
    scene.background = new THREE.Color('#f5f3ec'); hemi.color.set('#ffffff'); hemi.groundColor.set('#d8d4ca'); hemi.intensity = 1.25;
    // standard-material pieces read brighter than toon under the same lights; keep them in the hatch band
    sun.color.set('#ffffff'); sun.intensity = 2.0; sun.position.set(-6, 13, 8); renderer.toneMapping = THREE.NoToneMapping; bloom.enabled = false;
    scene.environment = null; rim.intensity = 0;
    field.lights.forEach((l) => (l.intensity = 0)); field.colorOnly.forEach((o) => (o.visible = false)); field.water.uniforms.uLight.value = 1;
    field.riverText.material.color.setRGB(0.12, 0.1, 0.08); scene.fog = null;
  } else {
    scene.background = gradTex(p.bg[0], p.bg[1]); hemi.color.set(p.hemi[0]); hemi.groundColor.set(p.hemi[1]); hemi.intensity = p.hemi[2];
    sun.color.set(p.sun[0]); sun.intensity = p.sun[1]; sun.position.set(...p.sun[2]); renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = p.exp;
    bloom.enabled = true; bloom.strength = p.bloom; field.lights.forEach((l) => (l.intensity = p.fire)); field.colorOnly.forEach((o) => (o.visible = true));
    const env = envFor(p, view.light);
    if (env) { scene.environment = env; scene.environmentIntensity = p.env; }
    rim.color.set(p.rimC); rim.intensity = p.rim;
    field.water.uniforms.uLight.value = p.water; field.riverText.material.color.setRGB(1, 1, 1);
    scene.fog = new THREE.Fog(p.fog, 40, 175); // picks up the foothills first, then hauls the far ring into the haze
  }
  SK.uSketch.value = view.sketch ? 1 : 0;
  MAT.outline.color.set(view.sketch ? '#1c1712' : view.light === 'night' ? '#0c0a10' : '#2a1a10');
  $('#btnLight').textContent = '光照·' + p.name; $('#btnSketch').classList.toggle('on', view.sketch);
  document.body.dataset.light = view.sketch ? 'sketch' : view.light;
}

// ============ time / tweens ============
let simTime = 0, timeScale = 1; const tweens = new Set();
const ease = { linear: (k) => k, inOut: (k) => (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2), out: (k) => 1 - Math.pow(1 - k, 3), in: (k) => k * k * k, outBack: (k) => { const c1 = 1.7, c3 = c1 + 1; return 1 + c3 * Math.pow(k - 1, 3) + c1 * Math.pow(k - 1, 2); } };
function tween(dur, fn, e = ease.inOut) { return new Promise((res) => { tweens.add({ t0: simTime, dur: Math.max(dur, 0.0001), fn, e, res }); }); }
const wait = (s) => tween(s, () => { });
function updateTweens() { for (const tw of tweens) { const k = Math.min(1, (simTime - tw.t0) / tw.dur); tw.fn(tw.e(k), k); if (k >= 1) { tweens.delete(tw); tw.res(); } } }
const events = { pauseOn: null };
function emitEvent(name) { if (events.pauseOn === name) { timeScale = 0; events.paused = name; } }

// ============ FX: debris + dust ============
const FX = (() => {
  const N = 160, dGeo = new THREE.BoxGeometry(0.06, 0.04, 0.05);
  const debris = new THREE.InstancedMesh(dGeo, new THREE.MeshToonMaterial({ gradientMap: MAT.toon.gradientMap }), N); debris.instanceMatrix.setUsage(THREE.DynamicDrawUsage); debris.castShadow = true; debris.frustumCulled = false; scene.add(debris);
  const dd = Array.from({ length: N }, () => ({ life: 0, p: new THREE.Vector3(), v: new THREE.Vector3(), r: new THREE.Vector3(), w: new THREE.Vector3(), s: 1 }));
  const col = new THREE.Color(); for (let i = 0; i < N; i++) debris.setColorAt(i, col.set('#888'));
  const M = 400, pos = new Float32Array(M * 3), size = new Float32Array(M), alpha = new Float32Array(M), color = new Float32Array(M * 3);
  const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.BufferAttribute(pos, 3)); pg.setAttribute('aSize', new THREE.BufferAttribute(size, 1)); pg.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1)); pg.setAttribute('aColor', new THREE.BufferAttribute(color, 3));
  const pm = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: { uScale: { value: innerHeight * DPR * 0.5 } },
    vertexShader: 'attribute float aSize; attribute float aAlpha; attribute vec3 aColor; varying float vA; varying vec3 vC; uniform float uScale; void main(){ vA=aAlpha; vC=aColor; vec4 mv=modelViewMatrix*vec4(position,1.0); gl_PointSize = aSize*uScale/ -mv.z; gl_Position=projectionMatrix*mv; }',
    fragmentShader: 'varying float vA; varying vec3 vC; void main(){ vec2 d=gl_PointCoord-0.5; float r=length(d); if(r>0.5) discard; float a=smoothstep(0.5,0.1,r)*vA; gl_FragColor=vec4(vC,a); }' });
  const pts = new THREE.Points(pg, pm); pts.frustumCulled = false; pts.renderOrder = 5; scene.add(pts);
  const pd = Array.from({ length: M }, () => ({ life: 0, max: 1, p: new THREE.Vector3(), v: new THREE.Vector3(), s0: 0.2, s1: 0.6, a: 0.6, c: new THREE.Color() }));
  let di = 0, pi = 0; const dummy = new THREE.Object3D();
  return {
    pm,
    burst(at, colors, n = 24, speed = 2.2, up = 2.5) {
      for (let k = 0; k < n; k++) {
        const d = dd[di]; di = (di + 1) % N; d.life = 1.6 + Math.random() * 0.6; d.p.copy(at).add(new THREE.Vector3((Math.random() - 0.5) * 0.3, Math.random() * 0.3, (Math.random() - 0.5) * 0.3));
        const a = Math.random() * Math.PI * 2, s = speed * (0.4 + Math.random() * 0.8); d.v.set(Math.cos(a) * s, up * (0.5 + Math.random()), Math.sin(a) * s);
        d.r.set(Math.random() * 6, Math.random() * 6, Math.random() * 6); d.w.set(Math.random() * 12 - 6, Math.random() * 12 - 6, Math.random() * 12 - 6); d.s = 0.6 + Math.random() * 1.1;
        debris.setColorAt((di + N - 1) % N, col.set(view.sketch ? (Math.random() < 0.5 ? '#f2f0ea' : '#3a332c') : colors[k % colors.length]));
      }
      debris.instanceColor.needsUpdate = true;
    },
    dust(at, n = 20, spread = 0.6, color = '#c9b48a', s1 = 0.9, rise = 0.6, life = 1.4) {
      for (let k = 0; k < n; k++) {
        const d = pd[pi]; pi = (pi + 1) % M; d.life = d.max = life * (0.6 + Math.random() * 0.6);
        d.p.copy(at).add(new THREE.Vector3((Math.random() - 0.5) * spread * 0.4, Math.random() * 0.1, (Math.random() - 0.5) * spread * 0.4));
        const a = Math.random() * Math.PI * 2; d.v.set(Math.cos(a) * spread, rise * (0.3 + Math.random()), Math.sin(a) * spread);
        d.s0 = 0.15 + Math.random() * 0.15; d.s1 = s1 * (0.6 + Math.random() * 0.6); d.a = 0.55 + Math.random() * 0.3; d.c.set(view.sketch ? '#b9b4aa' : color);
      }
    },
    update(dt) {
      for (let i = 0; i < N; i++) {
        const d = dd[i];
        if (d.life > 0) { d.life -= dt; d.v.y -= 9.8 * dt; d.p.addScaledVector(d.v, dt); const gy = heightAt(d.p.x, d.p.z) + 0.02; if (d.p.y < gy) { d.p.y = gy; d.v.multiplyScalar(0.45); d.v.y = Math.abs(d.v.y) * 0.3; d.w.multiplyScalar(0.6); } d.r.addScaledVector(d.w, dt); }
        dummy.position.copy(d.p); dummy.rotation.set(d.r.x, d.r.y, d.r.z); dummy.scale.setScalar(d.life > 0 ? d.s * Math.min(1, d.life * 2) : 0); dummy.updateMatrix(); debris.setMatrixAt(i, dummy.matrix);
      }
      debris.instanceMatrix.needsUpdate = true;
      for (let i = 0; i < M; i++) {
        const d = pd[i];
        if (d.life > 0) { d.life -= dt; d.v.multiplyScalar(1 - 1.8 * dt); d.p.addScaledVector(d.v, dt); const k = 1 - d.life / d.max; size[i] = d.s0 + (d.s1 - d.s0) * Math.sqrt(k); alpha[i] = d.a * (1 - k) * Math.min(1, k * 8); }
        else { alpha[i] = 0; size[i] = 0; }
        pos[i * 3] = d.p.x; pos[i * 3 + 1] = d.p.y; pos[i * 3 + 2] = d.p.z; color[i * 3] = d.c.r; color[i * 3 + 1] = d.c.g; color[i * 3 + 2] = d.c.b;
      }
      pg.attributes.position.needsUpdate = pg.attributes.aSize.needsUpdate = pg.attributes.aAlpha.needsUpdate = pg.attributes.aColor.needsUpdate = true;
    },
  };
})();
let shake = 0; const shakeOff = new THREE.Vector3();

// ============ markers ============
const ringGeo = new THREE.RingGeometry(0.3, 0.38, 32); ringGeo.rotateX(-Math.PI / 2);
const dotGeo = new THREE.CircleGeometry(0.1, 20); dotGeo.rotateX(-Math.PI / 2);
const mkMat = (c) => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.9, depthWrite: false });
const hintMove = new THREE.InstancedMesh(dotGeo, mkMat(new THREE.Color(2.2, 1.7, 0.5)), 20); hintMove.renderOrder = 3; hintMove.count = 0; scene.add(hintMove);
const hintCap = new THREE.InstancedMesh(new THREE.RingGeometry(0.42, 0.5, 36).rotateX(-Math.PI / 2), mkMat(new THREE.Color(3, 0.35, 0.2)), 20); hintCap.renderOrder = 3; hintCap.count = 0; scene.add(hintCap);
const selRing = new THREE.Mesh(new THREE.RingGeometry(0.43, 0.52, 40).rotateX(-Math.PI / 2), mkMat(new THREE.Color(2.4, 1.9, 0.6))); selRing.visible = false; selRing.renderOrder = 3; scene.add(selRing);
const lastMk = [0, 1].map(() => { const m = new THREE.Mesh(new THREE.RingGeometry(0.44, 0.48, 4, 1, Math.PI / 4).rotateX(-Math.PI / 2), mkMat(new THREE.Color(0.9, 0.55, 0.15))); m.visible = false; m.renderOrder = 2; scene.add(m); return m; });
const checkGlow = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.72, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: new THREE.Color(2.6, 0.12, 0.06), transparent: true, opacity: 0.85, depthWrite: false })); checkGlow.visible = false;
const checkLight = new THREE.PointLight('#ff3018', 0, 3.5, 1.5); scene.add(checkLight); checkGlow.renderOrder = 4; scene.add(checkGlow);
const hintArrow = new THREE.Group(); scene.add(hintArrow);

// ============ pieces ============
const sqPos = (sq, y = 0) => new THREE.Vector3((sq % 9) - 4, y, ((sq / 9) | 0) - 4.5);
const _qTmp = new THREE.Quaternion(), _eTmp = new THREE.Euler(); // idle head turn scratch (no allocation per frame)
let pieces = new Array(90).fill(null);
const allPieces = new Set();
function spawn(code, sq) {
  const p = createPiece(code); p.sq = sq; const v = sqPos(sq); p.root.position.set(v.x, heightAt(v.x, v.z), v.z);
  p.baseYaw = p.side > 0 ? 0 : Math.PI;
  p.baseScale = p.holder.scale.x; p.baseY = p.holder.position.y;
  p.root.userData.piece = p; p.hit.userData.piece = p; scene.add(p.root); allPieces.add(p);
  p.label = new THREE.Sprite(new THREE.SpriteMaterial({ map: labelTexture(p.side, NAMES[p.side][p.type]), depthTest: false, transparent: true })); p.label.scale.set(0.62, 0.62, 1); p.label.position.y = 1.0; p.label.renderOrder = 10; p.label.visible = view.labels; p.root.add(p.label);
  p.idle = Math.random() * 6;
  return p;
}
function removePiece(p) { scene.remove(p.root); allPieces.delete(p); p.root.traverse((o) => { if (o.userData.fadeMat) o.material.dispose(); }); }
function setupPieces() {
  if (MODE2D) { board2d.reset(); return; }
  for (const p of [...allPieces]) removePiece(p);
  clearBodies();
  pieces = new Array(90).fill(null);
  for (let s = 0; s < 90; s++) { const c = game.pos.board[s]; if (c) pieces[s] = spawn(c, s); }
}
// diff-sync visuals to the position (used by undo / load / network sync)
async function syncPieces(animated = true) {
  if (MODE2D) return board2d.sync(animated);
  clearBodies(); // undo / load / net sync rebuild the position: bodies on the sand would no longer match it
  const want = game.pos.board, next = new Array(90).fill(null), pool = [];
  for (let s = 0; s < 90; s++) { const p = pieces[s]; if (!p) continue; if (want[s] === p.code) next[s] = p; else pool.push(p); }
  const jobs = [];
  for (let s = 0; s < 90; s++) {
    if (!want[s] || next[s]) continue;
    const i = pool.findIndex((p) => p.code === want[s]);
    if (i >= 0) { const p = pool.splice(i, 1)[0]; next[s] = p; p.sq = s; const to = sqPos(s); if (animated) { const from = p.root.position.clone(); jobs.push(tween(0.35, (k) => { p.root.position.lerpVectors(from, to, k); p.root.position.y = heightAt(p.root.position.x, p.root.position.z) + Math.sin(k * Math.PI) * 0.4; })); } else p.root.position.set(to.x, heightAt(to.x, to.z), to.z); }
    else { const p = spawn(want[s], s); next[s] = p; if (animated) { p.root.scale.setScalar(0.01); jobs.push(tween(0.35, (k) => p.root.scale.setScalar(Math.max(0.01, k)), ease.outBack)); } }
  }
  for (const p of pool) { if (animated) jobs.push(fadeOut(p, 0.3).then(() => removePiece(p))); else removePiece(p); }
  pieces = next;
  for (const p of allPieces) { p.holder.rotation.set(0, p.baseYaw, 0); p.root.rotation.set(0, 0, 0); }
  await Promise.all(jobs);
}
function setFade(p, a) {
  p.root.traverse((o) => {
    if (!o.isMesh || o === p.hit) return;
    if (!o.userData.fadeMat) { o.material = o.material.clone(); o.material.transparent = true; o.userData.fadeMat = true; if (o.material.onBeforeCompile) { /* keep sketch patch */ } }
    o.material.opacity = a; o.castShadow = a > 0.5;
  });
}
function fadeOut(p, dur) { return tween(dur, (k) => setFade(p, 1 - k)); }

// ============ corpses & blood ============
// A captured piece is not faded out any more: it topples, slides off the square and stays on the sand in a pool
// of blood. Corpses live outside `allPieces` (so no idle breathing, no selection glow, no hit proxy) and are swept
// away by any position rebuild (new game / undo / net sync).
const corpses = [], bloods = [];
let bloodTex = null;
function bloodTexture() {
  if (bloodTex) return bloodTex;
  const S = 128, c = document.createElement('canvas'); c.width = c.height = S; const x = c.getContext('2d');
  x.clearRect(0, 0, S, S);
  const blob = (cx, cy, r, a) => { x.fillStyle = 'rgba(96,10,10,' + a + ')'; x.beginPath(); x.ellipse(cx, cy, r, r * (0.72 + Math.random() * 0.3), Math.random() * 3, 0, Math.PI * 2); x.fill(); };
  for (let i = 0; i < 30; i++) { const ang = Math.random() * Math.PI * 2, rad = Math.pow(Math.random(), 1.6) * 46; blob(64 + Math.cos(ang) * rad, 64 + Math.sin(ang) * rad * 0.85, 9 + Math.random() * 16, 0.55 + Math.random() * 0.35); }
  for (let i = 0; i < 22; i++) { const ang = Math.random() * Math.PI * 2, rad = 40 + Math.random() * 26; blob(64 + Math.cos(ang) * rad, 64 + Math.sin(ang) * rad * 0.85, 1.5 + Math.random() * 4, 0.35 + Math.random() * 0.4); }
  x.fillStyle = 'rgba(48,6,6,0.75)'; x.beginPath(); x.ellipse(64, 64, 22, 18, 0.4, 0, Math.PI * 2); x.fill(); // thick centre
  bloodTex = new THREE.CanvasTexture(c); bloodTex.colorSpace = THREE.SRGBColorSpace;
  return bloodTex;
}
function spawnBlood(at, scale = 1) {
  const g = new THREE.PlaneGeometry(0.88 * scale, 0.88 * scale); g.rotateX(-Math.PI / 2);
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map: bloodTexture(), transparent: true, depthWrite: false, opacity: 0 }));
  m.position.set(at.x, heightAt(at.x, at.z) + 0.008, at.z); m.rotation.y = Math.random() * Math.PI * 2; m.renderOrder = 3;
  scene.add(m); bloods.push(m);
  tween(0.55, (k) => { m.material.opacity = 0.96 * k; }, ease.out);
  return m;
}
function clearBodies() {
  captureCineAbort(); // the board is about to jump (undo / load / net sync): drop any near-field shot
  for (const p of allPieces) if (p.brace) { p.brace = null; poseReset(p); p.holder.rotation.y = p.baseYaw; } // and any raised guard
  for (const v of corpses) { scene.remove(v.root); v.root.traverse((o) => { if (o.userData.fadeMat) o.material.dispose(); }); }
  corpses.length = 0;
  for (const b of bloods) { scene.remove(b); b.geometry.dispose(); b.material.dispose(); }
  bloods.length = 0;
}

// ============ piece animation ============
const yawTo = (dx, dz) => Math.atan2(-dx, -dz);
function angDiff(a, b) { let d = b - a; while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2; return d; }
function turn(p, yaw, dur = 0.18) { const a0 = p.holder.rotation.y, d = angDiff(a0, yaw); if (Math.abs(d) < 0.01) return Promise.resolve(); return tween(dur * Math.min(1.6, 0.5 + Math.abs(d) / 2), (k) => (p.holder.rotation.y = a0 + d * k)); }
function poseReset(p) {
  const P = p.parts, R = p.rest || {};
  const legRest = (n, d) => { if (P[n]) P[n].rotation.x = R[n] != null ? R[n] : d; };
  legRest('legL', 0); legRest('legR', 0); legRest('shinL', -0.85); legRest('shinR', -0.85);
  legRest('footL', 0); legRest('footR', 0);
  if (P.legs && R.legs) P.legs.forEach((l, i) => (l.rotation.x = R.legs[i] != null ? R.legs[i] : 0));
  if (P.upper) { P.upper.position.y = R.upperY != null ? R.upperY : 0.24; P.upper.rotation.set(R.upperX != null ? R.upperX : 0, R.upperRy || 0, R.upperRz || 0); }
  if (P.armL && R.armL != null) P.armL.rotation.x = R.armL;
  if (P.armR && R.armR != null) P.armR.rotation.x = R.armR;
  if (P.ele) { P.ele.rotation.x = 0; P.ele.position.y = 0; }
  if (P.mount) { P.mount.rotation.x = 0; P.mount.position.y = 0; }
  if (P.cape) P.cape.rotation.x = R.cape != null ? R.cape : 0.12;
  const s = p.baseScale || p.holder.scale.x;
  p.holder.position.set(0, p.baseY, 0); p.holder.scale.set(s, s, s); p.holder.rotation.set(0, p.holder.rotation.y, 0);
}
// ============ victim braces ============
// A piece that is about to be taken does not stand there waiting to die. As soon as the capture starts it squares
// up to the attacker: turns to face him, gives a little ground, brings its weapon up across the body and rocks on
// the back foot, trembling harder the longer the attacker takes to arrive. KillPiece() releases the guard at the
// instant of impact and the existing flinch → topple takes over from there.
// The pose is written every frame (not from a tween) so it can be released in the middle of its own arc.
// Per-piece-type guard cover: [rotation.x delta, jitter amplitude]. Humanoids bring their weapon up, riders rein
// the horse back and lift the halberd, the elephant rears and throws its trunk up, the chariot/trebuchet rock on
// their wheels while the crew ducks in, and the general plants the token. Every key is optional — bracePose only
// touches parts the piece actually has, so one table covers all seven silhouettes.
const BRACE_FX = {
  armR: [-0.8, 0.05], weapon: [0.22, 0.03], token: [0.12, 0.02], upper: [-0.1, 0.05],
  rider: [-0.06, 0.02], mount: [0.14, 0.015], neck: [-0.18, 0.03],
  ele: [-0.1, 0.012], trunk: [-0.24, 0.05], howdah: [-0.02, 0.008],
  cart: [0.14, 0.02], ballista: [-0.14, 0.025], archer: [0.3, 0.04],
  frame: [0.12, 0.02], arm: [-0.18, 0.03], cw: [-0.12, 0.02],
};
// what the loser throws at the attacker on each fend-off beat, on top of the held guard: the pike/sabre snaps
// forward, the horse tosses its head, the elephant swings its trunk, the crews lean out. Same rule as above —
// missing parts are simply skipped.
const FEND_FX = {
  armR: -0.34, weapon: -0.26, trunk: 0.2, neck: 0.12, rider: 0.05,
  archer: -0.16, ballista: 0.08, cw: -0.12, frame: 0.05, ele: 0.05,
};
const BRACE_KEYS = Object.keys(BRACE_FX);
function braceStart(v, dir) {
  if (!v || !v.holder || !v.parts || v.brace) return;
  const P = v.parts, b = { t0: simTime, ph: Math.random() * 6.28, yaw0: v.holder.rotation.y, yaw: yawTo(-dir.x, -dir.z), a: {}, hz0: v.holder.position.z, hx0: v.holder.rotation.x, hx0x: v.holder.position.x };
  for (const n of BRACE_KEYS) if (P[n]) b.a[n] = { x: P[n].rotation.x, z: P[n].rotation.z };
  // show the articulated rig, not the merged static copy: the guard lives on the arm/weapon/mount pivots, and the
  // parked copy is a fossilised bake — leaving it up is exactly what made the loser look frozen (it did not move)
  if (v.articulate) v.articulate(true);
  v.brace = b;
}
function bracePose(p) {
  const b = p.brace, P = p.parts, bt = simTime - b.t0;
  const sq = ease.out(Math.min(1, bt / 0.26));      // square up
  const j = Math.sin(bt * 7.4 + b.ph), j2 = Math.sin(bt * 3.1 + b.ph * 2);
  const press = ease.out(Math.min(1, bt / 0.42));    // settle into the guard
  const tremble = 0.45 + 0.55 * Math.min(1, bt / 1.2); // and shiver harder the longer it has to hold
  // fend-off beats: a guard that merely holds still reads as a statue, so every ~1.15 s the loser throws the guard
  // out at the attacker and takes it back — that is the "still fighting" the eye is looking for between the blows.
  const beat = (bt * 0.87 + b.ph * 0.16) % 1, hold = bt > 0.42 ? 1 : 0;
  const fend = (0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, beat / 0.62))) * hold;
  // whole-body lean away from the blow, before any part-specific cover: this is what makes every silhouette —
  // horse, tower, trebuchet, elephant, general — read as resisting even where it has no arms to raise
  p.holder.rotation.x = b.hx0 - (0.09 + 0.04 * Math.sin(bt * 2.3 + b.ph)) * press + j2 * 0.012 * tremble;
  p.holder.rotation.y = b.yaw0 + angDiff(b.yaw0, b.yaw) * sq + (j2 * 0.03 + fend * 0.1) * tremble;
  for (const n of BRACE_KEYS) {
    const part = P[n], a = b.a[n]; if (!part || !a) continue;
    const [dx, jit] = BRACE_FX[n], fd = FEND_FX[n] || 0;
    part.rotation.x = a.x + dx * press + fd * fend * tremble + j * jit * tremble;
  }
  if (P.upper && b.a.upper) P.upper.rotation.z = b.a.upper.z + j2 * 0.06 * tremble - fend * 0.05;
  // give ground down the file, then lean back in on each fend-off; sideways weight shuffles the whole time
  p.holder.position.z = b.hz0 + (0.05 + j2 * 0.012) * press - fend * 0.045 * tremble;
  p.holder.position.x = b.hx0x + Math.sin(bt * 1.7 + b.ph) * 0.014 * press;
}
function braceStop(v) {
  if (!v || !v.brace) return Promise.resolve();
  const b = v.brace; v.brace = null;                 // stop the per-frame writer first, then blend the guard away
  const P = v.parts, cur = {}, tgt = {};
  for (const n of BRACE_KEYS) if (P[n] && b.a[n]) { cur[n] = [P[n].rotation.x, P[n].rotation.z]; tgt[n] = b.a[n]; }
  const hz = v.holder.position.z, hz0 = b.hz0, hx = v.holder.rotation.x, hxx = v.holder.position.x;
  return tween(0.09, (k) => {
    for (const n in cur) { P[n].rotation.x = cur[n][0] + (tgt[n].x - cur[n][0]) * k; P[n].rotation.z = cur[n][1] + (tgt[n].z - cur[n][1]) * k; }
    v.holder.position.z = hz + (hz0 - hz) * k;
    v.holder.position.x = hxx + (b.hx0x - hxx) * k;
    v.holder.rotation.x = hx + (b.hx0 - hx) * k;
  }, ease.out).then(() => { if (v.articulate) v.articulate(false); }); // the guard is down: back to the parked copy
}
// weight: dip and lean back before setting off, so the move starts from a loaded stance
function anticipate(p, dur = 0.12) {
  const up = p.parts.upper, y0 = up ? up.position.y : 0;
  return tween(dur, (k) => {
    const f = k < 0.85 ? ease.out(k / 0.85) : (1 - k) / 0.15;
    p.holder.position.z = 0.05 * f; p.holder.position.y = p.baseY - 0.022 * f;
    if (up) { up.position.y = y0 - 0.018 * f; up.rotation.x = -0.14 * f; }
  }, ease.linear).then(() => { p.holder.position.z = 0; if (up) up.rotation.x = 0; });
}
// weight: compress on the landing frame, then rebound — rides the holder so the disc stays planted
function land(p, amt = 0.055) {
  const s = p.baseScale || p.holder.scale.x;
  return tween(0.18, (k) => { const a = Math.sin(k * Math.PI) * (1 - k * 0.5); p.holder.scale.set(s, s * (1 - amt * a), s); }, ease.linear);
}
function gait(p, phase, amp = 1) { // procedural locomotion per unit type
  const P = p.parts, s = Math.sin(phase), c = Math.cos(phase);
  if (P.legs) { // quadrupeds
    const fast = p.type === 4 || p.type === 5; const L = P.legs;
    if (fast) { L[0].rotation.x = s * 0.7 * amp; L[1].rotation.x = Math.sin(phase + 0.6) * 0.7 * amp; L[2].rotation.x = -Math.sin(phase + 0.3) * 0.7 * amp; L[3].rotation.x = -Math.sin(phase + 0.9) * 0.7 * amp; }
    else { L[0].rotation.x = s * 0.35 * amp; L[3].rotation.x = s * 0.35 * amp; L[1].rotation.x = -s * 0.35 * amp; L[2].rotation.x = -s * 0.35 * amp; }
    if (P.mount) { P.mount.position.y = Math.abs(c) * 0.04 * amp; P.mount.rotation.x = s * 0.06 * amp; }
    if (P.horse && p.type === 5) P.horse.position.y = Math.abs(c) * 0.03 * amp;
    if (P.ele) P.ele.position.y = Math.abs(s) * 0.02 * amp;
    p.holder.position.y = p.baseY + Math.abs(c) * 0.006 * amp;
  }
  if (P.legL && p.type !== 4) {
    const R = p.rest || {};
    if (p.type === 7 || p.type === 2) { // 兵/卒, 仕/士: full walk cycle — hip swing, knee lift, counter-rotating arms
      const stride = (p.type === 7 ? 0.68 : 0.5) * amp, lift = 0.58 * amp; // 兵/卒 take longer, flatter steps out of the crouch
      const thL = R.legL || 0, thR = R.legR || 0, knL = R.shinL != null ? R.shinL : -0.85, knR = R.shinR != null ? R.shinR : -0.85;
      P.legL.rotation.x = thL + s * stride; P.legR.rotation.x = thR - s * stride;
      // the knee only folds while its leg is swinging through (cos > 0 for L), and straightens at the plant
      if (P.shinL) P.shinL.rotation.x = knL - Math.max(0, c) * lift;
      if (P.shinR) P.shinR.rotation.x = knR - Math.max(0, -c) * lift;
      // ankles: cancel the accumulated thigh + shin angle so the sole stays level, plus a heel-lift push-off
      if (P.footL) P.footL.rotation.x = -(P.legL.rotation.x + (P.shinL ? P.shinL.rotation.x : 0)) + Math.max(0, s) * 0.3 * amp;
      if (P.footR) P.footR.rotation.x = -(P.legR.rotation.x + (P.shinR ? P.shinR.rotation.x : 0)) + Math.max(0, -s) * 0.3 * amp;
      if (P.upper) {
        P.upper.position.y = (R.upperY != null ? R.upperY : 0.24) + Math.abs(c) * 0.011 * amp;
        P.upper.rotation.x = (R.upperX != null ? R.upperX : 0) + 0.045 * amp; // chest tips into the stride
        P.upper.rotation.y = (R.upperRy || 0) + s * 0.09 * amp;                 // shoulders counter-rotate against the hips
        P.upper.rotation.z = (R.upperRz || 0) - s * 0.028 * amp;
      }
      if (P.armL) P.armL.rotation.x = (R.armL || 0) - s * 0.42 * amp;
      if (P.armR) P.armR.rotation.x = (R.armR || 0) + s * 0.1 * amp;
      if (P.cape) P.cape.rotation.x = (R.cape != null ? R.cape : 0.12) + s * 0.05 * amp - Math.abs(c) * 0.02 * amp;
      p.holder.position.y = p.baseY + Math.abs(c) * 0.013 * amp; // body rises over the planted leg, twice per cycle
      p.holder.rotation.z = s * 0.018 * amp;
      return;
    }
    P.legL.rotation.x = (R.legL || 0) + s * 0.55 * amp; P.legR.rotation.x = (R.legR || 0) - s * 0.55 * amp;
    if (P.upper) P.upper.position.y = (R.upperY != null ? R.upperY : 0.24) + Math.abs(c) * 0.012 * amp;
    if (P.armL) P.armL.rotation.x = (R.armL || 0) - s * 0.35 * amp;
    p.holder.position.y = p.baseY + Math.abs(c) * 0.011 * amp; // step bob: the body rises over the planted leg
  }
  if (P.wheels) P.wheels.forEach((w) => (w.rotation.x = -phase * 0.9));
  if (P.cape) P.cape.rotation.x = (p.rest && p.rest.cape != null ? p.rest.cape : 0.12) + s * 0.05 * amp - Math.abs(c) * 0.02 * amp; // secondary motion
}
function travel(p, to, dur, opts = {}) { // move root from current to `to` (Vector3) with gait
  const from = p.root.position.clone(), dist = from.distanceTo(to), rate = opts.rate || (p.type === 4 ? 16 : p.type === 3 ? 7 : p.type === 5 || p.type === 6 ? 12 : 11);
  const walker = opts.arc ? false : (p.type === 7 || p.type === 2); // 兵/卒 and 仕/士 plant their feet audibly
  let steps = -1;
  const body = () => tween(dur, (k, raw) => {
    p.root.position.lerpVectors(from, to, k);
    const g = heightAt(p.root.position.x, p.root.position.z);
    p.root.position.y = g + (opts.arc ? Math.sin(k * Math.PI) * opts.arc : 0);
    const phase = raw * dist * (walker ? 8.6 : rate);
    gait(p, phase, opts.arc ? 0.4 : 1);
    if (walker) { // one footfall per half cycle, and the tween clock keeps them in step with the legs
      const n = Math.floor(phase / Math.PI);
      if (n !== steps) { if (steps >= 0) sfx.play('step', 0); steps = n; }
    }
  }, opts.ease || ease.inOut);
  return (opts.pre === false ? body() : anticipate(p, opts.pre || 0.12).then(body))
    .then(() => poseReset(p))
    .then(() => (opts.land === false || opts.arc ? null : land(p, p.type >= 5 ? 0.035 : 0.06)));
}
function moveDur(p, dist) { const base = { 1: 0.5, 2: 0.55, 3: 0.75, 4: 0.55, 5: 0.32, 6: 0.42, 7: 0.5 }[p.type]; const k = p.type === 2 || p.type === 7 ? 0.2 : p.type === 5 ? 0.11 : p.type === 4 ? 0.12 : 0.16; return Math.min(1.7, base + dist * k); }
function playMoveSound(p) { const t = p.type; sfx.play(t === 4 ? 'hoof' : t === 5 ? 'roll' : t === 6 ? 'roll' : t === 3 ? 'stomp' : 'step'); if (t === 5) sfx.play('hoof'); }

// The general passes the order: turns to the piece that is about to move, raises the command token and shouts. The
// `ready` half (turn + token raised + shout) is awaited before the piece sets off; the wave itself runs alongside the
// move, so a move costs ~0.4 s of ceremony instead of the whole gesture.
function commandOrder(p) {
  if (p.type === 1) { sfx.play('order'); return null; }
  if (MODE2D) { sfx.play('order'); return null; }
  const gen = [...allPieces].find((q) => q.type === 1 && q.side === p.side);
  if (!gen) { sfx.play('order'); return null; }
  const yaw = yawTo(p.root.position.x - gen.root.position.x, p.root.position.z - gen.root.position.z);
  // the arm is an idle sub-mesh on the parked copy, not the articulated rig, so the gesture drives that group and
  // parks the idle writer for its duration (`ordering`) — otherwise the two fight over the same quaternion
  const A = gen.idleParts && gen.idleParts.armR, q0 = gen.idleRestQ && gen.idleRestQ.armR;
  if (A) gen.ordering = true;
  const raise = (k) => A.quaternion.copy(q0).multiply(_qTmp.setFromEuler(_eTmp.set(2.3 * k, 0, 0)));
  const ready = turn(gen, yaw, 0.14).then(() => {
    sfx.play('order');
    return A ? tween(0.24, (k) => raise(ease.out(k)), ease.out) : null;
  });
  const done = ready.then(async () => {
    try {
      if (!allPieces.has(gen) || !A) return;
      for (let i = 0; i < 2; i++) await tween(0.17, (k) => A.quaternion.copy(q0).multiply(_qTmp.setFromEuler(_eTmp.set(2.3 - Math.sin(k * Math.PI) * 0.28, 0, Math.sin(k * Math.PI) * (i ? -0.55 : 0.55)))));
      await tween(0.2, (k) => raise(1 - ease.in(k)));
      A.quaternion.copy(q0);
      await turn(gen, gen.baseYaw, 0.16);
    } finally { if (A) { A.quaternion.copy(q0); gen.ordering = false; } }
  });
  return { ready, done };
}

async function killPiece(v, dir, strong = 1) {
  if (!v) return;
  await braceStop(v); // the guard comes down a beat before the flinch, so the hit lands on a piece that was resisting
  // flinch first: the victim takes the hit before it goes down, which reads as contact rather than a cut
  const v0 = v.root.position.clone();
  await tween(0.09, (k) => { v.holder.rotation.x = -0.22 * k; v.root.position.copy(v0).addScaledVector(dir, 0.05 * k); }, ease.out);
  const P = v.side > 0 ? PAL.red : PAL.black; const at = v.root.position.clone().add(new THREE.Vector3(0, 0.35, 0));
  FX.burst(at, [P.main, P.trim, P.dark, '#8d5c32', '#6c7078'], Math.round(18 * strong), 1.6 * strong, 2.2 * strong);
  FX.dust(v.root.position.clone(), 16, 0.7, '#cbb58a', 1.0);
  // the victim's own cry: men scream, horses whinny, the elephant trumpets
  const vt = Math.abs(v.type);
  sfx.play('horn', 0.02); // the horn answers the drum on contact, so the kill lands on a charge cue
  sfx.play(vt === 3 ? 'trumpet' : vt === 4 ? 'neigh' : 'scream', 0.03);
  sfx.play('fall', 0.05);
  const axis = new THREE.Vector3(-dir.z, 0, dir.x).normalize(); const q0 = v.root.quaternion.clone(); const y0 = v.root.position.y;
  const v1 = v.root.position.clone();
  // topple and slide clear of the square (the attacker walks onto it), always toward the middle of the board so a
  // piece killed on the rim doesn't end up half off the battlefield
  const side = new THREE.Vector3(-dir.z, 0, dir.x).normalize();
  const toward = new THREE.Vector3().subVectors(new THREE.Vector3(0, 0, 0), v1).setY(0);
  const roll = side.dot(toward) < 0 ? -0.3 : 0.3;
  await tween(0.9, (k) => {
    const q = new THREE.Quaternion().setFromAxisAngle(axis, -ease.out(Math.min(1, k * 1.6)) * 1.5);
    v.root.quaternion.copy(q0).premultiply(q);
    v.root.position.copy(v1).addScaledVector(dir, 0.1 * k).addScaledVector(side, roll * ease.out(k));
    v.root.position.y = y0 - Math.max(0, k - 0.55) * 0.16; // settles onto the sand, doesn't sink through it
  }, ease.linear);
  captureCineRelease(); // the loser is down: start handing the view back while the attacker takes the square
  // blood: a pool on the square where it fell (so it reads as 血泊 under the body) plus a spray of the same colour
  const big = { 1: 0.95, 2: 0.85, 3: 1.55, 4: 1.2, 5: 1.35, 6: 1.15, 7: 0.8 }[Math.abs(v.type)] || 1;
  spawnBlood(v.root.position.clone(), big * 1.1); // the pool spread under the body itself
  spawnBlood(v1.clone().addScaledVector(dir, -0.3), big * 0.65); // and a smaller one back on the square it was taken from
  FX.burst(v1.clone().add(new THREE.Vector3(0, 0.2, 0)), ['#7a0d0d', '#5c0808', '#8f1414'], 14, 1.1, 1.4);
  // the body stays: it is out of the game state, out of allPieces (no idle, no picking) but still in the scene,
  // lying in its blood for a beat before it sinks away (the blood stays on the sand)
  if (v.hit && v.hit.parent) v.hit.parent.remove(v.hit);
  v.label.visible = false;
  allPieces.delete(v); corpses.push(v);
  sinkCorpse(v);
}
// lie in the pool for `delay` seconds, then fade out and leave the scene. Runs detached from the move chain, so a
// capture doesn't stall the game for three seconds; abort safely if clearBodies() swept the body already.
function sinkCorpse(v, delay = 2.4) {
  (async () => {
    await tween(delay, () => {});
    if (!corpses.includes(v)) return;
    await fadeOut(v, 0.9);
    if (!corpses.includes(v)) return;
    removePiece(v);
    const i = corpses.indexOf(v); if (i >= 0) corpses.splice(i, 1);
  })();
}

async function animateMove(m, info) {
  if (MODE2D) return board2d.animate(m);
  const f = mvFrom(m), t = mvTo(m), p = pieces[f], victim = pieces[t];
  if (!p) return;
  pieces[f] = null; pieces[t] = p; p.sq = t;
  p.articulate(true);
  const ord = commandOrder(p);
  try { if (ord) await ord.ready; await animateMoveInner(p, victim, f, t); } finally { poseReset(p); p.holder.rotation.y = p.baseYaw; p.articulate(false); if (victim && victim.brace) braceStop(victim); }
  if (ord) ord.done.catch(() => {}); // the wave finishes on its own: the mover no longer waits for the ceremony's tail
}
async function animateMoveInner(p, victim, f, t) {
  const from = sqPos(f), to = sqPos(t), d = to.clone().sub(from), dist = d.length(), dir = d.clone().normalize();
  const fwd = p.baseYaw, face = yawTo(d.x, d.z);
  if (!victim) {
    await turn(p, face); playMoveSound(p);
    await travel(p, to, moveDur(p, dist), { arc: p.type === 4 ? 0.3 : 0 });
    await turn(p, fwd);
    sfx.play('drum');
    return;
  }
  // ----- captures -----
  // the camera goes in while the attacker closes the distance (started, not awaited: the piece must not wait
  // for the rig), killPiece() brings it back out once the loser is on the sand
  captureCineStart(from, to, dir, victim);
  braceStart(victim, dir); // the loser squares up and braces while the attacker closes — not stood still waiting
  sfx.play('horn'); sfx.play('drumcall', 0.05); // 号角 + 战鼓三通 ride under every capture, whatever the attacker is
  if (p.type === 6) { await trebuchetShot(p, victim, from, to, dir, dist, face); }
  else if (p.type === 5) { // chariot: ballista volley at range, then rolls onto the taken square
    await turn(p, face); sfx.play('roll'); sfx.play('hoof');
    const bal = p.parts.ballista, b0 = bal ? bal.rotation.x : 0;
    const wind = (a) => { if (bal) bal.rotation.x = b0 + a; };
    await tween(0.2, (k) => { wind(0.16 * k); p.holder.position.z = 0.05 * k; }, ease.out); // draw back
    const muzzle = new THREE.Vector3(), shots = [];
    for (let i = 0; i < 3; i++) {
      if (bal) { p.parts.ballista.updateMatrixWorld(true); bal.getWorldPosition(muzzle); } else p.holder.getWorldPosition(muzzle);
      const from = muzzle.clone().addScaledVector(dir, 0.18); from.y += 0.16; // out past the parapet, off the rampart
      const aim = to.clone().add(new THREE.Vector3((i - 1) * 0.05, 0.42 - i * 0.07, (i - 1) * 0.04));
      sfx.play('arrow'); sfx.play('twang', 0); if (i === 0) emitEvent('projectile-mid'); // 嗖 + the bow's twang under it
      shots.push(arrowShot(from, aim, 0.42 + from.distanceTo(aim) * 0.045));
      await tween(0.09, (k) => wind(0.16 - 0.16 * k), ease.in);   // recoil snap of the bow arms
      await tween(0.07, () => {});                                 // beats between bolts
    }
    await Promise.all(shots);
    wind(0);
    sfx.play('thrust'); sfx.play('clash'); sfx.play('drumhit'); shake = Math.max(shake, 0.05); emitEvent('impact');
    FX.dust(to.clone().setY(heightAt(to.x, to.z) + 0.05), 12, 0.9);
    const kill = killPiece(victim, dir, 1.0);
    await travel(p, to, 0.32);
    await kill; await turn(p, fwd);
  } else if (p.type === 4) { // cavalry: gallop in, rear up, then cut down from the saddle
    await turn(p, face); sfx.play('hoof');
    const mid = to.clone().addScaledVector(dir, -1.0);
    await travel(p, mid, Math.max(0.3, (dist - 1.0) * 0.13 + 0.2));
    const A = p.parts.armR, W = p.parts.weapon, M = p.parts.mount;
    const a0 = A ? A.rotation.x : 0, w0 = W ? W.rotation.x : 0;
    const hi = () => { if (A) A.rotation.x = a0 - 1.75; if (W) W.rotation.x = w0 - 0.5; };
    hi(); // sabre up out of the sheath while the horse closes the gap
    sfx.play('whoosh');
    await travel(p, to.clone().addScaledVector(dir, -0.42), 0.34, { arc: 0.16 }); // last bound, front legs off the sand
    if (M) M.rotation.x = -0.22; // horse reared for the stroke
    await tween(0.16, (k) => { if (A) A.rotation.x = a0 - 1.75 + 2.9 * ease.out(k); if (W) W.rotation.x = w0 - 0.5 + 0.5 * k; }, ease.in);
    sfx.play('clash'); sfx.play('thrust'); sfx.play('drumhit'); shake = Math.max(shake, 0.06);
    FX.burst(to.clone().add(new THREE.Vector3(0, 0.4, 0)), ['#c9cfd8', '#8d949e'], 12, 1.2, 1.6);
    emitEvent('impact');
    const kill = killPiece(victim, dir, 1.05);
    if (M) M.rotation.x = 0;
    await tween(0.16, (k) => { if (A) A.rotation.x = a0 + 1.15 * (1 - k); if (W) W.rotation.x = w0; }, ease.out); // follow-through
    await travel(p, to, 0.26); await kill;
    await turn(p, fwd);
  } else if (p.type === 3) { // elephant stomp
    await turn(p, face); sfx.play('stomp');
    await travel(p, to.clone().addScaledVector(dir, -0.62), moveDur(p, dist - 0.62));
    const E = p.parts.ele; sfx.play('stomp');
    await tween(0.35, (k) => { E.rotation.x = 0.45 * k; E.position.y = 0.12 * k; }, ease.out);
    await tween(0.14, (k) => { E.rotation.x = 0.45 * (1 - k); E.position.y = 0.12 * (1 - k); }, ease.in);
    sfx.play('crash'); sfx.play('drumhit'); FX.dust(to.clone(), 26, 1.2, '#c8b07e', 1.2); shake = Math.max(shake, 0.18); emitEvent('impact');
    const kill = killPiece(victim, dir, 1.1);
    await travel(p, to, 0.45); await kill; await turn(p, fwd);
  } else { // soldiers / guards / general: close in, then trade blows — the last one is the kill
    await turn(p, face); playMoveSound(p);
    await travel(p, to.clone().addScaledVector(dir, -0.5), moveDur(p, Math.max(0.2, dist - 0.5)));
    const A = p.parts.armR, W = p.parts.weapon; const a0 = A ? A.rotation.x : 0, w0 = W ? W.rotation.x : 0;
    const up = p.parts.upper, uz = up ? up.position.z : 0;
    const rounds = p.type === 7 ? 3 : p.type === 2 ? 2 : 1; // 兵/卒 3 exchanges, 仕/士 2, 将/帅 one clean stroke
    for (let i = 0; i < rounds; i++) {
      const last = i === rounds - 1;
      if (p.type === 7) { // spear: draw back, lunge; each parried lunge is answered a beat later
        sfx.play('thrust');
        await tween(0.1, (k) => { if (A) A.rotation.x = a0 - 1.2 * k; if (W) W.rotation.x = w0 - 1.2 * k; if (up) up.position.z = uz - 0.05 * k; }, ease.out);
        await tween(0.09, (k) => { if (A) A.rotation.x = a0 - 1.2 + 1.45 * k; if (W) W.rotation.x = w0 - 1.2 + 1.45 * k; if (up) up.position.z = uz - 0.05 + 0.11 * k; }, ease.in);
      } else { // sword: wind up over the shoulder, cut down
        await tween(0.12, (k) => { if (A) A.rotation.x = a0 - (2.6 + a0) * k; }, ease.out);
        await tween(0.1, (k) => { if (A) A.rotation.x = -2.6 + 2.9 * k; }, ease.in);
      }
      if (last) {
        sfx.play('clash'); sfx.play('thrust'); sfx.play('drumhit'); shake = Math.max(shake, 0.04);
        FX.burst(to.clone().add(new THREE.Vector3(0, 0.32, 0)), ['#c9cfd8', '#8d949e', '#7a0d0d'], 10, 1.0, 1.3);
        emitEvent('impact');
        const kill = killPiece(victim, dir);
        await tween(0.2, (k) => { if (A) A.rotation.x = a0 - (1 - k) * 0.9; if (W) W.rotation.x = w0 + (1 - k) * 0.9; if (up) up.position.z = uz - (1 - k) * 0.06; }, ease.out);
        await kill;
      } else { // a parried blow: steel on steel, then reset for the next exchange
        sfx.play('clash'); FX.burst(to.clone().add(new THREE.Vector3(0, 0.35, 0)), ['#e6eaf0', '#b9c0ca'], 8, 0.9, 1.4);
        await tween(0.13, (k) => { if (A) A.rotation.x = a0 - (1 - k) * 0.55; if (W) W.rotation.x = w0; if (up) up.position.z = uz - (1 - k) * 0.05; }, ease.out);
        await tween(0.05, () => {});
      }
    }
    if (A) A.rotation.x = a0; if (W) W.rotation.x = w0; if (up) up.position.z = uz;
    await travel(p, to, 0.3); await turn(p, fwd);
  }
  sfx.play('drum');
}

const projectile = (() => { const g = new THREE.Group(); const m = new THREE.Mesh(new THREE.DodecahedronGeometry(0.12, 0), new THREE.MeshToonMaterial({ color: '#8f8a80', gradientMap: MAT.toon.gradientMap, emissive: new THREE.Color('#ff5a10'), emissiveIntensity: 0.0 })); m.castShadow = true; const o = new THREE.Mesh(new THREE.DodecahedronGeometry(0.14, 0), MAT.outline); const fire = new THREE.Mesh(new THREE.SphereGeometry(0.15, 10, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(3.5, 1.2, 0.25), transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending })); fire.userData.fire = true; g.add(m, o, fire); g.visible = false; scene.add(g); return g; })();

// ---------- bolts (车 fires the ballista instead of ramming) ----------
// small pooled arrow meshes flying +Z, oriented by lookAt(); no outline hull (they are 3 cm wide on screen)
const arrowProto = (() => {
  const shaft = new THREE.CylinderGeometry(0.007, 0.007, 0.36, 5); shaft.rotateX(Math.PI / 2);
  const head = new THREE.ConeGeometry(0.019, 0.07, 4); head.rotateX(Math.PI / 2); head.translate(0, 0, 0.215);
  const fl = new THREE.BoxGeometry(0.002, 0.016, 0.07);
  const mat = new THREE.MeshToonMaterial({ color: '#8d6a3e', gradientMap: MAT.toon.gradientMap });
  const steel = new THREE.MeshToonMaterial({ color: '#b8bcc4', gradientMap: MAT.toon.gradientMap });
  const fletch = new THREE.MeshToonMaterial({ color: '#c0532c', gradientMap: MAT.toon.gradientMap });
  const g = new THREE.Group();
  const s = new THREE.Mesh(shaft, mat), h = new THREE.Mesh(head, steel), f1 = new THREE.Mesh(fl, fletch), f2 = new THREE.Mesh(fl, fletch);
  f1.position.set(0, 0.012, -0.15); f2.position.set(0, -0.012, -0.15); f2.rotation.z = Math.PI / 2;
  s.castShadow = true; g.add(s, h, f1, f2); g.visible = false; scene.add(g); return g;
})();
const arrows = [];
function arrowShot(a, b, dur) {
  let ar = arrows.find((x) => !x.userData.busy);
  if (!ar) { ar = arrowProto.clone(true); ar.visible = false; scene.add(ar); arrows.push(ar); }
  ar.userData.busy = true; ar.visible = true; ar.position.copy(a);
  const apex = 0.06 + a.distanceTo(b) * 0.05, d = new THREE.Vector3();
  return tween(dur, (k) => {
    ar.position.lerpVectors(a, b, k); ar.position.y = a.y + (b.y - a.y) * k + 4 * apex * k * (1 - k);
    d.copy(b).sub(ar.position); ar.lookAt(ar.position.clone().add(d.normalize()));
  }, ease.linear).then(() => { ar.visible = false; ar.userData.busy = false; });
}
async function trebuchetShot(p, victim, from, to, dir, dist, face) {
  const P = p.parts, arm = P.arm, cw = P.cw, sling = P.sling; const r0 = arm.rotation.x;
  await turn(p, face, 0.3);
  sfx.play('thunk');
  const setArm = (a) => { arm.rotation.x = a; cw.rotation.x = -a; sling.rotation.x = -a + Math.sin(a * 3) * 0.2; };
  let released = false;
  const release = () => {
    released = true; sling.children.forEach((c) => (c.visible = false)); sling.visible = true;
    const sp = new THREE.Vector3(); sling.getWorldPosition(sp);
    flyStone(sp, to.clone().add(new THREE.Vector3(0, 0.35, 0)), dist, dir, victim);
  };
  let flight;
  const flyStone = (a, b, dd, dv, v) => {
    sfx.play('whoosh'); projectile.visible = true; projectile.position.copy(a);
    const apex = Math.max(a.y, b.y) + 1.3 + dd * 0.16, dur = 0.85 + dd * 0.06;
    let puff = 0;
    flight = tween(dur, (k) => {
      projectile.position.lerpVectors(a, b, k); projectile.position.y = a.y + (b.y - a.y) * k + 4 * (apex - Math.max(a.y, b.y)) * k * (1 - k);
      projectile.rotation.x += 0.25; projectile.rotation.z += 0.17;
      if (k - puff > 0.025) { puff = k; FX.dust(projectile.position.clone(), 2, 0.08, view.light === 'night' ? '#ffb070' : '#bdb3a2', 0.7, 0.05, 1.3); }
      projectile.children[2].visible = !view.sketch; projectile.children[2].scale.setScalar(1 + Math.sin(k * 60) * 0.15);
      if (k > 0.5 && !flight.mid) { flight.mid = true; emitEvent('projectile-mid'); }
    }, ease.linear).then(() => {
      projectile.visible = false; sfx.play('crash'); shake = Math.max(shake, 0.3);
      FX.burst(b.clone(), ['#9a958c', '#7d786e', '#5f5a52'], 26, 2.4, 3.2); FX.dust(b.clone().setY(heightAt(b.x, b.z) + 0.05), 34, 1.5, '#c8b385', 1.5, 0.9, 1.8);
      emitEvent('impact');
      return killPiece(v, dv, 1.4);
    });
  };
  await tween(0.6, (k) => { setArm(r0 + (-2.15 - r0) * k); if (!released && arm.rotation.x < -1.0) release(); }, ease.in);
  if (!released) release();
  sfx.play('thunk');
  await tween(0.25, (k) => setArm(-2.15 + 0.25 * Math.sin(k * Math.PI)), ease.linear);
  await flight;
  // reload & roll forward
  const reset = tween(0.7, (k) => setArm(-2.15 + (r0 + 2.15) * k)).then(() => sling.children.forEach((c) => (c.visible = true)));
  sfx.play('roll');
  await travel(p, to, moveDur(p, dist));
  await reset; await turn(p, p.baseYaw);
}

// ============ game state ============
const sfx = new Sfx();
const game = {
  pos: new Position(), mode: 'local', human: { 1: true, '-1': true }, aiLevel: 'medium', notes: [], result: null, busy: false,
  selected: -1, targets: [], chain: Promise.resolve(), clocks: { 1: 0, '-1': 0 }, aiPending: 0,
  net: null, netRole: null, mySide: RED, hostSide: RED, room: null,
};
const LV_NAME = { easy: '易', medium: '中', hard: '难' };
function sideName(s) { return s > 0 ? '红方' : '黑方'; }
function canControl(side) {
  if (game.result) return false;
  if (game.mode === 'online') return side === game.mySide && game.net && game.net.connected;
  return !!game.human[side];
}

function newGame(opts = {}) {
  cancelAI();
  game.pos = opts.pos || new Position();
  game.notes = rebuildNotes(game.pos); game.result = null; game.clocks = { 1: 0, '-1': 0 };
  clearSelection(); setupPieces(); updateLastMove(); updateCheck(); refreshHUD(); hideBanner();
  saveLocal();
  orientCamera(true);
  maybeAI();
}
function rebuildNotes(pos) { // replay to build Chinese notation list
  const p = new Position(pos.startFen); const out = [];
  for (const h of pos.hist) { out.push({ txt: p.notation(h.m), side: p.side }); p.makeMove(h.m); }
  return out;
}

function clearSelection() { game.selected = -1; game.targets = []; selRing.visible = false; hintMove.count = 0; hintCap.count = 0; const sp = game.selPiece; if (sp) { sp.root.position.y = heightAt(sp.root.position.x, sp.root.position.z); game.selPiece = null; } }
function select(sq) {
  clearSelection();
  const p = pieces[sq]; if (!p && !game.pos.board[sq]) return;
  game.selected = sq; game.selPiece = p; game.targets = game.pos.legalFrom(sq);
  const v = sqPos(sq); selRing.position.set(v.x, heightAt(v.x, v.z) + 0.02, v.z); selRing.visible = true;
  let a = 0, b = 0; const d = new THREE.Object3D();
  for (const m of game.targets) { const t = mvTo(m), w = sqPos(t); d.position.set(w.x, heightAt(w.x, w.z) + 0.085, w.z); d.updateMatrix(); if (game.pos.board[t]) hintCap.setMatrixAt(b++, d.matrix); else hintMove.setMatrixAt(a++, d.matrix); }
  hintMove.count = a; hintCap.count = b; hintMove.instanceMatrix.needsUpdate = hintCap.instanceMatrix.needsUpdate = true;
  if (p) sfx.ackFor(p.type); else sfx.play('select'); // picking a piece: it answers with its own line (步兵在 / 骑兵在 …)
}
function updateLastMove() {
  const h = game.pos.hist[game.pos.hist.length - 1];
  if (!h || h.m < 0) { lastMk.forEach((m) => (m.visible = false)); return; }
  [mvFrom(h.m), mvTo(h.m)].forEach((s, i) => { const v = sqPos(s); lastMk[i].position.set(v.x, heightAt(v.x, v.z) + 0.015, v.z); lastMk[i].visible = true; });
}
function updateCheck() {
  const side = game.pos.side, inCheck = game.pos.inCheck(side);
  const k = game.pos.kingSq(side);
  if (inCheck && k >= 0) { const v = sqPos(k); checkGlow.position.set(v.x, heightAt(v.x, v.z) + 0.02, v.z); checkGlow.visible = true; checkLight.position.set(v.x, 0.9, v.z); } else checkGlow.visible = false;
  return inCheck;
}

function onSquareClick(sq) {
  sfx.ensure();
  if (game.busy || game.result) return;
  const side = game.pos.side; if (!canControl(side)) { if (game.mode === 'online' && !game.result) toast(game.net && game.net.connected ? '等待对手走棋' : '未连接对手'); return; }
  if (game.selected >= 0) {
    const m = game.targets.find((x) => mvTo(x) === sq);
    if (m !== undefined) { clearSelection(); submitMove(m, 'local'); return; }
  }
  const p = game.pos.board[sq];
  if (p && Math.sign(p) === side) { if (game.selected === sq) clearSelection(); else select(sq); }
  else if (game.selected >= 0) { clearSelection(); sfx.play('error'); }
}

function submitMove(m, source) {
  game.chain = game.chain.then(() => playMove(m, source)).catch((e) => console.error(e));
  return game.chain;
}
async function playMove(m, source) {
  if (game.result) return false;
  if (!game.pos.isLegal(m)) { console.warn('illegal move rejected', m, source); if (source === 'net') netReject(); return false; }
  const ply = game.pos.hist.length;
  if (source === 'local' && game.mode === 'online') game.net.sendMove(m, ply);
  const note = game.pos.notation(m), mover = game.pos.side;
  game.pos.makeMove(m); game.notes.push({ txt: note, side: mover });
  if (source === 'net' && game.netRole === 'host') netSync(); // confirm with full state: heals a resync that crossed this move in flight
  game.busy = true; refreshHUD(); clearSelection(); hideHint();
  try { await animateMove(m); } finally { game.busy = false; }
  updateLastMove();
  const st = game.pos.status();
  const inCheck = updateCheck();
  if (st.over) endGame(st);
  else if (inCheck) { showBanner('将 军！', sideName(mover) + '将军', 'check', 1800); sfx.play('check'); }
  refreshHUD(); saveLocal(); if (game.netRole === 'host') saveHost();
  maybeAI();
  return true;
}

const RESULT_TXT = { checkmate: '绝杀', stalemate: '困毙', repetition: '循环局面，和棋', nocapture: '六十回合无吃子，和棋', material: '双方无进攻子力，和棋', resign: '认输', draw: '议和', timeout: '超时' };
const resultReason = (st) => (XQ.resultText ? XQ.resultText(st) : '') || RESULT_TXT[st.result] || '';
function endGame(st, silentNet) {
  game.result = st; cancelAI(); clearSelection();
  let title, sub;
  const perpetual = st.result === 'perpetual_check' || st.result === 'perpetual_chase';
  if (st.winner && perpetual) { title = st.result === 'perpetual_check' ? '长 将' : '长 捉'; sub = resultReason(st) + ' · ' + sideName(st.winner) + '胜'; }
  else if (st.winner) { title = (st.result === 'checkmate' ? '绝 杀！' : st.result === 'stalemate' ? '困 毙！' : st.result === 'resign' ? '认 输' : '胜 负') ; sub = sideName(st.winner) + '胜 · ' + resultReason(st); }
  else { title = '和 棋'; sub = resultReason(st) || '和棋'; }
  showBanner(title, sub, st.winner > 0 ? 'win-red' : st.winner < 0 ? 'win-black' : 'draw', 0, true);
  sfx.play('gong');
  if (st.winner) victoryCamera(st.winner);
  refreshHUD(); saveLocal(); if (game.netRole === 'host' && !silentNet) { saveHost(); netSync(); }
}

// ============ AI (Web Worker via Blob, main-thread fallback) ============
let worker = null, aiReq = 0;
function getWorker() {
  if (worker !== null) return worker;
  try {
    const src = $('#xq-engine-src').textContent + '\n;\n' + $('#xq-ai-src').textContent;
    worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    worker.onerror = (e) => { console.warn('worker failed, fallback', e); worker = false; };
  } catch (e) { console.warn('no worker', e); worker = false; }
  return worker;
}
function askEngine(opts) {
  const id = ++aiReq; const posStr = game.pos.serialize();
  return new Promise((res) => {
    const w = getWorker();
    if (w) { const h = (e) => { if (e.data.id !== id) return; w.removeEventListener('message', h); res(e.data.result || null); }; w.addEventListener('message', h); w.postMessage({ id, pos: posStr, opts }); }
    else setTimeout(() => res(AIlib.search(Position.load(posStr), opts)), 30);
  }).then((r) => ({ id, r }));
}
function cancelAI() { aiReq++; game.aiPending = 0; setThinking(false); }
function maybeAI() {
  if (game.mode !== 'ai' || game.result) return;
  const side = game.pos.side; if (game.human[side]) return;
  const ply = game.pos.hist.length; setThinking(true); game.aiPending = 1;
  const t0 = performance.now();
  askEngine(AIlib.LEVELS[game.aiLevel]).then(async ({ id, r }) => {
    if (id !== aiReq || game.pos.hist.length !== ply || game.result) return;
    const elapsed = performance.now() - t0; if (elapsed < 450) await new Promise((z) => setTimeout(z, 450 - elapsed));
    if (id !== aiReq) return;
    setThinking(false); game.aiPending = 0;
    if (r && r.move) submitMove(r.move, 'ai');
  });
}
async function showHint() {
  if (game.busy || game.result || !canControl(game.pos.side)) return;
  toast('军师推演中…'); const ply = game.pos.hist.length;
  const { r } = await askEngine({ depth: 6, time: 900 });
  if (!r || !r.move || game.pos.hist.length !== ply) return;
  hideHint(); game.hintMove = r.move; const a = sqPos(mvFrom(r.move)), b = sqPos(mvTo(r.move));
  const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.4, 2.2, 1.2), transparent: true, opacity: 0.85, depthWrite: false });
  const len = a.distanceTo(b); const shaft = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.02, Math.max(0.01, len - 0.3)), mat); const head = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.3, 3), mat);
  shaft.position.set(0, 0, -len / 2 + 0.15 - 0.15); head.rotation.x = -Math.PI / 2; head.position.set(0, 0, -len + 0.15);
  hintArrow.add(shaft, head); hintArrow.position.set(a.x, 0.12, a.z); hintArrow.rotation.y = yawTo(b.x - a.x, b.z - a.z);
  toast('建议：' + game.pos.notation(r.move));
  select(mvFrom(r.move));
}
function hideHint() { hintArrow.clear(); game.hintMove = 0; }

// ============ undo ============
function undo() {
  if (game.busy) { if (!game.undoQueued) { game.undoQueued = true; game.chain.then(() => { game.undoQueued = false; undo(); }); } return; }
  if (game.mode === 'online') { netRequest('undo'); return; }
  cancelAI();
  let n = 1;
  if (game.mode === 'ai') { // undo back to the human's turn
    n = game.human[game.pos.side] ? 2 : 1;
    if (game.pos.hist.length < n) n = game.pos.hist.length;
  }
  if (!game.pos.hist.length) { toast('已是开局'); return; }
  doUndo(n);
  maybeAI();
}
function doUndo(n) {
  for (let i = 0; i < n && game.pos.hist.length; i++) { game.pos.unmakeMove(); game.notes.pop(); }
  game.result = null; hideBanner(); clearSelection(); hideHint();
  syncPieces(true); updateLastMove(); updateCheck(); refreshHUD(); saveLocal(); orientCamera(false, true);
  sfx.play('select');
}

// ============ camera ============
let camAnim = null;
function boardFitDistance(polar) {
  const fov = THREE.MathUtils.degToRad(camera.fov), aspect = camera.aspect, t = Math.tan(fov / 2);
  const depth = polar < 0.1 ? 12.0 * (innerWidth > 760 ? 1.12 : 1.0) : 11.6 * (0.78 + 0.22 * Math.cos(polar)), width = 11.2;
  const hudPad = innerWidth > 900 ? 1.3 : 1.04, vPad = innerWidth > 760 ? 1.12 : 1.1;
  return Math.max((depth * vPad) / (2 * t), (width * hudPad) / (2 * t * aspect)) * (polar < 0.1 ? 1.0 : 1.02);
}
function camGoal() {
  // NOTE: the valley ring is deliberately outside the default framing — at 0.8 rad the top of frame still sits 25°
  // below the horizon, so standing off any lower would only shrink the board. Orbit down instead (maxPolarAngle 1.32,
  // ≈14° above the plain) and the mountain ring comes into view; the capture cinematic also shoots below it.
  const polar = view.mode2d ? 0.0001 : camera.aspect < 0.8 ? 0.38 : 0.8, az = view.side > 0 ? 0 : Math.PI;
  const dist = boardFitDistance(polar); const tgt = new THREE.Vector3(0, 0, view.mode2d ? 0.15 * view.side : 0.55 * view.side);
  const pos = new THREE.Vector3(Math.sin(az) * Math.sin(polar) * dist, Math.cos(polar) * dist, Math.cos(az) * Math.sin(polar) * dist).add(tgt);
  return { pos, tgt };
}
function animateCamera(pos, tgt, dur = 1.0) {
  captureCineAbort(); // any deliberate camera move (new game, victory, resize) takes the view back from a capture shot
  const p0 = camera.position.clone(), t0 = controls.target.clone(); const id = {}; camAnim = id;
  // interpolate in spherical coordinates around the target for a smooth swing
  const s0 = new THREE.Spherical().setFromVector3(p0.clone().sub(t0)), s1 = new THREE.Spherical().setFromVector3(pos.clone().sub(tgt));
  const dTheta = angDiff(s0.theta, s1.theta);
  return tween(dur, (k) => { if (camAnim !== id) return; const tg = t0.clone().lerp(tgt, k); const s = new THREE.Spherical(s0.radius + (s1.radius - s0.radius) * k, s0.phi + (s1.phi - s0.phi) * k, s0.theta + dTheta * k); camera.position.setFromSpherical(s).add(tg); controls.target.copy(tg); });
}
// ---------- capture cinematic ----------
// The board is read from ~13 units out, where a capture is two centimetres of spear-work. So on every capture the
// rig swings to a side-on near shot of the clash and drifts in while the blows land; killPiece() releases it the
// moment the loser hits the sand and the rig slides back to exactly the pose the player had, so the board never
// moves under their hand. Nothing here runs in 2D mode.
const CINE = { r: 2.15, shrink: 0.88, phi: 1.15, phiEnd: 1.09, lookY: 0.3, enter: 0.5, hold: 4.0, back: 0.9, drift: 0.13 };
let cine = null;
function captureCineStart(from, to, dir, victim) {
  if (MODE2D || !to || !from) return;
  captureCineAbort(); // a capture that interrupts another capture starts from wherever the rig happens to be
  const pose0 = { pos: camera.position.clone(), tgt: controls.target.clone() }, min0 = controls.minDistance;
  // the loser's own size sets the framing: a 兵 is ~0.55 tall and fills a 2.15 shot, a 马 with its rider is twice
  // that and gets its head cut off at the same distance, so radius and aim height follow its bounding box
  let h = 0.55;
  if (victim && victim.stat) {
    const bb = new THREE.Box3().setFromObject(victim.stat);
    if (isFinite(bb.max.y) && isFinite(bb.min.y)) h = Math.max(0.3, bb.max.y - Math.min(0, bb.min.y));
  }
  const R = Math.max(CINE.r, h * 2.3), lookY = Math.max(CINE.lookY, h * 0.46);
  // frame the victim's square, biased slightly toward the attacker so both fighters sit in the middle of the shot.
  // The bias is capped in board units: on a long-range capture (车 cross-board, 炮) 20% of the distance would put the
  // focus a metre and a half short of the victim and the shot would frame empty sand
  const focus = to.clone().addScaledVector(dir, -Math.min(0.25, 0.2 * from.distanceTo(to))); focus.y = lookY;
  const axis = Math.atan2(dir.x, dir.z), s0 = new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
  // side-on to the charge (perpendicular to the attack axis), on whichever side needs the shorter swing — a
  // head-on shot hides the weapon behind the body, and crossing the board would read as a camera wipe
  const perpA = axis + Math.PI / 2, perpB = axis - Math.PI / 2;
  const theta = Math.abs(angDiff(s0.theta, perpA)) <= Math.abs(angDiff(s0.theta, perpB)) ? perpA : perpB;
  const me = { phase: 'in', pose0, min0, rEnd: R * CINE.shrink }; cine = me;
  controls.autoRotate = false; controls.enabled = false;
  controls.minDistance = 0.9; // update() clamps the radius to minDistance, so it has to let us in close
  const t0 = controls.target.clone(), dTheta = angDiff(s0.theta, theta);
  const sAt = (k) => new THREE.Spherical(s0.radius + (R - s0.radius) * k, s0.phi + (CINE.phi - s0.phi) * k, s0.theta + dTheta * k);
  const apply = (s, tg) => { camera.position.setFromSpherical(s).add(tg); controls.target.copy(tg); };
  tween(CINE.enter, (k) => { if (cine !== me) return; apply(sAt(k), t0.clone().lerp(focus, ease.out(k))); }, ease.linear).then(() => {
    if (cine !== me) return;
    me.phase = 'hold';
    const s1 = sAt(1);
    tween(CINE.hold, (k) => {
      if (cine !== me) return;
      // slow push-in plus a lazy arc: the shot never sits still while steel is ringing
      apply(new THREE.Spherical(s1.radius + (me.rEnd - s1.radius) * k, s1.phi + (CINE.phiEnd - s1.phi) * k, s1.theta + CINE.drift * k), focus.clone());
    }, ease.linear);
  });
}
function captureCineRelease() {
  const me = cine; if (!me || me.phase === 'back') return;
  const back = { phase: 'back', pose0: me.pose0, min0: me.min0 }; cine = back;
  const p0 = camera.position.clone(), t0 = controls.target.clone();
  const s0 = new THREE.Spherical().setFromVector3(p0.clone().sub(t0)), s1 = new THREE.Spherical().setFromVector3(me.pose0.pos.clone().sub(me.pose0.tgt));
  const dTheta = angDiff(s0.theta, s1.theta);
  tween(CINE.back, (k) => {
    if (cine !== back) return;
    const tg = t0.clone().lerp(me.pose0.tgt, k);
    camera.position.setFromSpherical(new THREE.Spherical(s0.radius + (s1.radius - s0.radius) * k, s0.phi + (s1.phi - s0.phi) * k, s0.theta + dTheta * k)).add(tg);
    controls.target.copy(tg);
  }, ease.inOut).then(() => { if (cine === back) captureCineAbort(); });
}
function captureCineAbort() {
  if (!cine) return;
  controls.minDistance = cine.min0 != null ? cine.min0 : 6;
  controls.enabled = true; cine = null;
}
function orientCamera(instant, keep) {
  const want = desiredViewSide(); const changed = want !== view.side; view.side = want;
  if (field) field.riverText.rotation.z = view.side > 0 ? 0 : Math.PI;
  if (keep && !changed) return;
  controls.autoRotate = false;
  const g = camGoal(); if (instant) { camera.position.copy(g.pos); controls.target.copy(g.tgt); camera.lookAt(g.tgt); } else animateCamera(g.pos, g.tgt, 1.1);
}
function desiredViewSide() {
  if (game.mode === 'online') return game.mySide;
  if (game.mode === 'ai') return game.human[RED] ? RED : BLACK;
  return RED;
}
function set2D(on) {
  view.mode2d = on; controls.enableRotate = !on; view.labels = on || view.labelsUser;
  for (const p of allPieces) p.label.visible = view.labels;
  $('#btn2d').textContent = on ? '3D 视角' : '2D 俯视'; $('#btn2d').classList.toggle('on', on);
  const g = camGoal(); animateCamera(g.pos, g.tgt, 0.9);
}
function victoryCamera(winner) {
  if (MODE2D) return;
  const k = game.pos.kingSq(winner); if (k < 0) return; const v = sqPos(k);
  const az = winner > 0 ? 0.6 : Math.PI + 0.6; const tgt = new THREE.Vector3(v.x, 1.25, v.z);
  const pos = tgt.clone().add(new THREE.Vector3(Math.sin(az) * 4.6, 1.9, Math.cos(az) * 4.6));
  animateCamera(pos, tgt, 1.8).then(() => { if (game.result) { controls.autoRotate = true; controls.autoRotateSpeed = 0.8; } });
}

// ============ picking ============
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
let downAt = null;
canvas.addEventListener('pointerdown', (e) => { downAt = { x: e.clientX, y: e.clientY, t: performance.now() }; controls.autoRotate = false; });
canvas.addEventListener('pointerup', (e) => {
  if (!downAt) return; const dx = e.clientX - downAt.x, dy = e.clientY - downAt.y; downAt = null;
  if (dx * dx + dy * dy > 64) return;
  const r = canvas.getBoundingClientRect(); ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const sq = pickSquare(); if (sq >= 0) onSquareClick(sq);
});
function pickSquare() {
  const hits = ray.intersectObjects([...allPieces].map((p) => p.hit), false);
  // prefer ground point if it lands on a legal target (so you can click an empty target behind a tall unit)
  const g = new THREE.Vector3(); let gsq = -1;
  if (ray.ray.intersectPlane(groundPlane, g)) { const c = Math.round(g.x + 4), r = Math.round(g.z + 4.5); if (c >= 0 && c < 9 && r >= 0 && r < 10 && Math.hypot(g.x - (c - 4), g.z - (r - 4.5)) < 0.5) gsq = r * 9 + c; }
  if (gsq >= 0 && game.selected >= 0 && game.targets.some((m) => mvTo(m) === gsq)) return gsq;
  if (hits.length) return hits[0].object.userData.piece.sq;
  return gsq;
}

// ============ HUD ============
function refreshHUD() {
  const side = game.pos.side;
  const ti = $('#turn'); ti.className = 'turn ' + (side > 0 ? 'red' : 'black'); ti.querySelector('.seal').textContent = side > 0 ? '帅' : '将';
  let label = sideName(side) + '走棋';
  if (game.mode === 'ai') label += game.human[side] ? '（你）' : '（AI）';
  if (game.mode === 'online') label += side === game.mySide ? '（你）' : '（对手）';
  if (game.result) label = '对局结束';
  ti.querySelector('.txt').textContent = label;
  $('#modeTag').textContent = game.mode === 'local' ? '本地双人' : game.mode === 'ai' ? '人机 · ' + LV_NAME[game.aiLevel] + ' · 执' + (game.human[RED] ? '红' : '黑') : '在线 · 执' + (game.mySide > 0 ? '红' : '黑') + (game.room ? ' · ' + game.room : '');
  // move list
  const ml = $('#moves'); let html = ''; const notes = game.notes; let i = 0, n = 1;
  if (notes.length && notes[0].side < 0) { html += `<li><b>${n++}.</b><span></span><span class="bk">${notes[0].txt}</span></li>`; i = 1; }
  for (; i < notes.length; i += 2) html += `<li><b>${n++}.</b><span class="rd">${notes[i].txt}</span><span class="bk">${notes[i + 1] ? notes[i + 1].txt : ''}</span></li>`;
  ml.innerHTML = html || '<li class="empty">尚无着法</li>'; ml.scrollTop = ml.scrollHeight;
  // captured trays
  const capR = [], capB = []; for (const h of game.pos.hist) if (h.cap) (h.cap > 0 ? capR : capB).push(h.cap);
  const chip = (c) => `<i class="chip ${c > 0 ? 'r' : 'b'}">${NAMES[Math.sign(c)][Math.abs(c)]}</i>`;
  $('#capByRed').innerHTML = capB.sort((a, b) => a - b).map(chip).join('') || '<em>—</em>';
  $('#capByBlack').innerHTML = capR.sort((a, b) => b - a).map(chip).join('') || '<em>—</em>';
  // buttons
  const online = game.mode === 'online';
  $('#btnUndo').textContent = online ? '请求悔棋' : '悔棋';
  $('#btnHint').style.display = online ? 'none' : '';
  $('#btnDraw').style.display = online ? '' : 'none'; $('#btnResign').style.display = online ? '' : 'none';
  $('#btnNew').textContent = online ? '再来一局' : '新局';
  $('#btnUndo').disabled = !game.pos.hist.length || (online && (!game.net || !game.net.connected));
}
function setThinking(on) { $('#thinking').classList.toggle('show', on); }
let bannerTimer = 0;
function showBanner(title, sub, cls, ms, buttons) {
  const b = $('#banner'); b.className = 'banner show ' + (cls || ''); b.querySelector('.t').textContent = title; b.querySelector('.s').textContent = sub || '';
  b.querySelector('.acts').style.display = buttons ? '' : 'none'; clearTimeout(bannerTimer); if (ms) bannerTimer = setTimeout(hideBanner, ms);
}
function hideBanner() { $('#banner').className = 'banner'; controls.autoRotate = false; }
let toastTimer = 0;
function toast(msg, ms = 2200) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms); }
function fmtClock(s) { s = Math.floor(s); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); }
function confirmDlg(text, okText = '同意', noText = '拒绝') {
  return new Promise((res) => { const d = $('#dialog'); d.querySelector('.msg').textContent = text; const ok = d.querySelector('.ok'), no = d.querySelector('.no'); ok.textContent = okText; no.textContent = noText; d.classList.add('show'); const done = (v) => { d.classList.remove('show'); ok.onclick = no.onclick = null; res(v); }; ok.onclick = () => done(true); no.onclick = () => done(false); });
}

// ============ persistence ============
function saveLocal() { if (game.mode === 'online') return; try { localStorage.setItem('xqbf-save', JSON.stringify({ pos: game.pos.serialize(), mode: game.mode, human: game.human, aiLevel: game.aiLevel, result: game.result })); } catch (e) { } }
function loadString(str) {
  const pos = Position.load(str);
  if (game.mode === 'online') { if (game.netRole !== 'host') { toast('联机对局中只有房主可以读档'); return false; } }
  newGame({ pos }); if (game.netRole === 'host') { saveHost(); netSync(); }
  const st = game.pos.status(); if (st.over) endGame(st);
  return true;
}

// ============ online play (host authoritative) ============
// optional self-hosted PeerJS broker: ?peerserver=host:port/path (default: PeerJS cloud)
function peerServerOptions() {
  const ps = params.get('peerserver'); if (!ps) return undefined;
  const m = /^(?:(wss?|https?):\/\/)?([^:/]+)(?::(\d+))?(\/.*)?$/.exec(ps); if (!m) return undefined;
  const secure = m[1] ? /s$/.test(m[1]) : !/^(localhost|127\.|192\.168\.|10\.)/.test(m[2]);
  return { host: m[2], port: m[3] ? +m[3] : secure ? 443 : 80, path: m[4] || '/', secure };
}
// relay (MQTT over WebSocket) fallback: ?relay=only (skip WebRTC) | ?relay=off (WebRTC only); ?mqtt=ws://host:port[,…] overrides the public brokers
function relayBrokers() { const v = params.get('mqtt'); return v ? v.split(',').map((x) => x.trim()).filter(Boolean) : undefined; }
function relayMode() { const v = params.get('relay'); return v === 'only' || v === 'off' ? v : 'auto'; }
function localSuffix() { let s = shareSuffix(); for (const k of ['relay', 'renderer']) if (params.get(k)) s += '&' + k + '=' + encodeURIComponent(params.get(k)); return s; } // kept in our own URL (reload), not in invites
function shareSuffix() { let s = ''; for (const k of ['peerserver', 'mqtt']) if (params.get(k)) s += '&' + k + '=' + encodeURIComponent(params.get(k)); return s; }
function hostKey(code) { return 'xqbf-host-' + code; }
function saveHost() { if (game.netRole !== 'host') return; try { sessionStorage.setItem(hostKey(game.room), JSON.stringify({ pos: game.pos.serialize(), hostSide: game.hostSide, result: game.result })); } catch (e) { } }
function netState() { return { t: 'sync', pos: game.pos.serialize(), hostSide: game.hostSide, result: game.result }; }
function netSync() { if (game.net && game.netRole === 'host') game.net.send(netState()); }
function netReject() { if (game.netRole === 'host') netSync(); else if (game.net) game.net.send({ t: 'needSync' }); }
function setNetStatus(state, info) {
  const el = $('#netStatus'); const map = { connecting: ['连接中…', 'wait'], waiting: ['等待对手加入…', 'wait'], connected: [info && info.mode === 'relay' ? '已连接（中继）' : info && info.mode === 'direct' ? '已连接（直连）' : '已连接', 'ok'], reconnecting: ['连接中断，重新连接中…', 'wait'], 'opponent-left': ['对手已离开，等待重连…', 'bad'], error: [info && info.text || '连接失败', 'bad'], closed: ['已断开', 'bad'] };
  const [txt, cls] = map[state] || [state, 'wait']; el.textContent = txt; el.className = 'net ' + cls; el.style.display = game.mode === 'online' ? '' : 'none';
  const os = $('#onlineStatus'); if (os) { os.textContent = txt; os.className = 'ostatus ' + cls; }
  refreshHUD();
}
function startOnline(role, code, hostSide) {
  if (game.net) { game.net.close(); game.net = null; }
  cancelAI(); game.mode = 'online'; game.netRole = role; game.room = code;
  if (role === 'host') { game.hostSide = hostSide; game.mySide = hostSide; }
  const tr = new HybridTransport({ role, code, peerOptions: peerServerOptions(), relayBrokers: relayBrokers(), relayMode: relayMode(), resumed: !!game.netResumed }); game.net = tr;
  tr.onStatus((s, info) => {
    setNetStatus(s, info);
    if (s === 'connected') { $('#onlineDlg').classList.remove('show'); closeMenu(); toast(role === 'host' ? '对手已加入！' : '已加入房间'); sfx.play('notify'); }
    if (s === 'opponent-left') toast('对手已离开，等待其重新连接…', 3500);
    if (s === 'reconnecting') toast('连接中断，正在重新连接…', 3000);
    if (s === 'error') { toast(info.text, 6000); $('#onlineErr').textContent = info.text; if (info.type === 'unavailable-id' && role === 'host' && !game.netResumed) { const nc = newRoomCode(); toast('房间码冲突，已换新码'); createRoom(game.hostSide, nc); } }
  });
  tr.onMessage(onNetMessage);
  tr.start();
  refreshHUD();
}
async function onNetMessage(msg) {
  const host = game.netRole === 'host';
  switch (msg.t) {
    case '_open': if (host) netSync(); else game.net.send({ t: 'hello' }); break;
    case 'hello': case 'needSync': if (host) netSync(); break;
    case 'sync': if (!host) applySync(msg); break;
    case 'move': {
      if (game.result) { netReject(); break; }
      const m = msg.m | 0;
      // wait for any running animation so ply bookkeeping is right
      await game.chain;
      if (msg.ply !== game.pos.hist.length || game.pos.side === game.mySide || !game.pos.isLegal(m)) { netReject(); break; }
      submitMove(m, 'net'); break;
    }
    case 'undoReq': { const ok = await confirmDlg('对手请求悔棋，是否同意？'); game.net.send({ t: 'undoAns', ok }); if (ok && host) hostUndo(-game.mySide); break; }
    case 'undoAns': if (msg.ok) { toast('对手同意悔棋'); if (host) hostUndo(game.mySide); } else toast('对手拒绝悔棋'); break;
    case 'drawOffer': { const ok = await confirmDlg('对手提议和棋，是否接受？', '接受', '拒绝'); game.net.send({ t: 'drawAns', ok }); if (ok && host) endGame({ over: true, result: 'draw', winner: 0 }); break; }
    case 'drawAns': if (msg.ok) { toast('对手接受和棋'); if (host) endGame({ over: true, result: 'draw', winner: 0 }); } else toast('对手拒绝和棋'); break;
    case 'resign': if (host) endGame({ over: true, result: 'resign', winner: game.mySide }); break;
    case 'rematchReq': { const ok = await confirmDlg(game.result ? '对手邀请再来一局（交换先后手），是否同意？' : '对手请求重新开局（交换先后手），是否同意？'); game.net.send({ t: 'rematchAns', ok }); if (ok && host) hostRematch(); break; }
    case 'rematchAns': if (msg.ok) { toast('对手同意，新局开始'); if (host) hostRematch(); } else toast('对手拒绝了新局'); break;
  }
}
function applySync(msg) {
  game.chain = game.chain.then(async () => {
    const pos = Position.load(msg.pos);
    game.hostSide = msg.hostSide; game.mySide = -msg.hostSide;
    const same = pos.serialize() === game.pos.serialize();
    if (!same) {
      // a single new move from the opponent? animate it nicely instead of snapping
      if (pos.hist.length === game.pos.hist.length + 1 && pos.serialize().startsWith(game.pos.serialize()) && !msg.result && !game.result) { await playMove(pos.hist[pos.hist.length - 1].m, 'sync'); }
      else { game.pos = pos; game.notes = rebuildNotes(pos); game.result = null; hideBanner(); clearSelection(); await syncPieces(true); updateLastMove(); updateCheck(); }
    }
    orientCamera(false, true);
    if (msg.result && !game.result) endGame(msg.result, true);
    if (!msg.result && game.result) { game.result = null; hideBanner(); }
    refreshHUD();
  });
}
function hostUndo(requesterSide) { // undo so that it is requesterSide's turn again, with their last move taken back
  game.chain = game.chain.then(() => { let n = game.pos.side === requesterSide ? 2 : 1; n = Math.min(n, game.pos.hist.length); if (n) doUndo(n); saveHost(); netSync(); });
}
function hostRematch() { game.hostSide = -game.hostSide; game.mySide = game.hostSide; newGame(); saveHost(); netSync(); toast('新局开始：你执' + (game.mySide > 0 ? '红' : '黑')); }
function netRequest(kind) {
  if (!game.net || !game.net.connected) { toast('尚未连接对手'); return; }
  if (kind === 'undo') { if (!game.pos.hist.length) return; game.net.send({ t: 'undoReq' }); toast('已发送悔棋请求'); }
  if (kind === 'draw') { game.net.send({ t: 'drawOffer' }); toast('已提议和棋'); }
  if (kind === 'rematch') { game.net.send({ t: 'rematchReq' }); toast('已发送新局邀请'); }
}
async function resign() {
  if (game.result) return;
  if (!(await confirmDlg('确定认输吗？', '认输', '取消'))) return;
  if (game.mode === 'online') { game.net.send({ t: 'resign' }); if (game.netRole === 'host') endGame({ over: true, result: 'resign', winner: -game.mySide }); else endGame({ over: true, result: 'resign', winner: -game.mySide }, true); }
  else endGame({ over: true, result: 'resign', winner: -game.pos.side });
}
function shareLink(code) { const base = location.href.split('#')[0].split('?')[0]; return base + '?room=' + code + shareSuffix(); }
function createRoom(hostSide, code) {
  code = code || newRoomCode(); game.netResumed = false;
  game.mode = 'online'; game.hostSide = hostSide; game.mySide = hostSide; game.netRole = 'host'; game.room = code;
  newGame(); startOnline('host', code, hostSide); saveHost();
  history.replaceState(null, '', '?room=' + code + '&host=1' + localSuffix());
  $('#roomCode').textContent = code; $('#roomLink').value = shareLink(code); $('#onlineErr').textContent = '';
  $('#onlineDlg').classList.add('show');
}
function joinRoom(code) {
  code = normalizeRoomCode(code); if (code.length < 4) { $('#joinErr').textContent = '请输入正确的房间码'; return; }
  game.mode = 'online'; game.netRole = 'guest'; game.room = code; game.mySide = BLACK;
  newGame(); startOnline('guest', code);
  history.replaceState(null, '', '?room=' + code + localSuffix());
  $('#roomCode').textContent = code; $('#roomLink').value = shareLink(code); $('#onlineErr').textContent = ''; $('#onlineDlg').classList.add('show'); $('#onlineDlg').classList.add('guest');
}
function leaveOnline() { if (game.net) { game.net.close(); game.net = null; } game.netRole = null; game.room = null; $('#netStatus').style.display = 'none'; history.replaceState(null, '', location.pathname); }

// ============ menu / buttons ============
function openMenu(tab) { $('#menu').classList.add('show'); if (tab) setTab(tab); $('#btnContinue').style.display = game.notes.length && !game.result ? '' : 'none'; }
function closeMenu() { $('#menu').classList.remove('show'); }
function setTab(t) { document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t)); document.querySelectorAll('.tabpane').forEach((p) => p.classList.toggle('on', p.id === 'tab-' + t)); }
document.querySelectorAll('.tabs button').forEach((b) => (b.onclick = () => setTab(b.dataset.tab)));
document.querySelectorAll('.seg').forEach((seg) => seg.querySelectorAll('button').forEach((b) => (b.onclick = () => { seg.querySelectorAll('button').forEach((x) => x.classList.remove('on')); b.classList.add('on'); })));
const segVal = (id) => $('#' + id + ' button.on').dataset.v;
$('#startLocal').onclick = () => { sfx.ensure(); leaveOnline(); game.mode = 'local'; game.human = { 1: true, '-1': true }; closeMenu(); newGame(); };
$('#startAI').onclick = () => { sfx.ensure(); leaveOnline(); game.mode = 'ai'; const s = +segVal('aiSide'); game.human = { 1: s > 0, '-1': s < 0 }; game.aiLevel = segVal('aiLevel'); closeMenu(); newGame(); };
$('#createRoom').onclick = () => { sfx.ensure(); leaveOnline(); closeMenu(); createRoom(+segVal('hostSide')); };
$('#joinBtn').onclick = () => { sfx.ensure(); leaveOnline(); const c = $('#joinCode').value; closeMenu(); joinRoom(c); };
$('#btnContinue').onclick = closeMenu;
$('#copyCode').onclick = () => copy($('#roomCode').textContent, '房间码已复制');
$('#copyLink').onclick = () => copy($('#roomLink').value, '邀请链接已复制');
$('#onlineCancel').onclick = () => { $('#onlineDlg').classList.remove('show', 'guest'); leaveOnline(); game.mode = 'local'; game.human = { 1: true, '-1': true }; newGame(); openMenu('online'); };
$('#onlineHide').onclick = () => $('#onlineDlg').classList.remove('show');
function copy(text, msg) { (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(() => toast(msg)).catch(() => { const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); toast(msg); } catch (e) { toast('复制失败，请手动复制'); } ta.remove(); }); }
$('#btnMenu').onclick = () => openMenu();
$('#btnUndo').onclick = undo;
$('#btnHint').onclick = showHint;
$('#btnNew').onclick = async () => { if (game.mode === 'online') { netRequest('rematch'); return; } if (game.notes.length && !game.result && !(await confirmDlg('放弃当前对局，开始新局？', '开始', '取消'))) return; newGame(); };
$('#btnDraw').onclick = () => netRequest('draw');
$('#btnResign').onclick = resign;
$('#btn2d').onclick = () => set2D(!view.mode2d);
$('#btnLight').onclick = () => { const ks = Object.keys(PRESETS); view.light = ks[(ks.indexOf(view.light) + 1) % ks.length]; view.sketch = false; localStorage.setItem('xqbf-light', view.light); applyLight(); };
$('#btnSketch').onclick = () => { view.sketch = !view.sketch; applyLight(); };
$('#btnLabels').onclick = () => { view.labelsUser = !view.labelsUser; view.labels = view.labelsUser || view.mode2d; for (const p of allPieces) p.label.visible = view.labels; $('#btnLabels').classList.toggle('on', view.labelsUser); };
$('#btnMute').onclick = () => { sfx.setMuted(!sfx.muted); $('#btnMute').textContent = sfx.muted ? '音效·关' : '音效·开'; sfx.play('select'); };
$('#btnMute').textContent = sfx.muted ? '音效·关' : '音效·开';
$('#btnSave').onclick = () => { $('#saveText').value = game.pos.serialize(); $('#saveErr').textContent = ''; $('#saveDlg').classList.add('show'); };
$('#saveCopy').onclick = () => copy($('#saveText').value, '棋局字符串已复制');
$('#saveLoad').onclick = () => { try { if (loadString($('#saveText').value)) { $('#saveDlg').classList.remove('show'); toast('读档成功'); } } catch (e) { $('#saveErr').textContent = '读档失败：' + e.message; } };
$('#saveClose').onclick = () => $('#saveDlg').classList.remove('show');
$('#bannerNew').onclick = () => { hideBanner(); if (game.mode === 'online') netRequest('rematch'); else newGame(); };
$('#bannerClose').onclick = () => hideBanner();
$('#btnPanel').onclick = () => document.body.classList.toggle('panels-open');
addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); undo(); } if (e.key === 'Escape') clearSelection(); });

// ============ resize / loop ============
function onResize() {
  if (MODE2D) { board2d.resize(); return; }
  const w = innerWidth, h = innerHeight; camera.aspect = w / h; camera.updateProjectionMatrix(); renderer.setSize(w, h); composer.setSize(w, h); bloom.resolution.set(w, h); FX.pm.uniforms.uScale.value = h * DPR * 0.5;
  controls.maxDistance = Math.max(30, boardFitDistance(0.0001) * 1.4);
}
addEventListener('resize', () => { onResize(); if (!game.result) { const g = camGoal(); animateCamera(g.pos, g.tgt, 0.4); } });
const clock = new THREE.Clock(); let fpsAcc = 0, fpsN = 0; window.__fps = 0;
function frame() {
  requestAnimationFrame(frame);
  const rdt = Math.min(clock.getDelta(), 0.05), dt = rdt * timeScale;
  fpsAcc += rdt; fpsN++; if (fpsAcc > 1) { window.__fps = Math.round(fpsN / fpsAcc); fpsAcc = 0; fpsN = 0; }
  if (MODE2D) { simTime += dt; updateTweens(); } else simStep(dt);
  // clocks
  if (!game.result && game.notes.length && !game.busy && document.visibilityState === 'visible') { game.clocks[game.pos.side] += rdt; }
  if ((fpsN & 7) === 0) { $('#clockR').textContent = fmtClock(game.clocks[1]); $('#clockB').textContent = fmtClock(game.clocks[-1]); }
  if (MODE2D) { board2d.draw(simTime); return; }
  camera.position.sub(shakeOff); shakeOff.set(0, 0, 0);
  controls.update();
  if (shake > 0.001) { shakeOff.set((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake * 0.6, (Math.random() - 0.5) * shake); camera.position.add(shakeOff); shake *= Math.pow(0.02, dt); }
  composer.render();
}
function simStep(dt) {
  if (MODE2D) { simTime += dt; updateTweens(); return; }
  simTime += dt; updateTweens(); FX.update(dt);
  const t = simTime;
  field.water.uniforms.uTime.value = t;
  for (const f of field.flags) updateFlag(f, t, 1);
  for (const p of allPieces) for (const f of p.flags) updateFlag(f, t + p.idle, 0.8);
  // idle life: the merged idle copy breathes, shifts its weight and scans the board, so parked pieces stop
  // reading as frozen props. Everything rides `stat`; the head is a separate child mesh, so it turns on its neck.
  // Amplitudes are tuned to be *readable at the default camera* (a piece is ~0.5 units tall, the camera ~10 away):
  // a few millimetres of bob was invisible, so the body now leans and rolls on its own rhythm instead.
  for (const p of allPieces) {
    if (p.brace) bracePose(p);   // the victim's guard, written over the rest pose every frame until the blow lands
    if (p.stat.visible && !p.brace) { // a braced victim is posed by bracePose(), not the idle
    const ph = p.idle, br = Math.sin(t * 1.35 + ph), sway = Math.sin(t * 0.37 + ph * 1.7), slow = Math.sin(t * 0.17 + ph * 0.6);
    const amp = p.type === 1 ? 0.4 : 1; // the general stands on a wooden platform: it must not look like the stand slides
    p.stat.position.y = br * 0.017 * amp + (1 + slow) * 0.006 * amp;
    p.stat.position.x = sway * 0.03 * amp + slow * 0.01 * amp;
    p.stat.position.z = Math.sin(t * 0.29 + ph) * 0.013 * amp;
    p.stat.rotation.z = sway * 0.055 * amp;              // weight rolls from foot to foot
    p.stat.rotation.x = slow * 0.02 * amp;               // and leans in and out of the board
    p.stat.rotation.y = Math.sin(t * 0.24 + ph) * 0.05 * amp;
    if (p.head && p.headRestQ) {
      // glance: every piece has its own 7–10 s cycle, holds still for most of it, then flicks its gaze one way
      // and, on the next cycle, the other — plus a slow scan that never stops
      const per = 7.3 + (ph % 2.9), u = t / per + ph * 0.37, cyc = Math.floor(u), f = u - cyc;
      const dir = (cyc % 2) ? 1 : -1;
      const win = f > 0.5 && f < 0.86 ? Math.sin(((f - 0.5) / 0.36) * Math.PI) : 0;
      const yaw = sway * 0.09 + dir * win * 0.5 + Math.sin(t * 0.31 + ph) * 0.09;
      const pitch = -br * 0.03 - win * 0.14 + Math.sin(t * 2.6 + ph) * 0.03;
      p.head.quaternion.copy(p.headRestQ).multiply(_qTmp.setFromEuler(_eTmp.set(pitch, yaw, sway * 0.06)));
    }
    // other idle pivots, so every piece type is alive while parked: a horse's neck drops and lifts, an elephant's
    // trunk curls, the tower archer scans, the trebuchet arm rocks on its axle, the general's token arm breathes,
    // the 兵/卒 pike and the 仕/士 blade sway at the tip
    if (p.idleParts && !p.ordering) for (const n in p.idleParts) {
      if (n === 'head') continue;
      const g = p.idleParts[n], q0 = p.idleRestQ && p.idleRestQ[n]; if (!q0) continue;
      let pt = 0, yw = 0, rl = 0;
      if (n === 'neck') { pt = Math.sin(t * 1.05 + ph) * 0.12 + Math.sin(t * 0.31 + ph) * 0.05; yw = Math.sin(t * 0.23 + ph * 3.1) * 0.16; }
      else if (n === 'trunk') { pt = Math.sin(t * 0.85 + ph) * 0.16; rl = Math.sin(t * 1.5 + ph * 2) * 0.2; }
      else if (n === 'archer') { yw = Math.sin(t * 0.36 + ph * 2) * 0.6; pt = Math.sin(t * 0.6 + ph) * 0.05; }
      else if (n === 'arm') { pt = Math.sin(t * 0.5 + ph) * 0.05; }
      else if (n === 'armR') { pt = Math.sin(t * 0.5 + ph) * 0.1; rl = Math.sin(t * 0.37 + ph) * 0.07; }
      else if (n === 'weapon') { pt = Math.sin(t * 0.44 + ph * 1.3) * 0.055; rl = Math.sin(t * 0.33 + ph) * 0.05; } // pike / sword tip
      g.quaternion.copy(q0).multiply(_qTmp.setFromEuler(_eTmp.set(pt, yw, rl)));
    }
  }
  }
  for (const fl of field.flames) { fl.scale.set(1 + Math.sin(t * 13 + fl.position.x) * 0.08, 1 + Math.sin(t * 17 + fl.position.z) * 0.18, 1 + Math.cos(t * 11) * 0.08); }
  const pf = PRESETS[view.light].fire; field.lights.forEach((l, i) => (l.intensity = view.sketch ? 0 : pf * (0.85 + Math.sin(t * 9 + i * 2) * 0.1 + Math.sin(t * 23 + i) * 0.05)));
  checkLight.intensity = checkGlow.visible && !view.sketch ? 4 + Math.sin(t * 6) * 2 : 0;
  if (checkGlow.visible) { checkGlow.material.opacity = 0.6 + Math.sin(t * 6) * 0.3; checkGlow.scale.setScalar(1 + Math.sin(t * 6) * 0.06); }
  if (selRing.visible) { selRing.material.opacity = 0.7 + Math.sin(t * 5) * 0.25; if (game.selPiece && !game.busy) game.selPiece.root.position.y = heightAt(game.selPiece.root.position.x, game.selPiece.root.position.z) + 0.06 + Math.sin(t * 5) * 0.02; }
}

// ============ boot ============
let board2d = null;
if (MODE2D) { // swap in a fresh canvas (a failed WebGL attempt can leave the original unusable) and hide the 3D-only controls
  const c2 = document.createElement('canvas'); c2.id = 'c'; c2.setAttribute('aria-label', '2D 棋盘'); canvas.replaceWith(c2);
  document.body.classList.add('r2d');
  document.querySelectorAll('.only3d').forEach((b) => { b.disabled = true; b.style.display = 'none'; });
  const tt = document.querySelector('#top .title small'); if (tt) tt.textContent = '2D';
  board2d = createBoard2D({ canvas: c2, game, view, tween, ease, sfx, onSquare: (sq) => onSquareClick(sq) });
}
onResize(); applyLight();
let restored = false;
const roomParam = params.get('room') ? normalizeRoomCode(params.get('room')) : null;
if (roomParam && params.get('host') === '1') {
  const saved = sessionStorage.getItem(hostKey(roomParam));
  if (saved) {
    const s = JSON.parse(saved); game.mode = 'online'; game.netRole = 'host'; game.hostSide = s.hostSide; game.mySide = s.hostSide; game.room = roomParam; game.netResumed = true;
    newGame({ pos: Position.load(s.pos) }); if (s.result) game.result = s.result;
    startOnline('host', roomParam, s.hostSide); $('#roomCode').textContent = roomParam; $('#roomLink').value = shareLink(roomParam); restored = true;
    toast('已恢复房间 ' + roomParam + '，等待对手重连');
  }
}
if (!restored && roomParam) { joinRoom(roomParam); restored = true; }
if (!restored) {
  try { const s = JSON.parse(localStorage.getItem('xqbf-save') || 'null'); if (s && s.pos && !params.has('fresh')) { game.mode = s.mode === 'ai' ? 'ai' : 'local'; game.human = s.mode === 'ai' ? s.human : { 1: true, '-1': true }; game.aiLevel = s.aiLevel || 'medium'; newGame({ pos: Position.load(s.pos) }); if (s.result) { game.result = s.result; } restored = true; } } catch (e) { }
  if (!restored) newGame();
  if (!params.has('nomenu')) openMenu('local');
}
setNetStatus(game.net ? game.net.state || 'connecting' : 'closed', game.net ? game.net._lastInfo : null);
// leave cleanly (relay: bye + clear retained presence) so the other side notices at once; bfcache restores reload
addEventListener('pagehide', () => { if (game.net) try { game.net.close(); } catch (e) { } });
addEventListener('pageshow', (e) => { if (e.persisted && game.mode === 'online') location.reload(); });
// 战场底噪: no background music (it read as a loop), just an occasional horn or drum call from the valley.
// Browsers only allow audio after a gesture, so the ambience starts on the first tap/keypress anywhere on the page.
const kickAudio = () => { if (sfx.muted) return; sfx.ensure(); sfx.startAmbience(); };
addEventListener('pointerdown', kickAudio, { once: true });
addEventListener('keydown', kickAudio, { once: true });
frame();
$('#loading').classList.add('done');
if (MODE2D) setTimeout(() => toast('当前设备不支持 3D，已切换到 2D 棋盘', 4500), 300);

// test / debug hooks
window.__xq = {
  game, view, events, THREE, scene, camera, controls, mode2d: MODE2D, board2d, fallbackReason, sfx,
  screenOf: (iccs) => { const sq = Position.parseIccs(iccs + 'a0') / 90 | 0; if (MODE2D) return board2d.screenOf(sq); return null; },
  get timeScale() { return timeScale; }, set timeScale(v) { timeScale = v; },
  play: (iccs) => submitMove(Position.parseIccs(iccs), 'local'),
  load: (s) => loadString(s), sketch: (on) => { view.sketch = on; applyLight(); }, light: (n) => { view.light = n; view.sketch = false; applyLight(); },
  set2D, closeMenu, openMenu, select: (iccs) => select(Position.parseIccs(iccs + 'a0') / 90 | 0), newGame, startOnline, createRoom, joinRoom,
  idle: () => game.chain, fps: () => window.__fps,
  cine: () => (cine ? cine.phase : null),
  braced: () => [...allPieces].filter((p) => p.brace).map((p) => ({ type: p.type, hz: +p.holder.position.z.toFixed(3), yaw: +p.holder.rotation.y.toFixed(3) })),
  // debug: drop a piece straight into its guard without running a capture, so the brace can be inspected per type
  braceTest: (type, side) => { const p = [...allPieces].find((q) => q.type === type && q.side === side); if (!p) return false; braceStart(p, new THREE.Vector3(0, 0, -1)); return true; },
  camPose: () => ({ pos: camera.position.toArray().map((n) => +n.toFixed(3)), tgt: controls.target.toArray().map((n) => +n.toFixed(3)), r: +camera.position.distanceTo(controls.target).toFixed(3) }),
  arrows: () => arrows.map((a) => ({ busy: !!a.userData.busy, vis: a.visible, p: a.position.toArray().map((n) => +n.toFixed(2)) })),
  advance: (sec, h = 1 / 60) => { for (let x = 0; x < sec; x += h) simStep(h); },
  render: () => { if (MODE2D) return board2d.draw(simTime); composer.render(); }, // headless/background tabs don't tick rAF
};
