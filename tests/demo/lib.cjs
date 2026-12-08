// End-to-end in a browser: the real config.html talks to the real commands.js (run in Node,
// the way ncSender runs it) which talks to fake Shellys. Nothing here touches a real machine.
const { chromium } = require(process.env.PLAYWRIGHT || '/opt/npm-tools/node_modules/playwright');
const fs = require('fs');
const vm = require('vm');
const ROOT = require('path').join(__dirname, '..', '..', 'plugin') + '/';
const content = fs.readFileSync(ROOT + 'config.html', 'utf8').replace('__SERVER_PORT__', '8090');
const SOURCE = fs.readFileSync(ROOT + 'commands.js', 'utf8').replace(/^export\s*\{[^}]*\}\s*;?\s*$/m, '');
const CMD = (k) => '(PLUGIN:com.community.shellydustextractor:out ' + k + ' 1)';
const S = { channel: 0, enabled: true, trigger: 'spindle', offDelaySec: 5, notify: true, panelPin: -1, watchdog: false, guard: false, needed: 'no', offMode: 'rest', startWaitSec: 0 };
// Settings as 0.6 saved them (no ackHost).
const SAVED = () => ({ version: 2, devices: {
  dust: Object.assign({}, S, { host: '192.168.1.50', watchdog: true, guard: true }),
  pump: Object.assign({}, S, { host: '192.168.1.51', enabled: false, guard: true, needed: 'pause' }),
  mist: Object.assign({}, S, { host: '192.168.1.52', trigger: 'mist', offMode: 'now', startWaitSec: 2, offDelaySec: 3 }),
  air: Object.assign({}, S, { host: '192.168.1.53', trigger: 'laser', offMode: 'now', offDelaySec: 2 }) } });
