// G1 Nav Playground page: the 3D view, the playback buffer, overlays, HUD, input, the driver lease and the editor.
// The robot comes from a live server (navloop on this machine, streamed) or from recorded runs; both deliver the same
// ticks (joint state), plans and events, and the page plays them back smoothly, a little behind the newest tick.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CONFIG } from './config.js';
import { icon } from './icons.js';
import { lerpQpos } from './kin.js';
import { loadRobotModel, Robot, solidMaterials, ghostMaterial } from './robot.js';
import { INK, ORDER, Floor, flat, thin, ribbon, studio } from './look.js';
import { clientIdentity, probe, LiveSource, RecordedSource } from './source.js';

const DT = 0.02, NQ = 36;
const el = (id) => document.getElementById(id);
// Everything put into innerHTML goes through esc(): strings come from the server or from recorded files.
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const MAX_TICKS_KEPT = 30000; // 10 min
const coarse = matchMedia('(pointer: coarse)').matches;
const small = matchMedia('(max-width: 760px), (max-height: 430px)'); // a phone, upright or on its side: the panel is closed until it is needed
const calm = matchMedia('(prefers-reduced-motion: reduce)');

// ---------------------------------------------------------------------------------------------------------- 3D
let renderer;
try { renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' }); } catch (e) {
  document.body.classList.add('no-3d');
  el('load-error').innerHTML = 'This browser cannot draw the 3D view. Four of the runs play as clips on <a href="https://github.com/linjiw">github.com/linjiw</a>.';
  throw e; // nothing below works without it
}
renderer.setPixelRatio(Math.min(devicePixelRatio, coarse ? 1.5 : 1.75));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;
renderer.shadowMap.needsUpdate = true; // the first picture, too: a shadow map that was never drawn darkens the floor
renderer.toneMapping = THREE.NeutralToneMapping;
el('view').appendChild(renderer.domElement);

const scene = new THREE.Scene();
renderer.setClearColor(INK.desk);
let light = studio(renderer);
scene.environment = light.texture;
scene.environmentIntensity = 0.62;
const camera = new THREE.PerspectiveCamera(42, innerWidth / innerHeight, 0.05, 150);
camera.position.set(-3.4, 3.9, 4.6);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 0.8, 0);
controls.enableDamping = true;
controls.dampingFactor = 0.1;
controls.minDistance = 1.6;
controls.maxDistance = 20;
controls.maxPolarAngle = 1.48;
controls.screenSpacePanning = false;
let needsRender = true;
let occlusionDirty = true;
controls.addEventListener('change', () => { needsRender = occlusionDirty = true; });
let turning = false, ownView = false; // the visitor turns or zooms the view right now; they have done so since the standard view
controls.addEventListener('start', () => { turning = true; ownView ||= !!camFollow; }); // before the first run there is no view to keep
controls.addEventListener('end', () => { turning = false; });
renderer.domElement.addEventListener('webglcontextrestored', () => {
  light.dispose();
  light = studio(renderer);
  scene.environment = light.texture;
  for (const s of solids) s.mesh.material.envMap = light.texture;
  needsRender = renderer.shadowMap.needsUpdate = true;
});

const key = new THREE.DirectionalLight('#fffaf0', 2.3);
key.castShadow = true;
key.shadow.mapSize.setScalar(coarse ? 1024 : 2048);
Object.assign(key.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6, near: 0.5, far: 30 });
Object.assign(key.shadow, { bias: -0.0005, normalBias: 0.022, radius: 3.2 });
scene.add(key, key.target);

// The simulation is z-up; this group maps it into three's y-up world.
const zup = new THREE.Group();
zup.rotation.x = -Math.PI / 2;
scene.add(zup);

const floor = new Floor(renderer.capabilities.getMaxAnisotropy()), ground = floor.ground;
zup.add(floor.group);

function tag(text) {
  // a small paper label that always faces the camera
  const c = Object.assign(document.createElement('canvas'), { width: 256, height: 96 }), g = c.getContext('2d');
  g.font = '600 46px Fraunces, Georgia, serif';
  const w = Math.min(248, g.measureText(text).width + 40);
  g.fillStyle = INK.paper; g.fillRect(128 - w / 2, 10, w, 76);
  g.strokeStyle = INK.ink; g.lineWidth = 3; g.strokeRect(128 - w / 2 + 1.5, 11.5, w - 3, 73);
  g.fillStyle = INK.ink; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 128, 51);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false }));
  s.scale.set(0.64, 0.24, 1);
  return s;
}

// ---------------------------------------------------------------------------------------------------------- state
const S = {
  source: null, client: null, health: null, hello: null, episode: null, status: null, scenes: [],
  ticks: [], plans: [], events: [], // the current run, in order
  disp: null, rate: 0, prod: 1, view: 'live', replaySpeed: 1, // live (follow the newest tick) | review (scrubbed) | replay
  arrivals: [], shown: null, planCursor: -1, eventCursor: -1, edit: null, recorded: null, runs: [],
  goalHint: true, lastDrive: false,
  onward: 0, ended: null, // recorded runs: how many the page still starts by itself; the run whose end is on the screen
  waiting: false, free: 0, // the run is over and the page will go on; seconds since the visitor was last busy
};
const ui = { candidates: !coarse, plan: true, route: true, ghosts: true, input: false, reference: false, trail: true };
let hero, inputGhost, endGhost, refGhost;
let LOCAL = null; // ./local.js when this machine's server serves the page (raw rule names, plan times, refine switch)

// ---------------------------------------------------------------------------------------------------------- overlays
const inkEdge = (opacity) => new THREE.LineBasicMaterial({ color: INK.ink, transparent: true, opacity, depthWrite: false, toneMapped: false });
const fan = new THREE.LineSegments(new THREE.BufferGeometry(), thin(0xffffff, 1, { vertexColors: true }));
const path = new THREE.Mesh(new THREE.BufferGeometry(), flat(INK.plan));
const route = new THREE.Mesh(new THREE.BufferGeometry(), flat(INK.ink, 0.5));
const trail = (() => {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * 2048), 3));
  g.setDrawRange(0, 0);
  return new THREE.Line(g, thin(INK.ink, 0.4));
})();
const goalDisc = new THREE.Mesh(new THREE.CircleGeometry(0.3, 64), flat(INK.goal));
const goalZone = new THREE.Mesh(new THREE.RingGeometry(0.388, 0.4, 96), flat(INK.ink, 0.55)); // arrival counts from here
const nextReplan = new THREE.Mesh(new THREE.CircleGeometry(0.055, 32), flat(INK.plan));
const steer = (() => {
  const s = new THREE.Shape();
  s.moveTo(0.22, 0); s.lineTo(-0.08, 0.11); s.lineTo(-0.02, 0); s.lineTo(-0.08, -0.11); s.closePath();
  return new THREE.Mesh(new THREE.ShapeGeometry(s), flat(INK.plan));
})();
const markers = new THREE.Group(); // recorded mode: the goals that have a recorded run
for (const [o, order] of [[goalDisc, ORDER.goal], [goalZone, ORDER.goal], [trail, ORDER.marks], [route, ORDER.marks], [fan, ORDER.marks + 1], [path, ORDER.path], [nextReplan, ORDER.path], [steer, ORDER.path]]) {
  o.visible = false; o.renderOrder = order; zup.add(o);
}
zup.add(markers);

function setBand(mesh, xy, half, dash, gap) {
  const a = ribbon(xy, half, dash, gap);
  updateAttribute(mesh.geometry, 'position', a);
  mesh.geometry.setDrawRange(0, a.length / 3);
  mesh.geometry.computeBoundingSphere();
}
function updateAttribute(geometry, name, values, itemSize = 3) {
  let attribute = geometry.getAttribute(name);
  if (!attribute || attribute.array.length !== values.length) {
    // Reallocate only when the topology changes; dispose old GPU buffers first.
    geometry.dispose();
    attribute = new THREE.BufferAttribute(new Float32Array(values), itemSize);
    attribute.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute(name, attribute);
  } else {
    attribute.array.set(values);
    attribute.needsUpdate = true;
  }
}
const planFrame = (p, f) => p.qpos.slice(f * NQ, f * NQ + NQ);

