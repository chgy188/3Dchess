// 程序化模型: 棋子兵种 + 沙盘战场. All geometry is built from Three.js primitives and baked
// (merged per animated part, vertex-coloured) to keep draw calls low.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const PAL = {
  red: { main: '#a63420', dark: '#5e1a10', trim: '#b38a4a', trim2: '#d3b478', cloth: '#96301f', flag: '#8d2018', plume: '#b03b26', horse: '#7c4426', horseDark: '#432519', disc: '#a63420', discRim: '#b38a4a', pants: '#3f1e16', ink: '#5f1208' },
  black: { main: '#2a5a5c', dark: '#12292b', trim: '#6f6047', trim2: '#9a8763', cloth: '#2b5350', flag: '#1a1c1e', plume: '#222a2c', horse: '#8b867c', horseDark: '#494540', disc: '#2a5a5c', discRim: '#8f7748', pants: '#18292a', ink: '#0c1e20' },
};
export const COMMON = { skin: '#d7aa84', wood: '#7d5230', woodDark: '#4f331b', iron: '#585d64', steel: '#c4c8cd', ivory: '#e8dcc2', elephant: '#87837f', elephantDark: '#666260', stone: '#9d978c', rope: '#bda778', boot: '#241a14', straw: '#c9ab5c' };

// Material response per palette slot: [roughness, metalness]. Steel/gold are metals (low rough, high
// metal), cloth/skin/straw are dielectric and dull; lacquer armour is smooth but non-metal. Looked up
// by hex so unit builders keep passing plain colour strings.
const RM_NAMED = {
  steel: [0.36, 0.9], iron: [0.5, 0.85], ivory: [0.42, 0.02], stone: [0.9, 0.0], wood: [0.72, 0.0],
  woodDark: [0.66, 0.0], skin: [0.58, 0.0], rope: [0.95, 0.0], straw: [0.9, 0.0], boot: [0.82, 0.0],
  elephant: [0.78, 0.0], elephantDark: [0.82, 0.0],
  // Lacquer and cloth are nearly diffuse. The old values (0.34/0.45 roughness) put a sharp environment highlight on
  // every rounded surface, which is what made the figures read as glazed ceramic toys rather than painted armour.
  main: [0.56, 0.06], dark: [0.62, 0.05], trim: [0.42, 0.85], trim2: [0.4, 0.9], cloth: [0.95, 0.0],
  flag: [0.95, 0.0], plume: [0.92, 0.0], horse: [0.68, 0.0], horseDark: [0.72, 0.0], pants: [0.9, 0.0],
  discRim: [0.28, 0.9], ink: [0.8, 0.0],
};
const RM_LOOKUP = new Map();
for (const [k, c] of Object.entries(COMMON)) if (RM_NAMED[k]) RM_LOOKUP.set(c.toLowerCase(), RM_NAMED[k]);
for (const pal of [PAL.red, PAL.black]) for (const [k, c] of Object.entries(pal)) if (RM_NAMED[k]) RM_LOOKUP.set(c.toLowerCase(), RM_NAMED[k]);
const RM_DEFAULT = [0.82, 0.02];
export function rmFor(color) { return RM_LOOKUP.get(String(color).toLowerCase()) || RM_DEFAULT; }

// ---------- shared materials (toon + ink outline + sketch hatching) ----------
export const SK = { uSketch: { value: 0 }, uPaper: { value: new THREE.Color('#f5f3ec') }, uInk: { value: new THREE.Color('#1c1712') }, uDpr: { value: 1 } };
function gradientMap(steps) {
  const data = new Uint8Array(steps.length * 4);
  steps.forEach((v, i) => { data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = v; data[i * 4 + 3] = 255; });
  const t = new THREE.DataTexture(data, steps.length, 1); t.minFilter = t.magFilter = THREE.NearestFilter; t.needsUpdate = true; return t;
}
export const GRAD = gradientMap([95, 170, 225, 255]);
const HATCH_GLSL = (k) => `
#include <opaque_fragment>
if (uSketch > 0.5) {
  float lum = dot(gl_FragColor.rgb, vec3(0.299, 0.587, 0.114)) * ${k.toFixed(2)};
  vec2 fc = gl_FragCoord.xy / uDpr;
  float d1 = abs(fract((fc.x + fc.y) / 5.0) - 0.5);
  float d2 = abs(fract((fc.x - fc.y) / 5.0) - 0.5);
  float l1 = 1.0 - smoothstep(0.08, 0.2, d1);
  float l2 = 1.0 - smoothstep(0.08, 0.2, d2);
  float h = 0.0;
  if (lum < 0.62) h = l1 * 0.75;
  if (lum < 0.38) h = max(h, l2 * 0.85);
  gl_FragColor = vec4(mix(uPaper, uInk, h), gl_FragColor.a);
}`;
export function patchMaterial(mat, opts = {}) {
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, SK);
    // opts.rm: per-vertex roughness/metalness (aRM) so one baked mesh can hold metal, lacquer, cloth, skin
    if (opts.rm) sh.vertexShader = 'attribute vec2 aRM; varying vec2 vRM;\n' + sh.vertexShader
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n  vRM = aRM;');
    let f = sh.fragmentShader
      .replace('#include <color_fragment>', opts.noHatch ? '#include <color_fragment>\n if (uSketch > 0.5) { float gy = dot(diffuseColor.rgb, vec3(0.299,0.587,0.114)); diffuseColor.rgb = vec3(smoothstep(0.05, 0.5, gy) * 0.9 + 0.05); }' : '#include <color_fragment>\n if (uSketch > 0.5) diffuseColor.rgb = vec3(0.93);')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n if (uSketch > 0.5) totalEmissiveRadiance *= 0.0;')
      .replace('#include <opaque_fragment>', opts.noHatch ? '#include <opaque_fragment>' : HATCH_GLSL(opts.rm ? 0.72 : 1.0));
    if (opts.rm) f = f.replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\n  roughnessFactor = vRM.x;\n  metalnessFactor = vRM.y;');
    sh.fragmentShader = 'uniform float uSketch; uniform vec3 uPaper; uniform vec3 uInk; uniform float uDpr;\n' + (opts.rm ? 'varying vec2 vRM;\n' : '') + f;
  };
  mat.customProgramCacheKey = () => 'xq-sketch' + (opts.noHatch ? '-nh' : '') + (opts.rm ? '-rm' : '');
  return mat;
}
export const MAT = {
  toon: patchMaterial(new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: GRAD })),
  // pieces only: PBR so steel/gold read as metal; per-vertex roughness+metalness ride on aRM
  unit: patchMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0.02 }), { rm: true }),
  outline: new THREE.MeshBasicMaterial({ color: '#24170f', side: THREE.BackSide }),
};
MAT.outline.onBeforeCompile = (sh) => { Object.assign(sh.uniforms, SK); sh.fragmentShader = 'uniform float uSketch; uniform vec3 uInk;\n' + sh.fragmentShader.replace('#include <opaque_fragment>', '#include <opaque_fragment>\n if (uSketch > 0.5) gl_FragColor.rgb = uInk;'); };
MAT.outline.customProgramCacheKey = () => 'xq-outline';

// ---------- Kit: collects primitives, bakes into one vertex-coloured mesh + outline hull ----------
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _v = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color();
let OUTLINE_W = 0.0105;
export function setOutlineWidth(w) { OUTLINE_W = w; }
function prep(geo) { let g = geo.index ? geo.toNonIndexed() : geo.clone(); g.deleteAttribute('uv'); g.clearGroups(); return g; }
export class Kit {
  constructor(noOutline = false) { this.g = []; this.o = []; this.noOutline = noOutline; }
  add(geo, color, p, r, s, outline = true, rm) {
    p = p || [0, 0, 0]; r = r || [0, 0, 0]; s = s || [1, 1, 1];
    const base = prep(geo);
    _m.compose(_v.set(p[0], p[1], p[2]), _q.setFromEuler(_e.set(r[0], r[1], r[2])), _s.set(s[0], s[1], s[2]));
    const g = base.clone().applyMatrix4(_m);
    _c.set(color);
    const rmv = rm || rmFor(color);
    const n = g.attributes.position.count, col = new Float32Array(n * 3), rma = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b;
      rma[i * 2] = rmv[0]; rma[i * 2 + 1] = rmv[1];
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('aRM', new THREE.BufferAttribute(rma, 2));
    this.g.push(g);
    if (outline && !this.noOutline) {
      base.computeBoundingBox(); const bb = base.boundingBox, size = new THREE.Vector3(), ctr = new THREE.Vector3();
      bb.getSize(size); bb.getCenter(ctr);
      const f = [0, 1, 2].map((i) => 1 + (2 * OUTLINE_W) / Math.max(size.getComponent(i) * Math.abs(s[i]), 0.004));
      const o = base.clone(); o.deleteAttribute('normal');
      o.translate(-ctr.x, -ctr.y, -ctr.z); o.scale(f[0], f[1], f[2]); o.translate(ctr.x, ctr.y, ctr.z); o.applyMatrix4(_m);
      this.o.push(o);
    }
    return this;
  }
  box(w, h, d, col, p, r, ol) { return this.add(new THREE.BoxGeometry(w, h, d), col, p, r, [1, 1, 1], ol); }
  cyl(rt, rb, h, col, p, r, seg = 16, ol) { return this.add(new THREE.CylinderGeometry(rt, rb, h, seg), col, p, r, [1, 1, 1], ol); }
  cone(rad, h, col, p, r, seg = 10, ol) { return this.add(new THREE.ConeGeometry(rad, h, seg), col, p, r, [1, 1, 1], ol); }
  sph(rad, col, p, s = [1, 1, 1], r = [0, 0, 0], seg = 14, ol) { return this.add(new THREE.SphereGeometry(rad, seg, Math.max(8, seg * 0.7 | 0)), col, p, r, s, ol); }
  hemi(rad, col, p, s = [1, 1, 1], r = [0, 0, 0]) { return this.add(new THREE.SphereGeometry(rad, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), col, p, r, s, true); }
  torus(R, t, col, p, r, ol) { return this.add(new THREE.TorusGeometry(R, t, 8, 24), col, p, r, [1, 1, 1], ol); }
  // beam between two points
  beam(a, b, th, col, ol = true, round = false) {
    const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), d = B.clone().sub(A), len = d.length(), mid = A.clone().add(B).multiplyScalar(0.5);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()); const e = new THREE.Euler().setFromQuaternion(q);
    const geo = round ? new THREE.CylinderGeometry(th / 2, th / 2, len, 6) : new THREE.BoxGeometry(th, len, th);
    return this.add(geo, col, mid.toArray(), [e.x, e.y, e.z], [1, 1, 1], ol);
  }
  bake(group, shadow = true, mat = MAT.toon) {
    if (!this.g.length) return group;
    const geo = mergeGeometries(this.g); geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, mat); mesh.castShadow = shadow; mesh.receiveShadow = true; group.add(mesh);
    if (this.o.length) { const og = mergeGeometries(this.o); const om = new THREE.Mesh(og, MAT.outline); om.userData.outline = true; group.add(om); }
    return group;
  }
}

// Part tree helper: each named part is a Group with its own Kit, baked at the end.
class Rig {
  constructor() { this.root = new THREE.Group(); this.kits = new Map(); this.parts = {}; this.kits.set(this.root, new Kit(true)); }
  k(g = this.root) { return this.kits.get(g); }
  part(name, parent, pos = [0, 0, 0], rot = [0, 0, 0]) { const g = new THREE.Group(); g.position.set(...pos); g.rotation.set(...rot); g.name = name; (parent || this.root).add(g); this.kits.set(g, new Kit(true)); if (name) this.parts[name] = g; return g; }
  bake() { for (const [g, k] of this.kits) k.bake(g, true, MAT.unit); return this; }
}

