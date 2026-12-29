// What only a careful reader of index.html would see: the policy, the addresses, the recordings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'), html = read('index.html');
const meta = (name) => html.match(new RegExp(`<meta (?:name|property|http-equiv)="${name}" content="([^"]*)"`))?.[1];

test('the content security policy pins the import map and allows no other host', () => {
  const map = html.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1], policy = meta('Content-Security-Policy');
  assert.ok(policy.includes(`'sha256-${crypto.createHash('sha256').update(map).digest('base64')}'`), 'hash of the import map');
  assert.doesNotMatch(policy, /https?:|\*/);
  for (const part of ["default-src 'none'", "connect-src 'self'", "font-src 'self'"]) assert.ok(policy.includes(part), part);
});
test('the page loads nothing from elsewhere and names no server', () => {
  const loaded = [...html.matchAll(/<(?:script|img|iframe|source)[^>]*\ssrc="([^"]*)"/g), ...html.matchAll(/<link rel="(?:stylesheet|preload|preconnect|modulepreload)"[^>]*href="([^"]*)"/g)].map((m) => m[1]);
  assert.ok(loaded.length >= 3);
  for (const url of loaded) { assert.doesNotMatch(url, /^(https?:)?\/\//); assert.ok(fs.existsSync(new URL(`../${url}`, import.meta.url)), url); }
  assert.doesNotMatch(read('css/app.css'), /https?:/);
  for (const file of ['index.html', 'css/app.css', 'js/app.js', 'js/config.js', 'js/source.js', 'js/robot.js']) assert.doesNotMatch(read(file), /localhost|127\.0\.0\.1|\.ts\.net|https?:\/\/\d/, file);
  assert.doesNotMatch(html, /<meta name="g1nav-/);
});
test('a shared link carries its picture and its maker', () => {
  const here = 'https://linjiw.github.io/g1-nav-playground/', png = fs.readFileSync(new URL('../og.png', import.meta.url));
  assert.equal(html.match(/<title>(.*)<\/title>/)[1], 'G1 Nav Playground | Linji (Joey) Wang');
  assert.equal(meta('og:title'), 'G1 Nav Playground | Linji (Joey) Wang');
  assert.equal(html.match(/<link rel="canonical" href="([^"]*)"/)[1], here);
  assert.equal(meta('og:url'), here);
  assert.equal(meta('og:image'), `${here}og.png`);
  assert.deepEqual([+meta('og:image:width'), +meta('og:image:height')], [png.readUInt32BE(16), png.readUInt32BE(20)]);
  assert.ok(meta('og:image:alt').length > 40);
  assert.equal(meta('twitter:card'), 'summary_large_image');
});
test('the text says what is seen, not that the planner chose it', () => {
  for (const text of [html, read('README.md')]) {
    assert.doesNotMatch(text, /own choices?|learn(s|ed)? to (duck|turn|tuck)/i);
    assert.match(text, /selected runs that reach the goal/);
    // the robot ducks; "it" after a sentence about the planner would name the planner
    assert.doesNotMatch(text.replace(/\s+/g, ' '), /planner[^.]*\. In these runs it /);
  }
  for (const name of ['description', 'og:description']) assert.match(meta(name), /In these runs the robot ducks/);
  assert.doesNotMatch(html, /planner finds? the way/); // the route is given to it
});
test('the counts in the text are the counts of the recordings', () => {
  const runs = JSON.parse(read('data/runs/index.json')).map(({ file }) => JSON.parse(read(`data/runs/${file}`)));
  const plans = runs.flatMap((r) => r.plans), none = plans.filter((p) => p.safe === 0);
  assert.ok(html.includes(`In ${none.length} of the ${plans.length} plans in these runs no candidate had enough room`));
  for (const p of none) assert.match(p.rule, /^stop/); // shown as "No safe motion"
  assert.ok(plans.every((p) => p.safe === 0 || !/^stop/.test(p.rule)));
  // Where the second check changed the choice, the page says so, unless no candidate had enough room. Everywhere else
  // "Nearest safe" is what it says: of the candidates that keep the margin, the one nearest to the goal on the route after
  // half a second.
  const second = plans.filter((p) => /_checked$/.test(p.rule)), noRoom = second.filter((p) => p.safe === 0);
  assert.ok(html.includes(`In ${second.length} of the ${plans.length} plans in these runs this changed the choice; the page then says “Second check”, or “No safe motion” in ${noRoom.length} of them.`));
  assert.ok(html.includes('picks the one that gets nearest to that goal (“Nearest safe”)'));
  const behind = (p) => { // how much farther than the nearest safe candidate, in metres; the paths are rounded to 1 mm
    const all = p.pools.flatMap(({ xy, n, frames, clear }) => Array.from({ length: n }, (_, i) => ({ safe: clear[i] >= p.margin_m - 5e-4, d: Math.hypot(xy[2 * (i * frames + 12)] - p.local_goal[0], xy[2 * (i * frames + 12) + 1] - p.local_goal[1]) })));
    return all[p.choice].d - Math.min(...all.filter((c) => c.safe).map((c) => c.d));
  };
  const nearest = plans.filter((p) => p.rule === 'nearest_safe'), replaced = plans.filter((p) => p.rule === 'nearest_safe_checked');
  assert.ok(nearest.length > 600 && nearest.every((p) => behind(p) < 0.003));
  assert.ok(replaced.length > 0 && replaced.every((p) => behind(p) > 0));
  // the robot goes on in all of them: the plan taken is one that walks, and the robot moves until the next plan
  for (const r of runs) for (const p of r.plans.filter((p) => p.safe === 0)) {
    assert.equal(p.pools.filter((q) => q.start <= p.choice).at(-1).kind, 'go');
    const [a, b] = [p.tick, p.tick + p.next_due].map((t) => r.frames.find((f) => f.tick >= t));
    assert.ok(Math.hypot(b.q[0] - a.q[0], b.q[1] - a.q[1]) / (b.t - a.t) > 0.1);
  }
  // Recorded clips are the candidates 16 to 31 of the first pool, in the sideways plans of the gate and nowhere else.
  const first = (p) => p.pools[1]?.start ?? p.candidates, side = plans.filter((p) => p.flags.gate_side);
  assert.ok(plans.every((p) => first(p) === (p.flags.gate_side ? 32 : 16)));
  const clips = side.filter((p) => p.choice >= 16 && p.choice < 32);
  assert.ok(html.includes(`in ${clips.length} of the ${side.length} sideways plans the robot followed a clip`));
  assert.ok(html.includes(`${first(side[0]) - 16} short clips of the same robot walking sideways, recorded earlier in simulation, joined the model's 16 proposals`));
  assert.match(html, /“No safe motion”, and the robot goes on with one of the candidates\./);
  assert.match(html, /Rules helped in these runs, among them fixed arm poses, a set sideways heading and a refinement step\./);
  const rest = runs.map((r) => Math.hypot(...r.meta.goal.slice(0, 2).map((x, i) => x - r.frames.at(-1).q[i]))), far = rest.filter((d) => d > 0.4);
  assert.equal(far.length, 1);
  assert.ok(read('README.md').includes(`${far[0].toFixed(3)} m from the goal`));
});
test('the courses are described as the recorded runs show them', () => {
  const app = read('js/app.js'), run = (file) => JSON.parse(read(`data/runs/${file}.json`));
  const corners = ({ center_xy: [x, y], half_xy: [a, b], yaw }) => [[a, b], [-a, b], [-a, -b], [a, -b]].map(([u, v]) => [x + Math.cos(yaw) * u - Math.sin(yaw) * v, y + Math.sin(yaw) * u + Math.cos(yaw) * v]);
  const toEdge = ([x, y], [a, b], [c, d]) => { const t = Math.max(0, Math.min(1, ((x - a) * (c - a) + (y - b) * (d - b)) / ((c - a) ** 2 + (d - b) ** 2))); return Math.hypot(x - a - t * (c - a), y - b - t * (d - b)); };
  const toBox = (p, box) => Math.min(...box.map((c, i) => toEdge(p, c, box[(i + 1) % 4])));
  const boxes = run('clutter-0').boxes.map(corners), gaps = boxes.flatMap((a, i) => boxes.slice(i + 1).map((b) => Math.min(...a.map((p) => toBox(p, b)), ...b.map((p) => toBox(p, a)))));
  const said = +app.match(/at least ([\d.]+) m apart/)[1];
  assert.equal(boxes.length, 12);
  assert.ok(Math.min(...gaps) >= said && Math.min(...gaps) < said + 0.05, `${Math.min(...gaps)} m`);
  // One clutter run has boxes on both sides on its way, the other passes all of them on one side.
  const left = (file) => { const r = run(file), ys = (x) => r.frames.filter((f) => Math.abs(f.q[0] - x) < 0.1).map((f) => f.q[1]); return r.boxes.filter((b) => b.center_xy[0] < 6).map((b) => Math.min(...ys(b.center_xy[0])) > b.center_xy[1]); };
  assert.equal(new Set(left('clutter-0')).size, 2);
  assert.deepEqual([...new Set(left('clutter-1'))], [true]);
  assert.match(app, /'[^']*One run goes between them, the other around them\.'/);
  // The slalom run passes outside the walls; the slalom part of the full course is walked through.
  const beyond = (file) => { const r = run(file), low = r.boxes.filter((b) => b.z_bottom < 0.05 && b.center_xy[0] < 6), x = low.flatMap((b) => [b.center_xy[0] - b.half_xy[0], b.center_xy[0] + b.half_xy[0]]), y = Math.max(...low.map((b) => b.center_xy[1] + b.half_xy[1])); return r.frames.filter((f) => f.q[0] > Math.min(...x) && f.q[0] < Math.max(...x)).map((f) => Math.abs(f.q[1]) > y); };
  assert.ok(beyond('slalom-0').every(Boolean) && beyond('course-0').every((b) => !b));
  assert.match(app, /'Slalom', \['walk', 'turn'\], '[^']*around them in this run/);
});
test('all 12 recordings are here, reach the goal and touch nothing', () => {
  const runs = JSON.parse(read('data/runs/index.json'));
  assert.equal(runs.length, 12);
  assert.equal(new Set(runs.map((r) => r.scene)).size, 8);
  for (const { file } of runs) {
    const { events } = JSON.parse(read(`data/runs/${file}`));
    assert.ok(events.some((e) => e.type === 'reached'), file);
    assert.ok(!events.some((e) => ['contact', 'fall'].includes(e.type)), file);
  }
});