function drawPlan(p) {
  const pos = [], col = [], paper = new THREE.Color(INK.paper), grey = new THREE.Color(INK.small).lerp(paper, 0.35), red = new THREE.Color(INK.bad);
  for (const pool of p.pools || []) {
    const F = pool.frames;
    for (let k = 0; k < pool.n; k++) {
      if (pool.start + k === p.choice) continue;
      const bad = pool.clear[k] < p.margin_m, c = bad ? red : grey;
      for (let j = 0; j + 1 < F; j++) {
        const o = (k * F + j) * 2;
        pos.push(pool.xy[o], pool.xy[o + 1], 0.01, pool.xy[o + 2], pool.xy[o + 3], 0.01);
        col.push(c.r, c.g, c.b, c.r, c.g, c.b);
      }
    }
  }
  updateAttribute(fan.geometry, 'position', pos);
  updateAttribute(fan.geometry, 'color', col);
  fan.geometry.setDrawRange(0, pos.length / 3);
  fan.geometry.computeBoundingSphere();
  const xy = [];
  for (let f = 0; f < p.frames; f++) xy.push(p.qpos[f * NQ], p.qpos[f * NQ + 1]);
  setBand(path, xy, 0.018);
  setBand(route, p.route, 0.011, 0.14, 0.1);
  steer.position.set(p.local_goal[0], p.local_goal[1], 0.016);
  steer.rotation.z = p.local_goal[2];
  const k = Math.min(p.frames - 1, p.next_due);
  nextReplan.position.set(p.qpos[k * NQ], p.qpos[k * NQ + 1], 0.016);
  inputGhost.pose(p.anchor_q);
  endGhost.pose(planFrame(p, p.frames - 1));
  S.shown = p;
  needsRender = true;
}

// ---------------------------------------------------------------------------------------------------------- obstacles
const obstacles = new THREE.Group();
zup.add(obstacles);
let solids = [];
// Only for scene-owned geometry/materials; robot meshes share their model resources.
function disposeGroup(group) {
  group.traverse((o) => {
    o.geometry?.dispose();
    const materials = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
    for (const material of materials) { material.map?.dispose(); material.dispose(); }
  });
  group.clear();
  needsRender = true;
}
function buildObstacles(boxes, editing = false) {
  disposeGroup(obstacles);
  occlusionDirty = true;
  renderer.shadowMap.needsUpdate = true;
  solids = boxes.map((b, i) => {
    const h = b.z_top - b.z_bottom, over = b.z_bottom > 0.05;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(2 * b.half_xy[0], 2 * b.half_xy[1], h),
      new THREE.MeshStandardMaterial({ color: over ? INK.ink : INK.side, roughness: over ? 0.6 : 1, metalness: 0, transparent: true, envMap: light.texture, envMapIntensity: over ? 0.62 : 1.5 }));
    mesh.position.set(b.center_xy[0], b.center_xy[1], b.z_bottom + h / 2);
    mesh.rotation.z = b.yaw;
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.userData.index = i;
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry), inkEdge(editing ? 0.9 : 0.6));
    mesh.add(edges);
    obstacles.add(mesh);
    if (over) {
      const t = tag(`${b.z_bottom.toFixed(2)} m`);
      const aside = b.z_bottom > 1 ? 0.66 * b.half_xy[1] * (camera.aspect > 0.8 ? 1 : -1) : 0; // over a bar the robot walks under, the label stands at its end
      t.position.set(b.center_xy[0] - aside * Math.sin(b.yaw), b.center_xy[1] + aside * Math.cos(b.yaw), b.z_top + 0.22);
      obstacles.add(t);
    }
    return { mesh, edges, box: b, glow: 0 };
  });
}
const _ray = new THREE.Raycaster(), _a = new THREE.Vector3(), _b = new THREE.Vector3();
function seeThrough(q) {
  // obstacles between the camera and the robot fade, so walls never hide it
  const hit = new Set(), meshes = solids.map((s) => s.mesh);
  const dx = camera.position.x - q[0], dy = -camera.position.z - q[1], l = Math.hypot(dx, dy) || 1; // the camera, seen from the robot
  for (const z of [0.3, 0.75, 1.2]) for (const s of [-0.4, 0, 0.4]) {
    _b.set(q[0] - (s * dy) / l, q[1] + (s * dx) / l, z).applyMatrix4(zup.matrixWorld);
    _a.subVectors(_b, camera.position);
    _ray.set(camera.position, _a.clone().normalize());
    _ray.far = Math.max(0, _a.length() - 0.25);
    for (const h of _ray.intersectObjects(meshes, false)) hit.add(h.object.userData.index);
  }
  occlusionDirty = false;
  for (const s of solids) {
    const m = s.mesh.material, want = hit.has(s.mesh.userData.index) ? (s.box.z_bottom > 0.05 ? 0.42 : 0.2) : 1; // what hangs is what the run is about, so it stays easier to see
    const previous = m.opacity;
    m.opacity = Math.abs(want - m.opacity) < 0.001 ? want : m.opacity + (want - m.opacity) * 0.2;
    if (m.opacity !== previous) needsRender = true;
    if (m.opacity !== want) occlusionDirty = true;
    m.depthWrite = m.opacity > 0.95;
  }
}
function glowContacts(q, force, dt) {
  for (const s of solids) {
    if (force > 5) {
      const b = s.box, c = Math.cos(-b.yaw), sn = Math.sin(-b.yaw), dx = q[0] - b.center_xy[0], dy = q[1] - b.center_xy[1];
      const ex = Math.abs(c * dx - sn * dy) - b.half_xy[0], ey = Math.abs(sn * dx + c * dy) - b.half_xy[1];
      if (Math.hypot(Math.max(ex, 0), Math.max(ey, 0)) < 0.7) s.glow = 0.5;
    }
    const previous = s.glow;
    s.glow = Math.max(0, s.glow - dt);
    if (previous !== s.glow) needsRender = true;
    s.mesh.material.emissive.set(INK.bad);
    s.mesh.material.emissiveIntensity = s.glow;
  }
}

// ---------------------------------------------------------------------------------------------------------- run data
function resetRun() {
  S.ticks = []; S.plans = []; S.events = []; S.disp = null; S.arrivals = [];
  S.shown = null; S.planCursor = -1; S.eventCursor = -1; S.trailAt = -1;
  S.marksKey = null;
  S.waiting = false;
  posedTime = null;
  lastDisplayedTime = null;
  needsRender = true;
  for (const o of [fan, path, route, steer, nextReplan]) o.visible = false;
  trace.length = 0;
  el('trace').innerHTML = '';
  el('marks').innerHTML = '';
  el('caption').classList.remove('on');
  el('toast').classList.remove('on');
}
function addTicks(list) {
  const last = S.ticks.length ? S.ticks[S.ticks.length - 1].tick : -1;
  for (const f of list) if (f.tick > last || !S.ticks.length) S.ticks.push(f);
  if (S.ticks.length > MAX_TICKS_KEPT) S.ticks.splice(0, S.ticks.length - MAX_TICKS_KEPT);
  if (S.ticks.length) S.arrivals.push([performance.now() / 1000, S.ticks[S.ticks.length - 1].t]);
}
const sceneOf = (id) => S.scenes.find((s) => s.id === id);

// live stream handlers
const on = {
  hello(h) {
    S.hello = h;
    S.scenes = h.scenes;
    document.body.classList.toggle('public', !!h.public);
    if (h.last_frame && h.last_frame.mode !== 'idle') hideHint();
    renderScenes();
    on.episode(h.episode, true);
    if (h.last_plan) S.plans.push(h.last_plan);
    if (h.last_frame) addTicks([h.last_frame]);
    on.status(h.status);
    setLoad('load-link', 1, h.public ? 'live · this lab machine' : 'live · local');
    ready();
  },
  episode(e, fresh = false) {
    const newRun = fresh || !S.episode || e.episode !== S.episode.episode;
    S.episode = e;
    needsRender = true;
    if (newRun) { resetRun(); if (!S.edit) { buildObstacles(e.boxes); floor.fit(e.boxes, e.goal ? [e.goal] : []); floor.print(sceneOf(e.scene)?.name || 'Your layout', '', camera.aspect <= 0.8); } }
    renderScenes();
    renderControls();
  },
  frames: addTicks,
  plan: (p) => S.plans.push(p),
  event: (e) => { S.events.push(e); if (e.type === 'goal') hideHint(); },
  status(s) {
    S.status = s;
    el('busy').classList.toggle('on', !!s.busy && !s.paused);
    if (s.error && s.error !== S.lastError) { toast('The simulation hit an error and restarted.', true); S.lastError = s.error; }
    renderLink();
  },
  down(closed) {
    renderLink(true);
    if (closed) setTimeout(() => S.source && S.source.kind === 'live' && S.source.connect(), 3000);
  },
};