// ---------- unit builders (forward = -Z, ground at y=0) ----------
// Every figure is a real bone chain — hips → chest → head, shoulders → upper arm → forearm → fist, hips → thigh →
// shin → foot — and each bone owns its own geometry. `collectSkin()`/`createPiece()` merge all of it into one
// SkinnedMesh, so joints bend continuously instead of being rigid boxes glued at a seam. Armour is authored as
// overlapping lames (rows of small plates with gold-rimmed edges), not as smooth barrels, and the face is an iron
// menpō (面甲) with eye slits and a mouth grille — there is deliberately no skin anywhere on the head.
function humanoid(rig, parent, P, o = {}) {
  const S = o.scale || 1; const g = rig.part(o.name || 'body', parent, [0, 0, 0]); g.scale.setScalar(S);
  const AR = o.armor || P.main;                 // lacquer plate colour
  const GOLD = o.trim || P.trim;                // brass / gilt fittings
  const HELM = o.helm || GOLD;                  // helmet bowl: gilt for 帅/仕, dull iron for 兵/卒
  const IRON = COMMON.iron, STEEL = COMMON.steel;
  const MAIL = '#474d56', LEATH = '#4a3423', PAD = '#211c17';
  // ---- legs: the rigid version used by riders; 兵/仕 swap in the plated IK legs below ----
  const legL = rig.part('legL', g, [-0.045, 0.235, 0]), legR = rig.part('legR', g, [0.045, 0.235, 0]);
  for (const L of [legL, legR]) {
    rig.k(L).cyl(0.056, 0.042, 0.19, P.pants, [0, -0.095, 0], 0, 12)            // padded hose, tapered
      .cyl(0.048, 0.038, 0.1, AR, [0, -0.05, -0.004], 0, 12, false)             // cuisse
      .cyl(0.04, 0.04, 0.007, GOLD, [0, -0.099, -0.004], 0, 12, false)           // its rim
      .sph(0.036, STEEL, [0, -0.146, -0.008], [1, 0.9, 1], [0, 0, 0], 12, false) // knee cop
      .cyl(0.034, 0.026, 0.075, P.pants, [0, -0.183, 0], 0, 12)                  // shin
      .box(0.054, 0.04, 0.088, COMMON.boot, [0, -0.21, -0.014])                 // boot
      .box(0.044, 0.028, 0.048, LEATH, [0, -0.214, -0.056], [0.15, 0, 0], false); // toe
  }
  const up = rig.part('upper', g, [0, 0.24, 0]); const k = rig.k(up);
  const BELT = o.beltY != null ? o.beltY : 0.05;
  // Squash a cylinder in Z. A torso, a skirt, a shoulder are rounded *slabs* — wide and shallow. Cylinders with a
  // round cross-section are the single biggest reason a figure reads as a barrel on legs.
  const ec = (rt, rb, h, col, p, zs = 0.74, r = [0, 0, 0], seg = 14) =>
    k.add(new THREE.CylinderGeometry(rt, rb, h, seg), col, p, r, [1, 1, zs], false);
  // ---- 战袍: pelvis → pinched waist → ribs → chest. Four segments, each a different width, so the profile has a
  // waist and a ribcage instead of one long taper (a single cone is a wooden skittle, which is what got rejected).
  ec(0.057, 0.060, 0.058, P.cloth, [0, 0.029, 0])   // pelvis  0.000-0.058
    .add(new THREE.CylinderGeometry(0.050, 0.057, 0.05, 14), P.cloth, [0, 0.083, 0], [0, 0, 0], [1, 1, 0.74], false)  // waist
    .add(new THREE.CylinderGeometry(0.065, 0.050, 0.054, 14), P.cloth, [0, 0.135, 0], [0, 0, 0], [1, 1, 0.74], false) // ribs
    .add(new THREE.CylinderGeometry(0.073, 0.066, 0.05, 14), P.cloth, [0, 0.187, 0], [0, 0, 0], [1, 1, 0.74], false);  // chest
  // 交领: the coat's crossed lapels over a dark inner robe, then the leather belt and its brass buckle
  k.beam([-0.052, 0.205, -0.040], [0.024, 0.125, -0.052], 0.016, P.dark, false)
    .beam([0.052, 0.205, -0.040], [-0.024, 0.135, -0.052], 0.012, LEATH, false)
    .add(new THREE.CylinderGeometry(0.062, 0.064, 0.022, 14), LEATH, [0, BELT, 0], [0, 0, 0], [1, 1, 0.76], false)
    .box(0.034, 0.024, 0.014, GOLD, [0, BELT, -0.046], 0, false)
    .box(0.016, 0.010, 0.008, P.dark, [0, BELT, -0.053], 0, false);
  // lamellar bib (两当): plates on the chest and the back only, each row set on the coat's own ellipse so the lames
  // follow the body instead of floating off a barrel
  const rows = [[0.105, 0.056], [0.148, 0.066], [0.190, 0.073]];
  for (let r = 0; r < rows.length; r++) {
    const [y, rad] = rows[r];
    for (let i = 0; i < 4; i++) {
      const a = Math.PI + (i - 1.5 + (r % 2 ? 0.16 : 0)) * 0.27;
      k.box(0.046, 0.040, 0.005, r === 1 ? P.dark : AR, [Math.sin(a) * rad, y, Math.cos(a) * rad * 0.74], [0.08, a, 0], false);
    }
    for (let i = 0; i < 3; i++) {
      const a = (i - 1) * 0.40 + (r % 2 ? 0.20 : 0);
      k.box(0.042, 0.040, 0.005, AR, [Math.sin(a) * rad, y, Math.cos(a) * rad * 0.74], [0.08, a, 0], false);
    }
  }
  // 护心镜 on the breastbone
  k.cyl(0.028, 0.028, 0.010, GOLD, [0, 0.155, -0.050], [Math.PI / 2, 0, 0], 12, false)
    .sph(0.016, GOLD, [0, 0.155, -0.056], [1, 1, 0.5], [0, 0, 0], 10, false);
  if (o.breastplate) k.box(0.082, 0.092, 0.010, GOLD, [0, 0.145, -0.050], [0.1, 0, 0]).box(0.052, 0.052, 0.009, P.main, [0, 0.145, -0.057], [0.1, 0, 0], false);
  // shoulders: the chest slopes *into* the collar as one continuous cloth mass, then a leather collar band. The old
  // full-width disc yoke plus a bare neck column read as a head on a plinth; nothing here is a plinth.
  ec(0.033, 0.036, 0.048, P.cloth, [-0.066, 0.196, 0], 0.92)   // left deltoid, merging with the chest
    .add(new THREE.CylinderGeometry(0.033, 0.036, 0.048, 14), P.cloth, [0.066, 0.196, 0], [0, 0, 0], [1, 1, 0.92], false)
    .add(new THREE.CylinderGeometry(0.046, 0.072, 0.048, 16), P.cloth, [0, 0.214, 0], [0, 0, 0], [1, 1, 0.8], false)  // cowl
    .add(new THREE.CylinderGeometry(0.046, 0.049, 0.014, 16), '#3d2b1e', [0, 0.242, 0], [0, 0, 0], [1, 1, 0.84], false); // 盆领 collar band
  k.cyl(0.026, 0.030, 0.026, '#1c2226', [0, 0.256, 0], 0, 10, false);  // neck, dark: it must read as shadow under the jaw
  // ---- 战裙: a cloth under-skirt plus eight flat plates. The previous flaring cone (r 0.126 at the hem) turned the
  // whole piece into a bell and hid the legs; plates keep the stride readable and say "armour skirt", not "gown".
  ec(0.060, 0.070, 0.075, P.cloth, [0, -0.037, 0], 0.80);
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4 + Math.PI / 8;
    k.box(0.034, 0.082, 0.005, i % 2 ? AR : P.dark, [Math.sin(a) * 0.068, -0.042, Math.cos(a) * 0.054], [0.10, a, 0], false);
  }
  // ---- head: a bone of its own, pivoting at the neck. The pivot sits just above the collar band (0.253) so the
  // mask clears it, but low enough that the head is on the shoulders instead of on a stalk.
  const hd = rig.part('head', up, [0, 0.255, 0]); hd.scale.setScalar(0.84); // ~1:5 head-to-body: a warrior, not a figurine
  const hk = rig.k(hd);
  hk.sph(0.05, PAD, [0, 0.062, 0.006])                                      // padded coif: only the crown shows
    // 铁网面罩 (wire-mesh mask): a dark void where the face would be, laced over with a black cage of thin bars —
    // a perimeter frame plus 4 verticals and 3 horizontals. No forged plate, no grey slab, no skin: from any
    // distance the head reads as a dark grilled mask under a helmet.
    .box(0.062, 0.058, 0.006, '#0a0c0e', [0, 0.032, -0.026], [0.05, 0, 0], 12, false)   // the void behind the mesh
    // the bars have to be *lighter* than the void, or the whole face collapses into one black hole framed in red.
    // The whole grille also sits *below* the helmet rim (0.0585) — poking it up through the rim turned the brow into
    // a row of grey teeth.
    .box(0.068, 0.008, 0.010, '#4d545c', [0, 0.0605, -0.030], [0.05, 0, 0])             // brow bar
    .box(0.064, 0.007, 0.010, '#4d545c', [0, 0.006, -0.029], [0.05, 0, 0])              // jaw bar
    .box(0.008, 0.056, 0.010, '#4d545c', [-0.030, 0.032, -0.028], [0, 0.3, 0])          // side frame
    .box(0.008, 0.056, 0.010, '#4d545c', [0.030, 0.032, -0.028], [0, -0.3, 0]);
  for (let i = 0; i < 4; i++) hk.box(0.005, 0.048, 0.007, '#3b424b', [-0.021 + i * 0.014, 0.032, -0.0335], [0.05, 0, 0], 10, false);
  for (let i = 0; i < 3; i++) hk.box(0.056, 0.005, 0.007, '#3b424b', [0, 0.044 - i * 0.014, -0.0335], [0.05, 0, 0], 10, false);
  // 兜鍪: a *tall* bowl on a proud brow rim. A plain hemisphere read as a mixing bowl on the shoulders — the dome is
  // stretched to 1.24× height and banded, and the 顿项 hangs off it in three curved metal lames (not two red planks).
  hk.hemi(0.050, HELM, [0, 0.068, 0.004], [1.04, 1.14, 1.02])
    .cyl(0.0545, 0.0562, 0.012, HELM, [0, 0.064, 0.004], 0, 16)                       // brow rim, clearly proud of the bowl
    .torus(0.0335, 0.0035, IRON, [0, 0.101, 0.004], [Math.PI / 2, 0, 0], false)        // forged band round the bowl
    .cyl(0.0075, 0.005, 0.022, IRON, [0, 0.124, 0.004], 0, 8, false)                   // finial stem
    .sph(0.0115, GOLD, [0, 0.140, 0.004]);                                             // finial knob
  for (let i = 0; i < 3; i++) { // 顿项: three lames curving round the back of the neck
    const a = (i - 1) * 0.52, r = 0.051;
    hk.box(0.046, 0.024 + i * 0.003, 0.008, HELM, [Math.sin(a) * r, 0.039 - i * 0.002, Math.cos(a) * r * 0.86], [-0.1, a, 0], false);
  }
  hk.box(0.008, 0.028, 0.020, HELM, [-0.048, 0.046, 0.006], [0, 0.1, 0.05], false)     // 护耳 L
    .box(0.008, 0.028, 0.020, HELM, [0.048, 0.046, 0.006], [0, -0.1, -0.05], false);   // 护耳 R
  if (o.plume !== false) hk.cone(o.bigPlume ? 0.05 : 0.028, o.bigPlume ? 0.15 : 0.085, P.plume, [0, o.bigPlume ? 0.225 : 0.187, 0.004], [o.bigPlume ? 0.35 : 0.15, 0, 0], 7);
  if (o.cape) { const cp = rig.part('cape', up, [0, 0.06, 0.085], [0.14, 0, 0]); rig.k(cp).box(0.19, 0.30, 0.014, P.cloth, [0, 0, 0]).box(0.19, 0.022, 0.016, P.trim, [0, 0.148, -0.011]); }
  if (o.wings) { hk.box(0.011, 0.075, 0.042, P.trim2, [-0.056, 0.115, 0.012], [0, 0, 0.4]).box(0.011, 0.075, 0.042, P.trim2, [0.056, 0.115, 0.012], [0, 0, -0.4]); }
  // ---- arms: shoulder → upper arm → elbow cop → forearm → fist, all tapered, hanging just clear of the coat so the
  // arm reads as a separate limb instead of being welded into the torso silhouette.
  const armL = rig.part('armL', up, [-0.076, 0.196, 0], [0, 0, 0.09]), armR = rig.part('armR', up, [0.076, 0.196, 0], [o.armR || -0.35, 0, -0.09]);
  for (const A of [armL, armR]) {
    rig.k(A)
      .cyl(0.030, 0.025, 0.10, P.cloth, [0, -0.052, 0], 0, 12)                  // padded sleeve
      .cyl(0.031, 0.026, 0.042, AR, [0, -0.042, -0.002], 0, 12, false)          // rerebrace
      .sph(0.024, IRON, [0, -0.104, 0], [1, 0.85, 1], [0, 0, 0], 10, false)     // couter (elbow cop)
      .cyl(0.025, 0.021, 0.088, P.cloth, [0, -0.152, 0], 0, 12)                 // forearm
      .cyl(0.023, 0.027, 0.020, LEATH, [0, -0.192, 0], 0, 12, false)            // wrist cuff
      .sph(0.024, LEATH, [0, -0.216, -0.004], [1.05, 0.95, 1], [0, 0, 0], 10)   // fist
      .box(0.032, 0.028, 0.036, LEATH, [0, -0.216, -0.012], 0, false)           // back of the hand
      .box(0.011, 0.014, 0.026, LEATH, [0.019, -0.214, -0.004], [0, 0.3, 0], false) // thumb
      // 披膊: three lames stepping down over the deltoid. A dome on the shoulder read as a ball bolted on, and a
      // single wide plate read as a shelf — small overlapping lames at least follow the slope of a shoulder.
      .box(0.056, 0.012, 0.070, AR, [0, 0.012, 0], [0, 0, 0.18])
      .box(0.054, 0.011, 0.068, AR, [0.002, -0.004, 0], [0, 0, 0.26], false)
      .box(0.050, 0.010, 0.062, AR, [0.004, -0.019, 0], [0, 0, 0.34], false)
      .sph(0.006, GOLD, [0, 0.020, 0], [1, 1, 1], [0, 0, 0], 8, false);         // stud
  }
  return { g, up, armL, armR, legL, legR, head: hd };
}

// Two-link leg with a levelled foot. Angles come from IK against the hip height and the wanted foot offset, so
// a front/back stance keeps both soles exactly on y=0 — hand-tuned angles always float or sink a few centimetres.
// Returns thigh/shin/foot groups: gait() needs all three to swing the hip, fold the knee and roll the sole.
function ikLegs(rig, parent, P, o = {}) {
  const L1 = o.L1 || 0.146, L2 = o.L2 || 0.11, hipY = o.hipY != null ? o.hipY : 0.2, out = {};
  const AR = o.armor || P.main, GOLD = o.trim || P.trim, IRON = COMMON.iron, STEEL = COMMON.steel, LEATH = '#463122', PAD = '#211c17';
  const sides = [['legL', 'shinL', 'footL', -1, o.fwdF != null ? o.fwdF : 0.11], ['legR', 'shinR', 'footR', 1, o.fwdB != null ? o.fwdB : -0.11]];
  for (const [tn, sn, fn, s, fwd] of sides) {
    const d = Math.min(L1 + L2 - 0.002, Math.hypot(hipY, fwd));
    const th = Math.atan2(fwd, hipY);
    const a = th + Math.acos(Math.max(-1, Math.min(1, (d * d + L1 * L1 - L2 * L2) / (2 * d * L1))));
    const knee = Math.PI - Math.acos(Math.max(-1, Math.min(1, (L1 * L1 + L2 * L2 - d * d) / (2 * L1 * L2))));
    const b = a - knee; // shin angle in world terms; the child rotation is the difference
    const thigh = rig.part(tn, parent, [s * (o.hipX || 0.055), hipY, o.hipZ || 0]);
    const TW = o.thighW || 0.062, TD = o.thighD || 0.072, SW = o.shinW || 0.054, SD = o.shinD || 0.06;
    // Tapered, never a box: a thigh that narrows into the knee and a calf that swells then thins into the ankle is
    // most of the difference between a figure and a marionette's stick leg.
    rig.k(thigh).cyl(TW * 0.86, TW * 0.6, L1, P.pants, [0, -L1 / 2, 0], 0, 14)               // thigh
      .cyl(TW * 0.8, TW * 0.62, L1 * 0.55, AR, [0, -L1 * 0.31, -TD * 0.1], 0, 14, false)     // cuisse, wrapping the thigh
      .cyl(TW * 0.66, TW * 0.66, 0.008, GOLD, [0, -L1 * 0.57, -TD * 0.1], 0, 14, false)      // its gilt rim
      .sph(SW * 0.6, IRON, [0, -L1 + 0.004, -TD * 0.08], [1, 0.8, 1], [0, 0, 0], 12, false); // poleyn (knee cop)
    const shin = rig.part(sn, thigh, [0, -L1, 0]);
    // calf belly, 绑腿 (cloth wraps) with two leather straps, ankle ball — no plate greave
    rig.k(shin).cyl(SW * 0.78, SW * 0.5, L2 - 0.012, P.pants, [0, -(L2 - 0.012) / 2, 0], 0, 14)
      .sph(SW * 0.62, P.pants, [0, -0.026, 0.002], [1, 1.5, 1], [0, 0, 0], 12, false)          // calf muscle
      .cyl(SW * 0.74, SW * 0.5, L2 - 0.03, P.cloth, [0, -(L2 - 0.022) / 2, 0], 0, 14, false)  // 绑腿
      .cyl(SW * 0.6, SW * 0.6, 0.007, LEATH, [0, -(L2 - 0.022) * 0.5, 0], 0, 14, false)
      .cyl(SW * 0.53, SW * 0.53, 0.008, LEATH, [0, -(L2 - 0.03), 0], 0, 14, false)
      .sph(SW * 0.46, COMMON.boot, [0, -(L2 - 0.03), 0], [1, 1, 1], [0, 0, 0], 10, false);    // ankle
    const foot = rig.part(fn, shin, [0, -(L2 - 0.03), 0]);
    const BW = o.bootW || 0.064, BD = o.bootD || 0.108;
    rig.k(foot).box(BW * 0.96, 0.01, BD * 0.92, PAD, [0, -0.018, -0.014], 0, false)           // sole
      .box(BW, 0.036, BD * 0.58, COMMON.boot, [0, -0.002, -0.012])                            // boot body
      .box(BW * 0.8, 0.03, BD * 0.42, LEATH, [0, -0.008, -0.056], [0.16, 0, 0], false)        // toe, turned up
      .box(BW * 0.84, 0.03, BD * 0.26, LEATH, [0, -0.002, 0.034], 0, false);                  // heel counter
    thigh.rotation.set(a, 0, -s * (o.spread || 0.18));
    shin.rotation.set(b - a, 0, s * (o.spread || 0.18) * 0.5);
    foot.rotation.set(-b, 0, 0); // sole stays flat on the sand whatever the knee does
    out[tn] = thigh; out[sn] = shin; out[fn] = foot;
  }
  return out;
}

