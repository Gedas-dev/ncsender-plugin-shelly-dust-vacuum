// Usage: node tests/demo/make-pictures.cjs (needs Chrome and playwright). Takes the still pictures of the guide from the real window.
const { open, backend, chromium } = require('./lib.cjs');
const img = (f) => require('path').join(__dirname, '..', '..', 'docs', 'guide', 'img', f);
(async () => {
  const browser = await chromium.launch({ channel: 'chrome' });
  const be = backend({ saved: null }); const S = { channel: 0, enabled: true, offDelaySec: 2, notify: true };
  be.stop(); const b = backend({ saved: { version: 2, devices: {
    dust: Object.assign({}, S, { host: '192.168.1.70', ackHost: '192.168.1.70' }), pump: { host: '192.168.1.51', enabled: false },
    mist: { host: '192.168.1.52' }, air: Object.assign({}, S, { via: 'xio', out: 2, ackOut: 2 }) } } });
  const { page, errors } = await open(browser, 1440, 900, false, b);
  const shot = async (key, file) => { await page.click('.sde-tab[data-key="' + key + '"]'); await page.click('#sde-on'); await page.waitForTimeout(3500); await page.mouse.move(5, 5); await page.screenshot({ path: img(file), type: 'jpeg', quality: 82 }); };
  await shot('air', 'wireless-io.jpg'); await shot('dust', 'plugs.jpg');
  console.log(errors.length ? 'ERRORS ' + errors.join('|') : 'no page errors'); b.stop(); await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
