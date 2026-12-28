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
  for (const p of none) assert.match(p.rule, /^stop/); // shown as "No safe motion · hold"
  assert.ok(plans.every((p) => p.safe === 0 || !/^stop/.test(p.rule)));
  const rest = runs.map((r) => Math.hypot(...r.meta.goal.slice(0, 2).map((x, i) => x - r.frames.at(-1).q[i]))), far = rest.filter((d) => d > 0.4);
  assert.equal(far.length, 1);
  assert.ok(read('README.md').includes(`${far[0].toFixed(3)} m from the goal`));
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