// 枪: tapered ash shaft, steel socket, forged leaf blade with a centre ridge and a red tassel under the socket
function spear(rig, armR, P, len = 0.9) {
  const w = rig.part('weapon', armR, [0, -0.215, 0], [0.35, 0, 0]);
  const k = rig.k(w), STEEL = COMMON.steel, IRON = COMMON.iron, WOOD = COMMON.wood;
  const y0 = 0.22 - len * 0.42, y1 = y0 + len, top = y1;
  k.cyl(0.0085, 0.0105, len, WOOD, [0, y0 + len / 2, 0], 0, 8)
    .cyl(0.0118, 0.0118, 0.03, IRON, [0, y0 + 0.03, 0], 0, 8, false)          // butt cap
    .cyl(0.0105, 0.0135, 0.05, IRON, [0, top - 0.012, 0], 0, 8, false)        // socket
    .box(0.008, 0.05, 0.016, STEEL, [0, top - 0.03, 0])                       // langets down the shaft
    .box(0.021, 0.1, 0.007, STEEL, [0, top + 0.055, 0], 0, false)             // leaf blade
    .box(0.007, 0.1, 0.019, STEEL, [0, top + 0.055, 0], 0, false)             // its centre ridge (diamond section)
    .cone(0.012, 0.055, STEEL, [0, top + 0.135, 0], 0, 4, false)              // point
    .cone(0.03, 0.06, P.plume, [0, top - 0.055, 0], [Math.PI, 0, 0], 7, false) // tassel
    .box(0.005, 0.055, 0.005, P.plume, [-0.024, top - 0.075, 0], [0, 0, 0.2], false)
    .box(0.005, 0.05, 0.005, P.plume, [0.022, top - 0.072, 0.008], [0, 0, -0.16], false);
  return w;
}
// 剑: a straight double-edged jian — one flat tapered blade with a raised centre ridge, a short gilt guard and a
// pommel. (The old build swept five segments forward, each shifted in X without matching its own rotation, so from
// any angle the 士's sword read as a bent, kinked zig-zag.)
function sword(rig, armR, P, raised = true) {
  const w = rig.part('weapon', armR, [0, -0.215, 0], [raised ? -0.9 : 0.35, 0, 0]);
  const k = rig.k(w), STEEL = COMMON.steel, EDGE = '#aeb4bb', GOLD = P.trim, LEATH = '#4a3423';
  k.box(0.028, 0.05, 0.021, LEATH, [0, 0.024, 0])                            // grip
    .box(0.032, 0.006, 0.025, GOLD, [0, 0.012, 0], 0, false)
    .box(0.032, 0.006, 0.025, GOLD, [0, 0.036, 0], 0, false)
    .sph(0.016, GOLD, [0, -0.008, 0], [1, 0.8, 1], [0, 0, 0], 10, false)      // pommel
    .box(0.068, 0.012, 0.026, GOLD, [0, 0.052, 0], 0, false);                 // guard
  const y0 = 0.058, L = 0.30;
  k.box(0.026, L, 0.0075, STEEL, [0, y0 + L / 2, 0], 0, false)                // blade
    .box(0.008, L - 0.014, 0.0105, EDGE, [0, y0 + L / 2, 0], 0, false)        // centre ridge (diamond section)
    .box(0.019, 0.05, 0.0062, STEEL, [0, y0 + L + 0.024, 0], 0, false)        // tapering point
    .cone(0.0095, 0.028, STEEL, [0, y0 + L + 0.062, 0], 0, 4, false);         // tip
  return w;
}
// 戟: cavalry halberd — spear point, a crescent side blade on a crossbar, and a pennant under the head
function halberd(rig, armR, P) {
  const w = rig.part('weapon', armR, [0, -0.215, 0], [-0.25, 0, 0]);
  const k = rig.k(w), STEEL = COMMON.steel, IRON = COMMON.iron, WOOD = COMMON.wood;
  k.cyl(0.009, 0.011, 0.82, WOOD, [0, 0.42, 0], 0, 8)
    .cyl(0.0115, 0.0115, 0.028, IRON, [0, 0.03, 0], 0, 8, false)
    .cyl(0.011, 0.014, 0.05, IRON, [0, 0.815, 0], 0, 8, false)
    .box(0.019, 0.1, 0.007, STEEL, [0, 0.885, 0], 0, false)
    .cone(0.011, 0.05, STEEL, [0, 0.96, 0], 0, 4, false)
    .box(0.075, 0.014, 0.016, IRON, [0.045, 0.80, 0], 0, false)               // crossbar
    .box(0.012, 0.13, 0.008, STEEL, [0.085, 0.855, 0], [0, 0, 0.34], false)   // crescent blade, lower half
    .box(0.012, 0.09, 0.008, STEEL, [0.108, 0.925, 0], [0, 0, -0.42], false)  // and its hooked upper half
    .box(0.005, 0.14, 0.09, P.flag, [0, 0.66, 0.052], 0, false)               // pennant
    .cone(0.028, 0.06, P.plume, [0, 0.775, 0], [Math.PI, 0, 0], 7, false);    // tassel
  return w;
}

function buildSoldier(P) { // 兵/卒: braced spearman behind a small round shield, weight back on the rear leg
  const rig = new Rig(); const u = rig.part('unit', null, [0, 0, 0]);
  const h = humanoid(rig, u, P, { scale: 1.3, armR: 0.35, helm: '#767b82' }); // iron helmet for the ranks; the gilt bowl stays with 帅/仕
  // guard stance: lead leg (left) forward with the knee over the toe, rear leg (right) trailing with the heel
  // loaded — IK puts both soles on the sand exactly, which hand-tuned angles never did
  for (const L of [h.legL, h.legR]) L.parent.remove(L);
  ikLegs(rig, h.g, P, { hipY: 0.2, fwdF: 0.13, fwdB: -0.105, hipZ: 0.01, spread: 0.2, armor: P.main, trim: P.trim });
  h.up.position.set(0, 0.196, 0.038); h.up.rotation.set(-0.2, 0.22, 0); // chest tipped in, shield shoulder leading
  h.armL.rotation.set(0.95, 0.1, 0.2); // +x swings the limb forward: the shield hand reaches out in front of the chest
  h.armR.rotation.z = -0.22; // elbow out, so the pike passes beside the head instead of across the face
  const w = spear(rig, h.armR, P, 0.6); w.rotation.set(-1.7, 0, 0); // pike levelled at the gap, butt tucked at the hip
  w.userData.idle = true; // the levelled pike sways at the tip while he waits
  // round shield, face turned to the enemy: rim, dark back plate and a domed boss
  rig.k(h.armL).cyl(0.076, 0.076, 0.018, P.main, [-0.01, -0.175, -0.05], [Math.PI / 2, 0, 0], 14)
    .cyl(0.074, 0.074, 0.007, P.dark, [-0.01, -0.175, -0.037], [Math.PI / 2, 0, 0], 14, false)
    .sph(0.023, P.trim, [-0.01, -0.175, -0.063], [1, 1, 0.6]).torus(0.074, 0.006, P.trim, [-0.01, -0.175, -0.053], [0, 0, 0], false);
  return rig.bake();
}
function buildGuard(P) { // 仕/士: bodyguard with tower shield, raised sword, winged helmet
  const rig = new Rig(); const u = rig.part('unit', null, [0, 0, 0]);
  const h = humanoid(rig, u, P, { scale: 1.32, wings: true, bigPlume: true, armor: P.dark, armR: 0.32, helm: P.trim });
  // humanoid() makes one rigid box per leg; the walk cycle and the braced stance both need hip → knee → sole,
  // so rebuild them with the same IK legs (a shade of stagger, not a full lunge)
  for (const L of [h.legL, h.legR]) L.parent.remove(L);
  ikLegs(rig, h.g, P, { hipY: 0.24, fwdF: 0.055, fwdB: -0.06, hipX: 0.045, spread: 0.06, thighW: 0.058, thighD: 0.066, shinW: 0.052, shinD: 0.06, bootW: 0.062, armor: P.dark, trim: P.trim });
  h.up.rotation.set(-0.03, 0.16, 0); // square to the board but turned into the shield
  h.armR.rotation.z = -0.2; // sword arm clear of the tunic so the blade silhouette reads
  const sw = sword(rig, h.armR, P, true); sw.rotation.z = -0.55; // blade canted out past the shoulder, not across the chest
  sw.userData.idle = true; // the blade breathes with him instead of freezing
  rig.k(h.armL).box(0.035, 0.32, 0.2, P.main, [-0.035, -0.17, -0.07]).box(0.04, 0.3, 0.035, P.trim, [-0.04, -0.17, -0.07]).box(0.04, 0.035, 0.18, P.trim, [-0.04, -0.17, -0.07])
    .sph(0.03, P.trim2, [-0.06, -0.17, -0.07]).box(0.04, 0.02, 0.2, P.trim, [-0.035, -0.02, -0.07], 0, false).box(0.04, 0.02, 0.2, P.trim, [-0.035, -0.32, -0.07], 0, false);
  return rig.bake();
}
function buildGeneral(P, glyph) { // 帅/将: general on a command platform with banner and war drum
  const rig = new Rig(); const k = rig.k();
  // platform (part of root so the unit can rotate separately)
  const u = rig.part('unit', null, [0, 0, 0]); const pk = rig.k(u);
  pk.box(0.62, 0.07, 0.62, COMMON.woodDark, [0, 0.035, 0]).box(0.5, 0.07, 0.5, COMMON.wood, [0, 0.105, 0]).box(0.52, 0.018, 0.52, P.trim, [0, 0.145, 0], 0, false)
    .box(0.42, 0.06, 0.03, P.main, [0, 0.105, -0.252], 0, false);
  for (const [x, z] of [[-0.25, -0.25], [0.25, -0.25], [-0.25, 0.25], [0.25, 0.25]]) pk.cyl(0.018, 0.018, 0.16, P.trim, [x, 0.22, z], 0, 6).sph(0.024, P.trim2, [x, 0.31, z], [1, 1, 1], [0, 0, 0], 6);
  for (const [a, b] of [[[-0.25, 0.27, -0.25], [0.25, 0.27, -0.25]], [[-0.25, 0.27, 0.25], [0.25, 0.27, 0.25]], [[-0.25, 0.27, -0.25], [-0.25, 0.27, 0.25]], [[0.25, 0.27, -0.25], [0.25, 0.27, 0.25]]]) pk.beam(a, b, 0.014, P.dark, false);
  // war drum on stand
  pk.cyl(0.075, 0.075, 0.1, P.main, [-0.19, 0.25, 0.14], [Math.PI / 2, 0, 0.3], 12).cyl(0.078, 0.078, 0.012, COMMON.ivory, [-0.19, 0.25, 0.09], [Math.PI / 2, 0, 0.3], 12, false);
  const body = rig.part('fig', u, [0, 0.14, 0.02]);
  const h = humanoid(rig, body, P, { scale: 1.42, cape: true, bigPlume: true, armor: P.main, helm: P.trim2, armR: 0.95, breastplate: true });
  // command token (令牌) instead of a sword: held upright in front of the chest while parked, raised overhead to
  // pass the order to a piece (main.js commandOrder drives this same arm group)
  h.armR.userData.idle = true; // the token arm breathes with him while parked
  const tok = rig.part('token', h.armR, [0, -0.215, -0.01], [-1.5, 0, 0]); // points out of the fist: upright once the arm is bent forward
  rig.k(tok).box(0.034, 0.05, 0.03, COMMON.woodDark, [0, 0.02, 0]).box(0.1, 0.115, 0.026, P.trim2, [0, 0.1, 0])
    .box(0.11, 0.125, 0.014, P.trim, [0, 0.1, -0.008], 0, false).sph(0.016, P.trim, [0, 0.16, 0]).box(0.044, 0.026, 0.036, P.dark, [0, 0.1, -0.02], 0, false);
  // banner pole + flag
  const pole = rig.part('pole', u, [0.22, 0.14, 0.2]);
  rig.k(pole).cyl(0.014, 0.016, 1.5, COMMON.woodDark, [0, 0.75, 0], 0, 6).cone(0.03, 0.08, P.trim2, [0, 1.54, 0], 0, 6).cyl(0.01, 0.01, 0.42, P.trim, [-0.21, 1.42, 0], [0, 0, Math.PI / 2], 6);
  const flag = makeFlag(0.42, 0.5, P, glyph, 0.046); flag.position.set(-0.21, 1.17, 0); pole.add(flag); rig.parts.flag = flag;
  void k;
  return rig.bake();
}