// ---------------------------------------------------------------------------------------------------------- playback
function productionRate(now, planning) {
  S.arrivals = S.arrivals.filter((a) => now - a[0] <= 8);
  const span = planning ? 6 : 1.5, rec = S.arrivals.filter((a) => now - a[0] <= span);
  if (rec.length < 2) return S.prod || 1;
  const a = rec[0], b = rec[rec.length - 1];
  return b[0] - a[0] > 0.5 ? Math.max(0.01, (b[1] - a[1]) / (b[0] - a[0])) : (S.prod || 1);
}
function advance(dt) {
  if (!S.ticks.length) return;
  const head = S.ticks[S.ticks.length - 1].t, first = S.ticks[0].t;
  if (S.disp === null) S.disp = S.view === 'replay' ? first : head;
  if (S.view === 'live') {
    const st = S.status || {}, planning = ['navigate', 'settle'].includes(st.mode) && !st.paused;
    const target = planning ? 1.2 * (S.shown ? S.shown.next_due : 8) * DT : 0.06; // keep about one replan buffered
    // Standing still before a new goal is not worth watching in slow motion: jump to where the walking starts.
    const i = tickIndex(S.disp);
    if (['idle', 'hold'].includes(S.ticks[i].mode)) {
      for (let k = i + 1; k < S.ticks.length; k++) {
        if (S.ticks[k].mode === 'navigate') { S.disp = Math.max(S.disp, S.ticks[k].t - 0.04); break; }
      }
    }
    const lag = head - S.disp;
    if (lag > Math.max(3, 6 * target)) S.disp = head - target;
    S.prod = productionRate(performance.now() / 1000, planning);
    const cap = lag > 2 * target ? 1.5 : 1;
    const want = Math.min(cap, Math.max(0, S.prod * (1 + 0.6 * (lag - target) / Math.max(target, 0.05))));
    S.rate += (want - S.rate) * Math.min(1, dt * 2.5);
    if (lag <= 0.002) S.rate = Math.min(S.rate, S.prod);
    S.disp = Math.min(head, S.disp + S.rate * dt);
  } else if (S.view === 'replay') {
    S.rate = S.replaySpeed;
    S.disp = Math.min(head, S.disp + S.replaySpeed * dt);
    if (S.disp >= head) {
      if (S.source && S.source.kind === 'live') setView('live');
      else { S.view = 'review'; S.waiting = S.onward > 0 && !calm.matches && !S.pendingScene; renderPlayback(); }
    }
  } else S.rate = 0;
  if (S.waiting && S.free >= PATIENCE) { S.waiting = false; S.onward--; playRecorded(following().file); }
  S.disp = Math.max(first, S.disp);
}
function tickIndex(t) {
  let lo = 0, hi = S.ticks.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (S.ticks[m].t <= t) lo = m; else hi = m - 1; }
  return lo;
}
function latestAt(list, t) {
  let lo = 0, hi = list.length - 1, r = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (list[m].t <= t + 1e-9) { r = m; lo = m + 1; } else hi = m - 1; }
  return r;
}

// ---------------------------------------------------------------------------------------------------------- HUD
const RULE = {
  nearest_safe: 'Nearest safe', resampled: 'Resampled', stop: 'No safe motion', stop_checked: 'No safe motion', most_clearance: 'Most clearance',
  committed: 'Committed', continue: 'Continue', duck_release: 'Duck release', stand: 'Stand',
};
function ruleText(r) {
  // the public server and recorded runs use the vocabulary above; the local server sends the planner's own names
  const k = RULE[r] || /_checked$/.test(r) ? r : LOCAL && LOCAL.ruleKey(r);
  if (!k) return r.replace(/_/g, ' ');
  // _checked: the rule had named one candidate, and the check of how the robot would carry it out led to another one
  return RULE[k] || (/_checked$/.test(k) ? 'Second check' : k.replace(/_/g, ' '));
}
const unsafe = (p) => /stop|clearance/.test(p.rule); // no candidate keeps the margin
// The planner then also proposes to stand still, and takes the candidate with the most room or, after a second check, another
// one. In the recorded runs that is always one that walks on.
const holding = (p) => unsafe(p) && (p.pools || []).reduce((kind, q) => (q.start <= p.choice ? q.kind : kind), '') === 'stop';
const planText = (p) => ruleText(p.rule) + (holding(p) ? ' · hold' : '');
function skills(p) {
  const s = [];
  if (p.duck) s.push('duck');
  if (p.flags && (p.flags.side || p.flags.gate_side)) s.push('side-step');
  else if (p.flags && p.flags.narrow) s.push('narrow');
  else if (p.flags && p.flags.tight) s.push('arms in');
  return s;
}
// The planner aims low from 2.5 m before a bar, but the robot stays down only in about the last metre. The words wait for that.
function nearestBar(p, boxes) {
  const [x, y] = p.anchor_q;
  return boxes.filter((b) => b.z_bottom > 0.05).map((b) => { // d: from the robot to the edge of the bar, seen from above
    const c = Math.cos(b.yaw), s = Math.sin(b.yaw), u = x - b.center_xy[0], v = y - b.center_xy[1];
    return { b, d: Math.hypot(Math.max(0, Math.abs(c * u + s * v) - b.half_xy[0]), Math.max(0, Math.abs(c * v - s * u) - b.half_xy[1])) };
  }).sort((a, c) => a.d - c.d)[0];
}
const barAhead = (p, boxes = (S.episode && S.episode.boxes) || []) => { const over = p.duck && nearestBar(p, boxes); return !!over && over.d > 0.95; };
function caption(p, t) {
  // one plain sentence for what the planner is doing right now
  if (!p) return '';
  const boxes = (S.episode && S.episode.boxes) || [];
  if (holding(p)) return 'No safe motion yet · holding while it looks for a way through';
  if (unsafe(p)) return 'No candidate has enough room · the robot keeps moving and plans again';
  if (p.flags && (p.flags.side || p.flags.gate_side)) {
    const g = p.flags.gate_gap_m;
    return g && g < 1 ? `Turning sideways for a ${g.toFixed(2)} m gap` : 'Turning sideways for the gap'; // most of it comes before the gap
  }
  if (p.duck) {
    const over = nearestBar(p, boxes);
    if (barAhead(p, boxes)) return 'Low bar ahead';
    return over ? `Ducking under the ${over.b.z_bottom.toFixed(2)} m bar` : 'Ducking under an overhead';
  }
  if (p.flags && p.flags.narrow) return 'Narrow passage · arms tucked, tighter margins';
  if (p.flags && p.flags.tight) return 'Tight passage · arms in';
  return '';
}
const trace = [];
function logLine(iconName, title, detail, bad = false) {
  trace.unshift({ iconName, title, detail, bad });
  trace.length = Math.min(trace.length, 6);
  el('trace').innerHTML = trace.map((l) => `<li class="${l.bad ? 'bad' : ''}">${icon(l.iconName, 14)}<b>${esc(l.title)}</b><span>${esc(l.detail)}</span></li>`).join('');
}
function planIcon(p) {
  if (unsafe(p)) return 'triangle-alert';
  const s = skills(p);
  if (s.includes('side-step')) return 'move-horizontal';
  if (s.includes('duck')) return 'arrow-down-to-line';
  if (s.length) return 'shrink';
  return 'footprints';
}
function logPlan(p) {
  const s = skills(p), clear = p.chosen_clearance_m == null ? '' : ` · ${p.chosen_clearance_m.toFixed(2)} m clear`;
  const secs = LOCAL ? LOCAL.planSeconds(p) : '';
  logLine(planIcon(p), planText(p) + (s.length ? ` · ${s.join(' · ')}` : ''), `${p.safe}/${p.candidates} safe${clear}${secs}`, unsafe(p));
}
function logEvent(e, notify = true) {
  if (e.type === 'goal') logLine('flag', 'New goal', `${e.xy[0].toFixed(1)}, ${e.xy[1].toFixed(1)} m`);
  else if (e.type === 'reached') {
    const g = [...S.events].reverse().find((x) => x.type === 'goal' && x.t <= e.t), dur = e.t - (g ? g.t : 0);
    logLine('flag', 'Reached the goal', `${dur.toFixed(1)} s`);
    if (notify) toast(`Reached the goal in ${dur.toFixed(1)} s of simulated time`);
  }
  else if (e.type === 'contact') logLine('triangle-alert', 'Touched an obstacle', `${e.force_n} N`, true);
  else if (e.type === 'fall') { logLine('triangle-alert', 'Fell', `pelvis ${e.height_m} m`, true); if (notify) toast('The robot fell. Reset to try again.', true); }
  else if (e.type === 'push') logLine('zap', 'Shoved', `${Math.hypot(...e.dv).toFixed(1)} m/s`);
  else if (e.type === 'scene_refused' && notify) toast('That layout could not start in the simulator; back to the default scene.', true);
}
function rebuildTrace(t) {
  trace.length = 0;
  el('trace').innerHTML = '';
  S.planCursor = latestAt(S.plans, t);
  S.eventCursor = latestAt(S.events, t);
  const entries = [
    ...S.plans.slice(0, S.planCursor + 1).filter((p) => p.tick > 0).map((p) => ({ t: p.t, plan: p })),
    ...S.events.slice(0, S.eventCursor + 1).filter((e) => ['goal', 'reached', 'contact', 'fall', 'push'].includes(e.type)).map((e) => ({ t: e.t, event: e })),
  ].sort((a, b) => a.t - b.t).slice(-6);
  for (const entry of entries) entry.plan ? logPlan(entry.plan) : logEvent(entry.event, false);
}
let toastTimer;
function toast(text, bad = false) {
  const t = el('toast');
  t.textContent = text;
  t.classList.toggle('bad', bad);
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), Math.max(3200, 55 * text.length)); // time to read it
}

