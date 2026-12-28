// The robot's meshes and kinematic tree (navloop.export_model): int16 vertices over each mesh's bounding box, uint16
// faces, two levels of detail. A Robot is one posed copy (the hero or a ghost) built from them.

import * as THREE from 'three';
import { Kinematics } from './kin.js';

async function download(url, onProgress) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  const total = Number(r.headers.get('Content-Length')) || 0;
  if (!r.body || !r.body.getReader) return r.arrayBuffer();
  const reader = r.body.getReader(), parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    onProgress(got, total);
  }
  const buf = new Uint8Array(got);
  let at = 0;
  for (const p of parts) { buf.set(p, at); at += p.length; }
  return buf.buffer;
}

// Flat faces stay flat and curved shells stay smooth: a corner averages only the faces within 38 degrees of its own.
function creased(pos, qv, index) {
  const nv = pos.length / 3, nf = index.length / 3, ids = new Map(), same = new Uint32Array(nv), face = new Float32Array(3 * nf), size = new Float32Array(nf), start = new Uint32Array(nv + 1);
  for (let i = 0; i < nv; i++) { const k = ((qv[3 * i] + 32768) * 65536 + qv[3 * i + 1] + 32768) * 65536 + qv[3 * i + 2] + 32768; if (!ids.has(k)) ids.set(k, i); same[i] = ids.get(k); }
  for (let i = 0; i < nf; i++) {
    const a = 3 * index[3 * i], b = 3 * index[3 * i + 1], c = 3 * index[3 * i + 2], ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2], wx = pos[c] - pos[a], wy = pos[c + 1] - pos[a + 1], wz = pos[c + 2] - pos[a + 2];
    const x = uy * wz - uz * wy, y = uz * wx - ux * wz, z = ux * wy - uy * wx, l = Math.hypot(x, y, z) || 1;
    face[3 * i] = x / l; face[3 * i + 1] = y / l; face[3 * i + 2] = z / l; size[i] = l;
    for (let j = 0; j < 3; j++) start[same[index[3 * i + j]] + 1]++;
  }
  for (let i = 0; i < nv; i++) start[i + 1] += start[i];
  const at = start.slice(), faces = new Uint32Array(3 * nf), P = [], N = [], I = new Uint32Array(3 * nf), made = new Map();
  for (let i = 0; i < 3 * nf; i++) faces[at[same[index[i]]]++] = (i / 3) | 0;
  for (let i = 0; i < 3 * nf; i++) {
    const v = same[index[i]], f = 3 * ((i / 3) | 0); let x = 0, y = 0, z = 0;
    for (let k = start[v]; k < start[v + 1]; k++) { const g = 3 * faces[k]; if (face[f] * face[g] + face[f + 1] * face[g + 1] + face[f + 2] * face[g + 2] > 0.79) { const w = size[faces[k]]; x += w * face[g]; y += w * face[g + 1]; z += w * face[g + 2]; } }
    const l = Math.hypot(x, y, z) || 1; x /= l; y /= l; z /= l;
    let list = made.get(v); if (!list) made.set(v, list = []);
    let n = list.find((o) => N[3 * o] * x + N[3 * o + 1] * y + N[3 * o + 2] * z > 0.9995);
    if (n === undefined) { n = P.length / 3; P.push(pos[3 * v], pos[3 * v + 1], pos[3 * v + 2]); N.push(x, y, z); list.push(n); }
    I[i] = n;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  g.setIndex(new THREE.BufferAttribute(I, 1));
  return g;
}

function geometry(blob, d, edges = false) {
  const qv = new Int16Array(blob, d.v, d.nv * 3), pos = new Float32Array(d.nv * 3);
  for (let i = 0; i < d.nv; i++) {
    for (let k = 0; k < 3; k++) pos[3 * i + k] = d.lo[k] + (qv[3 * i + k] + 32768) * d.scale[k];
  }
  if (edges) return creased(pos, qv, new Uint16Array(blob, d.f, d.nf * 3));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(new Uint16Array(blob, d.f, d.nf * 3), 1));
  g.computeVertexNormals();
  return g;
}

