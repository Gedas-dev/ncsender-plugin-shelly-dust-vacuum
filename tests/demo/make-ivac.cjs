// Usage: node tests/demo/make-ivac.cjs (needs Chrome, ffmpeg and playwright). Records docs/ivac.gif
// (the wiring built up step by step, then the real window set up against a fake Shelly 1 Gen3) and
// renders docs/ivac-wiring.png. With "figs <folder>" it also writes the light figures of the iVAC PDF.
const path = require('path'); const fs = require('fs');
const { open, backend, chromium } = require('./lib.cjs');
const { kit } = require('./kit.cjs');
const { fig } = require('./ivac-fig.cjs');
const DOCS = path.join(__dirname, '..', '..', 'docs');
const PAGE = (svg) => '<!doctype html><html><body style="margin:0;background:#090b0f;height:100vh;overflow:hidden"><div style="width:1280px;margin:24px auto 0">' + svg + '</div>' +
  '<script>function stage(n){document.querySelectorAll("[data-s]").forEach(function(g){g.style.opacity=(+g.getAttribute("data-s")<=n)?1:0;});}function power(on){document.querySelector("svg.ivac").classList.toggle("on",!!on);}stage(0);</script></body></html>';
(async () => {
  const browser = await chromium.launch({ channel: 'chrome' });
  // The complete picture for the guides, and the light figures for the PDF.
  const still = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1.5 });
  const shot = async (o, file, w, h) => { await still.setViewportSize({ width: w || 1280, height: h || 720 }); await still.setContent('<body style="margin:0">' + fig(o) + '</body>'); await still.screenshot({ path: file }); };
  await shot({}, path.join(DOCS, 'ivac-wiring.png'));
  const figs = process.argv[2] === 'figs' ? process.argv[3] : null;
  if (figs) {
    await shot({ theme: 'light' }, path.join(figs, 'fig-all.png'));
    await shot({ theme: 'light', show: [1, 2], viewBox: '500 20 760 620' }, path.join(figs, 'fig-power.png'), 760, 620);
    await shot({ theme: 'light', show: [1, 4, 5, 6], viewBox: '20 20 900 620' }, path.join(figs, 'fig-cable.png'), 900, 620);
    await shot({ theme: 'light', on: true }, path.join(figs, 'fig-on.png'));
  }
  await still.close();

  // Part 1: the wiring, one step at a time.
  const frames = [];
  const wp = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await wp.setContent(PAGE(fig({})));
  const w = kit(wp, { caption: 'bottom:44px', frames }); await w.setup();
  const step = async (n, text, point, hold) => { await w.caption(text); await wp.evaluate((s) => stage(s), n); await w.watch(0.7); if (point) await w.pointAt(point); await w.hold(hold || 3.2); };
  await step(1, 'iVAC Pro over WiFi: a Shelly 1 Gen3 triggers the Tool Advantage', '#shelly', 3.6);
  await step(2, 'Power the Shelly from 12 V: plus on 12V, minus on L', '#t-12');
  await step(3, 'Put the Shelly on your WiFi', '#wifi');
  await step(4, 'Cut the patch cable. The 5 V wire from the USB side goes to I', '#t-I');
  await step(5, 'The 5 V wire to the tip of the plug comes from O', '#t-O');
  await step(6, 'Join the ground wire straight through', '#w-gnd');
  await step(7, 'Plug into the trigger port, mode switch on OFF/EXT', '#plug');
  await w.caption('ncSender switches the Shelly: the collector starts, the gate opens'); await wp.evaluate(() => power(true)); await w.watch(0.5); await w.pointAt('#ta'); await w.hold(4);
  await wp.evaluate(() => power(false)); await w.watch(0.4); await w.hold(1.2);
  await wp.close();

  // Part 2: the plugin window, a new setup with a Shelly 1 Gen3 at 192.168.1.51.
  const be = backend(); Object.values(be.shellys).forEach((s) => { s.on = false; });
  be.stored.devices.dust.host = ''; be.stored.devices.pump.host = '';
  const { page, errors } = await open(browser, 1440, 900, false, be);
  const k = kit(page, { caption: 'bottom:22px', frames }); await k.setup();
  await k.click('.sde-tab[data-key="dust"]', 0.5);
  await k.caption('In the plugin: Find lists the Shellys on your network'); await k.hold(1.6);
  await k.click('#sde-find', 0.5); await page.fill('#sde-net', '192.168.1'); await k.click('#sde-scan', 3.6); await k.hold(2.0);
  await k.caption('Use the Shelly 1 Gen3, then Save');
  await k.click('#sde-found button[data-ip="192.168.1.51"]', 2.2); await k.hold(1.4);
  await page.locator('#sde-delay').scrollIntoViewIfNeeded(); await page.fill('#sde-delay', '10'); await k.pointAt('#sde-delay'); await k.hold(1.6);
  await k.click('#sde-save', 1.2); await k.hold(2.2);
  if (await page.locator('#sde-ack-ok').isVisible()) { await k.click('#sde-ack-ok', 1.4); await k.hold(1.2); }
  await page.evaluate(() => document.querySelectorAll('#sde-root *, #c, #c *').forEach((e) => { if (e.scrollTop) e.scrollTop = 0; }));
  await k.caption('On: the contact closes and the iVAC system starts'); await k.click('#sde-on', 2.4); await k.hold(2.6);
  if (figs) {   // the window alone, without the caption and the pointer
    const hide = (v) => page.evaluate((d) => ['demo-cap', 'demo-pointer'].forEach((i) => { document.getElementById(i).style.visibility = d; }), v);
    await hide('hidden'); const r = await page.locator('#dlg').boundingBox(); await page.screenshot({ path: path.join(figs, 'win-on.png'), clip: r }); await hide('');
  }
  await k.caption('From now on the collector follows the spindle'); await k.click('#sde-off', 1.6); await k.hold(3);
  console.log(errors.length ? 'ERRORS ' + errors.join('|') : 'no page errors', '| saved host:', be.stored.devices.dust.host, '| sets:', be.sets.join(', '));
  k.gif(path.join(DOCS, 'ivac.gif'), 760, 7);
  be.stop(); await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
