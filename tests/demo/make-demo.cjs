// Usage: node tests/demo/make-demo.cjs (needs Chrome, ffmpeg and playwright). Records docs/window.gif for the Shelly Dust & Vacuum README: the real window and the real plugin code against fake Shellys.
const { open, backend, chromium } = require('./lib.cjs');
const { kit } = require('./kit.cjs');
(async () => {
  const browser = await chromium.launch({ channel: 'chrome' });
  const be = backend(); be.installMs = 4000; be.downMs = 5000;
  Object.values(be.shellys).forEach((s) => { s.on = false; });
  const { page, errors } = await open(browser, 1440, 900, false, be);
  const k = kit(page, { caption: 'bottom:22px' }); await k.setup();
  await k.caption('Four devices in one window'); await k.hold(1.6);
  for (const key of ['pump', 'mist', 'air', 'dust']) { await k.click('.sde-tab[data-key="' + key + '"]', 0.5); await k.hold(1.0); }
  await k.caption('Switch by hand, with live amps'); await k.click('#sde-on', 2.4); await k.hold(1.6);
  await k.click('#sde-off', 1.6); await k.hold(1.0);
  await k.caption('Off when the program reaches the stop code');
  await k.click('.sde-tab[data-key="mist"]', 0.5); await page.locator('#sde-offmode').scrollIntoViewIfNeeded(); await k.pointAt('#sde-offmode'); await k.hold(2.0);
  await k.caption('Pause the job if a device stops running');
  await page.locator('#sde-guard').scrollIntoViewIfNeeded(); await k.click('#sde-guard', 0.6); await k.hold(2.0);
  await page.evaluate(() => document.querySelectorAll('#sde-root *, #c, #c *').forEach((e) => { if (e.scrollTop) e.scrollTop = 0; }));
  await k.click('.sde-tab[data-key="dust"]', 0.5);
  await k.caption('Test the relay'); await k.click('#sde-test', 2.5); await k.hold(1.4);
  await k.caption('Or use a Wireless I/O board output');
  await k.click('.sde-tab[data-key="air"]', 0.5); await k.click('#sde-via button[data-via="xio"]', 0.6); await k.choose('#sde-xout', '2'); await k.hold(1.6);
  await k.click('#sde-via button[data-via="shelly"]', 0.5);
  await k.caption('Or a controller output, for an iVAC trigger or a contactor');
  await k.click('.sde-tab[data-key="dust"]', 0.5); await k.click('#sde-via button[data-via="pin"]', 0.6); await k.choose('#sde-cpin', '3'); await k.hold(2.0);
  await k.click('#sde-via button[data-via="shelly"]', 0.5);
  await k.caption('Find Shellys on your network');
  await k.click('.sde-tab[data-key="dust"]', 0.4); await k.click('#sde-find', 0.5);
  await page.fill('#sde-net', '192.168.1'); await k.click('#sde-scan', 3.6); await k.hold(2.2);
  await k.caption('Devices: status and firmware updates');
  await k.click('#sde-pages button[data-page="devices"]', 1.4); await k.hold(1.4);
  await k.click('#sde-dnav button[data-key="pump"]', 0.5); await k.hold(1.0);
  await k.click('#sde-dnav button[data-key="mist"]', 0.5); await k.hold(1.0);
  await k.click('#sde-fw-go', 0.6); await k.hold(1.4);
  await k.click('#sde-fw-yes', 0.3);
  for (let i = 0; i < 20; i++) { await k.sleep(650); await k.snap(0.3); }
  await k.sleep(1200); await k.hold(3);
  console.log(errors.length ? 'ERRORS ' + errors.join('|') : 'no page errors');
  k.gif(process.argv[2] || require('path').join(__dirname, '..', '..', 'docs', 'window.gif'), 760, 7);
  be.stop(); await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