const SHELLYS = () => ({
  '192.168.1.50': { ver: '1.4.4', offer: '1.5.1', info: { id: 'shelly1pmminig3-aabbcc', model: 'S3SW-001P8EU', gen: 3, app: 'Mini1PMG3', auth_en: false }, on: true, power: { current: 7.1, apower: 1620, voltage: 231 } },
  '192.168.1.51': { ver: '1.5.1', info: { id: 'shelly1g3-112233', model: 'S3SW-001X16EU', gen: 3, app: 'S1G3', auth_en: false }, on: true, power: {} },
  '192.168.1.52': { ver: '1.4.2', offer: '1.5.1', initial: 'restore_last', info: { id: 'shelly2pmg3-445566', model: 'S3SW-002P16EU', gen: 3, app: 'S2PMG3', auth_en: false }, on: true, power: { current: 0.4, apower: 85 } },
  '192.168.1.70': { name: 'Workshop plug', info: { id: 'shellyplugsg3-aa', model: 'S3PL-00112EU', gen: 3, app: 'PlugSG3', auth_en: false }, on: false, power: {} },
  '192.168.1.71': { gen1: true, info: {}, on: false, power: {} },
  '192.168.1.53': { ver: '1.6.0', offline: true, info: { id: 'shellypstripg4-778899', model: 'S4PL-00416EU', gen: 4, app: 'PowerStripG4', auth_en: false }, on: false, power: {} },
  '192.168.1.70': { info: { id: 'shellyplusplugukg-0a0b0c', model: 'SNPL-00112UK', gen: 2, app: 'PlusPlugUK', auth_en: false }, on: false, power: { current: 10.8, apower: 2480, voltage: 231 } },
  '192.168.1.71': { info: { id: 'shellyplugpmg3-0d0e0f', model: 'S3PL-30116EU', gen: 3, app: 'PlugPMG3', auth_en: false }, on: false, power: {}, noSwitch: true },
  '192.168.1.72': { info: { id: 'shellyplugusg4-101112', model: 'S4PL-00116US', gen: 4, app: 'PlugUSG4', auth_en: false }, on: false, power: { current: 12.5, apower: 1500, voltage: 120 } },
  '192.168.1.60': { info: { id: 'ogemray25arelaypbs-a1b2c3', model: 'S3PB-000001', gen: 3, app: 'Ogemray25A', auth_en: false }, on: false, power: {} }
});
const aux = [{ id: 'a', enabled: true, name: 'Dust Extractor', on: CMD('dust') }, { id: 'b', enabled: true, name: 'Vacuum Pump', on: CMD('pump'), holdToActivate: true }, { id: 'c', enabled: true, name: 'Mist Coolant', on: CMD('mist') }, { id: 'd', enabled: true, name: 'Air Assist', on: CMD('air') }];
function backend(opts) {
  opts = opts || {};
  const b = { updates: [], stored: opts.saved === undefined ? SAVED() : opts.saved, shellys: SHELLYS(), notices: [], sent: [], timers: [], sets: [], patches: [], aux: JSON.parse(JSON.stringify(aux)) };
  const pluginContext = {
    log: () => { throw new Error('pluginContext.log called'); },
    showNotice: (title, message, details) => b.notices.push({ title, message, details }),
    sendCommand: (c) => b.sent.push(c),
    getServerState: () => Object.assign({ machineStatus: 'Idle', jobStatus: null, connected: true }, b.state || {}),
    setInterval: (fn, ms) => { b.timers.push(setInterval(fn, ms)); return b.timers.length; },
    storage: { get: () => b.stored, set: (v) => { b.stored = JSON.parse(JSON.stringify(v)); return true; } },
    outputs: { register: () => true, setState: () => {}, remove: () => {}, command: (id, on) => '(PLUGIN:com.community.shellydustextractor:out ' + id + ' ' + (on === false ? 0 : 1) + ')' },
    http: { request: (call, done) => { setTimeout(() => {
      const host = call.url.replace(/^http:\/\//, '').replace(/\/.*$/, ''); const sh = b.shellys[host];
      if (!sh) return done({ ok: false, status: 0, body: '', error: 'Connection refused' });
      if (sh.down && Date.now() < sh.down) return done({ ok: false, status: 0, body: '', error: 'Connection refused' });
      if (/\/shelly$/.test(call.url)) return done({ ok: true, status: 200, body: JSON.stringify(sh.gen1 ? { type: 'SHSW-1', mac: 'A1', auth: false, fw: '20230913' } : Object.assign({ name: sh.name || null, mac: 'A0B1C2', ver: sh.ver || '1.4.4' }, sh.info, { auth_en: !!sh.password })), error: null });
      if (sh.password) return done({ ok: false, status: 401, body: '', error: null });
      if (sh.noSwitch && call.url.indexOf('/rpc/Switch.') >= 0) return done({ ok: false, status: 404, body: '{"code":404,"message":"No handler for Switch"}', error: null });
      if (call.url.indexOf('Switch.Set') >= 0) { sh.on = /on=true/.test(call.url); b.sets.push(host + ' ' + call.url.replace(/^.*\?/, '')); return done({ ok: true, status: 200, body: '{"was_on":false}', error: null }); }
      if (call.url.indexOf('Switch.GetStatus') >= 0) return done({ ok: true, status: 200, body: JSON.stringify(Object.assign({ id: 0, output: sh.on, source: 'init', temperature: { tC: 41.3, tF: 106.3 } }, sh.on ? sh.power : {}, sh.errors ? { errors: sh.errors } : {})), error: null });
      if (call.url.indexOf('GetDeviceInfo') >= 0) return done({ ok: true, status: 200, body: JSON.stringify(Object.assign({ ver: sh.ver || '1.4.4', mac: 'A0B1C2' + host.split('.').pop().padStart(6, '0') }, sh.info)), error: null });
      if (call.url.indexOf('CheckForUpdate') >= 0) return sh.offline ? done({ ok: false, status: 500, body: '{"code":-114,"message":"Resource unavailable: no internet"}', error: null })
        : done({ ok: true, status: 200, body: JSON.stringify(sh.offer ? { stable: { version: sh.offer, build_id: '20261120-x' } } : {}), error: null });
      if (call.url.indexOf('Switch.GetConfig') >= 0) return done({ ok: true, status: 200, body: JSON.stringify({ id: 0, name: null, initial_state: sh.initial || 'off' }), error: null });
      if (call.url.indexOf('Shelly.Update') >= 0) { b.updates.push(host); const to = sh.offer; setTimeout(() => { sh.down = Date.now() + (b.downMs || 15000); setTimeout(() => { sh.ver = to; sh.offer = null; }, 2000); }, b.installMs || 8000); return done({ ok: true, status: 200, body: 'null', error: null }); }
      done({ ok: false, status: 404, body: '', error: null });
    }, 15); return true; } }
  };
  // Francis's Wireless I/O board behind the Wireless USB: reports its outputs; a switch shows in the next report.
  b.xio = { present: true, linked: true, outs: [0, 0, 0, 0], dr: 0, sends: [] };
  if (!opts.noDongle) pluginContext.dongle = {
    send: (name, payload) => { b.xio.sends.push(name + ' ' + payload); const m = /^out (\d) ([01])$/.exec(payload); if (name === 'xio' && m && b.xio.linked) setTimeout(() => { b.xio.outs[+m[1]] = +m[2]; }, 600); },
    getDevices: () => !b.xio.present ? [] : [{ name: 'xio', connected: b.xio.linked, lastSeenMs: 400, lastMessage: 'status in0=0 in1=1 ' + b.xio.outs.map((v, n) => 'out' + n + '=' + v).join(' ') + (b.xio.dr ? ' dr=' + b.xio.dr.toString(16) : '') }],
    supportsWait: true
  };
  if (opts.noOutputs) delete pluginContext.outputs;
  if (opts.noHttp) delete pluginContext.http;
  const sandbox = { pluginContext, Date, JSON, Math, parseInt, isFinite, String, Object, Array, RegExp };
  vm.createContext(sandbox); vm.runInContext(SOURCE, sandbox, { filename: 'commands.js' });
  b.request = (req) => JSON.parse(vm.runInContext('JSON.stringify(onRequest(' + JSON.stringify(req || {}) + '))', sandbox));
  b.stop = () => b.timers.forEach(clearInterval);
  return b;
}
const posted = [];
const THEME = '--color-surface:#1c222d;--color-surface-muted:#222a37;--color-border:rgba(255,255,255,.09);--color-text-primary:#e6ecf2;--color-text-secondary:#94a3b8;--color-accent:#4090f7;--radius-medium:12px;';
const COMPACT = '.sde-view[data-view="main"] > .sde-card:nth-of-type(3), .sde-view[data-view="main"] > .sde-card:nth-of-type(5), .sde-view[data-view="main"] > .sde-card:nth-of-type(6), .sde-view[data-view="main"] > .sde-card:last-child, .sde-foot { display:none !important }';

const HOST = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>
  :root{${THEME}--gap-md:16px;--gap-sm:8px;--radius-small:6px} html,body{margin:0;height:100%;background:#090b0f;font-family:sans-serif}
  .plugin-dialog-backdrop{position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,.5);display:flex;justify-content:center;align-items:center;z-index:9999}
  .plugin-dialog-container{background:var(--color-surface);border-radius:16px;box-shadow:0 25px 50px -12px rgba(0,0,0,.25),0 0 0 1px rgba(255,255,255,.1);width:auto;min-width:320px;max-height:85vh;display:flex;flex-direction:column;overflow:hidden}
  .plugin-dialog{display:flex;flex-direction:column;height:100%;overflow:hidden}
  .plugin-dialog-header{display:flex;justify-content:space-between;align-items:center;padding:var(--gap-md);border-bottom:1px solid var(--color-border);flex-shrink:0}
  .plugin-dialog-content{flex:1;overflow-y:auto;display:flex;flex-direction:column;color:var(--color-text-primary)}
  .plugin-dialog-content button{background:var(--color-accent);color:white;border:none;padding:var(--gap-sm) var(--gap-md);border-radius:var(--radius-small);cursor:pointer;font-weight:500}
  </style></head><body><div class="plugin-dialog-backdrop"><div class="plugin-dialog-container" id="dlg"><div class="plugin-dialog"><div class="plugin-dialog-header"><h3>Shelly Dust & Vacuum</h3><button class="close-button">X</button></div><div class="plugin-dialog-content" id="c"></div></div></div></div></body></html>`;
async function open(browser, w, h, touch, be, dpr) {
  const errors = [];
  be = be || backend();
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: dpr || 1, hasTouch: !!touch, isMobile: !!touch });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.route('**/api/**', (route) => {
    const rq = route.request(); const p = new URL(rq.url()).pathname; let body;
    if (p === '/api/server-state') body = { machineState: { outputPins: 4, connected: true }, jobLoaded: be.job ? { status: be.job } : null };
    else if (p.endsWith('/check-update')) body = be.pluginUpdate || { hasUpdate: false, currentVersion: '0.9.0', latestVersion: '0.9.0', releaseNotes: '' };
    else if (p.endsWith('/update') && rq.method() === 'POST') { be.updated = (be.updated || 0) + 1; return setTimeout(() => be.updateFails ? route.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"No update available"}' }) : route.fulfill({ contentType: 'application/json', body: '{"success":true}' }), 1200); }
    else if (p === '/api/settings') { if (rq.method() === 'PATCH') { const got = JSON.parse(rq.postData() || '{}'); be.patches.push(got); if (Array.isArray(got.auxOutputs)) be.aux = got.auxOutputs; } body = { auxOutputs: be.aux }; }
    else if (p === '/api/plugins') body = [{ id: 'com.community.shellydustextractor', name: 'Shelly Dust & Vacuum', enabled: true }];
    else if (p.endsWith('/request')) { const req = JSON.parse(rq.postData() || '{}'); if (req.action) posted.push(req); body = be.request(req); }
    else body = {};
    route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.route('http://ncsender.test/', (route) => route.fulfill({ contentType: 'text/html', body: HOST }));
  await page.goto('http://ncsender.test/');
  await page.evaluate((html) => { const c = document.getElementById('c'); c.innerHTML = html;
    c.querySelectorAll('script').forEach((old) => { const s = document.createElement('script'); s.textContent = old.textContent; old.parentNode.replaceChild(s, old); }); }, content);
  await page.waitForTimeout(2600);   // a status, the question what each Shelly is, and the next status
  return { page, errors, be };
}
module.exports = { open, backend, chromium, posted };