const MODE = { idle: 'Standing · waiting for a goal', navigate: 'Walking to the goal', settle: 'Stopping at the goal', hold: 'Standing', fallen: 'Fallen' };
let hudClock = 0;
function hud(dt, f, p) {
  hudClock += dt;
  if (hudClock < 0.1) return;
  hudClock = 0;
  const mode = f ? f.mode : 'idle';
  let state = MODE[mode] || mode;
  if (mode === 'hold' && S.events.some((e) => e.type === 'reached' && e.t <= S.disp + 1e-9)) state = 'Reached the goal';
  const doing = p ? skills(p).filter((s) => s !== 'duck' || !barAhead(p)) : [];
  if (mode === 'navigate' && p && p.tick > 0 && doing.length) state = `Walking · ${doing.join(' · ')}`;
  if (S.status && S.status.paused && S.view === 'live') state = `Paused · ${state}`;
  el('state').textContent = state;
  el('speed').textContent = f ? `${f.speed.toFixed(2)} m/s` : '–';
  el('plans').textContent = p ? p.n : 0;
  const r = Math.min(1, S.rate);
  el('rtf').textContent = S.view === 'live' ? `${r >= 0.995 ? '1' : r.toFixed(2)}×` : S.view === 'replay' ? `${S.replaySpeed}× replay` : 'paused';
  el('viewers').textContent = S.status && S.status.viewers != null ? S.status.viewers : '–';
  const newest = S.ticks.length ? S.ticks[S.ticks.length - 1].mode : mode;
  const cap = caption(mode === 'navigate' || mode === 'settle' ? p : null) ||
    (S.view === 'live' && newest === 'navigate' && (mode === 'idle' || mode === 'hold') ? 'Planning the first step…' : '');
  if (cap) el('caption').textContent = cap; // keep the last words while it fades out
  el('caption').classList.toggle('on', !!cap);
  document.body.classList.toggle('captioned', !!cap); // a small screen shows one message at a time
  // plan bar: the plan being tracked, the playhead inside it, the next replan
  const bar = el('planbar');
  if (p && f && p.tick <= f.tick && (mode === 'navigate' || mode === 'settle' || mode === 'hold')) {
    const off = f.tick - p.tick, n = p.frames;
    bar.style.setProperty('--at', `${Math.min(1, off / (n - 1)) * 100}%`);
    bar.style.setProperty('--next', `${Math.min(1, p.next_due / (n - 1)) * 100}%`);
    bar.classList.remove('idle');
    el('plan-label').textContent = mode === 'hold' ? `${state} · ${p.n} plans` : `plan ${p.n} · ${S.recorded ? '' : `${(n * DT).toFixed(1)} s ahead · `}${p.candidates} candidates · ${planText(p)}`;
  } else {
    bar.classList.add('idle');
    el('plan-label').textContent = mode === 'fallen' ? 'fallen' : 'no plan · standing';
  }
  // run bar
  if (S.ticks.length) {
    const t0 = S.ticks[0].t, t1 = Math.max(t0 + 1, S.ticks[S.ticks.length - 1].t), span = t1 - t0;
    const runbar = el('runbar');
    runbar.style.setProperty('--head', `${(100 * (S.ticks[S.ticks.length - 1].t - t0)) / span}%`);
    runbar.style.setProperty('--at', `${(100 * (S.disp - t0)) / span}%`);
    const key = `${S.plans.length}/${S.events.length}/${Math.round(span)}`;
    if (key !== S.marksKey) {
      S.marksKey = key;
      const pct = (t) => (100 * (Number(t) - t0)) / span;
      const m = S.plans.filter((x) => x.tick > 0 && x.t >= t0).map((x) => `<i style="left:${pct(x.t)}%"></i>`);
      for (const e of S.events) if (['reached', 'fall', 'contact'].includes(e.type) && e.t >= t0) m.push(`<i class="ev ${e.type === 'reached' ? '' : 'bad'}" style="left:${pct(e.t)}%"></i>`);
      el('marks').innerHTML = m.join('');
    }
    el('run-time').textContent = `${(S.disp - t0).toFixed(1)} / ${span.toFixed(1)} s`;
    runbar.setAttribute('aria-valuemax', span.toFixed(1));
    runbar.setAttribute('aria-valuenow', (S.disp - t0).toFixed(1));
    runbar.setAttribute('aria-valuetext', `${(S.disp - t0).toFixed(1)} of ${span.toFixed(1)} seconds`);
  }
}

// ---------------------------------------------------------------------------------------------------------- frame loop
const _q = new Float64Array(NQ);
let camFollow = null;
let posedTime = null, lastDisplayedTime = null;
// Where the camera stands, seen from the robot. An upright screen is too narrow for a view from the side, so there the
// camera stands behind the robot and further back, and the way to the goal runs up the picture.
// A visitor who has turned or zoomed it keeps their own view in the following runs, until Restart or a course in the panel.
const UP = new THREE.Vector3(0, 1, 0);
let runWay = 0; // the direction that the view of this run is based on
const upright = () => camera.aspect <= 0.8;
let standsUpright = upright();
function viewpoint(own) {
  const g = S.episode && S.episode.goal, before = runWay, wide = !g || !upright();
  runWay = wide ? 0 : Math.atan2(g[1] - S.ticks[0].q[1], g[0] - S.ticks[0].q[0]) - 0.45;
  if (own) return own.applyAxisAngle(UP, runWay - before);
  return wide ? new THREE.Vector3(-3.4, 3.1, 4.6) : new THREE.Vector3(-6.4 * Math.cos(runWay), 4.4, 6.4 * Math.sin(runWay));
}
// The bar, the panel and the time bar stand around the picture: put the robot in the middle of what is free.
function centre() {
  const w = innerWidth, h = innerHeight, phone = small.matches, top = document.querySelector('.brand').getBoundingClientRect().bottom;
  const low = document.querySelector('.dock').getBoundingClientRect().top + (phone ? -50 : 50), // a phone has its message at the bottom, a desk its log at the top
    left = !phone && !document.body.classList.contains('side-closed') ? el('side').offsetWidth : 0;
  camera.setViewOffset(w, h, -left / 2, Math.round((h - top - low) / 2), w, h);
  needsRender = true;
}
// The name of the course goes where the standard view of the start shows it: inside the free part of the picture, with no
// obstacle and not the robot in front of it, and clear of the goals.
function placeName() {
  if (!floor.said) return;
  const g = S.episode.goal, q = S.ticks[0].q, way = g ? Math.atan2(g[1] - q[1], g[0] - q[0]) : 0, narrow = upright() && !!g, back = way - 0.45;
  const eye = camera.clone(), from = narrow ? [-6.4 * Math.cos(back), -6.4 * Math.sin(back), 4.4] : [-3.4, -4.6, 3.1];
  eye.position.set(q[0] + from[0], 0.8 + from[2], -(q[1] + from[1]));
  eye.lookAt(q[0], 0.8, -q[1]);
  eye.updateMatrixWorld();
  const e = [q[0] + from[0], q[1] + from[1], 0.8 + from[2]], phone = small.matches, open = !document.body.classList.contains('side-closed');
  const left = !phone && open ? el('side').offsetWidth : 0, top = document.querySelector('.brand').getBoundingClientRect().bottom, low = document.querySelector('.dock').getBoundingClientRect().top - 64;
  const things = [...S.episode.boxes, { center_xy: [q[0], q[1]], half_xy: [0.3, 0.3], yaw: 0, z_bottom: 0, z_top: 1.35 }];
  const goals = S.recorded ? S.recorded.markers.map((m) => m.goal) : g ? [g] : [], v = new THREE.Vector3();
  const crosses = (b, x, y) => { // the straight line from the eye to a point on the floor, in the frame of the box
    const c = Math.cos(b.yaw), s = Math.sin(b.yaw), to = [x, y, 0.01], turn = (p) => [c * (p[0] - b.center_xy[0]) + s * (p[1] - b.center_xy[1]), c * (p[1] - b.center_xy[1]) - s * (p[0] - b.center_xy[0]), p[2]];
    const a = turn(e), d = turn(to).map((n, k) => n - a[k]), half = [[-b.half_xy[0] - 0.06, b.half_xy[0] + 0.06], [-b.half_xy[1] - 0.06, b.half_xy[1] + 0.06], [b.z_bottom, b.z_top]];
    let t0 = 0, t1 = 1;
    for (let k = 0; k < 3; k++) { const u = (half[k][0] - a[k]) / (d[k] || 1e-9), w = (half[k][1] - a[k]) / (d[k] || 1e-9); t0 = Math.max(t0, Math.min(u, w)); t1 = Math.min(t1, Math.max(u, w)); }
    return t0 < t1;
  };
  floor.place(narrow, way, (x, y) => {
    v.set(x, 0, -y).project(eye);
    const px = ((v.x + 1) / 2) * innerWidth, py = ((1 - v.y) / 2) * innerHeight;
    return px > left + 14 && px < innerWidth - 14 && py > top + 10 && py < low && !goals.some((m) => Math.hypot(m[0] - x, m[1] - y) < 0.5) && !things.some((b) => crosses(b, x, y));
  });
}
function follow(q, dt) {
  const p = new THREE.Vector3(q[0], 0.8, -q[1]);
  if (!camFollow) {
    const view = viewpoint(ownView && camera.position.clone().sub(controls.target));
    camFollow = p.clone(); controls.target.copy(p); camera.position.copy(p).add(view);
    standsUpright = upright();
    placeName();
    key.position.set(p.x + 4, 9, p.z + 3); key.target.position.copy(p);
    needsRender = renderer.shadowMap.needsUpdate = true;
    return;
  }
  const k = p.distanceTo(camFollow) > 1.5 ? 1 : 1 - Math.exp(-dt * 4); // smooth, so a stumble does not jerk the view; a jump in time takes the camera along
  const d = p.clone().sub(camFollow).multiplyScalar(k);
  if (d.lengthSq() < 1e-10) return;
  camFollow.add(d);
  controls.target.add(d);
  camera.position.add(d);
  key.position.set(camFollow.x + 4, 9, camFollow.z + 3);
  key.target.position.copy(camFollow);
  needsRender = renderer.shadowMap.needsUpdate = true;
}