// Flag plane with glyph texture, waved per-frame by updateFlag()
const flagTexCache = new Map();
export function flagTexture(P, glyph) {
  const key = P.flag + glyph; if (flagTexCache.has(key)) return flagTexCache.get(key);
  const c = document.createElement('canvas'); c.width = 128; c.height = 160; const x = c.getContext('2d');
  x.fillStyle = P.flag; x.fillRect(0, 0, 128, 160);
  x.strokeStyle = P.trim2; x.lineWidth = 8; x.strokeRect(6, 6, 116, 148);
  // flame tooth border
  x.fillStyle = P.trim; for (let i = 0; i < 8; i++) { x.beginPath(); x.moveTo(i * 16, 160); x.lineTo(i * 16 + 8, 146); x.lineTo(i * 16 + 16, 160); x.fill(); }
  if (glyph) { x.fillStyle = P.trim2; x.font = 'bold 84px "KaiTi","STKaiti","Kaiti SC","楷体","Noto Serif CJK SC","Noto Sans CJK SC",serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(glyph, 64, 76); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; flagTexCache.set(key, t); return t;
}
export function makeFlag(w, h, P, glyph, gap = 0.032) {
  const geo = new THREE.PlaneGeometry(w, h, 8, 4); geo.translate(w / 2, 0, 0);
  // the hoist edge sits `gap` off the pole axis — it must clear the mast *radius* of that particular pole (the
  // battlefield banners use a 0.03 mast, the general's banner a 0.016 one), or the cloth cuts through the wood
  geo.translate(0, 0, gap);
  geo.userData.base = geo.attributes.position.array.slice();
  const mat = patchMaterial(new THREE.MeshToonMaterial({ map: flagTexture(P, glyph), side: THREE.DoubleSide, gradientMap: GRAD }), { noHatch: true });
  const m = new THREE.Mesh(geo, mat); m.castShadow = true; m.userData.flag = true; m.userData.phase = Math.random() * 6; return m;
}
export function updateFlag(m, t, strength = 1) {
  const pos = m.geometry.attributes.position, base = m.geometry.userData.base, w = m.geometry.parameters.width;
  for (let i = 0; i < pos.count; i++) {
    const x = base[i * 3], y = base[i * 3 + 1], z0 = base[i * 3 + 2], u = x / w;
    pos.array[i * 3 + 2] = z0 + Math.sin(t * 4 + x * 9 + m.userData.phase + y * 2) * 0.05 * u * strength;
    pos.array[i * 3 + 1] = y - u * u * 0.03 * strength;
  }
  pos.needsUpdate = true; m.geometry.computeVertexNormals();
}

function horse(rig, parent, P, o = {}) { // returns {g, legs[], neck} forward -Z
  const g = rig.part(o.name || 'horse', parent, o.pos || [0, 0, 0]); g.scale.setScalar(o.scale || 1);
  const k = rig.k(g); const H = o.color || P.horse, D = P.horseDark;
  k.sph(0.12, H, [0, 0.34, 0], [0.85, 0.85, 1.9]).sph(0.11, H, [0, 0.36, 0.12], [0.9, 0.9, 1.0])
    .beam([0, 0.38, 0.22], [0, 0.18, 0.3], 0.035, D) // tail
    .box(0.24, 0.025, 0.2, P.main, [0, 0.445, 0.0], 0, true).box(0.25, 0.1, 0.012, P.main, [0, 0.39, 0.0], [0, Math.PI / 2, 0], false)
    .box(0.012, 0.1, 0.2, P.main, [-0.105, 0.39, 0]).box(0.012, 0.1, 0.2, P.main, [0.105, 0.39, 0]).box(0.014, 0.02, 0.2, P.trim, [-0.106, 0.34, 0], 0, false).box(0.014, 0.02, 0.2, P.trim, [0.106, 0.34, 0], 0, false)
    .box(0.13, 0.02, 0.12, P.trim, [0, 0.462, 0.0], 0, false);
  // the neck+head is its own pivot (base of the neck) so the idle state can drop and lift the head, snort, look about
  const nk = rig.part('neck', g, [0, 0.38, -0.17]); nk.userData.idle = true;
  rig.k(nk).beam([0, 0, 0], [0, 0.17, -0.10], 0.1, H).box(0.075, 0.08, 0.17, H, [0, 0.20, -0.16], [0.5, 0, 0])
    .box(0.06, 0.05, 0.06, D, [0, 0.165, -0.235], [0.5, 0, 0]).cone(0.014, 0.05, D, [-0.025, 0.27, -0.12], 0, 4).cone(0.014, 0.05, D, [0.025, 0.27, -0.12], 0, 4)
    .box(0.025, 0.2, 0.06, D, [0, 0.14, -0.05], [0.55, 0, 0]); // mane
  const legs = [];
  for (const [x, z] of [[-0.055, -0.15], [0.055, -0.15], [-0.055, 0.15], [0.055, 0.15]]) {
    const L = rig.part('', g, [x, 0.33, z]);
    // real legs, not four dowels: a haunch, a tapering upper leg, a knee/hock and a thin cannon down to a hoof
    rig.k(L).sph(0.044, H, [0, -0.02, 0], [1, 1.45, 1.1], [0, 0, 0], 12, false)
      .cyl(0.033, 0.019, 0.18, H, [0, -0.11, 0], 0, 12)
      .sph(0.020, H, [0, -0.20, -0.004], [1, 1.15, 1], [0, 0, 0], 10, false)
      .cyl(0.018, 0.015, 0.10, H, [0, -0.255, 0], 0, 10)
      .cyl(0.021, 0.024, 0.032, D, [0, -0.315, 0], 0, 10);
    legs.push(L);
  }
  return { g, legs, neck: nk };
}
function buildCavalry(P) { // 马: horse + armoured rider with halberd
  const rig = new Rig(); const u = rig.part('unit', null, [0, 0, 0]);
  const mount = rig.part('mount', u, [0, 0, 0.02]); mount.scale.setScalar(1.22);
  const hs = horse(rig, mount, P); rig.parts.legs = hs.legs; rig.parts.horse = hs.g;
  const rider = rig.part('rider', hs.g, [0, 0.25, 0.03]);
  const h = humanoid(rig, rider, P, { scale: 0.92, armR: -0.7, bigPlume: true });
  h.legL.rotation.x = -1.2; h.legR.rotation.x = -1.2; h.legL.position.x = -0.085; h.legR.position.x = 0.085; h.legL.rotation.z = 0.35; h.legR.rotation.z = -0.35;
  const w = halberd(rig, h.armR, P);
  w.userData.idle = true; // the halberd head sways at the tip while the horse waits
  return rig.bake();
}
function wheel(rig, parent, P, pos, R = 0.14, name = '') {
  const w = rig.part(name, parent, pos); const k = rig.k(w);
  k.torus(R, 0.018, COMMON.woodDark, [0, 0, 0], [0, Math.PI / 2, 0]).cyl(0.03, 0.03, 0.06, P.trim, [0, 0, 0], [0, 0, Math.PI / 2], 12);
  for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI; k.box(0.012, R * 2, 0.014, COMMON.wood, [0, 0, 0], [a, 0, 0], false); }
  return w;
}
function buildChariot(P) { // 车: horse-drawn siege tower (高箭楼) carrying a light crossbow on the rampart
  const rig = new Rig(); const u = rig.part('unit', null, [0, 0, 0]);
  const body = rig.part('cart', u, [0, 0, 0.0]); const k = rig.k(body);
  const W = COMMON.wood, WD = COMMON.woodDark, IR = COMMON.iron, DARK = '#3b2b1d';
  // ---- waggon bed -------------------------------------------------------------------
  k.box(0.34, 0.032, 0.32, W, [0, 0.19, 0])
    .box(0.36, 0.012, 0.34, WD, [0, 0.168, 0], 0, false)
    .box(0.02, 0.1, 0.32, WD, [-0.17, 0.24, 0]).box(0.02, 0.1, 0.32, WD, [0.17, 0.24, 0])
    .box(0.34, 0.1, 0.02, WD, [0, 0.24, -0.16]).box(0.34, 0.1, 0.02, WD, [0, 0.24, 0.16])
    .cyl(0.017, 0.017, 0.40, IR, [0, 0.155, 0.02], [0, 0, Math.PI / 2], 8)
    .box(0.36, 0.018, 0.03, P.trim, [0, 0.285, -0.166], 0, false).box(0.36, 0.018, 0.03, P.trim, [0, 0.285, 0.166], 0, false);
  // ---- tower: four posts, two braced bays, slat panels with arrow slits -------------
  const Y0 = 0.206, Y1 = 0.556, CX = 0.135, CZ = 0.115, ZC = 0.012;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    k.box(0.026, Y1 - Y0, 0.026, WD, [sx * CX, (Y0 + Y1) / 2, ZC + sz * CZ])
      .box(0.034, 0.012, 0.034, P.trim, [sx * CX, Y1 - 0.008, ZC + sz * CZ], 0, false);
  }
  for (const sz of [-1, 1]) { // long sides (x-y plane)
    const z = ZC + sz * (CZ + 0.011);
    k.box(0.26, 0.115, 0.012, DARK, [0, 0.278, z], 0, false).box(0.26, 0.11, 0.012, DARK, [0, 0.44, z], 0, false)
      .box(0.17, 0.036, 0.008, '#0d0806', [0, 0.30, z + sz * 0.008], 0, false)
      .box(0.17, 0.03, 0.008, '#0d0806', [0, 0.455, z + sz * 0.008], 0, false)
      .beam([-CX, Y0 + 0.02, z], [CX, 0.40, z], 0.011, W, false).beam([CX, Y0 + 0.02, z], [-CX, 0.40, z], 0.011, W, false)
      .beam([-CX, 0.40, z], [CX, Y1 - 0.015, z], 0.011, W, false).beam([CX, 0.40, z], [-CX, Y1 - 0.015, z], 0.011, W, false);
  }
  for (const sx of [-1, 1]) { // short sides (z-y plane), lower bay only
    const x = sx * (CX + 0.011);
    k.box(0.012, 0.11, 0.2, DARK, [x, 0.278, ZC], 0, false)
      .beam([x, Y0 + 0.02, ZC - CZ], [x, 0.40, ZC + CZ], 0.011, W, false).beam([x, Y0 + 0.02, ZC + CZ], [x, 0.40, ZC - CZ], 0.011, W, false);
  }
  // ---- rampart deck + crenellated parapet -------------------------------------------
  k.box(0.36, 0.022, 0.30, W, [0, Y1, ZC]).box(0.37, 0.01, 0.31, P.trim, [0, Y1 + 0.014, ZC], 0, false);
  const TOP = Y1 + 0.019, PX = 0.168, PZ = 0.143;
  for (const sz of [-1, 1]) { // long breastwork: solid plank wall, capped, with two embrasures and end merlons
    const z = ZC + sz * PZ;
    k.box(0.34, 0.08, 0.016, WD, [0, TOP + 0.04, z]).box(0.35, 0.014, 0.022, P.trim, [0, TOP + 0.087, z], 0, false);
    for (const x of [-0.088, 0.088]) k.box(0.056, 0.046, 0.008, '#0d0806', [x, TOP + 0.046, z + sz * 0.009], 0, false);
    for (const x of [-0.15, 0.15]) k.box(0.03, 0.045, 0.02, WD, [x, TOP + 0.09, z]);
  }
  for (const sx of [-1, 1]) {
    const x = sx * PX;
    k.box(0.016, 0.08, 0.26, WD, [x, TOP + 0.04, ZC]).box(0.022, 0.014, 0.27, P.trim, [x, TOP + 0.087, ZC], 0, false);
    k.box(0.008, 0.046, 0.05, '#0d0806', [x + sx * 0.009, TOP + 0.046, ZC], 0, false);
    for (const z of [-0.1, 0.1]) k.box(0.02, 0.045, 0.03, WD, [x, TOP + 0.09, ZC + z]);
  }
  // corner posts above the parapet (banner poles on the two rear corners)
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) k.cyl(0.008, 0.009, 0.1, WD, [sx * (PX - 0.006), TOP + 0.05, ZC + sz * (PZ - 0.006)], 0, 6);
  k.cyl(0.007, 0.007, 0.22, WD, [-PX + 0.006, TOP + 0.13, ZC + PZ - 0.006], 0, 5)
    .box(0.006, 0.11, 0.09, P.flag, [-PX + 0.006 + 0.003, TOP + 0.2, ZC + PZ - 0.06], 0, false)
    .sph(0.014, P.trim, [-PX + 0.006, TOP + 0.25, ZC + PZ - 0.006], [1, 1, 1], [0, 0, 0], 8);
  // ---- the crossbow on the rampart (parts.ballista: main.js recoils this on a volley)
  const bal = rig.part('ballista', body, [0, TOP + 0.092, ZC - 0.02]); const b = rig.k(bal);
  b.box(0.042, 0.03, 0.26, WD, [0, 0.012, 0]).box(0.05, 0.012, 0.06, P.trim, [0, 0.026, 0.06], 0, false)
    .cyl(0.007, 0.007, 0.06, IR, [0, -0.03, 0.045], [0, 0, 0], 6).box(0.05, 0.016, 0.05, WD, [0, -0.006, 0.045], 0, false)
    .cyl(0.006, 0.006, 0.11, WD, [0, 0.03, 0.08], [0, 0, Math.PI / 2], 5)
    .beam([-0.06, 0.028, 0.03], [-0.2, 0.03, -0.10], 0.016, W, false, true).beam([0.06, 0.028, 0.03], [0.2, 0.03, -0.10], 0.016, W, false, true)
    .beam([-0.2, 0.03, -0.10], [0, 0.03, 0.10], 0.004, COMMON.rope, false, true).beam([0.2, 0.03, -0.10], [0, 0.03, 0.10], 0.004, COMMON.rope, false, true)
    .box(0.03, 0.026, 0.03, P.trim, [-0.2, 0.03, -0.10], 0, false).box(0.03, 0.026, 0.03, P.trim, [0.2, 0.03, -0.10], 0, false);
  // ---- archer standing behind the parapet -------------------------------------------
  const arc = rig.part('archer', body, [0.03, TOP + 0.006, ZC + 0.055]); const a = rig.k(arc);
  arc.userData.idle = true; // the archer scans for targets while the tower sits parked
  a.box(0.055, 0.13, 0.05, P.main, [0, 0.075, 0]).box(0.06, 0.02, 0.055, P.trim, [0, 0.13, 0], 0, false)
    .cyl(0.014, 0.016, 0.03, COMMON.skin, [0, 0.16, 0]).sph(0.028, COMMON.skin, [0, 0.19, 0], [1, 1, 1], [0, 0, 0], 10)
    .hemi(0.032, P.trim, [0, 0.196, 0.002], [1, 1.04, 1]).cyl(0.034, 0.036, 0.008, P.dark, [0, 0.198, 0.002], 0, 10)
    .box(0.012, 0.008, 0.05, P.dark, [0, 0.214, 0.004], 0, false)
    .cyl(0.009, 0.008, 0.1, P.main, [0.045, 0.08, 0], [0, 0, -0.25], 8).cyl(0.009, 0.008, 0.1, P.main, [-0.045, 0.08, 0], [0, 0, 0.25], 8);
  // ---- wheels, shafts, horse, harness -----------------------------------------------
  rig.parts.wheels = [wheel(rig, body, P, [-0.205, 0.15, 0.02], 0.15, 'wheelL'), wheel(rig, body, P, [0.205, 0.15, 0.02], 0.15, 'wheelR')];
  k.beam([-0.075, 0.2, -0.15], [-0.075, 0.29, -0.5], 0.014, W, false, true).beam([0.075, 0.2, -0.15], [0.075, 0.29, -0.5], 0.014, W, false, true)
    .box(0.22, 0.02, 0.02, WD, [-0.075, 0.29, -0.5], 0, false).box(0.02, 0.02, 0.02, P.trim, [-0.075, 0.29, -0.5], 0, false);
  const hs = horse(rig, u, P, { pos: [0, 0, -0.36], scale: 0.8 }); rig.parts.legs = hs.legs; rig.parts.horse = hs.g;
  // harness straps over the horse's shoulders and neck
  const hk = rig.k(hs.g);
  hk.box(0.2, 0.012, 0.02, P.trim, [0, 0.44, -0.05], [0, 0.1, 0], false).box(0.012, 0.16, 0.02, P.trim, [-0.085, 0.4, -0.1], [0, 0, 0.12], false)
    .box(0.012, 0.16, 0.02, P.trim, [0.085, 0.4, -0.1], [0, 0, -0.12], false).box(0.03, 0.03, 0.03, IR, [0, 0.35, -0.02], 0, false);
  return rig.bake();
}
function buildElephant(P) { // 相/象: armoured war elephant with howdah tower
  const rig = new Rig(); const u = rig.part('unit', null, [0, 0, 0]);
  const e = rig.part('ele', u, [0, 0, 0.04]); e.scale.setScalar(1.12); const k = rig.k(e); const G = COMMON.elephant, GD = COMMON.elephantDark, LEATH = '#4a3423';
  k.sph(0.2, G, [0, 0.38, 0.02], [0.95, 0.9, 1.35]).sph(0.135, G, [0, 0.47, -0.25], [1, 1.05, 1])
    .sph(0.085, GD, [-0.12, 0.49, -0.22], [0.25, 1.2, 1]).sph(0.085, GD, [0.12, 0.49, -0.22], [0.25, 1.2, 1])
    .beam([0, 0.38, 0.28], [0, 0.22, 0.31], 0.02, GD)
    // caparison + armour
    .box(0.4, 0.2, 0.36, P.main, [0, 0.42, 0.02]).box(0.405, 0.03, 0.365, P.trim, [0, 0.32, 0.02], 0, false).box(0.41, 0.025, 0.37, P.trim, [0, 0.525, 0.02], 0, false)
    .box(0.12, 0.09, 0.012, P.trim, [0, 0.52, -0.37], [0.25, 0, 0]).sph(0.03, P.trim2, [0, 0.555, -0.375], [1, 1, 0.5])
    // tusks
    .beam([-0.06, 0.39, -0.33], [-0.08, 0.33, -0.45], 0.022, COMMON.ivory, true, true).beam([-0.08, 0.33, -0.45], [-0.075, 0.37, -0.52], 0.016, COMMON.ivory, true, true)
    .beam([0.06, 0.39, -0.33], [0.08, 0.33, -0.45], 0.022, COMMON.ivory, true, true).beam([0.08, 0.33, -0.45], [0.075, 0.37, -0.52], 0.016, COMMON.ivory, true, true);
  // trunk (animated)
  const tr = rig.part('trunk', e, [0, 0.43, -0.36], [0.15, 0, 0]);
  tr.userData.idle = true; // idle: the trunk curls and swings
  rig.k(tr).cyl(0.04, 0.05, 0.12, G, [0, -0.05, -0.02], [0.3, 0, 0], 12).cyl(0.032, 0.04, 0.12, G, [0, -0.15, -0.05], [0.15, 0, 0], 12).cyl(0.025, 0.032, 0.1, G, [0, -0.25, -0.05], [-0.25, 0, 0], 12).cyl(0.028, 0.022, 0.04, GD, [0, -0.31, -0.03], [-0.6, 0, 0], 12);
  // howdah tower: an open deck on four posts under a pitched roof, and the mahout standing in it with his goad.
  // The tower used to be an empty box, so next to the cavalry and the chariot the elephant read as riderless.
  const hw = rig.part('howdah', e, [0, 0.54, 0.04]); const w = rig.k(hw);
  const D = 0.145;                                   // deck top the driver stands on
  w.box(0.28, 0.12, 0.26, COMMON.wood, [0, 0.06, 0]).box(0.30, 0.03, 0.28, P.trim, [0, 0.13, 0], 0, false);
  for (const [x, z] of [[-0.13, -0.12], [0.13, -0.12], [-0.13, 0.12], [0.13, 0.12]]) w.cyl(0.012, 0.012, 0.31, COMMON.woodDark, [x, 0.285, z], 0, 5);
  w.cone(0.25, 0.14, P.main, [0, 0.52, 0], [0, Math.PI / 4, 0], 4).cone(0.028, 0.075, P.trim2, [0, 0.62, 0], 0, 6).box(0.31, 0.02, 0.29, P.trim, [0, 0.445, 0], 0, false)
    .box(0.006, 0.07, 0.11, P.flag, [0, 0.70, 0.055], 0, false).cyl(0.006, 0.006, 0.2, COMMON.woodDark, [0, 0.65, 0], 0, 4, false)
    // ---- the mahout (象夫): legs braced on the deck, coat and lamellar bib, gold helm, goad in his right hand ----
    .box(0.095, 0.005, 0.07, '#3a2a1c', [0, D - 0.002, 0.008], 0, false)                                  // reed mat
    .box(0.025, 0.013, 0.05, COMMON.boot, [-0.021, D + 0.007, 0.004]).box(0.025, 0.013, 0.05, COMMON.boot, [0.021, D + 0.007, 0.004])
    .cyl(0.016, 0.014, 0.075, P.pants, [-0.021, D + 0.05, 0], 0, 8).cyl(0.016, 0.014, 0.075, P.pants, [0.021, D + 0.05, 0], 0, 8)
    .cyl(0.038, 0.052, 0.05, P.cloth, [0, D + 0.10, 0], 0, 12)                                            // 战裙
    .cyl(0.043, 0.041, 0.07, P.cloth, [0, D + 0.16, 0], 0, 12)                                            // coat: chest over waist
    .cyl(0.045, 0.046, 0.013, LEATH, [0, D + 0.128, 0], 0, 12, false)                                     // belt
    .box(0.028, 0.038, 0.006, P.main, [0, D + 0.174, -0.040], 0, false)                                  // 两当 bib plate
    .cyl(0.008, 0.009, 0.022, '#1c2226', [0, D + 0.206, 0], 0, 8, false)                                  // neck
    .sph(0.024, '#1c2226', [0, D + 0.231, 0.002], [1, 1.05, 1], [0, 0, 0], 10)                            // head
    .hemi(0.027, P.trim, [0, D + 0.237, 0.002], [1.04, 1.0, 1.04])                                        // 兜鍪
    .cone(0.015, 0.034, P.plume, [0, D + 0.274, 0.002], [0.12, 0, 0], 6)                                  // plume
    .beam([-0.040, D + 0.180, 0], [-0.052, D + 0.112, -0.026], 0.019, P.cloth, true, true)                // left arm
    .beam([0.040, D + 0.180, 0], [0.055, D + 0.126, -0.038], 0.019, P.cloth, true, true)                  // right arm
    .sph(0.013, LEATH, [-0.052, D + 0.112, -0.026], [1, 1, 1], [0, 0, 0], 8)
    .sph(0.013, LEATH, [0.055, D + 0.126, -0.038], [1, 1, 1], [0, 0, 0], 8)
    .beam([0.058, D + 0.130, -0.046], [0.050, D - 0.085, -0.150], 0.007, COMMON.woodDark, true, true)     // 象钩 shaft
    .beam([0.050, D - 0.085, -0.150], [0.048, D - 0.105, -0.112], 0.006, COMMON.steel, true, true);       // its hook
  const legs = [];
  for (const [x, z] of [[-0.11, -0.13], [0.11, -0.13], [-0.11, 0.16], [0.11, 0.16]]) { const L = rig.part('', e, [x, 0.3, z]); rig.k(L).cyl(0.058, 0.064, 0.3, G, [0, -0.15, 0], 0, 12).cyl(0.07, 0.07, 0.03, P.trim, [0, -0.07, 0], 0, 12, false).cyl(0.066, 0.068, 0.02, COMMON.ivory, [0, -0.29, 0], 0, 12, false); legs.push(L); }
  rig.parts.legs = legs;
  return rig.bake();
}
function buildTrebuchet(P) { // 炮: counterweight trebuchet on wheels
  const rig = new Rig(); const u = rig.part('unit', null, [0, 0, 0]);
  const fr = rig.part('frame', u, [0, 0, -0.07]); fr.scale.setScalar(1.0); const k = rig.k(fr); const W = COMMON.wood, WD = COMMON.woodDark;
  k.box(0.04, 0.045, 0.66, WD, [-0.15, 0.09, 0]).box(0.04, 0.045, 0.66, WD, [0.15, 0.09, 0])
    .box(0.34, 0.04, 0.04, WD, [0, 0.09, -0.3]).box(0.34, 0.04, 0.04, WD, [0, 0.09, 0.3]).box(0.34, 0.03, 0.04, W, [0, 0.09, 0.0])
    .beam([-0.15, 0.1, -0.24], [-0.15, 0.58, 0], 0.035, W).beam([-0.15, 0.1, 0.24], [-0.15, 0.58, 0], 0.035, W)
    .beam([0.15, 0.1, -0.24], [0.15, 0.58, 0], 0.035, W).beam([0.15, 0.1, 0.24], [0.15, 0.58, 0], 0.035, W)
    .beam([-0.15, 0.3, -0.13], [0.15, 0.3, -0.13], 0.025, W).beam([-0.15, 0.3, 0.13], [0.15, 0.3, 0.13], 0.025, W)
    .beam([-0.15, 0.12, -0.2], [-0.15, 0.36, 0.1], 0.02, WD).beam([0.15, 0.12, -0.2], [0.15, 0.36, 0.1], 0.02, WD)
    .cyl(0.018, 0.018, 0.38, COMMON.iron, [0, 0.58, 0], [0, 0, Math.PI / 2], 8)
    .box(0.03, 0.07, 0.07, P.trim, [-0.15, 0.58, 0]).box(0.03, 0.07, 0.07, P.trim, [0.15, 0.58, 0])
    // side banners
    .box(0.006, 0.16, 0.13, P.main, [-0.175, 0.25, 0.0], 0, false).box(0.006, 0.16, 0.13, P.main, [0.175, 0.25, 0.0], 0, false)
    .box(0.007, 0.03, 0.135, P.trim, [-0.176, 0.32, 0], 0, false).box(0.007, 0.03, 0.135, P.trim, [0.176, 0.32, 0], 0, false)
    // winch wheel + stone pile
    .torus(0.07, 0.012, WD, [-0.19, 0.17, 0.2], [0, Math.PI / 2, 0]).torus(0.07, 0.012, WD, [0.19, 0.17, 0.2], [0, Math.PI / 2, 0])
    .sph(0.035, COMMON.stone, [0.05, 0.14, 0.24]).sph(0.03, COMMON.stone, [-0.03, 0.14, 0.26]).sph(0.028, COMMON.stone, [0.01, 0.17, 0.25]);
  rig.parts.wheels = [];
  for (const [x, z] of [[-0.19, -0.22], [0.19, -0.22], [-0.19, 0.22], [0.19, 0.22]]) rig.parts.wheels.push(wheel(rig, fr, P, [x, 0.07, z], 0.065));
  // arm: long end +Z (back) at rest, counterweight on the short end
  const arm = rig.part('arm', fr, [0, 0.58, 0], [0.86, 0, 0]); const a = rig.k(arm);
  arm.userData.idle = true; // idle: the throwing arm rocks a little on its axle
  a.box(0.04, 0.04, 0.78, W, [0, 0, 0.18]).box(0.05, 0.05, 0.05, P.trim, [0, 0, 0], 0, false).box(0.045, 0.045, 0.03, COMMON.iron, [0, 0, 0.5], 0, false)
    .box(0.05, 0.05, 0.03, COMMON.iron, [0, 0, -0.14], 0, false);
  const cw = rig.part('cw', arm, [0, 0, -0.2], [-0.86, 0, 0]); const c = rig.k(cw);
  c.cyl(0.006, 0.006, 0.08, COMMON.rope, [-0.05, -0.04, 0], 0, 4, false).cyl(0.006, 0.006, 0.08, COMMON.rope, [0.05, -0.04, 0], 0, 4, false)
    .box(0.16, 0.13, 0.14, P.main, [0, -0.14, 0]).box(0.17, 0.025, 0.15, P.trim, [0, -0.08, 0], 0, false).box(0.17, 0.025, 0.15, P.trim, [0, -0.2, 0], 0, false).sph(0.025, P.trim2, [0, -0.14, -0.072], [1, 1, 0.4]);
  // sling + stone at the long end
  const sl = rig.part('sling', arm, [0, 0, 0.57], [-0.86, 0, 0]);
  rig.k(sl).cyl(0.004, 0.004, 0.1, COMMON.rope, [0, -0.05, 0], 0, 4, false).sph(0.035, COMMON.stone, [0, -0.11, 0], [1, 1, 1], [0, 0, 0], 8);
  rig.parts.stone = sl;
  return rig.bake();
}

