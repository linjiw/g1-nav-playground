// The picture of a shared link: node tools/og.mjs [og.png]      (serve the checkout first; SITE and CHROME as in tests/browser.mjs)
// The page itself at 1200 x 630 in the middle of the low bar, without its controls and with a title that a small preview still shows.
import puppeteer from 'puppeteer-core';
const site = process.env.SITE || 'http://127.0.0.1:8672', out = process.argv[2] || 'og.png';
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/opt/google/chrome/chrome', headless: true, args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-first-run'] });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 630 });
  await page.goto(site);
  await page.waitForFunction(() => window.NAV && document.body.classList.contains('ready'), { timeout: 30000 });
  await page.addStyleTag({ content: `
    #menu, #about-open, .link, .stats, .side, .trace, .dock, .toast, .caption, .splash, .end { display: none !important; }
    .brand { inset: 40px auto auto 48px; height: auto; padding: 0; background: none; border: 0; }
    .who { display: grid; gap: 6px; }
    .who h1 { font-size: 60px; line-height: 68px; } .who p { display: block; font-size: 27px; line-height: 36px; order: 1; color: var(--ink); }
    .who .by { order: 2; font-size: 27px; line-height: 36px; text-decoration: none; }` });
  await page.evaluate(async () => {
    const { S, camera, controls, floor } = NAV, frame = () => new Promise(requestAnimationFrame);
    await NAV.playRecorded('lowbar-0.json');
    S.view = 'review'; S.disp = 3.4;
    floor.name.visible = false; // the title says it
    for (let i = 0; i < 5; i++) await frame();
    camera.position.sub(controls.target).multiplyScalar(0.74).add(controls.target); // closer
    camera.setViewOffset(innerWidth, innerHeight, -150, -95, innerWidth, innerHeight); // the robot right of and below the title
    for (let i = 0; i < 60; i++) await frame(); // the wall in front has faded
  });
  await page.screenshot({ path: out });
} finally { await browser.close(); }