function frame(dt) {
  pointed = Math.max(0, pointed - dt);
  S.free = busy() ? 0 : S.free + dt;
  advance(dt);
  if (!hero || !S.ticks.length) return;
  const i = tickIndex(S.disp), a = S.ticks[i], b = S.ticks[Math.min(i + 1, S.ticks.length - 1)];
  const u = b.t > a.t ? Math.min(1, Math.max(0, (S.disp - a.t) / (b.t - a.t))) : 0;
  const q = lerpQpos(a.q, b.q, u, _q);
  const poseChanged = S.disp !== posedTime;
  if (poseChanged) {
    hero.pose(q);
    hero.visible = true;
    posedTime = S.disp;
    needsRender = renderer.shadowMap.needsUpdate = true;
  }
  follow(q, dt);
  const pi = latestAt(S.plans, S.disp), p = pi >= 0 ? S.plans[pi] : null;
  if (p && p !== S.shown) drawPlan(p);
  if (!p) S.shown = null;
  if (lastDisplayedTime === null || S.disp < lastDisplayedTime || (S.view === 'review' && S.disp !== lastDisplayedTime)) {
    rebuildTrace(S.disp);
  } else if (S.view !== 'review') {
    for (let k = S.planCursor + 1; k <= pi; k++) if (S.plans[k].tick > 0 || S.plans.length === 1) logPlan(S.plans[k]);
    for (let k = S.eventCursor + 1; k < S.events.length && S.events[k].t <= S.disp + 1e-9; k++) { logEvent(S.events[k]); S.eventCursor = k; }
  }
  S.planCursor = pi;
  lastDisplayedTime = S.disp;
  const planning = a.mode === 'navigate' || a.mode === 'settle', show = !!p && planning;
  fan.visible = ui.candidates && show;
  path.visible = steer.visible = nextReplan.visible = ui.plan && show;
  route.visible = ui.route && show;
  endGhost.visible = ui.ghosts && show;
  inputGhost.visible = ui.input && show;
  refGhost.visible = ui.reference && !!p && a.mode !== 'idle' && a.mode !== 'fallen';
  if (refGhost.visible) refGhost.pose(planFrame(p, Math.min(p.frames - 1, Math.max(0, a.tick - p.tick))));
  const goal = S.episode && S.episode.goal;
  goalDisc.visible = goalZone.visible = !!goal && (a.mode !== 'idle' || S.view === 'live');
  if (goal) { goalDisc.position.set(goal[0], goal[1], 0); goalZone.position.copy(goalDisc.position); }
  markers.visible = !!S.recorded;
  if (ui.trail && i !== S.trailAt) {
    S.trailAt = i;
    const buf = trail.geometry.attributes.position.array, n = Math.min(2048, Math.floor(i / 2) + 1), from = i - 2 * (n - 1);
    for (let k = 0; k < n; k++) { const f = S.ticks[Math.max(0, from + 2 * k)]; buf[3 * k] = f.q[0]; buf[3 * k + 1] = f.q[1]; buf[3 * k + 2] = 0.006; }
    trail.geometry.setDrawRange(0, n);
    trail.geometry.attributes.position.needsUpdate = true;
    trail.geometry.computeBoundingSphere();
  }
  trail.visible = ui.trail && i > 1;
  glowContacts(q, a.force, dt);
  if (!S.edit && (poseChanged || occlusionDirty)) seeThrough(q);
  renderEnd();
  hud(dt, a, p);
}

let last = performance.now();
renderer.setAnimationLoop((now) => {
  const dt = Math.min(Math.max((now - last) / 1000, 1 / 240), 1 / 4);
  last = now;
  if (document.hidden) return;
  frame(dt);
  controls.update();
  if (needsRender) { renderer.render(scene, camera); needsRender = false; }
});
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  centre(); // updates the projection as well
  if (upright() !== standsUpright) { // the phone was turned: the standard view of the new shape
    if (floor.said) floor.print(...floor.said, upright());
    ownView = false;
    camFollow = null;
  }
  renderer.setSize(innerWidth, innerHeight);
});

document.addEventListener('visibilitychange', () => { needsRender = true; });

// ---------------------------------------------------------------------------------------------------------- driving
const live = () => S.source && S.source.kind === 'live';
const publicLive = () => live() && S.hello && S.hello.public;
const lease = () => (S.status && S.status.lease) || { driver: null };
const driving = () => !publicLive() || (S.client && lease().driver === S.client.handle);

// Send a world-changing command; on the public server, take the wheel first if nobody holds it.
async function act(op, extra = {}) {
  if (!live()) return false;
  if (publicLive() && !driving()) {
    if (lease().driver) { toast('Someone else is driving right now. You can watch; it frees up within a minute of them going idle.'); return false; }
    const r = await S.source.cmd('drive');
    if (!r.ok) { toast(r.error === 'someone else is driving' ? 'Someone else just took the wheel.' : `Could not take the wheel: ${r.error}`, true); return false; }
    if (r.lease) S.status = { ...(S.status || {}), lease: r.lease };
    renderLink();
  }
  const r = await S.source.cmd(op, extra);
  if (!r.ok) {
    if (r.status === 429) toast('A bit slower, please.');
    else toast(r.status === 0 ? 'The live server did not answer.' : `Not accepted: ${r.error}`, true);
    return false;
  }
  if (r.lease) S.status = { ...(S.status || {}), lease: r.lease };
  return true;
}
function renderLink(down = false) {
  const pill = el('link'), btn = el('wheel');
  let text, cls = 'live', showBtn = false, btnText = '';
  if (S.recorded && CONFIG.recordedOnly) { text = small.matches ? 'Recorded run. Tap Courses to choose another.' : `Recorded runs. Pick a course or ${coarse ? 'tap' : 'click'} a yellow ring.`; cls = 'rec'; }
  else if (S.recorded) { text = 'Recorded runs · the live demo is offline'; cls = 'rec'; showBtn = true; btnText = 'Try live'; }
  else if (down) { text = 'Reconnecting to the live server…'; cls = 'down'; }
  else if (!publicLive()) text = 'Live · running on this machine';
  else {
    const L = lease(), n = (S.status && S.status.viewers) || 1, watching = n > 1 ? ` · ${n} watching` : '';
    if (driving()) { text = `Live · you're driving · ${fmt(Math.min(L.left_s, L.idle_left_s))} left${watching}`; showBtn = true; btnText = 'Hand back'; cls = 'live you'; }
    else if (L.driver) { text = `Live · someone is driving${watching}`; cls = 'live busy'; }
    else { text = `Live · click the floor to drive${watching}`; showBtn = true; btnText = 'Take the wheel'; }
  }
  if (S.lastDrive && publicLive() && !driving()) toast('Your turn ended. Click the floor to drive again.');
  S.lastDrive = publicLive() && driving();
  el('link-text').textContent = text;
  pill.className = `link ${cls}`;
  btn.hidden = !showBtn;
  btn.textContent = btnText;
  document.body.classList.toggle('watching', publicLive() && !driving());
  document.body.classList.toggle('recorded', !!S.recorded);
}
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
el('wheel').onclick = async () => {
  if (S.recorded) return goLive(true);
  if (driving()) { S.lastDrive = false; await S.source.cmd('release'); return; }
  const r = await S.source.cmd('drive');
  if (!r.ok) toast(r.error === 'someone else is driving' ? 'Someone else just took the wheel.' : `Could not take the wheel: ${r.error}`, true);
};