// ---------- glyph discs ----------
const discTexCache = new Map();
const FONT = '"KaiTi","STKaiti","Kaiti SC","楷体","BiauKai","Noto Serif CJK SC","Source Han Serif SC","Noto Sans CJK SC","Songti SC",serif';
export function discTexture(side, glyph) {
  const key = side + glyph; if (discTexCache.has(key)) return discTexCache.get(key);
  const P = side > 0 ? PAL.red : PAL.black, S = 256, c = document.createElement('canvas'); c.width = c.height = S; const x = c.getContext('2d');
  const g = x.createRadialGradient(S / 2, S / 2, 20, S / 2, S / 2, S / 2); g.addColorStop(0, side > 0 ? '#f7e4bf' : '#e9e2c8'); g.addColorStop(1, side > 0 ? '#e6c58e' : '#cfc6a6');
  x.fillStyle = g; x.beginPath(); x.arc(S / 2, S / 2, S / 2, 0, Math.PI * 2); x.fill();
  x.strokeStyle = P.disc; x.lineWidth = 14; x.beginPath(); x.arc(S / 2, S / 2, S / 2 - 9, 0, Math.PI * 2); x.stroke();
  x.strokeStyle = P.discRim; x.lineWidth = 4; x.beginPath(); x.arc(S / 2, S / 2, S / 2 - 22, 0, Math.PI * 2); x.stroke();
  // decorative cloud-scroll ring (glyph lives on the medallion)
  x.strokeStyle = P.disc; x.globalAlpha = 0.35; x.lineWidth = 3;
  for (let i = 0; i < 12; i++) { const a = (i / 12) * Math.PI * 2, rx = S / 2 + Math.cos(a) * 78, ry = S / 2 + Math.sin(a) * 78; x.beginPath(); x.arc(rx, ry, 12, a, a + Math.PI * 1.4); x.stroke(); }
  x.globalAlpha = 1;
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; discTexCache.set(key, t); return t;
}
export function labelTexture(side, glyph) { // round seal for 2D / label mode
  const key = 'L' + side + glyph; if (discTexCache.has(key)) return discTexCache.get(key);
  const P = side > 0 ? PAL.red : PAL.black, S = 256, c = document.createElement('canvas'); c.width = c.height = S; const x = c.getContext('2d');
  x.fillStyle = side > 0 ? '#fbedd0' : '#eef0e4'; x.beginPath(); x.arc(128, 128, 126, 0, 7); x.fill(); x.strokeStyle = side > 0 ? '#b3200f' : '#123b40'; x.lineWidth = 16; x.beginPath(); x.arc(128, 128, 112, 0, 7); x.stroke();
  x.strokeStyle = P.discRim; x.lineWidth = 4; x.beginPath(); x.arc(128, 128, 98, 0, 7); x.stroke();
  x.fillStyle = x.strokeStyle = side > 0 ? '#a81b0b' : '#0a2326'; x.font = 'bold 138px ' + FONT; x.textAlign = 'center'; x.textBaseline = 'middle'; x.lineWidth = 9; x.lineJoin = 'round'; x.strokeText(glyph, 128, 136); x.fillText(glyph, 128, 136);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; discTexCache.set(key, t); return t;
}
export const NAMES = { 1: ['', '帅', '仕', '相', '马', '车', '炮', '兵'], '-1': ['', '将', '士', '象', '马', '车', '炮', '卒'] };
const discSideGeo = new THREE.CylinderGeometry(0.4, 0.43, 0.07, 40, 1, true); discSideGeo.translate(0, 0.035, 0);
const discTopGeo = new THREE.CircleGeometry(0.4, 40); discTopGeo.rotateX(-Math.PI / 2); discTopGeo.translate(0, 0.0705, 0);
const discOutlineGeo = new THREE.CylinderGeometry(0.413, 0.443, 0.075, 40); discOutlineGeo.translate(0, 0.035, 0);
const medFaceGeo = new THREE.CircleGeometry(0.16, 32); medFaceGeo.translate(0, 0, 0.0135);
const medBackGeo = new THREE.CylinderGeometry(0.175, 0.175, 0.025, 32); medBackGeo.rotateX(Math.PI / 2);
const medOutGeo = new THREE.CylinderGeometry(0.188, 0.188, 0.04, 32); medOutGeo.rotateX(Math.PI / 2);
const medStandGeo = new THREE.BoxGeometry(0.1, 0.07, 0.06);
const medMatCache = new Map();
const discGeoCache = new Map();
function discGeos(type) {
  if (discGeoCache.has(type)) return discGeoCache.get(type);
  const g = type === 1;
  const mm = new THREE.Matrix4().compose(new THREE.Vector3(g ? -0.2 : 0.25, g ? 0.3 : 0.2, g ? 0.4 : 0.28), new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.72, 0, 0)), new THREE.Vector3(1, 1, 1));
  const st = new THREE.Matrix4().compose(new THREE.Vector3(g ? -0.2 : 0.25, 0.1, g ? 0.42 : 0.3), new THREE.Quaternion(), new THREE.Vector3(1, g ? 2.6 : 1, 1));
  const strip = (geo) => { const x = geo.index ? geo.toNonIndexed() : geo.clone(); x.deleteAttribute('uv'); return x; };
  const side = mergeGeometries([strip(discSideGeo), strip(medBackGeo).applyMatrix4(mm), strip(medStandGeo).applyMatrix4(st)]);
  const outg = (geo) => { const x = strip(geo); x.deleteAttribute('normal'); return x; };
  const out = mergeGeometries([outg(discOutlineGeo), outg(medOutGeo).applyMatrix4(mm)]);
  const r = { side, out, medMatrix: mm }; discGeoCache.set(type, r); return r;
}
function medMat(side, glyph) { const k = side + glyph; if (!medMatCache.has(k)) medMatCache.set(k, patchMaterial(new THREE.MeshBasicMaterial({ map: labelTexture(side, glyph) }), { noHatch: true })); return medMatCache.get(k); }
const discMatCache = new Map();
function discMats(side, glyph) {
  const key = side + glyph; if (discMatCache.has(key)) return discMatCache.get(key);
  const P = side > 0 ? PAL.red : PAL.black;
  const r = { side: patchMaterial(new THREE.MeshToonMaterial({ color: P.disc, gradientMap: GRAD })), top: patchMaterial(new THREE.MeshToonMaterial({ map: discTexture(side, glyph), gradientMap: GRAD }), { noHatch: true }) };
  discMatCache.set(key, r); return r;
}

