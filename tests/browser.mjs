// Serve the checkout first, then SITE=http://127.0.0.1:8672 npm run test:browser.
// CHROME may select a local Chromium installation; no browser is downloaded.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import puppeteer from 'puppeteer-core';
const site = process.env.SITE || 'http://127.0.0.1:8672';
const launch = (args) => puppeteer.launch({ executablePath: process.env.CHROME || '/opt/google/chrome/chrome', headless: true,
  args: [...args, '--no-first-run'], protocolTimeout: 120000 });
let browser = await launch(['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']);
const errors = [], results = [], hosts = new Set();
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const check = (name, info) => { results.push({ name, info }); console.log(`PASS ${name}`, info ?? ''); };
await fs.mkdir('test-results', { recursive: true });
const frames = (page, n = 3) => page.evaluate(async (n) => { for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame); }, n);
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('503')) errors.push(m.text()); });
  page.on('request', (r) => { if (/^https?:/.test(r.url())) hosts.add(new URL(r.url()).origin); });
  await page.goto(site);
  await page.waitForFunction(() => window.NAV, { timeout: 30000 });
  check('startup', await page.evaluate(() => NAV.S.episode.episode));
  await page.click('#pause');
  assert.equal(await page.$eval('#pause .lbl', (e) => e.textContent), 'Resume');
  assert.equal(await page.evaluate(() => NAV.S.view), 'review');
  check('pause control matches playback');

  // Deliberately finish an earlier request after the newest requested scene.
  await page.setRequestInterception(true);
  let failDownload = true;
  page.on('request', (r) => {
    if (r.url().endsWith('gate-0.json')) setTimeout(() => r.continue(), 700);
    else if (r.url().endsWith('empty-1.json') && failDownload) { failDownload = false; r.respond({ status: 503, body: 'unavailable' }); }
    else r.continue();
  });
  assert.equal(await page.evaluate(async () => {
    const first = NAV.playRecorded('gate-0.json');
    await new Promise((resolve) => setTimeout(resolve, 20));
    const last = NAV.playRecorded('open-0.json');
    await Promise.all([first, last]);
    return NAV.S.episode.scene;
  }), 'open');
  check('latest scene wins when downloads finish out of order');
  assert.equal(await page.evaluate(async () => {
    await NAV.playRecorded('empty-1.json');
    await NAV.playRecorded('empty-1.json');
    return NAV.S.episode.episode;
  }), 'empty-1.json');
  check('failed download retries successfully');

  const runs = await page.evaluate(() => NAV.S.runs.map((r) => r.file));
  for (const file of runs) {
    const outcome = await page.evaluate(async (file) => {
      await NAV.playRecorded(file);
      const { S } = NAV;
      document.getElementById('pause').click();
      // Exercise poses, plans and trace on both sides of every plan transition.
      for (const plan of S.plans) {
        S.disp = plan.t;
        await new Promise(requestAnimationFrame);
      }
      S.disp = S.ticks.at(-1).t;
      for (let i = 0; i < 15; i++) await new Promise(requestAnimationFrame);
      return { state: document.getElementById('state').textContent, scene: S.episode.scene, tile: document.querySelector('#scenes .on').dataset.scene,
        reached: S.events.some((e) => e.type === 'reached'),
        contacts: S.events.filter((e) => ['contact', 'fall'].includes(e.type)).length,
        finalDistance: Math.hypot(...S.episode.goal.map((x, i) => x - S.ticks.at(-1).q[i])),
        cachedRuns: NAV.stats().cachedRuns };
    }, file);
    assert.equal(outcome.scene, outcome.tile);
    assert.ok(outcome.reached);
    assert.equal(outcome.state, 'Reached the goal'); // the same words as the note, in all 12 runs
    assert.equal(outcome.contacts, 0);
    assert.ok(outcome.cachedRuns <= 4);
    check(`all plan transitions: ${file}`, outcome);
  }
  assert.deepEqual(await page.evaluate(async () => {
    await NAV.playRecorded('course-0.json'); document.getElementById('pause').click(); NAV.S.disp = NAV.S.ticks.at(-1).t;
    await new Promise((resolve) => setTimeout(resolve, 400));
    return ['state', 'plan-label'].map((id) => document.getElementById(id).textContent);
  }), ['Reached the goal', 'Reached the goal · 129 plans']);
  check('The full course ends with the same words as every other run');

  await page.click('#reset');
  assert.equal(await page.evaluate(() => NAV.S.eventCursor), -1);
  assert.equal(await page.$eval('#trace', (e) => e.textContent.includes('Reached')), false);
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => NAV.S.view), 'review');
  check('reset clears future events; Escape pauses');

  // Focused buttons must retain native keyboard activation.
  await page.focus('[data-scene="slalom"]');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => NAV.S.episode.scene === 'slalom');
  await page.focus('#about-open'); await page.keyboard.press('Enter');
  assert.ok(await page.$eval('#about', (e) => e.open));
  const viewBefore = await page.evaluate(() => NAV.S.view);
  await page.keyboard.press('Space');
  assert.equal(await page.evaluate(() => NAV.S.view), viewBefore);
  await page.keyboard.press('Escape');
  assert.equal(await page.$eval('#about', (e) => e.open), false);
  // Every control: the key goes to the focused one and nowhere else.
  const enter = async (selector, key = 'Enter') => { await page.focus(selector); await page.keyboard.press(key); };
  await enter('#play'); assert.equal(await page.evaluate(() => NAV.S.view), 'replay');
  await enter('#play', 'Space'); assert.equal(await page.evaluate(() => NAV.S.view), 'review');
  await enter('#pause', 'Space'); assert.equal(await page.evaluate(() => NAV.S.view), 'replay');
  await enter('#pause'); assert.equal(await page.evaluate(() => NAV.S.view), 'review');
  await enter('#rate'); assert.equal(await page.$eval('#rate', (e) => e.textContent), '2×');
  await enter('#rate'); await enter('#rate'); assert.equal(await page.$eval('#rate', (e) => e.textContent), '1×');
  await enter('#overlays label:nth-child(3) input', 'Space'); assert.equal(await page.evaluate(() => NAV.ui.route), false);
  await enter('#overlays label:nth-child(3) input', 'Space'); assert.equal(await page.evaluate(() => NAV.ui.route), true);
  assert.equal(await page.evaluate(() => NAV.S.view), 'review', 'a switch must not start the replay');
  await enter('#help summary'); assert.ok(await page.$eval('#help', (e) => e.open)); await enter('#help summary');
  await enter('#menu'); assert.equal(await page.$eval('#menu', (e) => e.getAttribute('aria-expanded')), 'false');
  await page.waitForFunction(() => getComputedStyle(document.getElementById('side')).visibility === 'hidden', { timeout: 5000 }); // a closed panel leaves the tab order
  await enter('#menu'); await pause(400);
  await page.focus('#runbar'); await page.keyboard.press('Home'); await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
  assert.ok(Math.abs(await page.evaluate(() => NAV.S.disp) - 1) < 1e-6, 'arrow keys move through the run');
  await page.evaluate(() => { document.activeElement.blur(); }); await page.keyboard.press('Space');
  assert.equal(await page.evaluate(() => NAV.S.view), 'replay', 'Space still plays when nothing has the focus');
  await page.keyboard.press('Space');
  // Tab reaches every visible control once, in a loop.
  const wanted = await page.evaluate(() => [...document.querySelectorAll('a, button, input, summary, [tabindex="0"]')].filter((e) => e.checkVisibility({ visibilityProperty: true }) && !e.closest('dialog')).length);
  await page.evaluate(() => { window.tabbed = new Set(); addEventListener('focusin', (e) => window.tabbed.add(e.target)); });
  for (let i = 0; i < wanted + 3; i++) await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => window.tabbed.size), wanted);
  await page.evaluate(() => document.activeElement.blur());
  check('keyboard scene buttons and dialog work without global shortcut interference', { controls: wanted });

  // Repeated scene changes should return to the same GPU allocation count.
  const cycle = async () => {
    for (const file of ['lowbar-0.json', 'gate-0.json', 'course-0.json', 'empty-0.json', 'lowbar-0.json']) {
      await page.evaluate(async (file) => { await NAV.playRecorded(file); document.getElementById('pause').click(); NAV.S.disp = 3.5; }, file);
      await frames(page);
    }
    return page.evaluate(() => NAV.stats());
  };
  const warm = await cycle();
  for (let i = 0; i < 3; i++) await cycle();
  const final = await page.evaluate(() => NAV.stats());
  assert.equal(final.textures, warm.textures);
  assert.equal(final.geometries, warm.geometries);
  check('20 scene switches do not accumulate GPU resources', { warm, final });
  await pause(5000);
  const before = await page.evaluate(() => NAV.stats().renderedFrames);
  await pause(1000);
  const rendered = await page.evaluate(() => NAV.stats().renderedFrames) - before;
  assert.ok(rendered <= 1, `paused view rendered ${rendered} frames`);
  check('settled paused view stops rendering', { framesPerSecond: rendered });
  await page.screenshot({ path: 'test-results/desktop.png' });

  // Resume a complete run with normal supported 2x playback and observe its final state.
  await page.evaluate(async () => {
    window.reachedObserved = false;
    window.traceObserver = new MutationObserver(() => { if (document.getElementById('trace').textContent.includes('Reached the goal')) window.reachedObserved = true; });
    window.traceObserver.observe(document.getElementById('trace'), { childList: true });
    await NAV.playRecorded('lowbar-0.json'); NAV.S.replaySpeed = 2; NAV.S.onward = 0; // stay at the end; going on is tested below
  });
  await page.waitForFunction(() => NAV.S.view === 'review', { timeout: 30000 });
  await pause(200);
  assert.equal(await page.$eval('#pause .lbl', (e) => e.textContent), 'Resume');
  assert.ok(await page.evaluate(() => { window.traceObserver.disconnect(); return window.reachedObserved; }));
  check('full 2x replay reaches the goal and stops with correct controls');

  // Seek backward using the actual timeline, then resume without reporting future events.
  const bar = await page.$('#runbar'); const box = await bar.boundingBox();
  await page.mouse.click(box.x + 1, box.y + box.height / 2);
  assert.equal(await page.$eval('#trace', (e) => e.textContent.includes('Reached')), false);
  check('scrubbing backwards rebuilds event history');

  // After a run the page goes on by itself: every goal of every course once, then it stops.
  await page.evaluate(async () => {
    NAV.S.replaySpeed = 30; window.seen = [];
    const play = NAV.S.source.run.bind(NAV.S.source); NAV.S.source.run = (file) => { window.seen.push(file); return play(file); };
    document.querySelector('[data-scene="lowbar"]').click();
  });
  await page.waitForFunction(() => window.seen.length === 12 && NAV.S.view === 'review' && NAV.S.disp >= NAV.S.ticks.at(-1).t, { timeout: 90000 });
  await pause(1500);
  const seen = await page.evaluate(() => window.seen);
  assert.deepEqual(seen, ['lowbar-0', 'corridor-0', 'gate-0', 'clutter-0', 'clutter-1', 'course-0', 'empty-0', 'empty-1', 'open-0', 'open-1', 'open-2', 'slalom-0'].map((f) => `${f}.json`));
  assert.deepEqual([...seen].sort(), [...runs].sort());
  check('the page goes on through all 12 runs and then stops');

  // The end of a run offers Replay, Next goal and Next course, and waits for a visitor who is busy with it.
  const ending = () => page.waitForFunction(() => !document.getElementById('end').hidden && NAV.S.view === 'review', { timeout: 30000 });
  const choose = async (id) => { await page.evaluate((id) => { NAV.S.replaySpeed = 1; document.querySelector(`[data-scene="${id}"]`).click(); }, id); await page.waitForFunction((id) => NAV.S.episode.scene === id, {}, id); };
  const toGoal = () => page.evaluate(async () => { // straight to the moment of arrival, then at normal speed
    const { S } = NAV; S.replaySpeed = 1; S.view = 'replay'; S.disp = S.events.find((e) => e.type === 'reached').t;
    for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
    return !document.getElementById('end').hidden;
  });
  const tabTo = async (id) => { // with the Tab key, from the last control before the buttons
    await page.focus('#help summary');
    for (let i = 0; i < 4 && await page.evaluate(() => document.activeElement.id) !== id; i++) await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.id), id);
  };
  await choose('open'); assert.ok(await toGoal(), 'the buttons come up on arrival');
  await tabTo('end-goal'); await ending(); await pause(400);
  assert.equal(await page.evaluate(() => NAV.S.episode.episode), 'open-0.json', 'a focused button keeps the page from going on');
  await page.keyboard.press('Enter'); await page.waitForFunction(() => NAV.S.episode.episode === 'open-1.json');
  await toGoal(); await tabTo('end-course'); await page.keyboard.press('Enter'); await page.waitForFunction(() => NAV.S.episode.scene === 'slalom');
  await toGoal(); await page.hover('#end-replay'); await ending(); await pause(400);
  assert.equal(await page.evaluate(() => NAV.S.episode.scene), 'slalom', 'a pointer on the buttons keeps the page from going on');
  assert.equal(await page.$eval('#end-goal', (e) => e.hidden), true, 'Slalom has one goal');
  await page.click('#end-replay');
  assert.ok(await page.evaluate(() => NAV.S.episode.scene === 'slalom' && NAV.S.view === 'replay' && NAV.S.disp < 1));
  await page.waitForFunction(() => document.getElementById('end').hidden);
  await page.mouse.move(700, 400);
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await toGoal(); await ending(); await pause(400);
  assert.equal(await page.evaluate(() => NAV.S.episode.scene), 'slalom', 'with reduced motion the page waits for a choice');
  await page.emulateMediaFeatures([]);
  await toGoal(); await page.waitForFunction(() => NAV.S.episode.scene === 'lowbar', { timeout: 15000 });
  check('the end of a run offers Replay, Next goal and Next course');

  // It only waits: 1.5 s after the visitor has let go, the next run begins.
  const running = (scene) => page.waitForFunction((scene) => NAV.S.episode.scene === scene && NAV.S.view === 'replay', { timeout: 15000 }, scene);
  const over = () => page.waitForFunction(() => NAV.S.waiting, { timeout: 15000 });
  await toGoal(); await page.click('#end-course'); await running('corridor'); // and the mouse stays where it is
  await toGoal(); assert.ok(await page.$eval('#end', (e) => e.matches(':hover')), 'the buttons come up under the mouse');
  await running('gate');
  check('a mouse left on Next course does not stop the page');
  await toGoal(); const place = await page.$eval('#end-course', (e) => { const r = e.getBoundingClientRect(); return [r.x + 20, r.y + 20]; });
  await page.mouse.move(...place); await over(); await pause(1700);
  assert.equal(await page.evaluate(() => NAV.S.episode.scene), 'gate', 'a mouse that has moved onto the buttons keeps the page');
  await page.mouse.move(700, 400); await running('clutter');
  await choose('gate'); await toGoal(); await page.mouse.move(...place); await over(); await running('clutter');
  check('the page goes on once the mouse has left the buttons or rested there for a while');
  await choose('lowbar'); await toGoal(); await page.click('#about-open'); await over(); await pause(1700);
  assert.equal(await page.evaluate(() => NAV.S.episode.scene), 'lowbar', 'the page waits behind How it works');
  await page.keyboard.press('Escape'); await running('corridor');
  await toGoal(); await tabTo('end-course'); await over(); await pause(1700);
  assert.equal(await page.evaluate(() => NAV.S.episode.scene), 'corridor');
  await page.keyboard.press('Tab'); await running('gate');
  check('the page goes on after How it works is closed and after the keyboard has left the buttons');
  await toGoal(); await page.click('#about-open'); await over();
  await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.getElementById('about').open); await page.keyboard.press('Escape'); await pause(1900);
  assert.deepEqual(await page.evaluate(() => [NAV.S.episode.scene, NAV.S.waiting]), ['gate', false], 'a second Escape ends the waiting');
  // What the visitor has chosen comes before what the page would do next, also on a slow line.
  await choose('lowbar'); await toGoal(); await page.click('#about-open'); await over();
  await page.evaluate(() => { NAV.S.source.cache.clear(); window.seen = []; document.getElementById('about').close(); document.querySelector('[data-scene="gate"]').click(); NAV.S.free = 9; });
  await running('gate'); assert.deepEqual(await page.evaluate(() => window.seen), ['gate-0.json']);
  check('a chosen course is never overtaken by the page going on');

  // A view that the visitor has turned stays for the following runs. Restart and the panel bring the standard view back.
  const eye = () => page.evaluate(() => { const v = NAV.camera.position.clone().sub(NAV.controls.target); return [v.x, v.y, v.z]; });
  const like = (a, b, by = 0.02) => Math.hypot(...a.map((x, i) => x - b[i])) < by;
  const turn = async () => { await page.mouse.move(700, 300); await page.mouse.down(); await page.mouse.move(860, 220, { steps: 8 }); };
  const settled = async () => { for (let was = await eye(), now; ; was = now) { await pause(300); now = await eye(); if (like(was, now, 1e-4)) return now; } }; // the view glides to rest
  await choose('lowbar'); await page.click('#pause'); const standard = await settled();
  await turn(); await page.mouse.up(); const mine = await settled(); assert.ok(!like(mine, standard));
  await toGoal(); await running('corridor'); await frames(page); assert.ok(like(await eye(), mine), 'the next run keeps the view');
  await toGoal(); await page.click('#end-replay'); await frames(page); assert.ok(like(await eye(), mine), 'Replay keeps the view');
  await page.click('#reset'); await frames(page); assert.ok(like(await eye(), standard), 'Restart brings the standard view back');
  await turn(); await toGoal(); await over(); await pause(1700);
  assert.equal(await page.evaluate(() => NAV.S.episode.scene), 'corridor', 'the page waits while the view is being turned');
  await page.mouse.up(); await running('gate'); assert.ok(!like(await settled(), standard));
  await choose('gate'); await frames(page); assert.ok(like(await eye(), standard), 'a course from the panel starts in the standard view');
  check('a turned view stays until Restart or a course from the panel');

  // Who made it, and the way out.
  assert.deepEqual(await page.$$eval('a', (a) => a.map((x) => x.href)), ['https://linjiw.github.io/', 'https://linjiw.github.io/', 'https://linjiw.github.io/research/', 'https://linjiw.github.io/cv/', 'mailto:joewwang@outlook.com']);
  assert.deepEqual([...hosts], [new URL(site).origin]);
  check('links name the maker; the page asks no other host');

  const phone = await browser.newPage();
  phone.on('pageerror', (e) => errors.push(e.message));
  await phone.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await phone.goto(site); await phone.waitForFunction(() => window.NAV);
  assert.ok(await phone.evaluate(() => document.body.classList.contains('side-closed')));
  assert.equal(await phone.evaluate(() => NAV.ui.candidates), false);
  await phone.tap('#menu');
  await phone.waitForFunction(() => document.querySelector('[data-scene="gate"]').getBoundingClientRect().bottom < innerHeight - 10);
  await pause(400); // the panel has come to rest
  // Three courses in a row: each choice closes the panel, starts at 0 s, and the robot stands free in the picture.
  const robot = () => phone.evaluate(() => {
    const { S, camera } = NAV, q = S.ticks.findLast((f) => f.t <= S.disp + 1e-9).q, at = camera.position.clone().set(q[0], q[2], -q[1]).project(camera);
    const x = ((at.x + 1) / 2) * innerWidth, y = ((1 - at.y) / 2) * innerHeight;
    return { x: Math.round(x), y: Math.round(y), free: document.elementFromPoint(x, y)?.tagName === 'CANVAS' };
  });
  for (const [i, id] of ['gate', 'course', 'open'].entries()) {
    if (i) { await phone.tap('#menu'); await pause(400); }
    await phone.tap(`[data-scene="${id}"]`);
    await phone.waitForFunction((id) => NAV.S.episode.scene === id, {}, id);
    assert.ok(await phone.evaluate(() => NAV.S.disp < 1 && NAV.S.view === 'replay'), 'the run starts at 0 s');
    await phone.waitForFunction(() => document.getElementById('side').getBoundingClientRect().top >= innerHeight);
    await pause(600);
    const at = await robot();
    assert.ok(at.free && at.x > 60 && at.x < 330 && at.y > 160 && at.y < 640, `${id}: ${JSON.stringify(at)}`);
  }
  await phone.tap('#menu'); await pause(400); await phone.touchscreen.tap(195, 120); await pause(400);
  assert.ok(await phone.evaluate(() => document.body.classList.contains('side-closed')), 'a tap beside the panel closes it');
  // Every target that a finger needs: at least 44 by 44 px.
  const small = async () => phone.evaluate(() => [...document.querySelectorAll('button, .toggles label, summary, #runbar, .who a, .maker a')].filter((e) => e.checkVisibility({ visibilityProperty: true })).map((e) => {
    const r = e.getBoundingClientRect(), more = getComputedStyle(e, '::after'), grow = more.position === 'absolute' && more.content === '""' && e.matches('.by') ? -parseFloat(more.top) - parseFloat(more.bottom) : 0;
    return { what: e.id || e.textContent.trim(), w: Math.round(r.width), h: Math.round(r.height + grow) };
  }).filter((x) => x.w < 43.5 || x.h < 43.5));
  assert.deepEqual(await small(), []);
  await phone.tap('#menu'); await pause(400); assert.deepEqual(await small(), []); await phone.tap('#menu'); await pause(400);
  await phone.tap('#about-open'); await pause(200); assert.deepEqual(await small(), []); await phone.tap('#about-close');
  await phone.evaluate(() => { NAV.S.replaySpeed = 30; NAV.S.onward = 0; }); await phone.waitForSelector('#end:not([hidden])'); assert.deepEqual(await small(), []);
  await phone.evaluate(() => { NAV.S.replaySpeed = 1; }); await phone.tap('#end-replay');
  // After a tap on Next course, and after the panel has been open at the end of a run, the page goes on as well.
  const phoneRuns = (not) => phone.waitForFunction((not) => NAV.S.episode.scene !== not && NAV.S.view === 'replay', { timeout: 15000 }, not).then(() => phone.evaluate(() => NAV.S.episode.scene));
  // `hold` keeps the page from going on by itself: on a busy computer the tap can take longer than that.
  const phoneGoal = (hold = 0) => phone.evaluate((hold) => { const { S } = NAV; S.view = 'replay'; S.disp = S.events.find((e) => e.type === 'reached').t; S.free = -hold; }, hold);
  await phoneGoal(60); await phone.waitForSelector('#end:not([hidden])'); await phone.tap('#end-course'); assert.equal(await phoneRuns('open'), 'slalom');
  await phoneGoal(); assert.equal(await phoneRuns('slalom'), 'lowbar');
  // The panel is opened first: on a busy computer a tap can take longer than the page waits at the end of a run.
  await phone.tap('#menu'); await phone.waitForFunction(() => !document.body.classList.contains('side-closed')); await phoneGoal(); await phone.waitForFunction(() => NAV.S.waiting); await pause(1700); assert.equal(await phone.evaluate(() => NAV.S.episode.scene), 'lowbar');
  await phone.tap('#menu'); assert.equal(await phoneRuns('lowbar'), 'corridor');
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await frames(phone);
  await phone.screenshot({ path: 'test-results/phone.png' });
  // On its side: the panel stays closed, the messages stand in the header and leave title, buttons and robot free.
  await phone.setViewport({ width: 844, height: 390, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await phone.goto(site); await phone.waitForFunction(() => window.NAV && getComputedStyle(document.querySelector('.splash')).visibility === 'hidden'); await pause(600);
  assert.ok(await phone.evaluate(() => document.body.classList.contains('side-closed')));
  const side = await robot(); assert.ok(side.free && side.y > 60 && side.y < 270, JSON.stringify(side));
  for (const id of ['toast', 'caption', 'link']) assert.deepEqual(await phone.evaluate((id) => {
    const r = document.getElementById(id).getBoundingClientRect();
    return ['.who', '#menu', '#about-open'].filter((q) => { const o = document.querySelector(q).getBoundingClientRect(); return r.left < o.right && r.right > o.left && r.top < o.bottom && r.bottom > o.top; });
  }, id), [], id);
  await phone.screenshot({ path: 'test-results/phone-side.png' });
  check('phone touch controls, scene switch, viewport and reduced overlays');
  await phone.close();

  const recovery = await browser.newPage(); let failStartup = true;
  await recovery.setRequestInterception(true);
  recovery.on('request', (r) => {
    if (r.url().endsWith('index.json') && failStartup) { failStartup = false; r.respond({ status: 503, body: 'unavailable' }); }
    else r.continue();
  });
  recovery.on('pageerror', (e) => errors.push(e.message));
  await recovery.goto(site);
  await recovery.waitForSelector('#load-retry:not([hidden])');
  await recovery.click('#load-retry');
  await recovery.waitForFunction(() => window.NAV, { timeout: 30000 });
  check('startup failure offers a working retry');
  await recovery.close();
  // Without the web fonts the page starts all the same. While it loads it shows no control of the live server and no shadow
  // that nothing has cast.
  const bare = await browser.newPage(); let hold = []; await bare.setViewport({ width: 1280, height: 800 });
  await bare.setRequestInterception(true);
  bare.on('request', (r) => { if (r.url().endsWith('.woff2')) r.abort(); else if (hold && /robot\.bin|runs\//.test(r.url())) hold.push(r); else r.continue(); });
  bare.on('pageerror', (e) => errors.push(e.message));
  await bare.goto(site, { waitUntil: 'domcontentloaded' });
  await bare.waitForFunction(() => document.querySelector('#view canvas') && document.body.classList.contains('static-site'));
  while (hold.length < 2) await pause(50);
  await pause(300);
  assert.equal(await bare.$eval('#shove', (e) => e.checkVisibility()), false);
  const grey = async (x, y) => { const shot = await bare.screenshot({ clip: { x, y, width: 1, height: 1 }, encoding: 'base64' }); return bare.evaluate(async (png) => { const i = new Image(); i.src = `data:image/png;base64,${png}`; await i.decode(); const g = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d'); g.drawImage(i, 0, 0); return g.getImageData(0, 0, 1, 1).data[0]; }, shot); };
  for (const at of [[1000, 650], [1250, 400], [640, 660]]) assert.ok(await grey(...at) > 215, `a shadow on the empty floor at ${at}`);
  const held = hold; hold = null; held.forEach((r) => r.continue());
  await bare.waitForFunction(() => window.NAV && document.body.classList.contains('ready'), { timeout: 30000 });
  await bare.close();
  check('the page starts without its fonts and loads without stray controls or shadows');

  // The words during a run say what the robot does: the bar is ahead until the last metre, and without a safe motion the
  // robot goes on. They fit the picture, and the line in the log is whole.
  const words = await browser.newPage(); words.on('pageerror', (e) => errors.push(e.message));
  for (const [width, height] of [[1440, 900], [768, 1024], [360, 640]]) {
    await words.setViewport({ width, height }); await words.goto(site); await words.waitForFunction(() => window.NAV);
    for (const [file, t, text, state, rule] of [['lowbar-0', 0.9, 'Low bar ahead', 'Walking to the goal', 'Nearest safe'], ['lowbar-0', 3.5, 'Ducking under the 1.12 m bar', 'Walking · duck', 'Second check'], ['corridor-0', 2.9, 'Tight passage · arms in', 'Walking · arms in', 'Nearest safe'], ['gate-0', 4.1, 'Turning sideways for a 0.40 m gap', 'Walking · side-step', 'Second check'], ['gate-0', 5.1, 'Turning sideways for a 0.40 m gap', 'Walking · side-step', 'Second check'], ['corridor-0', 6.35, 'No candidate has enough room · the robot keeps moving and plans again'], ['gate-0', 10.9, 'No candidate has enough room · the robot keeps moving and plans again']]) {
      await words.evaluate(async (file, t) => { await NAV.playRecorded(`${file}.json`); NAV.S.view = 'review'; NAV.S.disp = t; }, file, t);
      await words.waitForFunction((text) => { const c = document.getElementById('caption'); return c.textContent === text && c.classList.contains('on'); }, { timeout: 20000 }, text);
      const said = await words.evaluate(() => { const side = document.getElementById('side').getBoundingClientRect(), c = document.getElementById('caption').getBoundingClientRect(), b = document.querySelector('#trace .bad'), log = b && b.checkVisibility() ? [...b.children].every((e) => e.scrollWidth <= e.clientWidth + 1 || getComputedStyle(e).display === 'inline') : true;
        return { fits: c.right <= innerWidth && c.left >= (innerWidth > 760 && !document.body.classList.contains('side-closed') ? side.right : 0), log, label: document.getElementById('plan-label').textContent, line: b ? b.textContent : '', state: document.getElementById('state').textContent, newest: document.querySelector('#trace b').textContent }; });
      assert.ok(said.fits && said.log, `${width} ${file}: ${JSON.stringify(said)}`);
      if (state) assert.equal(said.state, state);
      if (rule) assert.ok(said.label.endsWith(` · ${rule}`) && said.newest.startsWith(rule), JSON.stringify(said));
      if (/^No/.test(text)) { assert.match(said.label, /No safe motion$/); assert.match(said.line, /^No safe motion( · |$)(?!hold)/); }
    }
  }
  // The longest plan label of all runs is whole on the narrowest phone.
  await words.setViewport({ width: 320, height: 640 });
  assert.ok(await words.evaluate(() => { const e = document.getElementById('plan-label'); e.textContent = 'plan 103 · 80 candidates · No safe motion'; return e.scrollWidth <= e.clientWidth; }), 'the plan label is cut');
  await words.close();
  check('the words during a run fit the recording and the screen');

  // A phone that is turned shows the standard view of its new shape, with the name of the course along the picture.
  const turned = await browser.newPage(); turned.on('pageerror', (e) => errors.push(e.message));
  await turned.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true }); await turned.goto(site); await turned.waitForFunction(() => window.NAV);
  const slope = () => turned.evaluate(async () => { for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
    const { floor, camera } = NAV, n = floor.name, at = (u) => { const v = n.position.clone().set(u, 0, 0).applyMatrix4(n.matrixWorld).project(camera); return [v.x * innerWidth, -v.y * innerHeight]; }, a = at(0), b = at(1);
    return (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI; });
  assert.ok(Math.abs(await slope()) < 40); await turned.touchscreen.tap(195, 200);
  await turned.setViewport({ width: 844, height: 390, isMobile: true, hasTouch: true }); assert.ok(Math.abs(await slope()) < 40, 'on its side');
  await turned.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true }); assert.ok(Math.abs(await slope()) < 40, 'and back');
  await turned.close();
  check('the name on the floor follows the turning of a phone');
  assert.deepEqual(errors, []);
  check('no uncaught browser errors');

  // Without JavaScript and without WebGL the page says so and shows the way out.
  const state = (page) => page.evaluate(() => ({ text: document.getElementById('splash').innerText.replace(/\s+/g, ' '),
    shown: [...document.querySelectorAll('.link, .stats, .side, .dock, .load, #menu, #about-open')].filter((e) => e.checkVisibility()).length,
    by: document.querySelector('.by').checkVisibility(), clips: document.querySelector('#splash a')?.href }));
  const noScript = await browser.newPage(); await noScript.setJavaScriptEnabled(false); await noScript.goto(site);
  const plain = await state(noScript);
  assert.match(plain.text, /The playground needs JavaScript\. Four of its runs play as clips on github\.com\/linjiw\./);
  assert.deepEqual([plain.shown, plain.by, plain.clips], [0, true, 'https://github.com/linjiw']);
  await noScript.screenshot({ path: 'test-results/no-javascript.png' });
  check('without JavaScript the page says so');
  await browser.close();
  browser = await launch(['--disable-3d-apis']);
  const flat = await browser.newPage(); await flat.setViewport({ width: 1440, height: 900 }); await flat.goto(site); await flat.waitForSelector('.no-3d');
  const none = await state(flat);
  assert.match(none.text, /This browser cannot draw the 3D view\. Four of the runs play as clips on github\.com\/linjiw\./);
  assert.deepEqual([none.shown, none.by, none.clips], [0, true, 'https://github.com/linjiw']);
  await flat.screenshot({ path: 'test-results/no-webgl.png' });
  check('without WebGL the page says so');
} finally {
  await fs.writeFile('test-results/browser.json', JSON.stringify({ results, errors }, null, 2));
  await browser.close();
}