// ---------------------------------------------------------------------------------------------------------- views
function setView(v) {
  S.view = v;
  S.waiting = false;
  needsRender = true;
  renderPlayback();
}
function renderPlayback() {
  el('to-live').classList.toggle('on', S.view === 'live');
  el('to-live').hidden = !live();
  el('play').innerHTML = icon(S.view === 'replay' ? 'pause' : 'play', 13);
  el('play').title = S.view === 'replay' ? 'Pause the replay' : 'Replay this run';
  el('play').setAttribute('aria-label', el('play').title);
  if (S.recorded) {
    const paused = S.view !== 'replay';
    el('pause').querySelector('.lbl').textContent = paused ? 'Resume' : 'Pause';
    el('pause').querySelector('[data-icon]').innerHTML = icon(paused ? 'play' : 'pause');
  }
}
function seekTo(time) {
  if (!S.ticks.length) return;
  S.disp = Math.max(S.ticks[0].t, Math.min(S.ticks[S.ticks.length - 1].t, time));
  rebuildTrace(S.disp);
  lastDisplayedTime = S.disp;
  el('toast').classList.remove('on');
  needsRender = true;
}
(function scrub() {
  const bar = el('runbar');
  let dragging = false;
  const seek = (e) => {
    if (!S.ticks.length) return;
    const r = bar.getBoundingClientRect(), t0 = S.ticks[0].t, t1 = Math.max(t0 + 1, S.ticks[S.ticks.length - 1].t);
    seekTo(t0 + Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * (t1 - t0));
    setView('review');
  };
  bar.addEventListener('pointerdown', (e) => { dragging = true; bar.setPointerCapture(e.pointerId); seek(e); });
  bar.addEventListener('pointermove', (e) => dragging && seek(e));
  bar.addEventListener('pointerup', () => { dragging = false; });
  bar.addEventListener('pointercancel', () => { dragging = false; });
  bar.addEventListener('keydown', (e) => {
    const to = { ArrowLeft: S.disp - 0.5, ArrowDown: S.disp - 0.5, ArrowRight: S.disp + 0.5, ArrowUp: S.disp + 0.5, Home: 0, End: Infinity }[e.key];
    if (to === undefined || !S.ticks.length) return;
    e.preventDefault();
    seekTo(to);
    setView('review');
  });
})();
el('play').onclick = () => {
  if (!S.ticks.length) return;
  if (S.view === 'replay') return setView('review');
  if (S.view === 'live' || S.disp >= S.ticks[S.ticks.length - 1].t - 1e-6) seekTo(S.ticks[0].t);
  setView('replay');
};
el('to-live').onclick = () => setView('live');
el('rate').onclick = () => {
  S.replaySpeed = S.replaySpeed === 1 ? 2 : S.replaySpeed === 2 ? 0.5 : 1;
  el('rate').textContent = `${S.replaySpeed}×`;
};

// ---------------------------------------------------------------------------------------------------------- input
const ndc = (e) => new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
function onFloor(e) {
  _ray.setFromCamera(ndc(e), camera);
  _ray.far = Infinity;
  const h = _ray.intersectObject(ground)[0];
  return h ? zup.worldToLocal(h.point.clone()) : null;
}
function obstacleAt(e) {
  _ray.setFromCamera(ndc(e), camera);
  _ray.far = Infinity;
  const h = _ray.intersectObjects(solids.map((s) => s.mesh), false)[0];
  return h ? h.object.userData.index : null;
}
let press = null, dragBox = null;
renderer.domElement.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !e.isPrimary) { press = null; return; }
  press = { x: e.clientX, y: e.clientY, t: e.timeStamp }; // the time of the touch itself, also when the page is busy drawing
  if (S.edit) {
    const k = obstacleAt(e), p = onFloor(e);
    pick(k);
    if (k !== null && p) {
      const b = S.edit.boxes[k];
      dragBox = { k, dx: b.center_xy[0] - p.x, dy: b.center_xy[1] - p.y };
      controls.enabled = false;
    }
  }
});
renderer.domElement.addEventListener('pointercancel', () => {
  press = dragBox = null;
  controls.enabled = true;
});
renderer.domElement.addEventListener('pointermove', (e) => {
  if (!dragBox) return;
  const p = onFloor(e);
  if (!p) return;
  const b = S.edit.boxes[dragBox.k];
  b.center_xy = [Math.round((p.x + dragBox.dx) * 20) / 20, Math.round((p.y + dragBox.dy) * 20) / 20];
  solids[dragBox.k].mesh.position.set(b.center_xy[0], b.center_xy[1], solids[dragBox.k].mesh.position.z);
  needsRender = renderer.shadowMap.needsUpdate = true;
});
renderer.domElement.addEventListener('pointerup', (e) => {
  if (dragBox) { dragBox = null; controls.enabled = true; buildObstacles(S.edit.boxes, true); pick(S.edit.sel); press = null; return; }
  if (!press) return;
  const still = Math.hypot(e.clientX - press.x, e.clientY - press.y) < 8, short = e.timeStamp - press.t < 450;
  press = null;
  if (!still || S.edit || closeSheet() || !short) return; // beside the open panel a long press closes it, too
  const p = onFloor(e);
  if (p) clickFloor(p.x, p.y);
});
async function clickFloor(x, y) {
  if (S.recorded) {
    const near = S.recorded.markers.map((m) => ({ m, d: Math.hypot(m.goal[0] - x, m.goal[1] - y) })).sort((a, b) => a.d - b.d)[0];
    if (near && near.d < 1.2) { S.onward = S.runs.length - 1; return playRecorded(near.m.file); }
    return toast(CONFIG.recordedOnly ? 'Each yellow ring is the goal of a recorded run. Pick one to play it.'
      : 'The live demo is offline, so only the marked goals have runs. Pick a yellow ring.');
  }
  if (S.status && S.status.mode === 'fallen') return toast('The robot fell. Reset to try again.', true);
  if (S.view !== 'live') setView('live');
  if (await act('goal', { xy: [Math.round(x * 100) / 100, Math.round(y * 100) / 100] })) hideHint();
}
function cameraForward() {
  const d = new THREE.Vector3().subVectors(controls.target, camera.position), l = Math.hypot(d.x, d.z) || 1;
  return [d.x / l, -d.z / l];
}
const shove = () => { const f = cameraForward(); act('push', { dv: [0.6 * f[0], 0.6 * f[1]] }); };
function hideHint() { if (S.goalHint) { S.goalHint = false; el('hint').classList.remove('on'); } }

addEventListener('keydown', (e) => {
  const t = e.target;
  if (t.closest('input, textarea, select, [contenteditable="true"]') || el('about').open || e.metaKey || e.ctrlKey || e.altKey) return;
  if (t.closest('a, button, summary') && ['Space', 'Enter'].includes(e.code)) return; // the focused control gets its own key
  if (e.repeat) return;
  if (e.code === 'Space') e.preventDefault();
  if (S.edit) return editKey(e);
  if (e.code === 'Space') {
    if (S.recorded) return el('play').click();
    act('pause', { value: !(S.episode && S.episode.paused) });
  } else if (e.code === 'KeyR') resetScene();
  else if (e.code === 'Escape') { if (!closeSheet()) S.recorded ? setView('review') : act('stop'); }
  else if (e.code === 'KeyF') shove();
  else if (e.code === 'KeyE') startEdit();
  else if (/^Digit[1-8]$/.test(e.code)) { const s = S.scenes[Number(e.code.slice(5)) - 1]; if (s) chooseScene(s.id); }
});
addEventListener('pointerup', (e) => { const c = e.target.closest && e.target.closest('button, input[type=checkbox]'); if (c) setTimeout(() => c.blur(), 0); });

// ---------------------------------------------------------------------------------------------------------- editor
function pick(k) {
  if (!S.edit) return;
  needsRender = true;
  S.edit.sel = k;
  solids.forEach((s, i) => { s.edges.material.color.set(i === k ? INK.plan : INK.ink); s.edges.material.opacity = i === k ? 1 : 0.4; });
}
function startEdit() {
  if (S.edit || !S.episode || !live()) return;
  if (publicLive() && !driving() && lease().driver) return toast('Someone else is driving; you can edit once it is your turn.');
  S.edit = { boxes: JSON.parse(JSON.stringify(S.episode.boxes)), sel: null };
  document.body.classList.add('editing');
  buildObstacles(S.edit.boxes, true);
}
function endEdit(apply) {
  if (!S.edit) return;
  const boxes = S.edit.boxes;
  S.edit = null;
  document.body.classList.remove('editing');
  buildObstacles(S.episode.boxes);
  if (apply) act('reset', { boxes });
}
function editKey(e) {
  if (e.key === 'Escape') return endEdit(false);
  const k = S.edit.sel;
  if (k === null || k === undefined) return;
  const b = S.edit.boxes[k];
  if (e.code === 'KeyQ' || e.code === 'KeyW') b.yaw += (e.code === 'KeyQ' ? 1 : -1) * (Math.PI / 12);
  else if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
    const d = e.code === 'BracketLeft' ? -0.05 : 0.05;
    if (b.z_bottom > 0.05) { b.z_bottom = Math.min(2.2, Math.max(0.4, b.z_bottom + d)); b.z_top = b.z_bottom + 0.2; }
    else b.z_top = Math.min(2.5, Math.max(0.1, b.z_top + d));
  } else if (e.code === 'Delete' || e.code === 'Backspace') { S.edit.boxes.splice(k, 1); S.edit.sel = null; }
  else return;
  e.preventDefault();
  buildObstacles(S.edit.boxes, true);
  pick(S.edit.sel);
}
function addObstacle(kind) {
  if (!S.edit || S.edit.boxes.length >= 40) return;
  const t = zup.worldToLocal(controls.target.clone());
  const [sx, sy, z0, z1] = { box: [0.5, 0.5, 0, 1.0], wall: [0.16, 2.0, 0, 1.6], bar: [0.2, 1.8, 1.15, 1.35] }[kind];
  S.edit.boxes.push({ center_xy: [Math.round(t.x * 20) / 20 + 1, Math.round(t.y * 20) / 20], half_xy: [sx / 2, sy / 2], yaw: 0, z_bottom: z0, z_top: z1 });
  buildObstacles(S.edit.boxes, true);
  pick(S.edit.boxes.length - 1);
}
el('edit').onclick = () => (S.edit ? endEdit(false) : startEdit());
el('edit-apply').onclick = () => endEdit(true);
el('edit-cancel').onclick = () => endEdit(false);
for (const b of document.querySelectorAll('[data-add]')) b.onclick = () => addObstacle(b.dataset.add);