// ---------- piece factory ----------
// Idle-able sub-rigs: any part flagged `userData.idle` (or named 'head') is baked as its own mesh, so the idle
// loop can nod a horse's neck, sway an elephant's trunk, turn an archer — without paying for the whole rig.
function bakeStatic(root) {
  root.updateMatrixWorld(true); const inv = new THREE.Matrix4().copy(root.matrixWorld).invert(), m = new THREE.Matrix4();
  const toon = [], out = [], flags = [];
  const idleRoots = [];
  root.traverse((o) => { if (o.name === 'head' || o.userData.idle) idleRoots.push(o); });
  // a part nested inside another idle part stays with the outer one (one mesh per pivot)
  const own = idleRoots.filter((g) => !idleRoots.some((o) => o !== g && isAncestorOf(o, g)));
  const sets = own.map(() => ({ toon: [], out: [], inv: null }));
  own.forEach((g, i) => { sets[i].inv = new THREE.Matrix4().copy(g.matrixWorld).invert(); });
  const owner = new Map(); own.forEach((g, i) => g.traverse((o) => { if (o.isMesh) owner.set(o, i); }));
  root.traverse((o) => {
    if (!o.isMesh) return; m.multiplyMatrices(inv, o.matrixWorld);
    if (o.userData.flag) { flags.push({ mesh: o, matrix: m.clone() }); return; }
    const idx = owner.get(o), dark = o.material === MAT.outline;
    if (idx != null) { const local = new THREE.Matrix4().multiplyMatrices(sets[idx].inv, o.matrixWorld); (dark ? sets[idx].out : sets[idx].toon).push(o.geometry.clone().applyMatrix4(local)); return; }
    (dark ? out : toon).push(o.geometry.clone().applyMatrix4(m));
  });
  const r = { toon: mergeGeometries(toon), out: out.length ? mergeGeometries(out) : null, flags, idle: [] };
  own.forEach((g, i) => {
    if (!sets[i].toon.length) return;
    r.idle.push({ name: g.name, geo: mergeGeometries(sets[i].toon), out: sets[i].out.length ? mergeGeometries(sets[i].out) : null, matrix: new THREE.Matrix4().multiplyMatrices(inv, g.matrixWorld) });
  });
  r.toon.computeBoundingSphere(); return r;
}
function isAncestorOf(a, b) { for (let o = b.parent; o; o = o.parent) if (o === a) return true; return false; }
// ---------- skinning ----------
// Every part group of a unit is a bone (they already are the pivots the animations rotate), so the whole figure can
// be merged into ONE SkinnedMesh: each vertex is weighted 1.0 to the bone that owns its geometry, expressed in the
// rig root's space. Joints then bend continuously — the shoulder lames follow the arm, the fauld swings off the hips —
// instead of every limb being a rigid block glued at a seam. Bone paths (child indices) let each piece clone the rig
// and rebuild its own skeleton around the shared bind-pose geometry.
function collectSkin(root) {
  root.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const bones = [], byBone = new Map(), parts = [], m = new THREE.Matrix4();
  root.traverse((o) => {
    if (!o.isMesh || o.userData.flag || o.userData.skin || o.material === MAT.outline) return; // flags wave independently
    const bone = o.parent; let bi = byBone.get(bone);
    if (bi == null) { bi = bones.length; byBone.set(bone, bi); bones.push(bone); }
    m.multiplyMatrices(invRoot, o.matrixWorld);
    const g = o.geometry.clone().applyMatrix4(m);
    const n = g.attributes.position.count;
    const si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) { si[i * 4] = bi; sw[i * 4] = 1; si[i * 4 + 3] = 0; }
    g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
    g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
    parts.push(g);
  });
  const geo = mergeGeometries(parts); geo.computeBoundingSphere();
  if (geo.boundingSphere) geo.boundingSphere.radius *= 1.6; // limbs swing outside the bind bounds
  const paths = bones.map((b) => { const p = []; let o = b; while (o && o !== root) { p.unshift(o.parent.children.indexOf(o)); o = o.parent; } return p; });
  return { geo, paths };
}
const templates = new Map();
const BUILDERS = { 1: buildGeneral, 2: buildGuard, 3: buildElephant, 4: buildCavalry, 5: buildChariot, 6: buildTrebuchet, 7: buildSoldier };
function collectParts(root) {
  const parts = {}; root.traverse((o) => { if (o.name) parts[o.name] = o; });
  // multi-part lists are found by structure
  return parts;
}
export function createPiece(code) {
  const side = Math.sign(code), type = Math.abs(code), P = side > 0 ? PAL.red : PAL.black, glyph = NAMES[side][type];
  const key = code;
  if (!templates.has(key)) { const rig = BUILDERS[type](P, glyph); templates.set(key, rig); }
  const tpl = templates.get(key);
  if (!tpl.skin) tpl.skin = collectSkin(tpl.root);
  const unit = tpl.root.clone(true);
  // the cloned part meshes are only used to build the static copy: the visible figure is one skinned mesh
  unit.traverse((o) => { if (o.isMesh && !o.userData.flag) o.visible = false; });
  const bones = tpl.skin.paths.map((p) => { let o = unit; for (const i of p) o = o.children[i]; return o; });
  const skinned = new THREE.SkinnedMesh(tpl.skin.geo, MAT.unit);
  skinned.castShadow = true; skinned.receiveShadow = true; skinned.frustumCulled = false; skinned.userData.skin = true;
  unit.add(skinned);
  // flags must not share geometry (waved per piece)
  unit.traverse((o) => { if (o.userData.flag) { o.geometry = o.geometry.clone(); o.geometry.userData.base = o.geometry.attributes.position.array.slice(); } });
  const root = new THREE.Group();
  // no base disc: the figures stand straight on the sand, so the board reads as ground rather than as tokens
  // static (idle) version: whole rig merged into 2 draw calls; the articulated rig is shown only while animating
  if (!tpl.static) tpl.static = bakeStatic(tpl.root);
  const stat = new THREE.Group(); const sm = new THREE.Mesh(tpl.static.toon, MAT.unit); sm.castShadow = true; sm.receiveShadow = true; stat.add(sm);
  if (tpl.static.out) { const so = new THREE.Mesh(tpl.static.out, MAT.outline); so.userData.outline = true; stat.add(so); }
  // separate idle sub-meshes: the head (gaze) plus any flagged part (horse neck, elephant trunk, archer, trebuchet
  // arm, the general's token) — the only articulated parts a parked piece can move
  let head = null; const idleParts = {};
  for (const ip of tpl.static.idle || []) {
    const grp = new THREE.Group(); grp.name = ip.name === 'head' ? 'idle-head' : 'idle-' + ip.name;
    ip.matrix.decompose(grp.position, grp.quaternion, grp.scale);
    const gm = new THREE.Mesh(ip.geo, MAT.unit); gm.castShadow = true; gm.receiveShadow = true; grp.add(gm);
    stat.add(grp);
    idleParts[ip.name] = grp;
    if (ip.name === 'head') head = grp;
  }
  for (const f of tpl.static.flags) { const fm = new THREE.Mesh(f.mesh.geometry.clone(), f.mesh.material); fm.geometry.userData.base = fm.geometry.attributes.position.array.slice(); fm.userData.flag = true; fm.userData.phase = Math.random() * 6; fm.castShadow = true; fm.matrixAutoUpdate = false; fm.matrix.copy(f.matrix); stat.add(fm); }
  unit.visible = false;
  const holder = new THREE.Group(); holder.position.y = 0; holder.scale.setScalar(1.12); holder.add(unit, stat); root.add(holder);
  if (side < 0) holder.rotation.y = Math.PI;
  // bind the skeleton once the rig sits in its final parent: bindMode 'attached' keeps bindMatrixInverse in sync, so
  // the piece can then be moved around the board and still skin correctly
  root.updateMatrixWorld(true);
  skinned.bind(new THREE.Skeleton(bones));
  // hit proxy
  const hit = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 1.0, 10), new THREE.MeshBasicMaterial({ visible: false })); hit.position.y = 0.5; hit.userData.hit = true; root.add(hit);
  const parts = collectParts(unit);
  // structural lists (legs/wheels): find by matching template structure
  const lists = {};
  const mapList = (arr) => arr && arr.map((g) => { const path = []; let o = g; while (o && o !== tpl.root) { path.unshift(o.parent.children.indexOf(o)); o = o.parent; } let t = unit; for (const i of path) t = t.children[i]; return t; });
  lists.legs = mapList(tpl.parts.legs); lists.wheels = mapList(tpl.parts.wheels);
  const flag = []; holder.traverse((o) => { if (o.userData.flag) flag.push(o); });
  const piece = { root, holder, unit, stat, hit, head, idleParts, parts: Object.assign(parts, lists), flags: flag, code, side, type };
  if (head) piece.headRestQ = head.quaternion.clone(); // idle turns the gaze as an offset from this, never as absolute
  piece.idleRestQ = {}; // per idle part: rest orientation the idle motion is applied on top of
  for (const [n, g] of Object.entries(idleParts)) piece.idleRestQ[n] = g.quaternion.clone();
  // rest pose captured from the built template: pieces may be built already posed (the braced 兵/卒), so every
  // pose reset / gait offset in main.js is relative to these values instead of hard-coded zeros
  const R = { upperY: 0.24, upperX: 0, upperRy: 0, upperRz: 0, legL: 0, legR: 0, shinL: -0.85, shinR: -0.85, footL: 0, footR: 0, armL: 0, armR: 0, cape: 0.12, legs: [] };
  if (piece.parts.upper) R.upperY = piece.parts.upper.position.y;
  if (piece.parts.upper) { R.upperX = piece.parts.upper.rotation.x; R.upperRy = piece.parts.upper.rotation.y; R.upperRz = piece.parts.upper.rotation.z; }
  if (piece.parts.legL) R.legL = piece.parts.legL.rotation.x;
  if (piece.parts.legR) R.legR = piece.parts.legR.rotation.x;
  if (piece.parts.shinL) R.shinL = piece.parts.shinL.rotation.x;
  if (piece.parts.shinR) R.shinR = piece.parts.shinR.rotation.x;
  if (piece.parts.footL) R.footL = piece.parts.footL.rotation.x;
  if (piece.parts.footR) R.footR = piece.parts.footR.rotation.x;
  if (piece.parts.armL) R.armL = piece.parts.armL.rotation.x;
  if (piece.parts.armR) R.armR = piece.parts.armR.rotation.x;
  if (piece.parts.cape) R.cape = piece.parts.cape.rotation.x;
  if (lists.legs) R.legs = lists.legs.map((l) => l.rotation.x);
  piece.rest = R;
  piece.articulate = (on) => { unit.visible = on; stat.visible = !on; };
  return piece;
}