export async function loadRobotModel(base, onProgress = () => {}) {
  const manifest = await (await fetch(`${base}.json`)).json();
  const blob = await download(`${base}.bin`, onProgress);
  const geo = { full: new Map(), lite: new Map() };
  for (const [id, m] of Object.entries(manifest.meshes)) {
    geo.full.set(Number(id), geometry(blob, m.full, true));
    geo.lite.set(Number(id), geometry(blob, m.lite, true));
  }
  // The model has a frame for the visor but no glass, so one could look through the head: a dark ellipsoid closes it.
  const visor = new THREE.SphereGeometry(1, 24, 16).scale(0.052, 0.06, 0.078).translate(0.012, 0, 0.392);
  return { manifest, geo, visor, torso: manifest.bodies.findIndex((b) => b.name === 'torso_link'), bytes: blob.byteLength };
}

export class Robot {
  constructor(model, { lod = 'full', material, shadows = true }) {
    this.kin = new Kinematics(model.manifest.bodies);
    this.root = new THREE.Group();
    this.links = model.manifest.bodies.map(() => {
      const g = new THREE.Group();
      g.matrixAutoUpdate = true;
      this.root.add(g);
      return g;
    });
    const add = (body, geo, rgba, pos = [0, 0, 0], quat = [1, 0, 0, 0]) => {
      for (const m of [material(rgba)].flat()) { // a ghost has two: its depth first, then one even tint
        const mesh = new THREE.Mesh(geo, m);
        mesh.position.fromArray(pos);
        mesh.quaternion.set(quat[1], quat[2], quat[3], quat[0]);
        mesh.castShadow = mesh.receiveShadow = shadows;
        mesh.renderOrder = m.userData.order || 0;
        this.links[body].add(mesh);
      }
    };
    for (const gm of model.manifest.geoms) add(gm.body, model.geo[lod].get(gm.mesh), gm.rgba, gm.pos, gm.quat);
    if (model.torso >= 0) add(model.torso, model.visor, [0, 0, 0, 1]);
  }
  // Pose every link from a joint state (36 numbers).
  pose(q) {
    const { pos, quat } = this.kin.forward(q);
    for (let i = 0; i < this.links.length; i++) {
      const l = this.links[i];
      l.position.set(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]);
      l.quaternion.set(quat[4 * i + 1], quat[4 * i + 2], quat[4 * i + 3], quat[4 * i]);
    }
    return this;
  }
  set visible(v) { this.root.visible = v; }
  get visible() { return this.root.visible; }
}

// the two shells of the real robot as they look on cream paper: satin and light, glossier and dark
export function solidMaterials() {
  const shell = new THREE.MeshStandardMaterial({ color: new THREE.Color(0.80, 0.79, 0.775), roughness: 0.52, metalness: 0 });
  const dark = new THREE.MeshStandardMaterial({ color: new THREE.Color(0.028, 0.029, 0.036), roughness: 0.34, metalness: 0 });
  return (rgba) => (rgba[0] > 0.45 ? shell : dark);
}

// a printed double: one even tint with a darker edge and no inner lines
export function ghostMaterial(color, opacity, order) {
  const c = parseInt(color.slice(1), 16), vertexShader = 'varying vec3 vN, vV; void main() { vec4 p = modelViewMatrix * vec4(position, 1.0); vN = normalMatrix * normal; vV = -p.xyz; gl_Position = projectionMatrix * p; }';
  const depth = new THREE.ShaderMaterial({ colorWrite: false, transparent: true, vertexShader, fragmentShader: 'void main() { gl_FragColor = vec4(0.0); }' });
  const tint = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, toneMapped: false, vertexShader,
    uniforms: { uColor: { value: new THREE.Vector3((c >> 16) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255) }, uAlpha: { value: opacity } },
    fragmentShader: 'uniform vec3 uColor; uniform float uAlpha; varying vec3 vN, vV; void main() { float f = 1.0 - abs(dot(normalize(vN), normalize(vV))); gl_FragColor = vec4(uColor, uAlpha * (0.86 + 0.34 * smoothstep(0.55, 0.95, f))); }' });
  depth.userData.order = order; tint.userData.order = order + 1;
  return () => [depth, tint];
}