// ---------------------------------------------------------------------------------------------------------- panel
function chooseScene(id) {
  if (S.recorded) { closeSheet(); S.onward = S.runs.length - 1; ownView = false; return showRecordedScene(id, true); }
  act('reset', { scene: id });
}
function replayRun() {
  if (S.ticks.length) seekTo(S.ticks[0].t);
  setView('replay');
}
function resetScene() {
  if (!S.recorded) return act('reset');
  ownView = false;
  camFollow = null; // the standard view again
  replayRun();
}
const unbroken = (text) => text.replace(/(\d) m\b/g, '$1\u00a0m'); // a number stays with its unit
function renderScenes() {
  const box = el('scenes');
  if (box.childElementCount !== S.scenes.length) {
    box.innerHTML = '';
    S.scenes.forEach((s, i) => {
      const b = document.createElement('button');
      b.dataset.scene = s.id;
      b.title = `${s.name}: ${s.skills.join(', ')} (key ${i + 1})`;
      b.innerHTML = `<span>${esc(s.name)}</span><small>${esc(s.skills.join(' · '))}</small>`;
      b.onclick = () => chooseScene(s.id);
      box.appendChild(b);
    });
  }
  const cur = S.recorded ? S.recorded.scene : S.episode && S.episode.scene;
  for (const b of box.children) b.classList.toggle('on', b.dataset.scene === cur);
  for (const b of box.children) b.classList.toggle('loading', b.dataset.scene === S.pendingScene);
  const s = sceneOf(cur);
  el('course-no').textContent = s ? `Course ${S.scenes.indexOf(s) + 1} of ${S.scenes.length}` : '';
  el('course-name').textContent = s ? s.name : cur === 'custom' ? 'Your layout' : '';
  el('blurb').textContent = s ? unbroken(s.blurb) : cur === 'custom' ? 'Your own layout.' : '';
}
function showPanel(open) {
  document.body.classList.toggle('side-closed', !open);
  el('menu').setAttribute('aria-expanded', String(open));
  centre();
}
// On a small screen the panel lies over the robot. Returns whether it was open.
function closeSheet() {
  if (!small.matches || document.body.classList.contains('side-closed')) return false;
  if (el('side').contains(document.activeElement)) el('menu').focus({ preventScroll: true });
  showPanel(false);
  return true;
}
function segmented(id, options, current, pickValue) {
  const box = el(id);
  box.innerHTML = '';
  for (const [value, text, title] of options) {
    const b = document.createElement('button');
    b.textContent = text;
    b.title = title || '';
    b.classList.toggle('on', value === current);
    b.onclick = () => pickValue(value);
    box.appendChild(b);
  }
}
function renderControls() {
  const e = S.episode;
  if (!e) return;
  segmented('speedcap', [[1, '1×'], [0.5, '0.5×'], [0.25, '0.25×']], e.speed, (v) => act('speed', { value: v }));
  if (LOCAL) LOCAL.syncPlannerSwitch(e);
  el('pause').querySelector('.lbl').textContent = e.paused ? 'Resume' : 'Pause';
  el('pause').querySelector('[data-icon]').innerHTML = icon(e.paused ? 'play' : 'pause');
}
function buildPanel() {
  for (const n of document.querySelectorAll('[data-icon]')) n.innerHTML = icon(n.dataset.icon, Number(n.dataset.size) || 16);
  if (LOCAL) LOCAL.addPlannerSwitch(el('planner-local'), act);
  const toggles = [['candidates', 'Candidate motions', 'cand'], ['plan', 'Chosen plan & steering', 'plan'], ['route', 'Route', 'route'],
    ['ghosts', 'Planned pose in 1 s', 'plan'], ['input', 'Pose it planned from', 'input'], ['reference', 'Pose the controller follows', 'plan'], ['trail', 'Trail', 'trail']];
  for (const [k, text, sw] of toggles) {
    const l = document.createElement('label');
    l.innerHTML = `<span><i class="sw sw-${sw}"></i>${text}</span><input type="checkbox" role="switch" ${ui[k] ? 'checked' : ''}>`;
    l.querySelector('input').onchange = (ev) => { ui[k] = ev.target.checked; needsRender = true; };
    el('overlays').appendChild(l);
  }
  el('pause').onclick = () => (S.recorded ? el('play').click() : act('pause', { value: !(S.episode && S.episode.paused) }));
  el('reset').onclick = resetScene;
  el('shove').onclick = shove;
  el('menu').onclick = () => showPanel(document.body.classList.contains('side-closed'));
  showPanel(!small.matches);
  el('end-replay').onclick = () => { S.onward = S.runs.length - 1; replayRun(); };
  el('end-goal').onclick = () => { S.onward = S.runs.length - 1; playRecorded(following().file); };
  el('end-course').onclick = () => { S.onward = S.runs.length - 1; playRecorded(nextCourse().file); };
  el('splash-skip').onclick = () => document.body.classList.add('dismissed');
  const about = el('about');
  el('about-open').onclick = () => about.showModal();
  el('about-close').onclick = () => about.close();
  about.onclick = (e) => { if (e.target === about) about.close(); };
  renderPlayback();
}

// ---------------------------------------------------------------------------------------------------------- recorded mode
// After a run comes the next goal of its course, then the next course in the order of the panel.
function nextCourse() {
  const i = S.scenes.findIndex((s) => s.id === S.recorded.scene), next = S.scenes[(i + 1) % S.scenes.length].id;
  return S.runs.find((r) => r.scene === next);
}
function nextGoal() {
  const runs = S.runs.filter((r) => r.scene === S.recorded.scene), i = runs.findIndex((r) => r.file === S.episode.episode);
  return runs[i + 1] || null;
}
const following = () => nextGoal() || nextCourse();
// The page goes on by itself when a run ends, once through all runs. While the visitor is busy it waits, and it goes on
// PATIENCE seconds after they let go. Busy means: turning the view, reading How it works, choosing in the phone's panel, or
// standing on the end buttons by keyboard or mouse. A mouse left behind there after a click is not busy, so only a real
// move counts, for five seconds; "hover" would also stick after a tap.
const PATIENCE = 1.5;
let pointed = 0, mouseAt = '';
addEventListener('pointermove', (e) => {
  const at = `${e.clientX},${e.clientY}`, moved = at !== mouseAt; // buttons that appear under a still mouse are reported as a move, too
  mouseAt = at;
  if (moved && e.pointerType !== 'touch') pointed = S.ended && el('end').contains(e.target) ? 5 : 0;
});
const busy = () => turning || pointed > 0 || el('about').open || !!el('end').querySelector(':focus-visible')
  || (small.matches && !document.body.classList.contains('side-closed'));
