// Usage: node tests/demo/make-discord.cjs (needs Chrome, ffmpeg and playwright). Records docs/discord.gif: what is new in this version, in the real window.
const { open, backend, chromium } = require('./lib.cjs');
const { kit } = require('./kit.cjs');
(async () => {
  const browser = await chromium.launch({ channel: 'chrome' });
  const be = backend(); be.installMs = 5000; be.downMs = 5000;
  Object.values(be.shellys).forEach((s) => { s.on = false; }); be.shellys['192.168.1.50'].on = true;
  be.stored.devices.dust.guard = false; be.request({});
  const { page, errors } = await open(browser, 1280, 800, false, be);
  const k = kit(page, { caption: 'bottom:22px' }); await k.setup();
  const top = () => page.evaluate(() => document.querySelectorAll('#c *').forEach((e) => { if (e.scrollTop) e.scrollTop = 0; }));
  await k.caption('New in 0.11.0'); await k.hold(2.0);
  await k.caption('Stays on until the cut is really done'); await page.locator('#sde-offmode').scrollIntoViewIfNeeded(); await k.pointAt('#sde-offmode'); await k.hold(2.6); await top();
  await k.caption('Pauses the job, also if a device stops during a pause'); await page.locator('#sde-guard').scrollIntoViewIfNeeded(); await k.click('#sde-guard', 0.6); await k.hold(2.6); await k.click('#sde-save', 1.2); await top();
  await k.caption('Mist and air go off at the stop code itself'); await k.click('.sde-tab[data-key="mist"]', 0.5); await page.locator('#sde-offmode').scrollIntoViewIfNeeded(); await k.pointAt('#sde-offmode'); await k.hold(2.6); await top();
  await k.caption('A running device keeps its address'); await k.click('.sde-tab[data-key="dust"]', 0.5);
  await page.fill('#sde-host', '192.168.1.60'); await k.click('#sde-save', 0.8);
  const yes = page.locator('button:visible', { hasText: 'checked the amps' }); if (await yes.count()) { await yes.first().click(); await k.watch(1.0); }
  await k.hold(3.2);
  console.log(errors.length ? 'ERRORS ' + errors.join('|') : 'no page errors', await page.locator('#sde-error').innerText());
  k.gif(require('path').join(__dirname, '..', '..', 'docs', 'discord.gif'), 760, 7);
  be.stop(); await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
