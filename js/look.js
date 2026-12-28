// The look that this page shares with linjiw.github.io: a printed sheet on a desk, ink, one blue for what is planned, one
// yellow for the goal. The sheet, its rules and everything lying on it keep their exact colours: no light on them but one
// soft shadow, and no tone curve. They never write depth, so nothing on the floor can flicker.
import * as THREE from 'three';

export const INK = {
  paper: '#fcfbf8', desk: '#e8e3d7', side: '#eeeae0', ink: '#1a1a2e', body: '#4a4a5a', small: '#686a78',
  plan: '#1e5ba8', goal: '#f4d758', bad: '#c8324a',
};
export const ORDER = { floor: -20, print: -18, goal: -16, shadow: -14, marks: -12, path: -10 };
const raw = (hex) => { const n = parseInt(hex.slice(1), 16); return new THREE.Vector3((n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255); };

// drawn with the solid things, in the order above, and still blended
const lying = { transparent: false, depthTest: false, depthWrite: false, toneMapped: false, blending: THREE.CustomBlending,
  blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor };
export const flat = (color, opacity = 1, more = {}) => new THREE.MeshBasicMaterial({ color, opacity, side: THREE.DoubleSide, ...lying, ...more });
export const thin = (color, opacity = 1, more = {}) => new THREE.LineBasicMaterial({ color, opacity, ...lying, ...more });

export class Floor {
  constructor(anisotropy) {
    this.group = new THREE.Group();
    this.uniforms = { uSheet: { value: new THREE.Vector4(-3, -3, 3, 3) }, uPaper: { value: raw(INK.paper) }, uDesk: { value: raw(INK.desk) }, uInk: { value: raw(INK.ink) } };
    const plane = new THREE.PlaneGeometry(120, 120);
    this.ground = new THREE.Mesh(plane, new THREE.ShaderMaterial({ depthTest: false, depthWrite: false, toneMapped: false, uniforms: this.uniforms,
      vertexShader: 'varying vec2 p; void main() { p = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: /* glsl */`
        uniform vec4 uSheet; uniform vec3 uPaper, uDesk, uInk; varying vec2 p;
        float sheet(vec2 off) { vec2 c = 0.5 * (uSheet.xy + uSheet.zw), h = 0.5 * (uSheet.zw - uSheet.xy), q = abs(p - c - off) - h; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0); }
        float rules(float every) { vec2 w = max(fwidth(p), 1e-5), d = abs(fract(p / every - 0.5) - 0.5) * every / w, a = (1.0 - smoothstep(0.2, 1.2, d)) * (1.0 - smoothstep(0.08, 0.35, w / every)); return max(a.x, a.y); }
        void main() {
          float d = sheet(vec2(0.0)), on = clamp(0.5 - d / max(fwidth(d), 1e-4), 0.0, 1.0);
          float drop = 0.17 * exp(-max(sheet(vec2(0.015, -0.02)), 0.0) * 20.0) + 0.13 * exp(-max(sheet(vec2(0.06, -0.10)), 0.0) * 3.4);
          vec3 paper = mix(uPaper, uInk, 0.10 * rules(1.0));
          gl_FragColor = vec4(mix(uDesk * (1.0 - drop), paper, on), 1.0);
        }` }));
    this.shade = new THREE.Mesh(plane, Object.assign(new THREE.ShadowMaterial({ color: INK.ink, opacity: 0.2 }), lying));
    this.shade.receiveShadow = true;
    // the course's name, set in the type of the site's floor; one texture for all courses
    this.canvas = Object.assign(document.createElement('canvas'), { width: 2048, height: 1280 });
    this.type = new THREE.CanvasTexture(this.canvas);
    Object.assign(this.type, { colorSpace: THREE.SRGBColorSpace, anisotropy });
    this.name = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 2).translate(1.6, 1, 0), flat(0xffffff, 1, { map: this.type }));
    for (const [m, order] of [[this.ground, ORDER.floor], [this.name, ORDER.print], [this.shade, ORDER.shadow]]) { m.renderOrder = order; this.group.add(m); }
  }
  // the sheet covers the course with a margin
  fit(boxes, points) {
    const x = [-1.5], y = [-1.6];
    for (const b of boxes) { const r = Math.hypot(...b.half_xy), c = Math.abs(Math.cos(b.yaw)), s = Math.abs(Math.sin(b.yaw)), ex = Math.min(r, c * b.half_xy[0] + s * b.half_xy[1]), ey = Math.min(r, s * b.half_xy[0] + c * b.half_xy[1]); x.push(b.center_xy[0] - ex, b.center_xy[0] + ex); y.push(b.center_xy[1] - ey, b.center_xy[1] + ey); }
    for (const q of points) { x.push(q[0]); y.push(q[1]); }
    this.uniforms.uSheet.value.set(Math.min(...x) - 1.1, Math.min(...y) - 1.1, Math.max(...x) + 1.4, Math.max(...y) + 1.4);
  }
  // `narrow`: an upright screen, where less of it fits
  print(title, line, narrow) {
    const g = this.canvas.getContext('2d'), m = 640, words = title.split(' '), face = (px) => `600 ${px}px Fraunces, Georgia, serif`; // m: pixels in a metre
    const wide = (px, list) => { g.font = face(px); return Math.max(...list.map((w) => g.measureText(w).width)); };
    const size = Math.min(0.62 * m, narrow ? (100 * 1.75 * m) / wide(100, words) : Infinity), small = (narrow ? 0.165 : 0.19) * m;
    this.said = [title, line];
    this.ink = [Math.max(wide(size, words), wide(small, [line])) / m, 0.14, 0.56 + ((words.length - 1) * 0.9 + 0.72) * size / m]; // width, lowest and highest ink, in metres
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    g.textBaseline = 'alphabetic'; g.fillStyle = INK.ink; g.font = face(size); g.letterSpacing = `${-0.02 * size}px`;
    words.forEach((w, i) => g.fillText(w, 0, this.canvas.height - 0.56 * m - (words.length - 1 - i) * 0.9 * size));
    g.fillStyle = INK.plan; g.font = face(small); g.letterSpacing = '0px';
    g.fillText(line, 0.02 * m, this.canvas.height - 0.18 * m);
    this.type.needsUpdate = true;
  }
  // Where the name lies: it reads from where the camera stands (from the side, or from behind the robot on an upright
  // screen, `way` being the direction to the goal) and it moves until nothing hides it. `free` says whether a point on the
  // floor can be seen. Without a good place it is left out.
  place(narrow, way, free) {
    const angle = narrow ? way - Math.PI / 2 : 0, turn = narrow ? way : 0, [w, lo, hi] = this.ink, cos = Math.cos, sin = Math.sin;
    const at = (x, y, u, v) => [x + u * cos(angle) - v * sin(angle), y + u * sin(angle) + v * cos(angle)];
    let best = null;
    for (let i = -5; i <= 5; i++) for (let j = -5; j <= 5; j++) {
      const a = (narrow ? -1.85 : -2.2) + 0.3 * i, b = (narrow ? 1.3 : 0.4) + 0.3 * j, x = a * cos(turn) - b * sin(turn), y = a * sin(turn) + b * cos(turn);
      let hidden = 0;
      for (const u of [0, 0.25, 0.5, 0.75, 1]) for (const v of [lo, (lo + hi) / 2, hi]) if (!free(...at(x, y, u * w, v))) hidden++;
      const cost = hidden + 0.12 * Math.hypot(i, j);
      if (!best || cost < best.cost) best = { cost, hidden, x, y };
    }
    this.name.visible = best.hidden < 4;
    if (!this.name.visible) return;
    this.name.position.set(best.x, best.y, 0);
    this.name.rotation.z = angle;
    const s = this.uniforms.uSheet.value; // the sheet goes under all of it
    for (const [x, y] of [at(best.x, best.y, 0, 0), at(best.x, best.y, w, 0), at(best.x, best.y, 0, hi), at(best.x, best.y, w, hi)]) s.set(Math.min(s.x, x - 0.4), Math.min(s.y, y - 0.4), Math.max(s.z, x + 0.4), Math.max(s.w, y + 0.4));
  }
}

// a band on the floor from pairs of numbers, in one piece or in dashes: lines of one pixel are too thin on paper
export function ribbon(xy, half, dash = 0, gap = 0) {
  const out = [], put = (ax, ay, bx, by) => { const l = Math.hypot(bx - ax, by - ay) || 1, nx = -(by - ay) / l * half, ny = (bx - ax) / l * half; out.push(ax + nx, ay + ny, 0, ax - nx, ay - ny, 0, bx + nx, by + ny, 0, bx + nx, by + ny, 0, ax - nx, ay - ny, 0, bx - nx, by - ny, 0); };
  let gone = 0;
  for (let i = 2; i + 1 < xy.length; i += 2) {
    const ax = xy[i - 2], ay = xy[i - 1], dx = xy[i] - ax, dy = xy[i + 1] - ay, l = Math.hypot(dx, dy);
    if (!dash) { put(ax, ay, xy[i], xy[i + 1]); continue; }
    for (let at = 0; at < l - 1e-9;) {
      const phase = (gone + at) % (dash + gap), on = phase < dash, to = Math.min(l, at + (on ? dash - phase : dash + gap - phase) + 1e-6);
      if (on) put(ax + dx * at / l, ay + dy * at / l, ax + dx * to / l, ay + dy * to / l);
      at = to;
    }
    gone += l;
  }
  return out;
}

// The light of the site: a small photo studio for the reflections, warm walls, a large soft light, a strip behind. y is up.
export function studio(renderer) {
  const room = new THREE.Scene(), shell = new THREE.Mesh(new THREE.SphereGeometry(10, 32, 24), new THREE.ShaderMaterial({ side: THREE.BackSide,
    vertexShader: 'varying vec3 d; void main() { d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `varying vec3 d; void main() { vec3 n = normalize(d); float up = n.y;
      vec3 c = mix(vec3(0.42, 0.41, 0.42), vec3(0.95, 0.95, 0.98), smoothstep(-0.05, 0.95, up)); c = mix(c, vec3(0.62, 0.58, 0.52), smoothstep(0.05, -0.35, up));
      c += 3.2 * smoothstep(0.80, 0.93, dot(n, normalize(vec3(0.35, 0.65, 0.80)))); c += 1.6 * smoothstep(0.90, 0.97, dot(n, normalize(vec3(-0.75, 0.45, -0.55))));
      gl_FragColor = vec4(c, 1.0); }` }));
  room.add(shell);
  const p = new THREE.PMREMGenerator(renderer), target = p.fromScene(room, 0.02, 0.1, 50);
  p.dispose(); shell.geometry.dispose(); shell.material.dispose();
  return target;
}
