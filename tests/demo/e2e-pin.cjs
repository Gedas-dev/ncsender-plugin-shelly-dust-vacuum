// End to end: the real window and the real plugin code. The dust extractor is moved from its Shelly to a
// controller output, saved through the notice, switched by hand, and the window is looked at at several sizes.
// Usage: node tests/demo/e2e-pin.cjs
const { open, backend, chromium } = require('./lib.cjs');
let fails = 0, count = 0;
const ok = (c, name, extra) => { count++; if (!c) fails++; console.log((c ? 'ok   ' : 'FAIL ') + name + (c ? '' : ' ' + JSON.stringify(extra))); };
(async () => {
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const be = backend();
  Object.values(be.shellys).forEach((s) => { s.on = false; });
  const { page, errors } = await open(browser, 1440, 900, false, be);
  const settle = (ms) => page.waitForTimeout(ms || 500);
  const pins = () => be.sent.filter((c) => /^M6[45] P\d+$/.test(c));
  const txt = (id) => page.evaluate((id) => { const e = document.getElementById(id); return e && !e.hidden && e.offsetParent !== null ? e.textContent.trim() : null; }, id);
  await page.click('.sde-tab[data-key="dust"]'); await settle();
  ok(await page.evaluate(() => { const b = document.querySelector('#sde-via button[data-via="xio"]'); return !document.getElementById('sde-via-row').hidden && b.hidden && !document.querySelector('#sde-via button[data-via="pin"]').hidden; }),
    'dust extractor: Controller output is offered, Wireless I/O is not');
  await page.click('#sde-via button[data-via="pin"]'); await settle();
  const opts = await page.evaluate(() => [...document.getElementById('sde-cpin').options].map((o) => [o.value, o.disabled, o.textContent]));
  ok(opts.length === 8 && await page.evaluate(() => document.getElementById('sde-shelly-box').hidden && !document.getElementById('sde-cpin-box').hidden), 'the Shelly address is gone and P0 to P7 are listed', opts);
  ok(/A signal only/.test(await txt('sde-cpin-note')) && /Save to use it/.test(await txt('sde-cpin-state')), 'the signal-only note and the state line show', await txt('sde-cpin-state'));
  await page.selectOption('#sde-cpin', '3'); await settle();
  const before = pins().length;
  await page.click('#sde-save'); await settle(800);
  ok(/A controller output gives a signal only/.test(await txt('sde-ack-pin') || '') && /Dust extractor.*Controller output P3/.test(await txt('sde-ack-pin-list') || '') && (await txt('sde-ack-amps')) === null && (await txt('sde-ack-low')) === null && /Only a signal is connected: save/.test(await txt('sde-ack-ok')),
    'Save asks the signal-only question first, and only that one', [await txt('sde-ack-pin-list'), await txt('sde-ack-ok')]);
  ok(be.stored.devices.dust.via !== 'pin' && pins().length === before, 'nothing is saved or sent while the question is up');
  await page.screenshot({ path: '/tmp/fr/pin-ack.png' });
  await page.click('#sde-ack-ok'); await settle(1500);
  ok(be.stored.devices.dust.via === 'pin' && be.stored.devices.dust.pin === 3 && be.stored.devices.dust.ackPin === 3 && be.stored.devices.dust.host === '', 'saved: controller output P3, confirmed, no Shelly address', be.stored.devices.dust);
  await page.click('#sde-on'); await settle(1500);
  ok(JSON.stringify(pins().slice(before)) === '["M64 P3"]', 'On sends M64 P3, once', pins());
  await page.screenshot({ path: '/tmp/fr/pin-on.png' });
  await page.click('#sde-off'); await settle(1500);
  ok(JSON.stringify(pins().slice(before)) === '["M64 P3","M65 P3"]', 'Off sends M65 P3, once', pins());
  // The vacuum pump can't take the same output, and the main-screen switch list marks it.
  await page.click('.sde-tab[data-key="pump"]'); await settle();
  await page.click('#sde-via button[data-via="pin"]'); await settle();
  const pumpOpts = await page.evaluate(() => [...document.getElementById('sde-cpin').options].map((o) => [o.value, o.disabled, o.textContent]));
  ok(pumpOpts[3][1] === true && /used by the dust extractor/.test(pumpOpts[3][2]) && (await page.inputValue('#sde-cpin')) !== '3', 'another device is not offered P3 and starts on a free output', pumpOpts[3]);
  await page.click('#sde-via button[data-via="shelly"]'); await settle();
  ok(await page.inputValue('#sde-host') === be.stored.devices.pump.host, 'back to Shelly: its address is back in the field');
  // Devices page for the extractor.
  await page.click('.sde-tab[data-key="dust"]'); await settle();
  await page.click('#sde-pages button[data-page="devices"]'); await settle(800);
  const chips = await txt('sde-chips'), tiles = await txt('sde-tiles');
  ok(/Controller output · P3/.test(chips) && /M64 P3/.test(await txt('sde-fw-grid')) && !/Shelly/.test(tiles), 'Devices page: shown as a controller output, with nothing about a Shelly', [chips, tiles]);
  await page.screenshot({ path: '/tmp/fr/pin-devices.png' });
  await page.click('#sde-pages button[data-page="settings"]'); await settle();
  // Machine not connected: says so, and On sends nothing.
  be.state = { connected: false }; await settle(2500);
  const n0 = pins().length;
  await page.click('#sde-on').catch(() => {}); await settle(2500);
  ok(pins().length === n0, 'machine not connected: nothing is sent', pins());
  be.state = null; await settle(2500);
  // Sizes: nothing cut off or scrolling sideways.
  for (const [w, h] of [[2560, 1440], [1280, 720], [1024, 768], [768, 1024], [390, 844]]) {
    await page.setViewportSize({ width: w, height: h }); await settle(500);
    const m = await page.evaluate(() => { const r = document.getElementById('sde-root'), b = document.getElementById('sde-cpin-box').getBoundingClientRect(), root = r.getBoundingClientRect(); return { side: document.documentElement.scrollWidth > innerWidth + 1, inside: b.width > 0 && b.left >= root.left - 1 && b.right <= root.right + 1, seg: [...document.querySelectorAll('#sde-via button')].filter((x) => !x.hidden).every((x) => { const q = x.getBoundingClientRect(); return q.right <= root.right + 1 && q.width > 30; }) }; });
    ok(!m.side && m.inside && m.seg, w + ' x ' + h + ': the controller-output fields fit', m);
    if (w === 390 || w === 1280) await page.screenshot({ path: '/tmp/fr/pin-' + w + '.png' });
  }
  ok(errors.length === 0, 'no page errors', errors);
  console.log(count - fails + ' of ' + count + ' end-to-end checks passed');
  be.stop(); await browser.close(); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