// ---------- terrain / battlefield ----------
export function heightAt(x, z) { // ground height used by piece movement (river dip + bridges)
  const az = Math.abs(z);
  if (az < 0.5) {
    for (const bx of [-3, 3]) if (Math.abs(x - bx) < 0.3) return 0.1 * Math.cos((z / 0.62) * Math.PI / 2) + 0.02;
    if (az < 0.42) return -0.07 * Math.cos((az / 0.42) * Math.PI / 2);
  }
  return 0;
}
function sandHeight(x, z) {
  const az = Math.abs(z);
  let h = 0;
  if (az < 0.47) { const t = Math.max(0, (az - 0.22) / 0.25); h = -0.13 * (1 - t * t * (3 - 2 * t)); }
  // gentle dunes in the margins
  const ex = Math.max(0, Math.abs(x) - 4.25), ez = Math.max(0, Math.abs(z) - 4.75);
  if (ex > 0 || ez > 0) h += Math.min(0.06, (ex + ez) * 0.08) * (0.6 + 0.4 * Math.sin(x * 3.1 + z * 2.3));
  return h;
}
function noiseCanvas(w, h, base, spread, fibers) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d');
  x.fillStyle = base; x.fillRect(0, 0, w, h);
  const id = x.getImageData(0, 0, w, h), d = id.data;
  for (let i = 0; i < d.length; i += 4) { const n = (Math.random() - 0.5) * spread; d[i] += n; d[i + 1] += n; d[i + 2] += n * 0.8; }
  x.putImageData(id, 0, 0);
  if (fibers) { x.globalAlpha = 0.06; x.strokeStyle = '#8a7a5a'; for (let i = 0; i < fibers; i++) { x.lineWidth = Math.random() * 1.2; x.beginPath(); const sx = Math.random() * w, sy = Math.random() * h; x.moveTo(sx, sy); x.bezierCurveTo(sx + Math.random() * 40 - 20, sy + Math.random() * 40 - 20, sx + Math.random() * 60 - 30, sy + Math.random() * 60 - 30, sx + Math.random() * 80 - 40, sy + Math.random() * 80 - 40); x.stroke(); } }
  return c;
}
// Valley floor: a scorched, shell-torn basin — bare earth under the platform, rubble heaps rising fast just outside
// the rack, so the board very nearly fills the valley floor instead of floating in a field. Both the plain mesh and
// the mountain skirt heights come from this one function, so nothing floats off the ground.
export function valleyHeight(x, z) {
  const r = Math.hypot(x, z);
  const und = Math.sin(x * 0.09 + 1.3) * Math.cos(z * 0.11 - 0.7) * 1.6 + Math.sin(x * 0.031 - z * 0.043) * 2.6;
  const flat = Math.min(1, Math.max(0, (r - 6.4) / 7));   // the basin closes in quickly: 6.4 flat → full relief by 13.4
  return -0.36 + und * flat * flat;
}
// Walled-in horizon: rings of low-poly peaks. Each cone gets ridge jitter on alternating columns and vertex colours
// from scrub at the skirt through bare rock to a pale crest, so the skyline reads as mountains and not party hats.
function mountainRing(seed, n, r0, r1, h0, h1, colors) {
  let s = seed; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const geos = [];
  const c0 = new THREE.Color(colors[0]), c1 = new THREE.Color(colors[1]), c2 = new THREE.Color(colors[2]), tc = new THREE.Color();
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + (rnd() - 0.5) * 0.22;
    const R = r0 + rnd() * (r1 - r0), h = h0 + rnd() * (h1 - h0);
    const rad = 4 + h * (0.32 + rnd() * 0.3), seg = 8 + ((rnd() * 5) | 0);
    const g = new THREE.ConeGeometry(rad, h, seg, 3, true);
    const p = g.attributes.position, col = new Float32Array(p.count * 3);
    for (let v = 0; v < p.count; v++) {
      const x = p.getX(v), y = p.getY(v), z = p.getZ(v), t = (y + h / 2) / h;   // 0 skirt → 1 apex
      const ang = Math.atan2(x, z);
      // 0.86–1.12: enough to break the cone silhouette into shoulders, not enough to fold the surface over itself
      const ridge = 0.86 + 0.26 * (0.5 + 0.5 * Math.sin(ang * seg * 0.5 + i * 2.1)) * (1 - t * 0.4);
      p.setX(v, x * ridge); p.setZ(v, z * ridge);
      p.setY(v, y + (rnd() - 0.5) * h * 0.02 * (1 - t));
      tc.copy(c0).lerp(c1, Math.min(1, t * 1.5));
      if (t > 0.7) tc.lerp(c2, ((t - 0.7) / 0.3) * 0.65);
      col[v * 3] = tc.r; col[v * 3 + 1] = tc.g; col[v * 3 + 2] = tc.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.deleteAttribute('uv');
    g.rotateY(rnd() * Math.PI * 2);
    const ax = Math.sin(a) * R, az = Math.cos(a) * R;
    g.translate(ax, valleyHeight(ax, az) + h / 2 - 0.8, az);                    // skirt sunk into the meadow
    g.computeVertexNormals();                                                   // smooth: facet cracks read as glass
    geos.push(g);
  }
  return mergeGeometries(geos);
}
export function buildBattlefield(scene) {
  const out = { fires: [], flames: [], lights: [], flags: [], water: null, sketchOnly: [], colorOnly: [] };
  const sandMat = patchMaterial(new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: GRAD }));
  // mountains get their own material: a little self-illumination lifts the faces turned away from the sun, which
  // otherwise collapse into black cut-outs and read as holes in the horizon rather than rock
  const mtMat = patchMaterial(new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: GRAD, emissive: new THREE.Color('#433c33'), emissiveIntensity: 0.5 }));
  // ---- valley floor ----
  const pg = new THREE.PlaneGeometry(360, 360, 72, 72); pg.rotateX(-Math.PI / 2);
  const pp = pg.attributes.position, pcol = new Float32Array(pp.count * 3);
  const vA = new THREE.Color('#6a5d49'), vB = new THREE.Color('#7e6d54'), vC = new THREE.Color('#8b7355'), vD = new THREE.Color('#63605a'), vt = new THREE.Color();
  for (let i = 0; i < pp.count; i++) {
    const x = pp.getX(i), z = pp.getZ(i), r = Math.hypot(x, z);
    pp.setY(i, valleyHeight(x, z));
    const n = Math.sin(x * 0.55 + z * 0.31) * Math.sin(z * 0.72 - x * 0.24) * 0.5 + 0.5;
    vt.copy(vA).lerp(vB, n * 0.85 + Math.random() * 0.15);
    if (Math.sin(x * 0.21 + 2.1) * Math.sin(z * 0.17 - 1.4) > 0.45) vt.lerp(vD, 0.55);   // ash / burnt patches
    if (r < 11) vt.lerp(vC, 1 - Math.min(1, Math.max(0, (r - 6.2) / 4.8)));               // churned dirt round the rack
    pcol[i * 3] = vt.r; pcol[i * 3 + 1] = vt.g; pcol[i * 3 + 2] = vt.b;
  }
  pg.setAttribute('color', new THREE.BufferAttribute(pcol, 3)); pg.computeVertexNormals();
  // a near-white grain over the ground: without it the plain is a single flat wash at the default camera
  const grain = new THREE.CanvasTexture(noiseCanvas(256, 256, '#e6e6e6', 34, 60));
  grain.wrapS = grain.wrapT = THREE.RepeatWrapping; grain.repeat.set(60, 60); grain.colorSpace = THREE.SRGBColorSpace; grain.anisotropy = 8;
  const plainMat = patchMaterial(new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: GRAD, map: grain }));
  const plain = new THREE.Mesh(pg, plainMat); plain.receiveShadow = true; scene.add(plain); out.plain = plain;
  // ---- mountains: rubble hills crowding the rack, a mid wall, and a far ridge that lives mostly in the haze. Ring
  // centres are pushed out far enough that a cone skirt (rad ≈ 4 + h·0.4) never reaches the board frame at 5.35, and
  // the camera limits in main.js (maxDistance 22, maxPolarAngle 1.15) keep the eye above and inside the nearest ones.
  // Bare rock and ash only: no green anywhere in this valley ----
  const mts = new THREE.Group();
  for (const [seed, n, r0, r1, h0, h1, col] of [
    [11, 34, 20, 28, 5, 9, ['#403930', '#524a3f', '#6a6053']],
    [23, 32, 34, 46, 12, 20, ['#3a342d', '#4b453b', '#615a4e']],
    [37, 34, 58, 84, 24, 38, ['#35312b', '#45413a', '#5a544b']],
  ]) { const m = new THREE.Mesh(mountainRing(seed, n, r0, r1, h0, h1, col), mtMat); m.receiveShadow = false; m.castShadow = false; mts.add(m); }
  scene.add(mts); out.mountains = mts;
  // ---- basin scatter: dry thorn scrub and blast rubble out on the floor, so the ground is not a bare gradient ----
  const gt = new Kit(), grnd = (() => { let s = 5; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();
  for (let i = 0; i < 5; i++) { const a = (i / 5) * Math.PI * 2, r = 0.05 + grnd() * 0.04, h = 0.16 + grnd() * 0.14; gt.cone(r, h, i % 2 ? '#6c5f42' : '#786a4a', [Math.cos(a) * 0.05, h / 2, Math.sin(a) * 0.05], [Math.sin(a) * 0.25, a, Math.cos(a) * 0.25], 4, false); }
  const tufs = [], stones = [];
  for (let i = 0; i < 300; i++) {
    const a = grnd() * Math.PI * 2, r = 9.5 + Math.pow(grnd(), 0.55) * 22;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    (grnd() < 0.55 ? tufs : stones).push([x, z, 0.6 + grnd() * 1.1, grnd() * 6]);
  }
  const stk = new Kit(); stk.add(new THREE.DodecahedronGeometry(0.11, 0), '#8d8375', [0, 0.04, 0], [0, 0, 0], [1.25, 0.6, 1], false);
  const instP = (g, list, mat, shadow) => { const m = new THREE.InstancedMesh(g, mat, list.length); const d = new THREE.Object3D(); list.forEach((t, i) => { d.position.set(t[0], valleyHeight(t[0], t[1]), t[1]); d.rotation.y = t[3]; d.scale.setScalar(t[2]); d.updateMatrix(); m.setMatrixAt(i, d.matrix); }); m.castShadow = shadow; m.receiveShadow = true; scene.add(m); return m; };
  instP(mergeGeometries(gt.g), tufs, sandMat, false);
  instP(mergeGeometries(stk.g), stones, sandMat, false);
  // wooden sand-table frame
  const ow0 = OUTLINE_W; OUTLINE_W = 0.03; const fk = new Kit(); const FW = 5.05, FD = 5.6, FH = 0.42;
  fk.box(FW * 2 + 0.3, FH, 0.3, '#6e4425', [0, -0.15, -FD - 0.15]).box(FW * 2 + 0.3, FH, 0.3, '#6e4425', [0, -0.15, FD + 0.15])
    .box(0.3, FH, FD * 2, '#6e4425', [-FW - 0.15, -0.15, 0]).box(0.3, FH, FD * 2, '#6e4425', [FW + 0.15, -0.15, 0])
    .box(FW * 2 + 0.36, 0.04, 0.36, '#c49a4a', [0, 0.07, -FD - 0.15], 0, false).box(FW * 2 + 0.36, 0.04, 0.36, '#c49a4a', [0, 0.07, FD + 0.15], 0, false)
    .box(0.36, 0.04, FD * 2 + 0.36, '#c49a4a', [-FW - 0.15, 0.07, 0], 0, false).box(0.36, 0.04, FD * 2 + 0.36, '#c49a4a', [FW + 0.15, 0.07, 0], 0, false);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) fk.box(0.42, 0.5, 0.42, '#5a361c', [sx * (FW + 0.15), -0.1, sz * (FD + 0.15)]).sph(0.12, '#c49a4a', [sx * (FW + 0.15), 0.2, sz * (FD + 0.15)], [1, 0.6, 1]);
  const frame = fk.bake(new THREE.Group()); scene.add(frame); OUTLINE_W = ow0;
  // sand surface with river channel
  const sg = new THREE.PlaneGeometry(FW * 2, FD * 2, 101, 112); sg.rotateX(-Math.PI / 2);
  const p = sg.attributes.position, col = new Float32Array(p.count * 3), cA = new THREE.Color('#d9c08a'), cB = new THREE.Color('#c8a86c'), cW = new THREE.Color('#8c7a52'), cG = new THREE.Color('#a99a6d'), tmp = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i), h = sandHeight(x, z); p.setY(i, h);
    const n = Math.sin(x * 7.3 + z * 3.1) * Math.sin(z * 5.7 - x * 2.2) * 0.5 + 0.5;
    tmp.copy(cA).lerp(cB, n * 0.5 + Math.random() * 0.15);
    const az = Math.abs(z); if (az < 0.7) tmp.lerp(cW, Math.max(0, 1 - (az - 0.2) / 0.5) * 0.7);
    if (az > 0.42 && az < 0.85) tmp.lerp(cG, Math.max(0, 0.5 - Math.abs(az - 0.62) * 2.2) * (0.5 + 0.5 * Math.sin(x * 4)));
    if (Math.abs(x) > 4.3 || az > 4.8) tmp.lerp(cG, 0.25 * n);
    col[i * 3] = tmp.r; col[i * 3 + 1] = tmp.g; col[i * 3 + 2] = tmp.b;
  }
  sg.setAttribute('color', new THREE.BufferAttribute(col, 3)); sg.computeVertexNormals();
  const sand = new THREE.Mesh(sg, sandMat); sand.receiveShadow = true; scene.add(sand); out.sand = sand;
  // tileable value-noise map for the water surface detail (no stripes, unlike pure sines)
  const rippleTex = (() => {
    const S = 128, g = 16, grid = []; let seed = 91;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < g * g; i++) grid.push(rnd());
    const sm = (u) => u * u * (3 - 2 * u);
    const val = (u, v) => { const i = Math.floor(u), j = Math.floor(v), fu = sm(u - i), fv = sm(v - j);
      const i0 = ((i % g) + g) % g, j0 = ((j % g) + g) % g, i1 = (i0 + 1) % g, j1 = (j0 + 1) % g;
      const a = grid[j0 * g + i0], b = grid[j0 * g + i1], c0 = grid[j1 * g + i0], d0 = grid[j1 * g + i1];
      return a * (1 - fu) * (1 - fv) + b * fu * (1 - fv) + c0 * (1 - fu) * fv + d0 * fu * fv; };
    const cv = document.createElement('canvas'); cv.width = cv.height = S; const cx = cv.getContext('2d');
    const img = cx.createImageData(S, S);
    for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
      const u = i / S, v = j / S;
      const n = val(u * 4, v * 4) * 0.55 + val(u * 8, v * 8) * 0.3 + val(u * 16, v * 16) * 0.15;
      const p = (j * S + i) * 4, b = Math.max(0, Math.min(255, n * 255)); img.data[p] = img.data[p + 1] = img.data[p + 2] = b; img.data[p + 3] = 255;
    }
    cx.putImageData(img, 0, 0);
    const t = new THREE.CanvasTexture(cv); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = THREE.LinearFilter; return t;
  })();
  // river: real surface waves (analytic normals) + fresnel sky mix + sun glints + foam at the banks
  const waterMat = new THREE.ShaderMaterial({
    transparent: true, side: THREE.DoubleSide,
    uniforms: Object.assign({
      uTime: { value: 0 }, uDeep: { value: new THREE.Color('#18394a') }, uShallow: { value: new THREE.Color('#4a8390') },
      uSky: { value: new THREE.Color('#a6c2d1') }, uSun: { value: new THREE.Vector3(-0.45, 0.78, 0.44).normalize() },
      uLight: { value: 1 }, uRip: { value: rippleTex },
    }, SK),
    vertexShader: `uniform float uTime; varying vec2 vUv; varying vec3 vW; varying vec3 vN; varying float vEdge;
      float waveH(vec2 q, float t){
        return sin(q.x*2.15 - t*1.55)*0.0060
             + sin(q.x*5.30 + q.y*3.70 - t*2.35)*0.0033
             + sin(q.y*8.10 + q.x*6.40 - t*3.05)*0.0021;
      }
      void main(){
        vUv = uv; vec3 p = position;
        float h = waveH(vec2(p.x, p.y), uTime); p.z += h;
        float e = 0.02;
        float hx = waveH(vec2(p.x + e, p.y), uTime) - waveH(vec2(p.x - e, p.y), uTime);
        float hy = waveH(vec2(p.x, p.y + e), uTime) - waveH(vec2(p.x, p.y - e), uTime);
        vec3 n = normalize(vec3(-hx / (2.0 * e), -hy / (2.0 * e), 1.0));
        vec4 w = modelMatrix * vec4(p, 1.0);
        vW = w.xyz; vN = normalize((modelMatrix * vec4(n, 0.0)).xyz);
        vEdge = abs(uv.y - 0.5) * 2.0;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: `uniform float uTime; uniform vec3 uDeep; uniform vec3 uShallow; uniform vec3 uSky; uniform vec3 uSun;
      uniform float uLight; uniform float uSketch; uniform vec3 uPaper; uniform vec3 uInk; uniform sampler2D uRip;
      varying vec2 vUv; varying vec3 vW; varying vec3 vN; varying float vEdge;
      void main(){
        vec3 N = normalize(vN); vec3 V = normalize(cameraPosition - vW);
        vec3 base = mix(uDeep, uShallow, smoothstep(0.12, 1.0, vEdge));
        float t = uTime;
        // two scrolling noise layers: one slow swell, one faster chop
        vec2 q1 = vec2(vW.x * 1.35 - t * 0.30, vW.z * 4.20);
        vec2 q2 = vec2(vW.x * 2.55 - t * 0.52 + 0.31, vW.z * 9.00 + 0.47);
        float d1 = texture2D(uRip, q1).r, d2 = texture2D(uRip, q2).r;
        float gx = texture2D(uRip, q1 + vec2(0.004, 0.0)).r - d1;
        float gz = texture2D(uRip, q2 + vec2(0.0, 0.004)).r - d2;
        N = normalize(N + vec3(gx * 4.0, 0.0, gz * 4.0));
        float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);
        vec3 c = mix(base, uSky, clamp(fres * 1.15, 0.0, 0.82));
        c *= 0.86 + 0.28 * (d1 * 0.6 + d2 * 0.4);
        vec3 H = normalize(uSun + V);
        c += pow(max(dot(N, H), 0.0), 120.0) * 0.85 * vec3(1.0, 0.97, 0.90);
        // foam along the waterline, broken up so it looks stirred rather than painted
        float fn = sin(vW.x * 6.5 - t * 1.15 + sin(vW.z * 26.0 + t * 0.9) * 1.8) * 0.5 + 0.5;
        float bank = smoothstep(0.70, 0.99, vEdge);
        c = mix(c, vec3(0.84, 0.88, 0.87), bank * smoothstep(0.52, 0.96, fn * (0.5 + 0.5 * d2)) * 0.55);
        c *= uLight;
        float a = 0.95 - smoothstep(0.80, 1.0, vEdge) * 0.45;
        if (uSketch > 0.5) {
          float w = abs(fract(vW.z * 6.0 + sin(vW.x * 5.0 - t * 1.2) * 0.25) - 0.5);
          float line = 1.0 - smoothstep(0.03, 0.085, w);
          c = mix(uPaper, uInk, line * 0.75 + smoothstep(0.65, 0.95, d1) * 0.3);
          a = 1.0;
        }
        gl_FragColor = vec4(c, a);
      }`,
  });
  const water = new THREE.Mesh(new THREE.PlaneGeometry(FW * 2, 0.9, 140, 18), waterMat); water.rotation.x = -Math.PI / 2; water.position.y = -0.065; water.renderOrder = 1; scene.add(water); out.water = waterMat;
  // grid lines (ink), slightly overshooting like a sketch
  const gl = new Kit(); const LW = 0.034, Y = 0.006, ink = '#2a1d14';
  const line = (x1, z1, x2, z2, w = LW) => { const dx = x2 - x1, dz = z2 - z1, len = Math.hypot(dx, dz); gl.add(new THREE.BoxGeometry(w, 0.004, len), ink, [(x1 + x2) / 2, Y, (z1 + z2) / 2], [0, Math.atan2(dx, dz), 0], [1, 1, 1], false); };
  for (let r = 0; r < 10; r++) line(-4.12, r - 4.5, 4.12, r - 4.5);
  for (let c = 0; c < 9; c++) { const x = c - 4; if (c === 0 || c === 8) line(x, -4.62, x, 4.62); else { line(x, -4.62, x, -0.5); line(x, 0.5, x, 4.62); } }
  // outer border (double line)
  for (const [w, o] of [[0.06, 0.28]]) { line(-4 - o, -4.5 - o, 4 + o, -4.5 - o, w); line(-4 - o, 4.5 + o, 4 + o, 4.5 + o, w); line(-4 - o, -4.5 - o, -4 - o, 4.5 + o, w); line(4 + o, -4.5 - o, 4 + o, 4.5 + o, w); }
  // palace diagonals
  for (const z0 of [-4.5, 2.5]) { line(-1, z0, 1, z0 + 2, 0.028); line(1, z0, -1, z0 + 2, 0.028); }
  // position marks (炮/兵 corners)
  const mark = (c, r) => { const x = c - 4, z = r - 4.5, a = 0.09, b = 0.25; for (const sx of [-1, 1]) for (const sz of [-1, 1]) { if ((c === 0 && sx < 0) || (c === 8 && sx > 0)) continue; line(x + sx * a, z + sz * a, x + sx * b, z + sz * a, 0.026); line(x + sx * a, z + sz * a, x + sx * a, z + sz * b, 0.026); } };
  for (const [c, r] of [[1, 2], [7, 2], [1, 7], [7, 7], [0, 3], [2, 3], [4, 3], [6, 3], [8, 3], [0, 6], [2, 6], [4, 6], [6, 6], [8, 6]]) mark(c, r);
  const grid = gl.bake(new THREE.Group(), false); grid.children[0].material = new THREE.MeshBasicMaterial({ color: ink, polygonOffset: true, polygonOffsetFactor: -2 }); scene.add(grid);
  // 楚河 汉界 calligraphy on the water
  const tc = document.createElement('canvas'); tc.width = 1024; tc.height = 128; const tx = tc.getContext('2d');
  tx.font = 'bold 96px ' + FONT; tx.textAlign = 'center'; tx.textBaseline = 'middle'; tx.fillStyle = 'rgba(250,240,215,0.92)'; tx.shadowColor = 'rgba(20,30,30,0.6)'; tx.shadowBlur = 6;
  tx.fillText('楚  河', 256, 68); tx.fillText('漢  界', 768, 68);
  const tt = new THREE.CanvasTexture(tc); tt.colorSpace = THREE.SRGBColorSpace; tt.anisotropy = 8;
  const txt = new THREE.Mesh(new THREE.PlaneGeometry(5.0, 0.62), new THREE.MeshBasicMaterial({ map: tt, transparent: true, depthWrite: false, opacity: 0.95 }));
  txt.rotation.x = -Math.PI / 2; txt.position.set(0, -0.05, 0); txt.renderOrder = 2; scene.add(txt); out.riverText = txt;
  // stone bridges on files 二/八 (x = ±3)
  const bk = new Kit(); const ST = '#b4ad9f', STD = '#8d877b';
  for (const bx of [-3, 3]) {
    for (let i = 0; i < 9; i++) { const z0 = -0.6 + i * 0.15, h = heightAt(bx, z0) + 0.0; bk.box(0.56, 0.06, 0.16, i % 2 ? ST : '#a9a294', [bx, h - 0.02, z0], [(-0.6 + i * 0.15) * 0.25, 0, 0]); }
    for (const sx of [-0.3, 0.3]) { for (let i = 0; i < 8; i++) { const z0 = -0.52 + i * 0.15, h = heightAt(bx, z0); bk.box(0.05, 0.05, 0.13, STD, [bx + sx, h + 0.05, z0]); } bk.box(0.07, 0.12, 0.07, STD, [bx + sx, 0.05, -0.62]).box(0.07, 0.12, 0.07, STD, [bx + sx, 0.05, 0.62]).sph(0.04, '#d6cfbf', [bx + sx, 0.13, -0.62]).sph(0.04, '#d6cfbf', [bx + sx, 0.13, 0.62]); }
    bk.box(0.5, 0.1, 0.05, STD, [bx, -0.06, 0], 0); // arch keystone under deck
    bk.cyl(0.2, 0.2, 0.5, '#7d776c', [bx, -0.17, 0], [0, 0, Math.PI / 2], 12);
  }
  scene.add(bk.bake(new THREE.Group()));
  // palaces: flagpoles and braziers (the old stake palisade is gone — it crowded the pieces and read as a fence)
  const pk = new Kit();
  for (const [zF, side] of [[-2.05, -1], [2.05, 1]]) {
    // camp banners at the sand-table corners (kept outside the grid so they never hide pieces)
    const P = side > 0 ? PAL.red : PAL.black;
    for (const fx of [-4.72, 4.72]) {
      const fz = side * 5.12;
      pk.cyl(0.025, 0.03, 1.5, '#4e3018', [fx, 0.75, fz], 0, 6).cone(0.05, 0.1, P.trim2, [fx, 1.55, fz], 0, 6).cyl(0.012, 0.012, 0.42, P.trim, [fx - 0.21 * Math.sign(fx), 1.4, fz], [0, 0, Math.PI / 2], 5);
      const f = makeFlag(0.42, 0.52, P, side > 0 ? '漢' : '楚', 0.052); if (fx > 0) { f.rotation.y = Math.PI; } f.position.set(fx, 1.14, fz); scene.add(f); out.flags.push(f);
    }
    // braziers at the front corners
    for (const fx of [-1.45, 1.45]) {
      const bz = zF;
      for (let i = 0; i < 3; i++) { const a = (i / 3) * Math.PI * 2; pk.beam([fx + Math.cos(a) * 0.12, 0.0, bz + Math.sin(a) * 0.12], [fx, 0.34, bz], 0.022, '#3d3a36'); }
      pk.cyl(0.13, 0.07, 0.1, '#5b5550', [fx, 0.38, bz], 0, 10).torus(0.13, 0.012, P.trim, [fx, 0.43, bz], [Math.PI / 2, 0, 0], false);
      const fire = new THREE.Group(); fire.position.set(fx, 0.44, bz);
      const fm1 = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.22, 7), new THREE.MeshBasicMaterial({ color: new THREE.Color(3.2, 1.1, 0.25) })); fm1.position.y = 0.1;
      const fm2 = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.13, 6), new THREE.MeshBasicMaterial({ color: new THREE.Color(4, 2.6, 0.9) })); fm2.position.y = 0.07;
      fire.add(fm1, fm2); scene.add(fire); out.flames.push(fire); out.colorOnly.push(fire);
      const L = new THREE.PointLight('#ff9a4a', 0, 4.5, 1.6); L.position.set(fx, 0.75, bz); scene.add(L); out.lights.push(L);
    }
  }
  scene.add(pk.bake(new THREE.Group()));
  // margin decor: dead pines and rocks (instanced) — the trees were burnt out in the same war as the valley
  const trees = [], rocks = [];
  const rnd = (() => { let s = 7; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();
  for (let i = 0; i < 70; i++) {
    let x, z; const edge = rnd() * 4 | 0;
    if (edge === 0) { x = -4.55 - rnd() * 0.35; z = (rnd() - 0.5) * 10.2; } else if (edge === 1) { x = 4.55 + rnd() * 0.35; z = (rnd() - 0.5) * 10.2; } else { x = (rnd() - 0.5) * 9.4; z = (edge === 2 ? -1 : 1) * (5.05 + rnd() * 0.4); }
    if (Math.abs(z) < 0.6) continue; if (Math.abs(x) < 1.6 && Math.abs(z) > 4.8) continue;
    (rnd() < 0.6 ? trees : rocks).push([x, z, 0.6 + rnd() * 0.6, rnd() * 6]);
  }
  // charred snags: bare trunk, two splintered limbs, no needles at all
  const tk = new Kit(); tk.cyl(0.028, 0.038, 0.34, '#332c25', [0, 0.17, 0], 0, 5)
    .beam([0, 0.3, 0], [0.14, 0.46, 0.05], 0.014, '#3d352c').beam([0, 0.24, 0], [-0.12, 0.4, -0.06], 0.012, '#3d352c')
    .beam([0, 0.16, 0], [0.1, 0.3, -0.11], 0.01, '#2e2822').cyl(0.02, 0.026, 0.1, '#241f1a', [0.02, 0.44, 0.02], 0, 4);
  const tgeo = mergeGeometries(tk.g), togeo = mergeGeometries(tk.o);
  const rk = new Kit(); rk.add(new THREE.DodecahedronGeometry(0.09, 0), '#9a9384', [0, 0.03, 0], [0, 0, 0], [1.2, 0.7, 1]);
  const rgeo = mergeGeometries(rk.g), rogeo = mergeGeometries(rk.o);
  const inst = (g, list, mat, shadow) => { const m = new THREE.InstancedMesh(g, mat, list.length); const d = new THREE.Object3D(); list.forEach((t, i) => { d.position.set(t[0], sandHeight(t[0], t[1]), t[1]); d.rotation.y = t[3]; d.scale.setScalar(t[2]); d.updateMatrix(); m.setMatrixAt(i, d.matrix); }); m.castShadow = shadow; m.receiveShadow = true; scene.add(m); return m; };
  inst(tgeo, trees, MAT.toon, true); inst(togeo, trees, MAT.outline, false); inst(rgeo, rocks, MAT.toon, true); inst(rogeo, rocks, MAT.outline, false);
  return out;
}