function renderEnd() {
  const box = el('end'), at = S.recorded && S.events.find((e) => e.type === 'reached'), on = !!at && S.disp >= at.t, run = on ? S.episode.episode : null;
  if (run !== S.ended) {
    S.ended = run;
    pointed = 0;
    if (!on && box.contains(document.activeElement)) el('play').focus({ preventScroll: true });
    box.hidden = !on;
    document.body.classList.toggle('ended', on);
    if (on) {
      const goal = nextGoal(), course = nextCourse();
      el('end-goal').hidden = !goal;
      el('end-goal').classList.toggle('next', !!goal);
      el('end-course').classList.toggle('next', !goal);
      el('end-course').title = `Next course: ${sceneOf(course.scene).name}`;
    }
  }
  const going = S.waiting || (S.view === 'replay' && S.onward > 0 && !calm.matches);
  if (on) box.style.setProperty('--wait', going ? Math.min((S.disp - at.t) / (S.ticks[S.ticks.length - 1].t - at.t), S.free / PATIENCE) : 0);
}
let recordedRequest = 0;
async function goRecorded(why) {
  recordedRequest++;
  if (S.source && S.source.close) S.source.close();
  const rec = new RecordedSource(CONFIG.data);
  S.source = rec;
  S.runs = await rec.index();
  if (!S.runs.length) throw new Error('No recorded runs found. Please retry.');
  if (!S.scenes.length) S.scenes = SCENE_FALLBACK.filter((s) => S.runs.some((r) => r.scene === s.id));
  S.recorded = { scene: null, markers: [], why };
  S.onward = S.runs.length - 1;
  setLoad('load-link', 1, 'recorded runs');
  renderLink();
  renderScenes();
  const first = FEATURED.find((id) => S.runs.some((r) => r.scene === id)) || S.runs[0].scene;
  if (!await showRecordedScene(first, true)) throw new Error('Could not load the first run. Please retry.');
  ready();
}
async function showRecordedScene(id, autoplay) {
  const runs = S.runs.filter((r) => r.scene === id);
  if (!runs.length) return toast('No recorded run for this playground yet.');
  if (autoplay) return playRecorded(runs[0].file);
  S.recorded.scene = id;
  S.recorded.markers = runs.map((r) => ({ goal: r.goal, file: r.file }));
  disposeGroup(markers);
  for (const r of runs) {
    for (const [r0, r1, color, up] of [[0.17, 0.31, INK.ink, 0], [0.18, 0.3, INK.goal, 1]]) { // yellow with a thin line of ink around it
      const m = new THREE.Mesh(new THREE.RingGeometry(r0, r1, 64), flat(color));
      m.position.set(r.goal[0], r.goal[1], 0);
      m.renderOrder = ORDER.print + up;
      markers.add(m);
    }
  }
  renderScenes();
}
async function playRecorded(file) {
  const source = S.source, request = ++recordedRequest;
  if (source?.kind !== 'recorded') return false;
  S.waiting = false; // whatever the visitor has just chosen comes first
  S.pendingScene = S.runs.find((r) => r.file === file)?.scene;
  el('scenes').setAttribute('aria-busy', 'true');
  renderScenes();
  let run;
  try { run = await source.run(file); } catch (e) {
    if (request === recordedRequest) toast(`Could not load that run (${e.message}). Select it again to retry.`, true);
    return false;
  } finally {
    if (request === recordedRequest) {
      S.pendingScene = null;
      el('scenes').setAttribute('aria-busy', 'false');
      renderScenes();
    }
  }
  // A slower response must never replace a more recent scene or live connection.
  if (request !== recordedRequest || source !== S.source || !S.recorded) return false;
  const course = run.meta.scene !== S.recorded.scene && sceneOf(run.meta.scene);
  if (course) showRecordedScene(run.meta.scene, false);
  S.episode = { boxes: run.boxes, goal: run.meta.goal, scene: run.meta.scene, episode: file, replan_ticks: 8, speed: 1, paused: false };
  resetRun();
  buildObstacles(run.boxes);
  floor.fit(run.boxes, [...S.recorded.markers.map((m) => m.goal), ...run.frames.map((f) => f.q)]);
  floor.print(sceneOf(run.meta.scene)?.name || run.meta.scene, `Goal in ${(run.events.find((e) => e.type === 'reached').t - run.events.find((e) => e.type === 'goal').t).toFixed(1)} s`, camera.aspect <= 0.8);
  S.ticks = run.frames;
  S.plans = run.plans;
  S.events = run.events;
  S.status = { mode: 'hold', viewers: null };
  S.disp = S.ticks[0].t;
  camFollow = null;
  setView('replay');
  hideHint();
  if (course && document.body.classList.contains('side-closed')) toast(unbroken(`${course.name}. ${course.blurb}`)); // else the panel says it
  return true;
}
async function goLive(manual = false) {
  if (CONFIG.server === null) return goRecorded('off');
  setLoad('load-link', 0.3, 'looking for the live server…');
  const h = await probe(CONFIG.server);
  if (!h || (h.max_viewers && h.viewers >= h.max_viewers)) {
    if (manual) toast(h ? 'The live demo is full right now. Try again in a minute.' : 'The live demo is still offline.', true);
    if (!S.recorded) await goRecorded(h ? 'full' : 'offline');
    return;
  }
  S.health = h;
  recordedRequest++;
  S.source?.close?.();
  S.pendingScene = null;
  el('scenes').setAttribute('aria-busy', 'false');
  if (S.recorded) { S.recorded = null; disposeGroup(markers); }
  S.source = new LiveSource(CONFIG.server, S.client, on);
  S.source.connect();
  setView('live');
  renderLink();
}
const FEATURED = ['lowbar', 'gate', 'course', 'corridor', 'slalom', 'open', 'clutter', 'empty']; // the first recorded run shown
// The courses as the recorded runs show them. A live server sends its own list, which describes the courses only.
const SCENE_FALLBACK = [
  ['open', 'Open floor', ['walk', 'turn'], 'A few boxes on an open floor.'], ['slalom', 'Slalom', ['walk', 'turn'], 'Walls with 0.87 m openings on alternating sides. The robot walks around them in this run.'],
  ['lowbar', 'Low bar', ['duck'], 'A beam at 1.12 m across a walled lane. The only way through is under it.'],
  ['corridor', 'Narrow corridor', ['arms in'], '0.80 m, then 0.62 m between walls.'],
  ['gate', 'Shoulder gate', ['side-step'], 'Blocks at arm height with a 0.40 m slot: too narrow for the shoulders, open at the legs.'],
  ['clutter', 'Clutter', ['weave'], 'Twelve boxes, 0.5–1.3 m tall, at least 0.7 m apart. One run goes between them, the other around them.'], ['course', 'Full course', ['weave', 'duck', 'turn'], 'Slalom, then the low bar, then two boxes before the goal.'],
  ['empty', 'Empty', ['walk'], 'Nothing but floor.'],
].map(([id, name, sk, blurb]) => ({ id, name, skills: sk, blurb, goal: [0, 0] }));

// ---------------------------------------------------------------------------------------------------------- start
function setLoad(id, frac, text) {
  const row = el(id);
  row.querySelector('i').style.width = `${Math.round(frac * 100)}%`;
  if (text) row.querySelector('em').textContent = text;
}
function ready() {
  if (hero && (S.hello || (S.recorded && S.ticks.length))) {
    document.body.classList.add('ready');
    if (S.goalHint && !S.recorded) el('hint').classList.add('on');
  }
}

async function start() {
  document.body.classList.toggle('static-site', CONFIG.recordedOnly);
  if (CONFIG.local) LOCAL = await import('./local.js');
  buildPanel();
  await Promise.race([Promise.all(['600 40px Fraunces', '400 16px Roboto', '500 16px Roboto', '400 13px "Fira Code"'].map((f) => document.fonts.load(f).catch(() => null))), new Promise((ok) => setTimeout(ok, 1500))]); // the type on the floor is drawn once
  centre();
  S.client = CONFIG.recordedOnly ? null : await clientIdentity();
  const modelP = loadRobotModel(CONFIG.model, (got, total) => setLoad('load-model', total ? (0.95 * got) / total : 0.5,
    `${(got / 1e6).toFixed(1)}${total ? ` / ${(total / 1e6).toFixed(1)}` : ''} MB`));
  // Observe both startup promises immediately, including early network failures.
  const linkP = goLive().then(() => null, (error) => error);
  const model = await modelP;
  hero = new Robot(model, { material: solidMaterials() });
  hero.visible = false; // until it has its first pose
  inputGhost = new Robot(model, { lod: 'lite', material: ghostMaterial(INK.body, 0.3, 10), shadows: false });
  refGhost = new Robot(model, { lod: 'lite', material: ghostMaterial(INK.plan, 0.22, 12), shadows: false });
  endGhost = new Robot(model, { lod: 'lite', material: ghostMaterial(INK.plan, 0.36, 14), shadows: false });
  for (const g of [inputGhost, endGhost, refGhost]) { g.visible = false; zup.add(g.root); }
  zup.add(hero.root);
  setLoad('load-model', 1, `ready · ${(model.bytes / 1e6).toFixed(1)} MB`);
  document.body.classList.add('model-ready');
  const linkError = await linkP;
  if (linkError) throw linkError;
  ready();
  window.NAV = { S, ui, camera, controls, floor, act, cmd: (op, x) => S.source.cmd(op, x), playRecorded, goLive, goRecorded,
    stats: () => ({ ...renderer.info.memory, calls: renderer.info.render.calls, triangles: renderer.info.render.triangles,
      renderedFrames: renderer.info.render.frame, cachedRuns: S.source.cache?.size || 0 }) };
}
start().catch((e) => {
  console.error(e);
  el('load-error').textContent = `${String(e.message || e).replace(/\.?$/, '.')} Check your connection and retry.`;
  el('load-retry').hidden = false;
});
el('load-retry').onclick = () => location.reload();
