/* Runs commands.js the way ncSender does (one script, a pluginContext global,
   the export line stripped) against a fake host. Usage: node tests/commands.test.cjs */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'commands.js'), 'utf8')
  .replace(/^export\s*\{[^}]*\}\s*;?\s*$/m, '');

function boot(saved, opts) {
  opts = opts || {};
  const h = {
    now: 1000000,
    requests: [],          // { url, done }
    notices: [],
    sent: [],              // lines the plugin sent to the controller
    logs: [],
    stored: saved === undefined ? null : saved,
    state: { machineStatus: 'Idle', jobStatus: null, connected: true },
    interval: null
  };
  const FakeDate = { now: () => h.now };
  const pluginContext = {
    log: (m) => { h.logs.push(String(m)); throw new Error('pluginContext.log must never be called: it crashes the packaged app'); },
    showNotice: (title, message, details) => h.notices.push({ title, message, details }),
    sendCommand: (command, display) => { h.sent.push(command); },
    getServerState: () => Object.assign({}, h.state),
    setInterval: (fn, ms) => { h.interval = { fn, ms }; return 1; },
    storage: { get: () => h.stored, set: (v) => { h.stored = JSON.parse(JSON.stringify(v)); return true; } }
  };
  // ncSender 2.0.246 / Pro 2.0.347 and newer: outputs a plugin registers itself.
  h.outs = {};             // id -> { name, onSet, on }
  h.outCalls = [];         // every setState / remove, in order
  if (opts.outputs) pluginContext.outputs = {
    register: (o) => { h.outs[o.id] = { name: o.name, onSet: o.onSet, on: h.outs[o.id] ? h.outs[o.id].on : false }; return true; },
    setState: (id, on) => { h.outCalls.push(id + '=' + on); if (h.outs[id]) h.outs[id].on = !!on; },
    remove: (id) => { h.outCalls.push(id + ' removed'); delete h.outs[id]; },
    command: (id, on) => '(PLUGIN:com.community.shellydustextractor:out ' + id + ' ' + (on === false ? 0 : 1) + ')'
  };
  // Like the host: after onSet returns, the output is as asked, unless it returned false.
  h.flip = (id, on) => { const r = h.outs[id].onSet(on, {}); if (r !== false) h.outs[id].on = on; return r; };
  if (!opts.noHttp) pluginContext.http = {
    request: (call, done) => { h.requests.push({ url: call.url, timeoutMs: call.timeoutMs, done }); return true; }
  };
  const sandbox = { pluginContext, Date: FakeDate, JSON, Math, parseInt, isFinite, String, Object, Array, RegExp };
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox, { filename: 'commands.js' });
  h.sb = sandbox;
  h.call = (name, ...args) => sandbox[name](...args);
  // Like the host: JSON in, JSON out. Unless a test says otherwise it talks about
  // the dust extractor, and gets that device's part of the answer (the whole one is in .all).
  h.ask = (req, key) => {
    req = Object.assign({}, req || {});
    key = key || req.device || 'dust';
    if (req.action && req.action !== 'save' && !req.device) req.device = key;
    if (req.action === 'save' && req.settings && !['dust', 'pump', 'mist', 'air'].some((k) => req.settings[k])) req.settings = { [key]: req.settings };
    const full = JSON.parse(vm.runInContext('JSON.stringify(onRequest(' + JSON.stringify(req) + '))', sandbox));
    if (!full.devices) return full;
    return Object.assign({}, full.devices[key], { version: full.version, saveError: full.saveError, all: full });
  };
  h.send = (text, ctx) => {
    const cmds = [{ command: text, isOriginal: true, displayCommand: null, meta: null }];
    const out = sandbox.onBeforeCommand(cmds, Object.assign({ jobRunning: false, laserMode: false, lineNumber: 0, sourceId: 'client' }, ctx || {}), {});
    assert.strictEqual(out, cmds, 'onBeforeCommand must hand back the same commands');
    assert.strictEqual(out[0].command, text, 'the line itself is never changed');
    assert.strictEqual(out[0].isOriginal, true);
    // The only thing ever added is a dwell after it (startWaitSec).
    const added = out.slice(1).map((c) => c.command);
    added.forEach((c, n) => { assert.ok(/^G4 P\d+$/.test(c), 'only a dwell may be added: ' + c); assert.strictEqual(out[n + 1].isOriginal, false); });
    assert.ok(added.length <= 1);
    return added;
  };
  h.advance = (ms) => { for (let t = 0; t < ms; t += 500) { h.now += 500; h.interval.fn(); } };
  // Answer every waiting request the way a healthy Shelly would. Each Shelly (host) remembers its own relay.
  h.outputs = {};
  h.timers = {};           // the flip-back timer each Shelly is running, if any
  h.power = {};            // what a metering Shelly adds to its status: { current, apower, errors }
  h.info = {};             // what a Shelly says it is, when not the usual Shelly 1 Gen3
  const hostOf = (url) => url.replace(/^http:\/\//, '').replace(/\/.*$/, '');
  const waitingFor = (host) => h.requests.filter((r) => !r.answered && (!host || hostOf(r.url) === host));
  h.answer = (output, host) => {
    const waiting = waitingFor(host);
    waiting.forEach((r) => {
      r.answered = true;
      const at = hostOf(r.url);
      if (r.url.indexOf('Switch.Set') >= 0) {
        h.outputs[at] = /on=true/.test(r.url);
        const after = /toggle_after=(\d+)/.exec(r.url);
        h.timers[at] = after ? { timer_started_at: h.now / 1000, timer_duration: Number(after[1]) } : null;
        r.done({ ok: true, status: 200, body: '{"was_on":false}', error: null });
      }
      else if (r.url.indexOf('Switch.GetStatus') >= 0) {
        const on = output === undefined ? !!h.outputs[at] : output;
        if (!on) h.timers[at] = null;
        r.done({ ok: true, status: 200, body: JSON.stringify(Object.assign({ id: 0, output: on }, h.timers[at] || {}, h.power[at] || {})), error: null });
      }
      else if (r.url.indexOf('GetDeviceInfo') >= 0) r.done({ ok: true, status: 200, body: JSON.stringify(h.info[at] || { name: null, id: 'shelly1g3-aabbcc', model: 'S3SW-001X16EU', gen: 3, app: 'S1G3', auth_en: false }), error: null });
    });
    return waiting.length;
  };
  h.fail = (res, host) => {
    const waiting = waitingFor(host);
    waiting.forEach((r) => { r.answered = true; r.done(res || { ok: false, status: 0, body: '', error: 'Connection refused' }); });
    return waiting.length;
  };
  h.sets = (host) => h.requests.filter((r) => r.url.indexOf('Switch.Set') >= 0 && (!host || r.url.indexOf('//' + host + '/') >= 0)).map((r) => r.url.replace(/^.*\?/, ''));
  return h;
}

const CFG = {
  host: '192.168.1.50', channel: 0, enabled: true, trigger: 'spindle', offDelaySec: 5, notify: true, panelPin: -1,
  watchdog: false, guard: false, needed: 'no', offMode: 'rest', startWaitSec: 0
};
const PIN = Object.assign({}, CFG, { panelPin: 1, offDelaySec: 0 });
// Both devices, as 0.3 saves them: dust extractor on P0, vacuum pump (by hand only) on P1.
const DUST = '192.168.1.50', PUMP = '192.168.1.51';
const BOTH = { version: 2, devices: {
  dust: Object.assign({}, CFG, { panelPin: 0, offDelaySec: 0 }),
  pump: Object.assign({}, CFG, { host: PUMP, enabled: false, panelPin: 1 })
} };
// Settings as they come back since 0.7: the address the amps notice was confirmed for rides along.
// Saved without it (every earlier version), an address already in use counts as confirmed.
const ACK = (s) => Object.assign({}, s, { ackHost: s.host });
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('loads like the host loads it', () => {
  assert.ok(!/^export\s/m.test(SOURCE), 'the export line must be the kind the host strips');
  const h = boot(CFG);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(h.call('buildInitialConfig', { a: 1 }))), { a: 1 });
  assert.strictEqual(typeof h.call('buildInitialConfig', null), 'object');
  assert.strictEqual(h.interval.ms, 500);
});

test('reads M-codes out of G-code', () => {
  const h = boot(CFG);
  const m = (line) => Array.from(h.call('mCodes', line));
  assert.deepStrictEqual(m('M3 S18000'), [3]);
  assert.deepStrictEqual(m('N120 M03S12000'), [3]);
  assert.deepStrictEqual(m('n5 m5'), [5]);
  assert.deepStrictEqual(m('G0 X0 Y0 M5'), [5]);
  assert.deepStrictEqual(m('M30'), [30]);
  assert.deepStrictEqual(m('G1 X10 Y20 F800'), []);
  assert.deepStrictEqual(m('(M3 in a comment) G1 X1'), []);
  assert.deepStrictEqual(m('G1 X1 ; M5 later'), []);
  assert.deepStrictEqual(m('#<_tm3> = 4'), []);
  assert.deepStrictEqual(m('o<m5sub> call'), []);
  assert.deepStrictEqual(m('$M3'), []);
  assert.deepStrictEqual(m('M62.1'), []);
  assert.deepStrictEqual(m('M5 M9'), [5, 9]);
});

test('cleans the address', () => {
  const h = boot(CFG);
  const c = (v) => h.call('cleanHost', v);
  assert.strictEqual(c(' http://192.168.1.50/ '), '192.168.1.50');
  assert.strictEqual(c('shelly1g3-aabbcc.local'), 'shelly1g3-aabbcc.local');
  assert.strictEqual(c('192.168.1.50:8080'), '192.168.1.50:8080');
  assert.strictEqual(c('192.168.1.50/rpc/Switch.Set?id=0'), '192.168.1.50');
  assert.strictEqual(c('user:pw@evil'), '');
  assert.strictEqual(c('a b'), '');
  assert.strictEqual(c(''), '');
  assert.strictEqual(c(null), '');
});

test('M3 switches on at once', () => {
  const h = boot(CFG);
  h.send('M3 S18000');
  assert.deepStrictEqual(h.sets(), ['id=0&on=true']);
  assert.strictEqual(h.requests[0].url, 'http://192.168.1.50/rpc/Switch.Set?id=0&on=true');
  h.answer();
  const st = h.ask();
  assert.strictEqual(st.relay.output, true);
  assert.strictEqual(st.relay.switching, null);
  assert.strictEqual(st.recent[0].why, 'Spindle started (M3)');
});

test('M5 waits for the machine to rest, then for the delay', () => {
  const h = boot(CFG);
  h.state.machineStatus = 'Run'; h.state.jobStatus = 'running';
  h.advance(1000);
  h.send('N10 M3 S18000', { jobRunning: true, sourceId: 'job', lineNumber: 10 }); h.answer();
  h.send('N900 M5', { jobRunning: true, sourceId: 'job', lineNumber: 900 });
  h.advance(30000);                       // still cutting the buffered moves
  h.answer();
  assert.deepStrictEqual(h.sets(), ['id=0&on=true']);
  assert.strictEqual(h.ask().stopping, true);
  h.state.machineStatus = 'Idle'; h.state.jobStatus = 'completed';
  h.advance(1000);
  assert.deepStrictEqual(h.sets(), ['id=0&on=true'], 'not yet at rest long enough');
  h.advance(1000);                        // at rest for 2 s: the 5 s delay starts
  const st = h.ask();
  assert.strictEqual(st.stopping, false);
  assert.ok(st.offInSec > 0 && st.offInSec <= 5, 'counting down: ' + st.offInSec);
  h.advance(4000);
  assert.deepStrictEqual(h.sets(), ['id=0&on=true']);
  h.advance(1500);
  assert.deepStrictEqual(h.sets(), ['id=0&on=true', 'id=0&on=false']);
  h.answer();
  assert.strictEqual(h.ask().relay.output, false);
  assert.strictEqual(h.ask().recent[0].why, 'Spindle stopped (M5)');
});

test('M3 after M5 keeps it running', () => {
  const h = boot(CFG);
  h.state.machineStatus = 'Run';
  h.advance(1000);
  h.send('M3 S1000'); h.answer();
  h.send('M5');
  h.advance(1000);
  h.send('M3 S1000'); h.answer();
  h.state.machineStatus = 'Idle';
  h.advance(20000); h.answer();
  assert.deepStrictEqual(h.sets(), ['id=0&on=true', 'id=0&on=true']);
});

test('a short pause between moves is not "at rest"', () => {
  const h = boot(CFG);
  h.state.machineStatus = 'Run';
  h.advance(1000);
  h.send('M3'); h.answer(); h.send('M5');
  for (let i = 0; i < 10; i++) { h.state.machineStatus = 'Idle'; h.advance(1000); h.state.machineStatus = 'Run'; h.advance(1000); }
  assert.deepStrictEqual(h.sets(), ['id=0&on=true']);
});

test('M5 with nothing running sends nothing', () => {
  const h = boot(CFG);
  h.advance(500); h.answer(false);        // the status reading says it is off
  h.send('M5'); h.advance(20000); h.answer(false);
  assert.deepStrictEqual(h.sets(), []);
});

test('a stopped job, an alarm, a reset and a disconnect switch off', () => {
  ['stopped', 'alarm', 'reset', 'disconnect'].forEach((what) => {
    const h = boot(Object.assign({}, CFG, { offDelaySec: 0 }));
    h.state.machineStatus = 'Run'; h.state.jobStatus = 'running';
    h.advance(1000);
    h.send('M3'); h.answer();
    if (what === 'stopped') { h.state.jobStatus = 'stopped'; h.state.machineStatus = 'Idle'; }
    if (what === 'alarm') h.state.machineStatus = 'Alarm';
    if (what === 'reset') { h.send('\u0018'); h.state.machineStatus = 'Idle'; }
    if (what === 'disconnect') h.state.connected = false;
    h.advance(3000);
    assert.deepStrictEqual(h.sets(), ['id=0&on=true', 'id=0&on=false'], what);
  });
});

test('a finished job with no M5 leaves it on (so is the spindle)', () => {
  const h = boot(CFG);
  h.state.machineStatus = 'Run'; h.state.jobStatus = 'running';
  h.advance(1000); h.send('M3'); h.answer();
  h.state.jobStatus = 'completed'; h.state.machineStatus = 'Idle';
  h.advance(20000); h.answer();
  assert.deepStrictEqual(h.sets(), ['id=0&on=true']);
});

test('laser mode and check mode do not start it', () => {
  let h = boot(CFG);
  h.send('M3 S500', { laserMode: true });
  assert.deepStrictEqual(h.sets(), []);
  h = boot(CFG);
  h.state.machineStatus = 'Check';
  h.send('M3 S500');
  assert.deepStrictEqual(h.sets(), []);
});

test('off, or with no address, it stays out of the way', () => {
  let h = boot(Object.assign({}, CFG, { enabled: false }));
  h.send('M3'); h.advance(3000);
  assert.deepStrictEqual(h.sets(), []);
  h = boot(Object.assign({}, CFG, { host: '' }));
  h.send('M3'); h.advance(30000);
  assert.strictEqual(h.requests.length, 0);
  h = boot(null);
  h.send('M3'); h.advance(30000);
  assert.strictEqual(h.requests.length, 0);
});

test('coolant triggers', () => {
  let h = boot(Object.assign({}, CFG, { trigger: 'flood', offDelaySec: 0 }));
  h.advance(500);
  h.send('M3'); h.send('M7');
  assert.deepStrictEqual(h.sets(), []);
  h.send('M8'); h.answer(); h.send('M5'); h.advance(3000);
  assert.deepStrictEqual(h.sets(), ['id=0&on=true']);
  h.send('M9'); h.advance(3000);
  assert.deepStrictEqual(h.sets(), ['id=0&on=true', 'id=0&on=false']);
  h = boot(Object.assign({}, CFG, { trigger: 'mist' }));
  h.send('M8'); assert.deepStrictEqual(h.sets(), []);
  h.send('M7'); assert.deepStrictEqual(h.sets(), ['id=0&on=true']);
});

test('job trigger: on at the start, off after the end', () => {
  const h = boot(Object.assign({}, CFG, { trigger: 'job', offDelaySec: 2 }));
  h.advance(1000);
  h.send('M3'); assert.deepStrictEqual(h.sets(), []);
  h.state.jobStatus = 'running'; h.state.machineStatus = 'Run';
  h.advance(500); h.answer();
  assert.deepStrictEqual(h.sets(), ['id=0&on=true']);
  h.state.jobStatus = 'paused'; h.state.machineStatus = 'Hold'; h.advance(10000);
  h.state.jobStatus = 'running'; h.state.machineStatus = 'Run'; h.advance(10000);
  h.answer();
  assert.deepStrictEqual(h.sets(), ['id=0&on=true']);
  h.state.jobStatus = 'completed';        // still moving: the planner is emptying
  h.advance(5000);
  assert.deepStrictEqual(h.sets(), ['id=0&on=true']);
  h.state.machineStatus = 'Idle';
  h.advance(5000);
  assert.deepStrictEqual(h.sets(), ['id=0&on=true', 'id=0&on=false']);
});

test('a Shelly that does not answer: retries, one notice, then gives up', () => {
  const h = boot(CFG);
  h.send('M3');
  let tries = 0;
  for (let i = 0; i < 400 && tries < 40; i++) { tries += h.requests.filter((r) => !r.answered && /Switch.Set/.test(r.url)).length; h.fail(); h.advance(500); }
  assert.strictEqual(h.sets().length, 15);
  assert.strictEqual(h.notices.length, 1);
  assert.strictEqual(h.notices[0].title, "The dust extractor didn't switch on");
  assert.ok(/Can't reach the Shelly at 192\.168\.1\.50 \(Connection refused\)/.test(h.notices[0].details.Problem));
  const st = h.ask();
  assert.strictEqual(st.relay.switching, null);
  assert.strictEqual(st.relay.reachable, false);
});

test('it comes back: the retry gets through', () => {
  const h = boot(CFG);
  h.send('M3'); h.fail(); h.advance(2500);
  assert.strictEqual(h.sets().length, 1);
  h.advance(1000);
  assert.strictEqual(h.sets().length, 2);
  h.answer();
  assert.strictEqual(h.ask().relay.output, true);
  assert.strictEqual(h.ask().relay.error, null);
});

test('no notice when told not to, or for an unplugged Shelly at switch-off', () => {
  let h = boot(Object.assign({}, CFG, { notify: false }));
  h.send('M3'); h.fail();
  assert.strictEqual(h.notices.length, 0);
  h = boot(Object.assign({}, CFG, { offDelaySec: 0 }));
  h.advance(500); h.fail();               // never reached
  h.send('M5'); h.advance(3000); h.fail();
  assert.deepStrictEqual(h.sets(), ['id=0&on=false']);
  assert.strictEqual(h.notices.length, 0);
});

test('explains a password, a wrong channel and a non-Shelly', () => {
  const h = boot(CFG);
  h.send('M3'); h.fail({ ok: false, status: 401, body: '', error: null });
  assert.ok(/asks for a password/.test(h.ask().relay.error));
  h.advance(3500); h.fail({ ok: false, status: 500, body: '{"code":-105,"message":"Argument \'id\', value 3 not found!"}', error: null });
  assert.ok(/refused: Argument 'id'/.test(h.ask().relay.error));
  h.advance(3500); h.fail({ ok: true, status: 200, body: '<html>router</html>', error: null });
  assert.ok(/not like a Shelly/.test(h.ask().relay.error));
  assert.strictEqual(h.ask().relay.reachable, true);
});

test('on then off while the first is in flight: off is sent after it', () => {
  const h = boot(Object.assign({}, CFG, { offDelaySec: 0 }));
  h.advance(500); h.answer(false);
  h.ask({ action: 'on' });
  h.ask({ action: 'off' });
  assert.deepStrictEqual(h.sets(), ['id=0&on=true']);
  h.answer();
  assert.deepStrictEqual(h.sets(), ['id=0&on=true', 'id=0&on=false']);
  h.answer();
  assert.strictEqual(h.ask().relay.output, false);
});

test('a status reading taken before a switch does not undo it', () => {
  const h = boot(CFG);
  h.advance(500);                          // a status reading goes out (relay off)
  const reading = h.requests[0];
  assert.ok(/GetStatus/.test(reading.url));
  h.send('M3');
  h.requests[1].answered = true; h.requests[1].done({ ok: true, status: 200, body: '{"was_on":false}', error: null });
  reading.answered = true; reading.done({ ok: true, status: 200, body: '{"id":0,"output":false}', error: null });
  assert.strictEqual(h.ask().relay.output, true);
});

test('the window: status, switch by hand, a switch made elsewhere', () => {
  const h = boot(CFG);
  let st = h.ask();
  assert.strictEqual(st.version, 2);
  assert.deepStrictEqual(st.all.order, ['dust', 'pump', 'mist', 'air']);
  assert.deepStrictEqual(st.settings, ACK(CFG));
  assert.strictEqual(st.relay.output, null);
  h.answer(true);                          // someone switched it on at the wall
  assert.strictEqual(h.ask().relay.output, true);
  h.ask({ action: 'off' }); h.answer();
  st = h.ask();
  assert.strictEqual(st.relay.output, false);
  assert.strictEqual(st.recent[0].why, 'Switched off by hand');
  h.ask({ action: 'on' }); h.answer();
  assert.strictEqual(h.ask().relay.output, true);
  assert.deepStrictEqual(h.sets(), ['id=0&on=false', 'id=0&on=true']);
});

test('the window: save, and a bad address is refused', () => {
  const h = boot(null);
  let st = h.ask();
  assert.strictEqual(st.settings.host, '');
  assert.strictEqual(st.settings.enabled, true);
  assert.strictEqual(st.settings.trigger, 'spindle');
  st = h.ask({ action: 'save', settings: { host: 'not an address', channel: 0 } });
  assert.ok(st.saveError);
  assert.strictEqual(h.stored, null);
  st = h.ask({ action: 'save', settings: { host: 'http://10.0.0.7/', channel: '1', enabled: true, trigger: 'nonsense', offDelaySec: '9999', notify: false } });
  assert.strictEqual(st.saveError, null);
  assert.strictEqual(h.stored.version, 2);
  assert.deepStrictEqual(h.stored.devices.dust, { host: '10.0.0.7', channel: 1, enabled: true, trigger: 'spindle', offDelaySec: 600, notify: false, panelPin: -1, watchdog: false, guard: false, needed: 'no', offMode: 'rest', startWaitSec: 0, ackHost: '10.0.0.7' });
  assert.deepStrictEqual(h.stored.devices.pump, { host: '', channel: 0, enabled: false, trigger: 'spindle', offDelaySec: 5, notify: true, panelPin: -1, watchdog: false, guard: false, needed: 'no', offMode: 'rest', startWaitSec: 0, ackHost: '' });
  h.send('M4');
  assert.deepStrictEqual(h.sets(), ['id=1&on=true']);
  assert.ok(/^http:\/\/10\.0\.0\.7\/rpc\//.test(h.requests[h.requests.length - 1].url));
});

test('the window: test an address before saving it', () => {
  const h = boot(null);
  let st = h.ask({ action: 'test', host: '192.168.1.77' });
  assert.strictEqual(st.test.state, 'working');
  assert.strictEqual(h.requests[0].url, 'http://192.168.1.77/rpc/Shelly.GetDeviceInfo');
  h.answer();
  st = h.ask();
  assert.strictEqual(st.test.state, 'ok');
  assert.deepStrictEqual(st.test.device, { name: 'shelly1g3-aabbcc', model: 'S1G3', gen: 3, auth: false, limit: { amps: 16, total: null } });
  st = h.ask({ action: 'test', host: '192.168.1.78' }); h.fail();
  st = h.ask();
  assert.strictEqual(st.test.state, 'error');
  assert.ok(/Can't reach/.test(st.test.error));
  assert.strictEqual(h.ask({ action: 'test', host: '??' }).test.state, 'error');
});

test('an older ncSender (no network for plugins) says so and never throws', () => {
  const h = boot(CFG, { noHttp: true });
  assert.deepStrictEqual(h.ask(), { unsupported: true });
  h.send('M3'); h.advance(5000);
});

test('nothing is ever written with pluginContext.log; the journal keeps it instead', () => {
  const h = boot(CFG);
  h.send('M3'); h.fail(); h.advance(4000); h.answer(); h.send('M5'); h.advance(10000); h.answer();
  assert.deepStrictEqual(h.logs, []);
  const journal = h.ask().all.journal;
  assert.ok(journal.length >= 3, 'journal: ' + journal.length);
  assert.ok(journal.some((e) => /Could not switch the dust extractor on/.test(e.text)));
  assert.ok(!/pluginContext\.log\(/.test(SOURCE.replace(/\/\/.*$/gm, '')));
});

test('onBeforeCommand survives anything it is handed', () => {
  const h = boot(CFG);
  const f = h.sb.onBeforeCommand;
  [undefined, null, [], [null], [{}], [{ command: 5 }], 'M3', [{ command: 'M3\nG1 X1\nM5' }]].forEach((c) => {
    assert.strictEqual(f(c, undefined, undefined), c);
    assert.strictEqual(f(c, null, null), c);
  });
  h.sb.pluginContext.getServerState = () => { throw new Error('boom'); };
  h.send('M3'); h.advance(2000);
});

test('polls gently when the window is closed, faster while it is open', () => {
  const h = boot(CFG);
  h.advance(60000 - 500);
  const closed = h.requests.length;
  assert.ok(closed === 0 || closed === 1, 'one reading waits unanswered: ' + closed);
  const g = boot(CFG);
  let n = 0;
  for (let i = 0; i < 60; i++) { g.advance(500); n += g.answer(false); }
  assert.ok(n >= 3 && n <= 4, 'about one reading per 10 s: ' + n);
  n = 0;
  for (let i = 0; i < 20; i++) { g.ask(); g.advance(500); n += g.answer(false); g.advance(500); n += g.answer(false); }
  assert.ok(n >= 9 && n <= 11, 'about one reading per 2 s: ' + n);
});

/* ---------- the main-screen switch (a spare controller output) ---------- */

test('reads M64 / M65 out of G-code', () => {
  const h = boot(CFG);
  const p = (line) => { const r = h.call('pinCommand', line); return r ? [r.on, r.pin] : null; };
  assert.deepStrictEqual(p('M64 P1'), [true, 1]);
  assert.deepStrictEqual(p('m65p12'), [false, 12]);
  assert.deepStrictEqual(p('N40 M064 P 3'), [true, 3]);
  assert.strictEqual(p('M64'), null);
  assert.strictEqual(p('M62 P1'), null);
  assert.strictEqual(p('M640 P1'), null);
  assert.strictEqual(p('(M64 P1)'), null);
  assert.strictEqual(p('M64 P1.5'), null);
  assert.strictEqual(p('G1 X64 Y65'), null);
});

test('without a switch output the plugin never sends the controller anything', () => {
  const h = boot(CFG);
  h.state.machineStatus = 'Run'; h.advance(1000);
  h.send('M3'); h.answer(); h.send('M64 P1'); h.send('M5');
  h.state.machineStatus = 'Idle'; h.advance(20000); h.answer();
  assert.deepStrictEqual(h.sent, []);
  assert.deepStrictEqual(h.sets(), ['id=0&on=true', 'id=0&on=false']);
});

test('the switch: flipping it switches the Shelly at once, and nothing is echoed back', () => {
  const h = boot(PIN);
  h.advance(500); h.answer(false);
  h.send('M64 P1');
  assert.deepStrictEqual(h.sets(), ['id=0&on=true']);
  h.answer(); h.advance(5000); h.answer();
  assert.strictEqual(h.ask().recent[0].why, 'Main-screen switch (M64 P1)');
  h.state.machineStatus = 'Run';           // off by hand does not wait for the machine
  h.send('M65 P1');
  assert.deepStrictEqual(h.sets(), ['id=0&on=true', 'id=0&on=false']);
  h.answer(); h.advance(5000); h.answer();
  assert.deepStrictEqual(h.sent, []);
});

test('the switch: other outputs are not ours', () => {
  const h = boot(PIN);
  h.advance(500); h.answer(false);
  h.send('M64 P3'); h.send('M65 P3'); h.send('M64 P11'); h.advance(3000);
  assert.deepStrictEqual(h.sets(), []);
  assert.deepStrictEqual(h.sent, []);
});

test('the switch follows the spindle: M64 at the start, M65 when the extractor stops', () => {
  const h = boot(PIN);
  h.advance(500); h.answer(false);
  h.state.machineStatus = 'Run'; h.state.jobStatus = 'running';
  h.send('N10 M3 S18000', { jobRunning: true, sourceId: 'job', lineNumber: 10 });
  h.advance(500); h.answer();
  assert.deepStrictEqual(h.sent, ['M64 P1']);
  h.advance(60000); h.answer();
  assert.deepStrictEqual(h.sent, ['M64 P1'], 'said once');
  h.send('N900 M5', { jobRunning: true, sourceId: 'job', lineNumber: 900 });
  h.advance(5000);
  assert.deepStrictEqual(h.sent, ['M64 P1'], 'still cutting');
  h.state.machineStatus = 'Idle'; h.state.jobStatus = 'completed';
  h.advance(3000); h.answer();
  assert.deepStrictEqual(h.sets(), ['id=0&on=true', 'id=0&on=false']);
  assert.deepStrictEqual(h.sent, ['M64 P1', 'M65 P1']);
});

test('the switch waits for a controller that takes commands (alarm, pause)', () => {
  ['Alarm', 'Hold', 'Tool', 'Door'].forEach((stopped) => {
    const h = boot(PIN);
    h.advance(500); h.answer(false);
    h.state.machineStatus = 'Run';
    h.send('M3'); h.advance(500); h.answer();
    assert.deepStrictEqual(h.sent, ['M64 P1'], stopped);
    h.send('M5');
    h.state.machineStatus = stopped;
    h.advance(10000); h.answer();
    assert.deepStrictEqual(h.sets(), ['id=0&on=true', 'id=0&on=false'], stopped + ': the extractor is off');
    assert.deepStrictEqual(h.sent, ['M64 P1'], stopped + ': the switch is not told yet');
    h.state.machineStatus = 'Idle';
    h.advance(1500);
    assert.deepStrictEqual(h.sent, ['M64 P1', 'M65 P1'], stopped);
  });
  const d = boot(PIN);
  d.advance(500); d.answer(false);
  d.state.connected = false;
  d.ask({ action: 'on' }); d.answer(); d.advance(5000);
  assert.deepStrictEqual(d.sent, []);
});

test('the switch shows a switch made in the window or at the wall', () => {
  const h = boot(PIN);
  h.advance(500); h.answer(false);         // off at start: nothing to say
  h.advance(3000);
  assert.deepStrictEqual(h.sent, []);
  h.ask({ action: 'on' }); h.answer(); h.advance(1500);
  assert.deepStrictEqual(h.sent, ['M64 P1']);
  h.ask({ action: 'off' }); h.answer(); h.advance(1500);
  assert.deepStrictEqual(h.sent, ['M64 P1', 'M65 P1']);
  for (let i = 0; i < 30; i++) { h.advance(500); h.answer(true); }   // someone switches it on at the wall
  assert.deepStrictEqual(h.sent, ['M64 P1', 'M65 P1', 'M64 P1']);
  assert.deepStrictEqual(h.sets(), ['id=0&on=true', 'id=0&on=false'], 'and the Shelly is left alone');
});

test('the switch goes back to off when the Shelly never switched on', () => {
  const h = boot(PIN);
  h.send('M64 P1');
  for (let i = 0; i < 400; i++) { h.fail(); h.advance(500); }
  assert.strictEqual(h.sets().length, 15);
  assert.deepStrictEqual(h.sent, ['M65 P1']);
});

test('the switch works with automatic switching turned off, and not in check mode', () => {
  let h = boot(Object.assign({}, PIN, { enabled: false }));
  h.advance(500); h.answer(false);
  h.send('M3'); assert.deepStrictEqual(h.sets(), []);
  h.send('M64 P1'); assert.deepStrictEqual(h.sets(), ['id=0&on=true']);
  h = boot(PIN);
  h.state.machineStatus = 'Check';
  h.send('M64 P1'); h.advance(2000);
  assert.deepStrictEqual(h.sets(), []);
});

test('the switch: a new output starts clean, and is told if the extractor runs', () => {
  const h = boot(PIN);
  h.advance(500); h.answer(false);
  h.send('M3'); h.advance(500); h.answer();
  assert.deepStrictEqual(h.sent, ['M64 P1']);
  h.ask({ action: 'save', settings: Object.assign({}, PIN, { panelPin: 2 }) });
  h.advance(2000); h.answer();
  assert.deepStrictEqual(h.sent, ['M64 P1', 'M64 P2']);
  assert.deepStrictEqual(h.sets(), ['id=0&on=true'], 'saving does not switch the Shelly');
});

test('the switch: at most one line a second, even when flipped back and forth', () => {
  const h = boot(PIN);
  h.advance(500); h.answer(false);
  for (let i = 0; i < 6; i++) { h.ask({ action: i % 2 ? 'off' : 'on' }); h.answer(); h.advance(500); h.answer(); }
  assert.ok(h.sent.length <= 3, 'sent ' + h.sent.length);
  h.advance(3000); h.answer();
  assert.strictEqual(h.sent[h.sent.length - 1], 'M65 P1');
});

/* ---------- two devices: dust extractor and vacuum pump ---------- */

test('settings saved by 0.1 / 0.2 become the dust extractor; the pump starts empty and by hand only', () => {
  const h = boot(Object.assign({}, CFG, { panelPin: 2 }));
  const all = h.ask().all;
  assert.deepStrictEqual(all.devices.dust.settings, ACK(Object.assign({}, CFG, { panelPin: 2 })));
  assert.deepStrictEqual(all.devices.pump.settings, { host: '', channel: 0, enabled: false, trigger: 'spindle', offDelaySec: 5, notify: true, panelPin: -1, watchdog: false, guard: false, needed: 'no', offMode: 'rest', startWaitSec: 0, ackHost: '' });
  assert.strictEqual(all.devices.pump.title, 'Vacuum pump');
});

test('the spindle switches the dust extractor and leaves the vacuum pump alone', () => {
  const h = boot(BOTH);
  h.advance(500); h.answer(false);
  h.state.machineStatus = 'Run'; h.state.jobStatus = 'running';
  h.send('M3 S18000'); h.advance(500); h.answer();
  assert.deepStrictEqual(h.sets(DUST), ['id=0&on=true']);
  assert.deepStrictEqual(h.sets(PUMP), []);
  assert.deepStrictEqual(h.sent, ['M64 P0']);
});

test('the vacuum pump stays on through M5, a stopped job, an alarm, a reset and a disconnect', () => {
  const h = boot(BOTH);
  h.advance(500); h.answer(false);
  h.send('M64 P1'); h.answer();                 // pump on at its main-screen switch
  assert.deepStrictEqual(h.sets(PUMP), ['id=0&on=true']);
  assert.strictEqual(h.ask({}, 'pump').recent[0].why, 'Main-screen switch (M64 P1)');
  h.state.machineStatus = 'Run'; h.state.jobStatus = 'running'; h.advance(1000);
  h.send('M3'); h.advance(500); h.answer();
  h.send('M5'); h.state.machineStatus = 'Idle'; h.advance(5000); h.answer();
  h.send('M3'); h.advance(500); h.answer();
  h.state.jobStatus = 'stopped'; h.advance(3000); h.answer();
  h.state.machineStatus = 'Alarm'; h.advance(3000); h.answer();
  h.state.machineStatus = 'Idle'; h.advance(2000); h.answer();
  h.state.connected = false; h.advance(3000); h.answer();
  h.state.connected = true; h.advance(3000); h.answer();
  assert.deepStrictEqual(h.sets(PUMP), ['id=0&on=true'], 'never switched off');
  assert.strictEqual(h.ask({}, 'pump').relay.output, true);
  assert.strictEqual(h.ask({}, 'dust').relay.output, false);
  h.send('M65 P1');
  assert.deepStrictEqual(h.sets(PUMP), ['id=0&on=true', 'id=0&on=false']);
});

test('after a reset or a reconnect the pump switch is told again that the pump runs', () => {
  const h = boot(BOTH);
  h.advance(500); h.answer(false);
  h.ask({ action: 'on' }, 'pump'); h.answer(); h.advance(1500);
  assert.deepStrictEqual(h.sent, ['M64 P1']);
  h.send('\u0018'); h.state.machineStatus = 'Alarm'; h.advance(3000); h.answer();
  assert.deepStrictEqual(h.sent, ['M64 P1'], 'not into an alarm');
  h.state.machineStatus = 'Idle'; h.advance(1500); h.answer();
  assert.deepStrictEqual(h.sent, ['M64 P1', 'M64 P1']);
  assert.deepStrictEqual(h.sets(PUMP), ['id=0&on=true']);
});

test('each switch moves only its own device, and shows only its own device', () => {
  const h = boot(BOTH);
  h.advance(500); h.answer(false);
  h.send('M64 P0'); h.answer();
  assert.deepStrictEqual([h.sets(DUST), h.sets(PUMP)], [['id=0&on=true'], []]);
  h.send('M64 P1'); h.answer();
  h.send('M65 P0'); h.answer();
  assert.deepStrictEqual([h.sets(DUST), h.sets(PUMP)], [['id=0&on=true', 'id=0&on=false'], ['id=0&on=true']]);
  h.advance(3000); h.answer();
  assert.deepStrictEqual(h.sent, [], 'the switches moved themselves');
  h.ask({ action: 'off' }, 'pump'); h.answer(); h.advance(1500);
  h.ask({ action: 'on' }, 'dust'); h.answer(); h.advance(1500);
  assert.deepStrictEqual(h.sent, ['M65 P1', 'M64 P0']);
});

test('a Shelly that fails is named: dust extractor or vacuum pump', () => {
  const h = boot(BOTH);
  h.advance(500); h.answer(false);
  h.ask({ action: 'on' }, 'pump'); h.fail(null, PUMP); h.answer();
  assert.strictEqual(h.notices[0].title, "The vacuum pump didn't switch on");
  assert.strictEqual(h.notices[0].details.Shelly, PUMP);
  assert.ok(/192\.168\.1\.51/.test(h.ask({}, 'pump').relay.error));
  assert.strictEqual(h.ask({}, 'dust').relay.error, null);
});

test('the pump can be switched automatically too, if asked: here with every job', () => {
  const both = JSON.parse(JSON.stringify(BOTH));
  both.devices.pump.enabled = true; both.devices.pump.trigger = 'job'; both.devices.pump.offDelaySec = 0;
  const h = boot(both);
  h.advance(500); h.answer(false);
  h.state.jobStatus = 'running'; h.state.machineStatus = 'Run'; h.advance(500); h.answer();
  assert.deepStrictEqual(h.sets(PUMP), ['id=0&on=true']);
  h.send('M3'); h.advance(500); h.answer(); h.send('M5'); h.advance(5000);
  assert.deepStrictEqual(h.sets(PUMP), ['id=0&on=true'], 'M5 is the dust extractor\'s business');
  h.state.jobStatus = 'completed'; h.state.machineStatus = 'Idle'; h.advance(3000); h.answer();
  assert.deepStrictEqual(h.sets(PUMP), ['id=0&on=true', 'id=0&on=false']);
});

test('saving refuses two devices on one switch or one relay', () => {
  const h = boot(BOTH);
  const D = BOTH.devices;
  let st = h.ask({ action: 'save', settings: { dust: D.dust, pump: Object.assign({}, D.pump, { panelPin: 0 }) } });
  assert.ok(/same output \(P0\)/.test(st.saveError), st.saveError);
  st = h.ask({ action: 'save', settings: { dust: D.dust, pump: Object.assign({}, D.pump, { host: DUST }) } });
  assert.ok(/same Shelly relay/.test(st.saveError), st.saveError);
  st = h.ask({ action: 'save', settings: { dust: D.dust, pump: Object.assign({}, D.pump, { host: 'nope nope' }) } });
  assert.ok(/^Vacuum pump: /.test(st.saveError), st.saveError);
  assert.deepStrictEqual(h.stored, BOTH, 'nothing was saved');
  // One two-channel Shelly for both is fine.
  st = h.ask({ action: 'save', settings: { dust: D.dust, pump: Object.assign({}, D.pump, { host: DUST, channel: 1 }) } });
  assert.strictEqual(st.saveError, null);
  h.ask({ action: 'on' }, 'pump');
  assert.strictEqual(h.requests[h.requests.length - 1].url, 'http://192.168.1.50/rpc/Switch.Set?id=1&on=true');
  // Saving one device keeps the other.
  st = h.ask({ action: 'save', settings: { dust: Object.assign({}, D.dust, { offDelaySec: 9 }) } });
  assert.strictEqual(st.saveError, null);
  assert.strictEqual(h.stored.devices.pump.channel, 1);
  assert.strictEqual(h.stored.devices.dust.offDelaySec, 9);
});

test('testing an address is per device', () => {
  const h = boot(BOTH);
  h.ask({ action: 'test', host: '192.168.1.99' }, 'pump');
  assert.strictEqual(h.ask({}, 'pump').test.state, 'working');
  assert.strictEqual(h.ask({}, 'dust').test.state, 'idle');
});

/* ---------- 0.4 beta: the safety options ---------- */

const TIMED = 'id=0&on=true&toggle_after=90';
const job = (h) => { h.state.machineStatus = 'Run'; h.state.jobStatus = 'running'; };

test('watchdog: a switch-on carries a 90 s timer, renewed about every 30 s while it runs', () => {
  const h = boot(Object.assign({}, CFG, { watchdog: true }));
  h.send('M3 S18000');
  assert.deepStrictEqual(h.sets(), [TIMED]);
  h.answer();
  assert.strictEqual(h.ask({}).watchdog.armed, true);
  // Each renewal follows the Shelly's own word that it is on.
  for (let i = 0; i < 80; i++) { h.advance(500); h.answer(); }
  const sets = h.sets();
  assert.ok(sets.length === 2 || sets.length === 3, 'renewed once or twice in 40 s: ' + sets.length);
  sets.forEach((q) => assert.strictEqual(q, TIMED));
  assert.strictEqual(h.sent.length, 0, 'nothing is sent to the controller for it');
});

test('watchdog: switching off sends a plain off, and nothing is renewed afterwards', () => {
  const h = boot(Object.assign({}, CFG, { watchdog: true, offDelaySec: 0 }));
  h.send('M3'); h.answer();
  h.send('M5');
  for (let i = 0; i < 10; i++) { h.advance(500); h.answer(); }
  assert.deepStrictEqual(h.sets(), [TIMED, 'id=0&on=false']);
  for (let i = 0; i < 200; i++) { h.advance(500); h.answer(); }
  assert.deepStrictEqual(h.sets(), [TIMED, 'id=0&on=false']);
  assert.strictEqual(h.ask({}).watchdog.armed, false);
});

test('watchdog: a relay switched off elsewhere is never switched back on by a renewal', () => {
  const h = boot(Object.assign({}, CFG, { watchdog: true }));
  h.send('M3'); h.answer();
  h.outputs[DUST] = false;            // the wall switch, the Shelly app
  for (let i = 0; i < 200; i++) { h.advance(500); h.answer(); }
  assert.deepStrictEqual(h.sets(), [TIMED]);
  assert.strictEqual(h.ask({}).relay.output, false);
});

test('watchdog: a relay found running (switched on elsewhere) gets the timer too', () => {
  const h = boot(Object.assign({}, CFG, { watchdog: true }));
  h.outputs[DUST] = true;
  for (let i = 0; i < 30; i++) { h.advance(500); h.answer(); }
  assert.deepStrictEqual(h.sets(), [TIMED]);
});

test('watchdog: turned off in the settings while it runs, the timer is taken away', () => {
  const h = boot(Object.assign({}, CFG, { watchdog: true }));
  h.send('M3'); h.answer();
  assert.strictEqual(h.ask({ action: 'save', settings: Object.assign({}, CFG, { watchdog: false }) }).saveError, null);
  for (let i = 0; i < 10; i++) { h.answer(); h.advance(500); }
  h.answer();
  assert.deepStrictEqual(h.sets(), [TIMED, 'id=0&on=true']);
  assert.strictEqual(h.timers[DUST], null);
  for (let i = 0; i < 200; i++) { h.advance(500); h.answer(); }
  assert.deepStrictEqual(h.sets(), [TIMED, 'id=0&on=true'], 'and it is left alone after that');
});

test('watchdog: turned on in the settings while it runs, the timer is set at once', () => {
  const h = boot(CFG);
  h.send('M3'); h.answer();
  assert.deepStrictEqual(h.sets(), ['id=0&on=true']);
  h.ask({ action: 'save', settings: Object.assign({}, CFG, { watchdog: true }) });
  for (let i = 0; i < 6; i++) { h.answer(); h.advance(500); }
  assert.deepStrictEqual(h.sets(), ['id=0&on=true', TIMED]);
});

test('watchdog: never for the vacuum pump, whatever is saved', () => {
  const both = JSON.parse(JSON.stringify(BOTH));
  both.devices.pump.watchdog = true;
  const h = boot(both);
  assert.strictEqual(h.ask({}, 'pump').settings.watchdog, false);
  assert.strictEqual(h.ask({}, 'pump').canTimer, false);
  h.ask({ action: 'save', settings: { pump: Object.assign({}, both.devices.pump, { watchdog: true }) } });
  assert.strictEqual(h.stored.devices.pump.watchdog, false);
  h.ask({ action: 'on' }, 'pump'); h.answer();
  for (let i = 0; i < 200; i++) { h.advance(500); h.answer(); }
  assert.deepStrictEqual(h.sets(PUMP), ['id=0&on=true']);
});

test('watchdog: an off asked for while a renewal is on its way still goes out, after it', () => {
  const h = boot(Object.assign({}, CFG, { watchdog: true }));
  h.send('M3'); h.answer();
  // Up to the renewal being sent, but not answered.
  let guardCount = 0;
  while (h.sets().length < 2 && guardCount++ < 200) { h.advance(500); h.requests.filter((r) => !r.answered && r.url.indexOf('GetStatus') >= 0).length && h.answer(); }
  assert.deepStrictEqual(h.sets(), [TIMED, TIMED]);
  h.ask({ action: 'off' });
  assert.deepStrictEqual(h.sets(), [TIMED, TIMED], 'one at a time');
  h.answer();
  assert.deepStrictEqual(h.sets(), [TIMED, TIMED, 'id=0&on=false']);
  h.answer();
  assert.strictEqual(h.outputs[DUST], false);
});

test('guard: a job is paused when the extractor does not switch on', () => {
  const h = boot(Object.assign({}, CFG, { guard: true }));
  job(h); h.advance(500);
  h.send('M3 S18000');
  h.fail();                                   // 1st
  assert.deepStrictEqual(h.sent, []);
  h.advance(3000); h.fail();                  // 2nd
  assert.deepStrictEqual(h.sent, []);
  h.advance(3000); h.fail();                  // 3rd
  assert.deepStrictEqual(h.sent, ['!']);
  assert.ok(h.notices.some((n) => /^Job paused: the dust extractor didn't switch on/.test(n.title)));
  // It keeps trying, and pauses only once.
  h.state.jobStatus = 'paused'; h.state.machineStatus = 'Hold';
  for (let i = 0; i < 5; i++) { h.advance(3000); h.fail(); }
  assert.deepStrictEqual(h.sent, ['!']);
});

test('guard: off (the default), a failed switch-on never pauses a job', () => {
  const h = boot(CFG);
  job(h); h.advance(500);
  h.send('M3');
  for (let i = 0; i < 20; i++) { h.fail(); h.advance(3000); }
  assert.deepStrictEqual(h.sent, []);
});

test('guard: a job is paused when the extractor is switched off elsewhere while cutting', () => {
  const h = boot(Object.assign({}, CFG, { guard: true }));
  job(h); h.advance(500);
  h.send('M3'); h.answer();
  for (let i = 0; i < 20; i++) { h.advance(500); h.answer(); }
  assert.deepStrictEqual(h.sent, []);
  h.outputs[DUST] = false;
  // A guarded job is looked at every 2 s, not every 10.
  for (let i = 0; i < 6; i++) { h.advance(500); h.answer(); }
  assert.deepStrictEqual(h.sent, ['!']);
  assert.ok(h.notices.some((n) => n.title === 'Job paused: the dust extractor went off'));
});

test('guard: switching it off here (window, main-screen switch, M5) is not a fault', () => {
  const h = boot(Object.assign({}, PIN, { guard: true }));
  job(h); h.advance(500);
  h.send('M3'); h.answer();
  h.ask({ action: 'off' }); h.answer();
  for (let i = 0; i < 20; i++) { h.advance(500); h.answer(); }
  h.send('M64 P1'); h.answer();
  h.send('M65 P1'); h.answer();
  for (let i = 0; i < 20; i++) { h.advance(500); h.answer(); }
  assert.deepStrictEqual(h.sent.filter((c) => c === '!'), []);
  assert.strictEqual(h.notices.length, 0);
});

test('guard: nothing is paused when no job runs, or in Check mode', () => {
  let h = boot(Object.assign({}, CFG, { guard: true }));
  h.send('M3'); h.answer();                   // typed by hand, no job
  h.outputs[DUST] = false;
  for (let i = 0; i < 40; i++) { h.advance(500); h.answer(); }
  assert.deepStrictEqual(h.sent, []);
  h = boot(Object.assign({}, CFG, { guard: true }));
  h.ask({ action: 'on' }); h.answer();
  h.state.machineStatus = 'Check'; h.state.jobStatus = 'running'; h.advance(500);
  h.outputs[DUST] = false;
  for (let i = 0; i < 40; i++) { h.advance(500); h.answer(); }
  assert.deepStrictEqual(h.sent, []);
});

test('guard + watchdog: a Shelly out of reach for 45 s pauses the job, before its timer runs out', () => {
  const h = boot(Object.assign({}, CFG, { guard: true, watchdog: true }));
  job(h); h.advance(500);
  h.send('M3'); h.answer();
  for (let i = 0; i < 80; i++) { h.advance(500); h.fail(); }      // 40 s
  assert.deepStrictEqual(h.sent, []);
  for (let i = 0; i < 20; i++) { h.advance(500); h.fail(); }      // 50 s
  assert.deepStrictEqual(h.sent, ['!']);
  assert.ok(h.notices.some((n) => n.title === "Job paused: the dust extractor can't be reached"));
});

test('guard without watchdog: a Shelly out of reach alone does not pause (it keeps running)', () => {
  const h = boot(Object.assign({}, CFG, { guard: true }));
  job(h); h.advance(500);
  h.send('M3'); h.answer();
  for (let i = 0; i < 240; i++) { h.advance(500); h.fail(); }
  assert.deepStrictEqual(h.sent, []);
});

test('guard: the vacuum pump going off during a job pauses it too', () => {
  const both = JSON.parse(JSON.stringify(BOTH));
  both.devices.pump.guard = true;
  const h = boot(both);
  h.ask({ action: 'on' }, 'pump'); h.answer();
  job(h); h.advance(500); h.answer();
  for (let i = 0; i < 10; i++) { h.advance(500); h.answer(); }
  h.outputs[PUMP] = false;
  for (let i = 0; i < 6; i++) { h.advance(500); h.answer(); }
  assert.deepStrictEqual(h.sent.filter((c) => c === '!'), ['!']);
  assert.ok(h.notices.some((n) => n.title === 'Job paused: the vacuum pump went off'));
});

test('check at job start: a pump that is off gives a notice, or a paused job', () => {
  ['warn', 'pause'].forEach((needed) => {
    const both = JSON.parse(JSON.stringify(BOTH));
    both.devices.pump.needed = needed;
    const h = boot(both);
    h.advance(500); h.answer();
    job(h); h.advance(500);
    h.answer();
    const n = h.notices.filter((x) => x.title === 'The vacuum pump is off');
    assert.strictEqual(n.length, 1, needed);
    assert.deepStrictEqual(h.sent.filter((c) => c === '!'), needed === 'pause' ? ['!'] : [], needed);
    assert.ok(needed === 'pause' ? /paused/.test(n[0].message) : /without it/.test(n[0].message));
    // Once per job start.
    for (let i = 0; i < 40; i++) { h.advance(500); h.answer(); }
    assert.strictEqual(h.notices.filter((x) => x.title === 'The vacuum pump is off').length, 1);
  });
});

test('check at job start: asks the Shelly afresh, so a pump just switched on at the wall passes', () => {
  const both = JSON.parse(JSON.stringify(BOTH));
  both.devices.pump.needed = 'pause';
  const h = boot(both);
  h.advance(500); h.answer();                  // seen off
  h.outputs[PUMP] = true;                      // switched on at the wall a moment before the job
  job(h); h.advance(500); h.answer();
  for (let i = 0; i < 10; i++) { h.advance(500); h.answer(); }
  assert.deepStrictEqual(h.sent.filter((c) => c === '!'), []);
  assert.strictEqual(h.notices.length, 0);
});

test('check at job start: a pump that can not be asked is reported as such', () => {
  const both = JSON.parse(JSON.stringify(BOTH));
  both.devices.pump.needed = 'pause';
  const h = boot(both);
  h.advance(500); h.answer();
  job(h); h.advance(500);
  h.fail(null, PUMP); h.answer();
  assert.ok(h.notices.some((n) => n.title === "Can't check the vacuum pump"));
  assert.deepStrictEqual(h.sent.filter((c) => c === '!'), ['!']);
});

test('check at job start: not in Check mode, not when off in the settings, not for a device switched automatically', () => {
  const both = JSON.parse(JSON.stringify(BOTH));
  both.devices.pump.needed = 'pause';
  let h = boot(both);
  h.advance(500); h.answer();
  h.state.machineStatus = 'Check'; h.state.jobStatus = 'running';
  for (let i = 0; i < 10; i++) { h.advance(500); h.answer(); }
  assert.strictEqual(h.notices.length, 0);
  h = boot(BOTH);
  h.advance(500); h.answer(); job(h);
  for (let i = 0; i < 10; i++) { h.advance(500); h.answer(); }
  assert.strictEqual(h.notices.length, 0);
  h = boot(Object.assign({}, CFG, { needed: 'pause' }));      // the extractor follows the spindle
  h.advance(500); h.answer(); job(h);
  for (let i = 0; i < 10; i++) { h.advance(500); h.answer(); }
  assert.strictEqual(h.notices.length, 0);
  assert.deepStrictEqual(h.sent, []);
});

test('settings from 0.3 load unchanged, with every safety option off', () => {
  const old = JSON.parse(JSON.stringify(BOTH));
  ['dust', 'pump'].forEach((k) => { delete old.devices[k].watchdog; delete old.devices[k].guard; delete old.devices[k].needed; });
  const h = boot(old);
  ['dust', 'pump'].forEach((k) => {
    const s = h.ask({}, k).settings;
    assert.strictEqual(s.watchdog, false); assert.strictEqual(s.guard, false); assert.strictEqual(s.needed, 'no');
    assert.strictEqual(s.host, old.devices[k].host); assert.strictEqual(s.panelPin, old.devices[k].panelPin);
  });
  h.send('M3'); h.answer();
  assert.deepStrictEqual(h.sets(), ['id=0&on=true'], 'exactly what 0.3 sent');
});

/* ---------- 0.4 beta 2: ncSender's own outputs (no controller pin) ---------- */

const NEW = { outputs: true };
const NOPIN = { version: 2, devices: {
  dust: Object.assign({}, CFG, { offDelaySec: 0 }),
  pump: Object.assign({}, CFG, { host: PUMP, enabled: false })
} };

test('outputs: each device with an address is listed with ncSender, under its own name', () => {
  let h = boot(NOPIN, NEW);
  h.advance(500);
  assert.deepStrictEqual(Object.keys(h.outs).sort(), ['dust', 'pump']);
  assert.strictEqual(h.outs.dust.name, 'Dust Extractor');
  assert.strictEqual(h.outs.pump.name, 'Vacuum Pump');
  const st = h.ask({});
  assert.strictEqual(st.all.outputs, true);
  assert.strictEqual(st.output.command, '(PLUGIN:com.community.shellydustextractor:out dust 1)');
  // A device that isn't set up is not offered as a switch.
  h = boot(CFG, NEW);
  h.advance(500);
  assert.deepStrictEqual(Object.keys(h.outs), ['dust']);
  assert.strictEqual(h.ask({}, 'pump').output.registered, false);
});

test('outputs: giving the pump an address lists it; taking the address away removes it', () => {
  const h = boot(CFG, NEW);
  h.advance(500);
  assert.strictEqual(h.ask({ action: 'save', settings: { pump: Object.assign({}, CFG, { host: PUMP, enabled: false }) } }).saveError, null);
  assert.deepStrictEqual(Object.keys(h.outs).sort(), ['dust', 'pump']);
  h.ask({ action: 'save', settings: { pump: Object.assign({}, CFG, { host: '', enabled: false }) } });
  assert.deepStrictEqual(Object.keys(h.outs), ['dust']);
  assert.ok(h.outCalls.indexOf('pump removed') >= 0);
});

test('outputs: the switch in ncSender switches the Shelly, at once both ways, and no M64 / M65 is sent', () => {
  const h = boot(NOPIN, NEW);
  h.advance(500); h.answer();
  assert.notStrictEqual(h.flip('dust', true), false);
  assert.deepStrictEqual(h.sets(DUST), ['id=0&on=true']);
  h.answer();
  assert.strictEqual(h.ask({}).recent[0].why, 'Switch in ncSender');
  for (let i = 0; i < 30; i++) { h.advance(500); h.answer(); }
  h.flip('dust', false);
  assert.deepStrictEqual(h.sets(DUST), ['id=0&on=true', 'id=0&on=false'], 'no waiting for the machine');
  h.answer();
  h.flip('pump', true); h.answer();
  assert.deepStrictEqual(h.sets(PUMP), ['id=0&on=true']);
  for (let i = 0; i < 30; i++) { h.advance(500); h.answer(); }
  assert.deepStrictEqual(h.sent, [], 'nothing goes to the controller');
  assert.deepStrictEqual(h.outCalls, [], 'ncSender already has it right: nothing to report');
});

test('outputs: the switch follows the device when it is switched any other way', () => {
  const h = boot(NOPIN, NEW);
  h.advance(500); h.answer();
  h.send('M3 S18000'); h.answer(); h.advance(500);            // by the spindle
  assert.strictEqual(h.outs.dust.on, true);
  h.send('M5'); for (let i = 0; i < 8; i++) { h.advance(500); h.answer(); }
  assert.strictEqual(h.outs.dust.on, false);
  h.ask({ action: 'on' }, 'pump'); h.answer(); h.advance(500); // in the window
  assert.strictEqual(h.outs.pump.on, true);
  h.outputs[PUMP] = false;                                     // at the wall, in the Shelly app
  for (let i = 0; i < 30; i++) { h.advance(500); h.answer(); }
  assert.strictEqual(h.outs.pump.on, false);
  h.outputs[DUST] = true;
  for (let i = 0; i < 30; i++) { h.advance(500); h.answer(); }
  assert.strictEqual(h.outs.dust.on, true);
  assert.deepStrictEqual(h.sent, []);
});

test('outputs: a device already running when ncSender starts shows as on', () => {
  const h = boot(NOPIN, NEW);
  h.outputs[PUMP] = true;
  for (let i = 0; i < 4; i++) { h.advance(500); h.answer(); }
  assert.strictEqual(h.outs.pump.on, true);
  assert.strictEqual(h.outs.dust.on, false);
});

test('outputs: a Shelly that never switches on puts the switch back to off', () => {
  const h = boot(NOPIN, NEW);
  h.advance(500); h.answer();
  h.flip('dust', true);
  for (let i = 0; i < 20; i++) { h.fail(null, DUST); h.advance(3000); }
  assert.strictEqual(h.outs.dust.on, false);
  assert.ok(h.outCalls.indexOf('dust=false') >= 0);
});

test('outputs: in Check mode the switch line switches nothing, and ncSender is told so', () => {
  const h = boot(NOPIN, NEW);
  h.advance(500); h.answer();
  h.state.machineStatus = 'Check';
  assert.strictEqual(h.flip('dust', true), false);
  assert.deepStrictEqual(h.sets(), []);
});

test('outputs: switching off with the ncSender switch during a guarded job is not a fault', () => {
  const cfg = JSON.parse(JSON.stringify(NOPIN)); cfg.devices.dust.guard = true;
  const h = boot(cfg, NEW);
  job(h); h.advance(500); h.answer();
  h.send('M3'); h.answer();
  h.flip('dust', false); h.answer();
  for (let i = 0; i < 20; i++) { h.advance(500); h.answer(); }
  assert.deepStrictEqual(h.sent, []);
  assert.strictEqual(h.notices.length, 0);
});

test('outputs: an old switch through a controller output keeps working beside the new one', () => {
  const h = boot(BOTH, NEW);                    // dust on P0, pump on P1, as 0.3 saved them
  h.advance(500); h.answer();
  h.send('M64 P0'); h.answer(); h.advance(1000);
  assert.deepStrictEqual(h.sets(DUST), ['id=0&on=true']);
  assert.strictEqual(h.outs.dust.on, true, 'the new switch shows it too');
  h.flip('dust', false); h.answer(); h.advance(1500);
  assert.deepStrictEqual(h.sent, ['M65 P0'], 'and the old one is kept in step');
});

test('outputs: on an ncSender without them nothing changes, and the window is told', () => {
  const h = boot(BOTH);
  h.advance(500); h.answer();
  const st = h.ask({});
  assert.strictEqual(st.all.outputs, false);
  assert.strictEqual(st.output.registered, false);
  assert.strictEqual(st.output.command, null);
  h.send('M64 P0'); h.answer();
  assert.deepStrictEqual(h.sets(DUST), ['id=0&on=true']);
});

test('outputs: a host that throws from register or setState never stops the plugin', () => {
  const h = boot(NOPIN, NEW);
  h.sb.pluginContext.outputs.setState = () => { throw new Error('gone'); };
  h.advance(500); h.answer();
  h.send('M3'); h.answer();
  for (let i = 0; i < 6; i++) { h.advance(500); h.answer(); }
  assert.deepStrictEqual(h.sets(DUST), ['id=0&on=true']);
  const b = boot(NOPIN, { outputs: true });
  b.sb.pluginContext.outputs.register = () => { throw new Error('no'); };
  b.advance(500); b.answer();
  b.send('M3'); b.answer();
  assert.deepStrictEqual(b.sets(DUST), ['id=0&on=true']);
});

/* ---------- 0.5 beta: mist coolant and air assist ---------- */

const MIST = '192.168.1.52', AIR = '192.168.1.53';
const FOUR = (over) => ({ version: 2, devices: Object.assign({
  dust: Object.assign({}, CFG, { offDelaySec: 0 }),
  mist: Object.assign({}, CFG, { host: MIST, trigger: 'mist', offMode: 'now', offDelaySec: 0 }),
  air: Object.assign({}, CFG, { host: AIR, trigger: 'laser', offMode: 'now', offDelaySec: 0 })
}, over || {}) });
const LASER = { laserMode: true };

test('four devices: mist coolant and air assist start empty, with their own defaults', () => {
  const h = boot(BOTH);
  const mist = h.ask({}, 'mist'), air = h.ask({}, 'air');
  assert.strictEqual(mist.title, 'Mist coolant'); assert.strictEqual(air.title, 'Air assist');
  assert.strictEqual(mist.settings.host, ''); assert.strictEqual(air.settings.host, '');
  assert.strictEqual(mist.settings.trigger, 'mist'); assert.strictEqual(air.settings.trigger, 'laser');
  assert.strictEqual(mist.settings.offMode, 'now'); assert.strictEqual(air.settings.offMode, 'now');
  assert.strictEqual(mist.canTimer, true); assert.strictEqual(air.canTimer, true);
  // What 0.4 saved is untouched: the extractor still waits for the machine.
  assert.strictEqual(h.ask({}).settings.offMode, 'rest');
  assert.strictEqual(h.ask({}, 'pump').settings.offMode, 'rest');
  assert.strictEqual(h.ask({}).settings.startWaitSec, 0);
  h.send('M7'); h.send('M3', LASER);
  assert.deepStrictEqual(h.sets(MIST).concat(h.sets(AIR)), [], 'a device without an address does nothing');
});

test('mist coolant: on at M7, off right at M9 while the machine is still cutting', () => {
  const h = boot(FOUR());
  job(h); h.advance(500); h.answer();
  h.send('M3 S18000'); h.answer();
  assert.deepStrictEqual(h.sets(MIST), []);
  h.send('M7');
  assert.deepStrictEqual(h.sets(MIST), ['id=0&on=true']);
  h.answer();
  h.send('M9');
  h.advance(500);
  assert.deepStrictEqual(h.sets(MIST), ['id=0&on=true', 'id=0&on=false'], 'no waiting for the machine to rest');
  h.answer();
  // And on again for the next operation, in the same job.
  h.send('M7'); h.answer();
  assert.deepStrictEqual(h.sets(MIST), ['id=0&on=true', 'id=0&on=false', 'id=0&on=true']);
  assert.deepStrictEqual(h.sets(DUST), ['id=0&on=true'], 'the extractor is not touched by coolant codes');
});

test('mist coolant: "keep running afterwards" still applies, and a new M7 cancels the switch-off', () => {
  const h = boot(FOUR({ mist: Object.assign({}, CFG, { host: MIST, trigger: 'mist', offMode: 'now', offDelaySec: 3 }) }));
  job(h); h.advance(500); h.answer();
  h.send('M7'); h.answer();
  h.send('M9');
  h.advance(2500);
  assert.deepStrictEqual(h.sets(MIST), ['id=0&on=true']);
  h.advance(1000);
  assert.deepStrictEqual(h.sets(MIST), ['id=0&on=true', 'id=0&on=false']);
  h.answer();
  h.send('M7'); h.answer(); h.send('M9'); h.advance(1000); h.send('M7'); h.answer();
  h.advance(5000); h.answer();
  assert.strictEqual(h.sets(MIST).filter((q) => q === 'id=0&on=false').length, 1, 'the second off never went out');
});

test('"off right away" also holds for a stopped job, an alarm and a lost controller', () => {
  ['stopped', 'alarm', 'disconnect'].forEach((what) => {
    const h = boot(FOUR());
    job(h); h.advance(500); h.answer();
    h.send('M7'); h.answer();
    if (what === 'stopped') h.state.jobStatus = 'stopped';     // the machine is still "Run" for a moment
    if (what === 'alarm') h.state.machineStatus = 'Alarm';
    if (what === 'disconnect') h.state.connected = false;
    h.advance(1000);
    assert.deepStrictEqual(h.sets(MIST), ['id=0&on=true', 'id=0&on=false'], what);
  });
});

test('the extractor keeps waiting for the machine to rest, as before', () => {
  const h = boot(FOUR());
  job(h); h.advance(500); h.answer();
  h.send('M3'); h.answer(); h.send('M5');
  h.advance(5000); h.answer();
  assert.deepStrictEqual(h.sets(DUST), ['id=0&on=true'], 'still moving');
  h.state.machineStatus = 'Idle'; h.advance(2500);
  assert.deepStrictEqual(h.sets(DUST), ['id=0&on=true', 'id=0&on=false']);
});

test('laser trigger: air assist follows M3 / M4 only in laser mode; the spindle trigger only outside it', () => {
  let h = boot(FOUR());
  h.advance(500); h.answer();
  h.send('M4 S500', LASER);
  assert.deepStrictEqual(h.sets(AIR), ['id=0&on=true']);
  assert.deepStrictEqual(h.sets(DUST), [], 'the extractor does not start for the laser');
  h.answer();
  h.send('M5', LASER); h.advance(500);
  assert.deepStrictEqual(h.sets(AIR), ['id=0&on=true', 'id=0&on=false']);
  h = boot(FOUR());
  h.advance(500); h.answer();
  h.send('M3 S18000');
  assert.deepStrictEqual(h.sets(AIR), [], 'the air assist does not start for the spindle');
  assert.deepStrictEqual(h.sets(DUST), ['id=0&on=true']);
});

test('air assist can follow the coolant code a laser program sends instead (M8, off at M9)', () => {
  const h = boot(FOUR({ air: Object.assign({}, CFG, { host: AIR, trigger: 'flood', offMode: 'now', offDelaySec: 0 }) }));
  h.advance(500); h.answer();
  h.send('M8', LASER); h.answer();
  h.send('M9', LASER); h.advance(500);
  assert.deepStrictEqual(h.sets(AIR), ['id=0&on=true', 'id=0&on=false']);
});

test('start wait: a dwell is added after M7 so the mist arrives first, and only then', () => {
  const cfg = () => FOUR({ mist: Object.assign({}, CFG, { host: MIST, trigger: 'mist', offMode: 'now', offDelaySec: 0, startWaitSec: 2 }) });
  let h = boot(cfg());
  h.advance(500); h.answer();
  assert.deepStrictEqual(h.send('G1 X10 F500'), []);
  assert.deepStrictEqual(h.send('M3 S18000'), [], 'not for the spindle');
  assert.deepStrictEqual(h.send('M7'), ['G4 P2']);
  h.answer();
  assert.deepStrictEqual(h.send('M7'), [], 'it is running already: no second wait');
  assert.deepStrictEqual(h.send('M9'), []);
  h.advance(500); h.answer();
  assert.deepStrictEqual(h.send('N40 M07 (mist)'), ['G4 P2'], 'and again after it was off');
  // Never with the beam on, never in a Check run, never for a device that isn't set up.
  h = boot(cfg()); h.advance(500); h.answer();
  assert.deepStrictEqual(h.send('M7', LASER), []);
  h = boot(cfg()); h.advance(500); h.answer(); h.state.machineStatus = 'Check';
  assert.deepStrictEqual(h.send('M7'), []);
  h = boot(FOUR({ mist: Object.assign({}, CFG, { host: '', trigger: 'mist', startWaitSec: 2 }) })); h.advance(500); h.answer();
  assert.deepStrictEqual(h.send('M7'), []);
  // Not for a trigger that isn't coolant, whatever is saved.
  h = boot(Object.assign({}, CFG, { startWaitSec: 5 })); h.advance(500); h.answer();
  assert.deepStrictEqual(h.send('M3 S1000'), []);
  // Capped at 10 seconds.
  h = boot(FOUR({ mist: Object.assign({}, CFG, { host: MIST, trigger: 'mist', startWaitSec: 99 }) })); h.advance(500); h.answer();
  assert.deepStrictEqual(h.send('M7'), ['G4 P10']);
});

test('start wait: the dwell goes after the whole command, and other commands in the batch are kept in order', () => {
  const h = boot(FOUR({ mist: Object.assign({}, CFG, { host: MIST, trigger: 'mist', startWaitSec: 3 }) }));
  h.advance(500); h.answer();
  const mk = (c) => ({ command: c, isOriginal: true, displayCommand: null, meta: null });
  const cmds = [mk('G0 Z5'), mk('M7\nG1 X1 F100'), mk('G1 X2')];
  const out = h.sb.onBeforeCommand(cmds, { laserMode: false }, {});
  assert.deepStrictEqual(Array.from(out).map((c) => c.command), ['G0 Z5', 'M7\nG1 X1 F100', 'G4 P3', 'G1 X2']);
});

test('mist coolant and air assist: a switch in ncSender, the safety timer, and no two devices on one relay', () => {
  const h = boot(FOUR({ mist: Object.assign({}, CFG, { host: MIST, trigger: 'mist', offMode: 'now', watchdog: true }) }), NEW);
  h.advance(500); h.answer();
  assert.strictEqual(h.outs.mist.name, 'Mist Coolant');
  assert.strictEqual(h.outs.air.name, 'Air Assist');
  h.flip('mist', true);
  assert.deepStrictEqual(h.sets(MIST), [TIMED]);
  h.answer();
  h.flip('air', true); h.answer();
  assert.deepStrictEqual(h.sets(AIR), ['id=0&on=true']);
  const st = h.ask({ action: 'save', settings: { air: Object.assign({}, CFG, { host: MIST }) } }, 'air');
  assert.ok(/same Shelly relay/.test(st.saveError), st.saveError);
});

test('settings saved by 0.4 load unchanged', () => {
  const old = JSON.parse(JSON.stringify(BOTH));
  ['dust', 'pump'].forEach((k) => { delete old.devices[k].offMode; delete old.devices[k].startWaitSec; });
  old.devices.dust.watchdog = true; old.devices.pump.needed = 'pause';
  const h = boot(old);
  assert.strictEqual(h.ask({}).settings.watchdog, true);
  assert.strictEqual(h.ask({}).settings.offMode, 'rest');
  assert.strictEqual(h.ask({}, 'pump').settings.needed, 'pause');
  assert.strictEqual(h.ask({}, 'pump').settings.host, PUMP);
  // Saving one device keeps the others, old and new.
  h.ask({ action: 'save', settings: { mist: Object.assign({}, CFG, { host: MIST, trigger: 'mist', offMode: 'now' }) } }, 'mist');
  assert.strictEqual(h.stored.devices.dust.host, DUST);
  assert.strictEqual(h.stored.devices.pump.host, PUMP);
  assert.strictEqual(h.stored.devices.mist.host, MIST);
  assert.strictEqual(h.stored.devices.air.host, '');
});

/* ---------- 0.5.0: checks added before the stable release ---------- */

test('start wait: only the mist coolant device can add one; the air assist and the extractor never do', () => {
  const h = boot(FOUR({
    dust: Object.assign({}, CFG, { trigger: 'flood', startWaitSec: 5 }),
    air: Object.assign({}, CFG, { host: AIR, trigger: 'flood', offMode: 'now', startWaitSec: 5 })
  }));
  h.advance(500); h.answer();
  assert.strictEqual(h.ask({}, 'air').settings.startWaitSec, 0, 'a saved wait is dropped');
  assert.strictEqual(h.ask({}).settings.startWaitSec, 0);
  assert.strictEqual(h.ask({}, 'air').canWait, false);
  assert.strictEqual(h.ask({}, 'mist').canWait, true);
  assert.deepStrictEqual(h.send('M8'), [], 'no dwell: this could be a laser');
  assert.deepStrictEqual(h.sets(AIR), ['id=0&on=true'], 'it still switches on');
  // Saving one from the window is refused the same way.
  h.ask({ action: 'save', settings: { air: Object.assign({}, CFG, { host: AIR, trigger: 'flood', startWaitSec: 7 }) } }, 'air');
  assert.strictEqual(h.stored.devices.air.startWaitSec, 0);
});

test('start wait: even a wait that got past the settings check is not used by another device', () => {
  const h = boot(FOUR({ air: Object.assign({}, CFG, { host: AIR, trigger: 'flood', offMode: 'now' }) }));
  h.advance(500); h.answer();
  const air = Array.from(h.sb.devices).filter((d) => d.key === 'air')[0];
  assert.ok(air, 'the device list is reachable from the test');
  air.cfg.startWaitSec = 5;                      // as if a later change forgot the settings check
  assert.deepStrictEqual(h.send('M8'), []);
  assert.deepStrictEqual(h.sets(AIR), ['id=0&on=true']);
});

test('start wait: a command list that can not take a line loses the wait and nothing else', () => {
  const h = boot(FOUR({ mist: Object.assign({}, CFG, { host: MIST, trigger: 'mist', startWaitSec: 3 }) }));
  h.advance(500); h.answer();
  const mk = (c) => ({ command: c, isOriginal: true, displayCommand: null, meta: null });
  const cmds = Object.freeze([mk('M7'), mk('M3 S18000')]);
  let out;
  assert.doesNotThrow(() => { out = h.sb.onBeforeCommand(cmds, { laserMode: false }, {}); });
  assert.strictEqual(out, cmds);
  assert.strictEqual(out.length, 2);
  assert.deepStrictEqual(h.sets(MIST), ['id=0&on=true'], 'the mist still starts');
  assert.deepStrictEqual(h.sets(DUST), ['id=0&on=true'], 'and the line after it is still seen');
});

test('settings: junk in the new fields falls back to the safe value', () => {
  const junk = (v) => FOUR({ mist: Object.assign({}, CFG, { host: MIST, trigger: 'nonsense', offMode: v, startWaitSec: v }) });
  [-5, 'abc', null, {}, NaN, undefined].forEach((v) => {
    const s = boot(junk(v)).ask({}, 'mist').settings;
    assert.strictEqual(s.startWaitSec, 0, String(v));
    assert.strictEqual(s.offMode, 'now', 'the mist preset: ' + String(v));
    assert.strictEqual(s.trigger, 'mist');
  });
  assert.strictEqual(boot(Object.assign({}, CFG, { offMode: 'sideways' })).ask({}).settings.offMode, 'rest', 'the extractor keeps waiting for the machine');
});

test('laser trigger: nothing in a Check run, and a soft reset switches the air off', () => {
  let h = boot(FOUR());
  h.advance(500); h.answer();
  h.state.machineStatus = 'Check';
  h.send('M4 S500', LASER);
  assert.deepStrictEqual(h.sets(AIR), []);
  h = boot(FOUR());
  h.advance(500); h.answer();
  h.send('M4 S500', LASER); h.answer();
  h.send('\u0018', LASER); h.advance(500);
  assert.deepStrictEqual(h.sets(AIR), ['id=0&on=true', 'id=0&on=false']);
});

test('a whole milling job with all four devices set up: each follows its own code, nothing else is touched', () => {
  const h = boot(FOUR({
    pump: Object.assign({}, CFG, { host: PUMP, enabled: false }),
    mist: Object.assign({}, CFG, { host: MIST, trigger: 'mist', offMode: 'now', offDelaySec: 0, startWaitSec: 2 })
  }));
  h.advance(500); h.answer();
  h.ask({ action: 'on' }, 'pump'); h.answer();                 // the work is clamped by hand
  job(h); h.advance(500); h.answer();
  const added = [];
  ['G21 G90', 'M3 S18000', 'M7', 'G1 X50 F1200', 'G1 Y50', 'M9', 'G0 Z10', 'M7', 'G1 X0', 'M9', 'M5', 'M30'].forEach((line) => {
    added.push(...h.send(line)); h.advance(500); h.answer();
  });
  assert.deepStrictEqual(added, ['G4 P2', 'G4 P2'], 'one wait for each time the mist starts, nothing else added');
  assert.deepStrictEqual(h.sets(MIST), ['id=0&on=true', 'id=0&on=false', 'id=0&on=true', 'id=0&on=false']);
  assert.deepStrictEqual(h.sets(AIR), [], 'no laser: the air assist stays off');
  assert.deepStrictEqual(h.sets(PUMP), ['id=0&on=true'], 'the pump is never switched off by the job');
  assert.deepStrictEqual(h.sets(DUST), ['id=0&on=true'], 'the extractor waits for the machine');
  h.state.machineStatus = 'Idle'; h.state.jobStatus = 'completed';
  for (let i = 0; i < 8; i++) { h.advance(500); h.answer(); }
  assert.deepStrictEqual(h.sets(DUST), ['id=0&on=true', 'id=0&on=false']);
  assert.deepStrictEqual(h.sets(PUMP), ['id=0&on=true']);
  assert.deepStrictEqual(h.sent, [], 'nothing was sent to the controller behind the job');
  assert.strictEqual(h.notices.length, 0);
});

test('a whole laser job: the air assist follows the beam, the spindle devices stay off, no line is added', () => {
  const h = boot(FOUR({ mist: Object.assign({}, CFG, { host: MIST, trigger: 'mist', offMode: 'now', startWaitSec: 3 }) }));
  h.advance(500); h.answer();
  job(h); h.advance(500); h.answer();
  const added = [];
  ['G21 G90', 'M4 S0', 'M7', 'G1 X50 S400 F3000', 'M9', 'M5', 'M2'].forEach((line) => { added.push(...h.send(line, LASER)); h.advance(500); h.answer(); });
  assert.deepStrictEqual(added, [], 'never a dwell with the beam on');
  assert.deepStrictEqual(h.sets(AIR), ['id=0&on=true', 'id=0&on=false']);
  assert.deepStrictEqual(h.sets(DUST), []);
  assert.deepStrictEqual(h.sent, []);
});

/* ---------- 0.7: what the relay can carry, and what runs through it ---------- */

// A Shelly 1PM Mini Gen3: 8 A, and it measures its load.
const PM_MINI = { name: null, id: 'shelly1pmminig3-aabbcc', model: 'S3SW-001P8EU', gen: 3, app: 'Mini1PMG3', auth_en: false };
// Let time pass with every Shelly answering whatever it is asked.
const live = (h, ms) => { for (let t = 0; t < ms; t += 500) { h.advance(500); h.answer(); } };
const infoAsked = (h) => h.requests.filter((r) => r.url.indexOf('GetDeviceInfo') >= 0).map((r) => r.url);
const titles = (h) => h.notices.map((n) => n.title);
// The dust extractor on a metering 8 A relay, switched on by hand.
function metered(saved, key, host) {
  const h = boot(saved || CFG);
  h.info[host || DUST] = PM_MINI;
  h.ask({ action: 'on' }, key || 'dust'); h.answer();
  live(h, 3000);
  return h;
}

test('relay limits come from the model number, and a model not known here claims nothing', () => {
  const h = boot(CFG);
  const lim = (info) => JSON.parse(JSON.stringify(h.call('relayLimit', info)));
  [['S3SW-001X16EU', 16], ['S3SW-001P16EU', 16], ['S3SW-001X8EU', 8], ['S3SW-001P8EU', 8],
    ['S4SW-001X16EU', 16], ['S4SW-001P16EU', 16], ['S4SW-001X8EU', 8], ['S4SW-001P8EU', 8],
    ['SNSW-001X16EU', 16], ['SNSW-001P16EU', 16], ['SNSW-001X8EU', 8], ['SNSW-001X15UL', 15], ['SNSW-001P15UL', 15],
    ['s3sw-001x8eu', 8]
  ].forEach(([model, amps]) => assert.deepStrictEqual(lim({ model }), { amps, total: null }, model));
  // two channels: 10 A on each, 16 A together
  ['S3SW-002P16EU', 'S4SW-002P16EU', 'SNSW-002P16EU', 'SNSW-102P16EU'].forEach((model) => assert.deepStrictEqual(lim({ model }), { amps: 10, total: 16 }, model));
  // the 25 A relay with Shelly inside, by its model or by its own name
  assert.deepStrictEqual(lim({ model: 'S3PB-000001' }), { amps: 25, total: null });
  assert.deepStrictEqual(lim({ model: '', id: 'ogemray25arelaypbs-a1b2c3' }), { amps: 25, total: null });
  assert.deepStrictEqual(lim({ model: 'whatever', app: 'Ogemray25A' }), { amps: 25, total: null });
  // anything else: no number is made up
  ['S3PL-00112EU', 'SPSW-201XE16EU', 'SNSW-002P15UL', 'S3SW-001X99EU', 'XS3SW-001X16EU', 'S3SW-001X16EUX', 'S3SW-003P16EU', '', 'SHSW-1']
    .forEach((model) => assert.strictEqual(lim({ model }), null, model));
  [null, undefined, 'S3SW-001X16EU', 7, {}].forEach((info) => assert.strictEqual(lim(info), null));
});

test('each Shelly is asked once what it is, and again only at a new address', () => {
  const h = boot(CFG);
  h.ask(); h.answer(true);
  assert.deepStrictEqual(infoAsked(h), ['http://192.168.1.50/rpc/Shelly.GetDeviceInfo'], 'asked after the first status it answered');
  assert.strictEqual(h.ask().limit, null, 'nothing is claimed before it has answered');
  h.answer();
  let st = h.ask();
  assert.deepStrictEqual(st.limit, { amps: 16, total: null });
  assert.deepStrictEqual(st.device, { model: 'S3SW-001X16EU', app: 'S1G3', name: '' });
  live(h, 120000);
  assert.strictEqual(infoAsked(h).length, 1, 'never asked again while the address stays');
  // another address is another relay
  h.info['10.0.0.9'] = PM_MINI;
  h.ask({ action: 'save', settings: Object.assign({}, CFG, { host: '10.0.0.9' }) });
  st = h.ask();
  assert.strictEqual(st.limit, null);
  assert.strictEqual(st.device, null);
  live(h, 15000);
  st = h.ask();
  assert.deepStrictEqual(st.limit, { amps: 8, total: null });
  assert.deepStrictEqual(infoAsked(h), ['http://192.168.1.50/rpc/Shelly.GetDeviceInfo', 'http://10.0.0.9/rpc/Shelly.GetDeviceInfo']);
  // asking what it is never switches anything
  assert.deepStrictEqual(h.sets(), []);
});

test('a Shelly that does not say what it is is asked again a minute later, not at every look', () => {
  const h = boot(CFG);
  const mute = (ms) => { for (let t = 0; t < ms; t += 500) {
    h.advance(500);
    h.requests.filter((r) => !r.answered && r.url.indexOf('GetDeviceInfo') >= 0).forEach((r) => { r.answered = true; r.done({ ok: false, status: 0, body: '', error: 'timeout' }); });
    h.answer(true);
  } };
  h.ask(); mute(50000);
  assert.strictEqual(infoAsked(h).length, 1);
  mute(30000);
  assert.strictEqual(infoAsked(h).length, 2);
  assert.strictEqual(h.ask().limit, null);
  assert.strictEqual(h.ask().relay.output, true, 'the relay itself is read as before');
  assert.deepStrictEqual(h.notices, []);
  // a device without an address is never asked anything
  const none = boot(null); none.ask(); none.advance(60000);
  assert.deepStrictEqual(none.requests, []);
});

test('a start-up surge is not reported: only a load that stays close to the limit', () => {
  const h = metered();
  h.power[DUST] = { current: 31.5, apower: 6900 };      // a motor starting
  live(h, 10000);
  h.power[DUST] = { current: 5.1, apower: 1150 };       // ... and running
  live(h, 120000);
  assert.deepStrictEqual(h.notices, []);
  const st = h.ask();
  assert.strictEqual(st.load, 'ok');
  assert.strictEqual(st.relay.amps, 5.1);
  assert.strictEqual(st.relay.watts, 1150);
  assert.ok(st.relay.peak >= 5.1);
});

test('close to the limit: told once, with the figures, and nothing is switched', () => {
  const h = metered();
  h.power[DUST] = { current: 7, apower: 1600 };         // 8 A relay: 80 % is 6.4 A
  live(h, 9000);
  assert.deepStrictEqual(h.notices, [], 'not in the first seconds');
  live(h, 40000);
  assert.deepStrictEqual(titles(h), ["The dust extractor is close to its relay's limit"]);
  assert.deepStrictEqual(Object.assign({}, h.notices[0].details), { Drawing: '7 A', 'Relay limit': '8 A', Shelly: DUST });
  assert.ok(/7 A/.test(h.notices[0].message) && /8 A/.test(h.notices[0].message) && /contactor/.test(h.notices[0].message));
  live(h, 300000);
  assert.strictEqual(h.notices.length, 1, 'once per run');
  const st = h.ask();
  assert.strictEqual(st.load, 'near');
  assert.ok(/close to the relay's limit/.test(st.recent[0].why));
  assert.deepStrictEqual(h.sets(), ['id=0&on=true'], 'the relay is left alone');
  assert.deepStrictEqual(h.sent, [], 'and so is the machine');
});

test('over the limit: a stronger notice, again once, and after a restart once more', () => {
  const h = metered();
  h.power[DUST] = { current: 7.2 }; live(h, 40000);
  h.power[DUST] = { current: 9.46 }; live(h, 9000);
  assert.strictEqual(h.notices.length, 1);
  live(h, 40000);
  assert.deepStrictEqual(titles(h), ["The dust extractor is close to its relay's limit", 'The dust extractor draws more than its relay can switch']);
  assert.strictEqual(h.notices[1].details.Drawing, '9.5 A');
  assert.ok(/weld shut/.test(h.notices[1].message));
  assert.strictEqual(h.ask().load, 'over');
  h.power[DUST] = { current: 7.2 }; live(h, 120000);
  assert.strictEqual(h.notices.length, 2, 'falling back to "close" is not news');
  // off, and on again: a new run is told again, and straight to the point
  h.ask({ action: 'off' }); h.answer(); live(h, 5000);
  assert.strictEqual(h.ask().load, null);
  assert.strictEqual(h.ask().relay.peak, null);
  h.power[DUST] = { current: 9.46 };
  h.ask({ action: 'on' }); h.answer(); live(h, 60000);
  assert.deepStrictEqual(titles(h).slice(2), ['The dust extractor draws more than its relay can switch']);
  assert.deepStrictEqual(h.sets(), ['id=0&on=true', 'id=0&on=false', 'id=0&on=true']);
  assert.deepStrictEqual(h.sent, []);
});

test('an overloaded vacuum pump is reported, never switched off, and the job is not paused for it', () => {
  const h = metered(Object.assign({}, BOTH, { devices: Object.assign({}, BOTH.devices, { pump: Object.assign({}, BOTH.devices.pump, { guard: true, panelPin: -1 }), dust: Object.assign({}, BOTH.devices.dust, { panelPin: -1 }) }) }), 'pump', PUMP);
  h.state.jobStatus = 'running'; h.state.machineStatus = 'Run';
  h.power[PUMP] = { current: 12.3 };
  live(h, 120000);
  assert.deepStrictEqual(titles(h), ['The vacuum pump draws more than its relay can switch']);
  assert.deepStrictEqual(h.sets(PUMP), ['id=0&on=true'], 'the pump keeps holding the work');
  assert.deepStrictEqual(h.sent, [], 'no feed hold');
  assert.strictEqual(h.ask({}, 'pump').relay.output, true);
});

test('no figure, no claim: a relay that does not measure, and a model not known here', () => {
  // an ordinary Shelly 1 Gen3: limit known, load not
  let h = boot(CFG);
  h.ask({ action: 'on' }); h.answer(); live(h, 120000);
  let st = h.ask();
  assert.deepStrictEqual(st.limit, { amps: 16, total: null });
  assert.strictEqual(st.relay.amps, null);
  assert.strictEqual(st.relay.watts, null);
  assert.strictEqual(st.load, null);
  // power but no current: the watts are shown, nothing is compared
  h.power[DUST] = { apower: 5000 }; live(h, 60000);
  st = h.ask();
  assert.strictEqual(st.relay.watts, 5000);
  assert.strictEqual(st.load, null);
  assert.deepStrictEqual(h.notices, []);
  // a plug whose limit is not known here: the amps are shown, no warning is invented
  h = boot(CFG);
  h.info[DUST] = { id: 'shellyplugsg3-aabbcc', model: 'S3PL-00112EU', gen: 3, app: 'PlugSG3', auth_en: false };
  h.power[DUST] = { current: 40 };
  h.ask({ action: 'on' }); h.answer(); live(h, 120000);
  st = h.ask();
  assert.strictEqual(st.limit, null);
  assert.strictEqual(st.relay.amps, 40);
  assert.strictEqual(st.load, null);
  assert.deepStrictEqual(h.notices, []);
  // nonsense in the status is ignored
  h.power[DUST] = { current: 'lots', apower: null, errors: 'overpower' }; live(h, 30000);
  st = h.ask();
  assert.strictEqual(st.relay.amps, null);
  assert.deepStrictEqual(st.relay.faults, []);
  assert.deepStrictEqual(h.notices, []);
});

test("the Shelly's own protection is passed on: once per fault, and again if it comes back", () => {
  const h = metered();
  h.power[DUST] = { current: 3, errors: ['overtemp'] };
  live(h, 30000);
  assert.deepStrictEqual(titles(h), ['The Shelly of the dust extractor reports a fault']);
  assert.ok(/it is too hot/.test(h.notices[0].message));
  assert.strictEqual(h.notices[0].details.Fault, 'overtemp');
  assert.deepStrictEqual(h.ask().relay.faults, ['overtemp']);
  assert.ok(/reports a fault: it is too hot/.test(h.ask().recent[0].why));
  live(h, 120000);
  assert.strictEqual(h.notices.length, 1);
  h.power[DUST] = { current: 3 }; live(h, 30000);
  assert.deepStrictEqual(h.ask().relay.faults, []);
  h.power[DUST] = { current: 3, errors: ['overpower', 'something_new'] }; live(h, 30000);
  assert.strictEqual(h.notices.length, 2);
  assert.ok(/too much power runs through it, and something_new/.test(h.notices[1].message), 'a fault not known here is passed on as it is');
  assert.deepStrictEqual(h.sets(), ['id=0&on=true']);
  assert.deepStrictEqual(h.sent, []);
});

test("the relay's own temperature is passed on as it is: no threshold is made up for it", () => {
  const h = boot(CFG);
  h.power[DUST] = { temperature: { tC: 41.3, tF: 106.3 } };
  h.ask(); h.answer(false); live(h, 12000);
  let st = h.ask();
  assert.strictEqual(st.relay.tempC, 41.3);
  assert.strictEqual(st.relay.tempF, 106.3);
  h.power[DUST] = { temperature: { tC: 96, tF: 204.8 } }; live(h, 120000);
  assert.strictEqual(h.ask().relay.tempC, 96);
  assert.deepStrictEqual(h.notices, [], 'a hot relay is reported when the Shelly itself reports a fault, not by a guess here');
  assert.deepStrictEqual(h.sets(), []);
  ['hot', null, { tC: 'x' }, 7].forEach((temperature) => { h.power[DUST] = { temperature }; live(h, 12000); assert.strictEqual(h.ask().relay.tempC, null); });
});

test('a Shelly that stops answering takes its figures with it', () => {
  const h = metered();
  h.power[DUST] = { current: 7, apower: 1600, temperature: { tC: 50, tF: 122 } }; live(h, 12000);
  assert.strictEqual(h.ask().relay.amps, 7);
  assert.strictEqual(h.ask().relay.tempC, 50);
  for (let t = 0; t < 30000; t += 500) { h.advance(500); h.fail(); }
  const st = h.ask();
  assert.strictEqual(st.relay.reachable, false);
  assert.strictEqual(st.relay.amps, null);
  assert.strictEqual(st.relay.tempC, null);
  assert.strictEqual(st.load, null);
  assert.ok(!titles(h).some((t) => /limit|draws more/.test(t)), 'a stale figure is never reported');
});

test('the amps notice is remembered per address, and never decides whether a device works', () => {
  const h = boot(null);
  // the window saves a new address before the notice was confirmed: kept as not confirmed
  h.ask({ action: 'save', settings: Object.assign({}, CFG, { host: '10.0.0.7', ackHost: '' }) });
  assert.strictEqual(h.stored.devices.dust.ackHost, '');
  assert.strictEqual(h.ask().settings.ackHost, '');
  h.ask({ action: 'on' }); h.answer();
  assert.deepStrictEqual(h.sets(), ['id=0&on=true'], 'the relay switches all the same');
  // confirmed
  h.ask({ action: 'save', settings: Object.assign({}, CFG, { host: '10.0.0.7', ackHost: '10.0.0.7' }) });
  assert.strictEqual(h.stored.devices.dust.ackHost, '10.0.0.7');
  // a new address keeps the old confirmation, so the window can tell it has to ask again
  h.ask({ action: 'save', settings: Object.assign({}, CFG, { host: '10.0.0.8', ackHost: '10.0.0.7' }) });
  assert.strictEqual(h.stored.devices.dust.ackHost, '10.0.0.7');
  assert.strictEqual(h.stored.devices.dust.host, '10.0.0.8');
  // saved without the field (an older window, a script): the address counts as confirmed
  h.ask({ action: 'save', settings: Object.assign({}, CFG, { host: '10.0.0.9' }) });
  assert.strictEqual(h.stored.devices.dust.ackHost, '10.0.0.9');
  // nonsense is dropped
  h.ask({ action: 'save', settings: Object.assign({}, CFG, { host: '10.0.0.9', ackHost: 'not an address!' }) });
  assert.strictEqual(h.stored.devices.dust.ackHost, '');
  // settings from 0.6 and earlier: every address already in use is confirmed, an empty tab is not
  const old = boot(BOTH);
  assert.strictEqual(old.ask().settings.ackHost, DUST);
  assert.strictEqual(old.ask({}, 'pump').settings.ackHost, PUMP);
  assert.strictEqual(old.ask({}, 'mist').settings.ackHost, '');
});

/* The window (config.html). It is only checked here as text; how it looks is checked in a browser. */
const WINDOW = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'config.html'), 'utf8');
const WINDOW_STYLE = WINDOW.slice(WINDOW.indexOf('<style>'), WINDOW.indexOf('</style>'));
const WINDOW_SCRIPT = (WINDOW.match(/<script>([\s\S]*?)<\/script>/) || [])[1] || '';

test('the window script is valid and never calls pluginContext.log()', () => {
  assert.ok(WINDOW_SCRIPT.length > 1000, 'config.html has its script');
  assert.doesNotThrow(() => new vm.Script(WINDOW_SCRIPT), 'the script parses');
  assert.ok(!/pluginContext\s*\.\s*log\s*\(/.test(WINDOW), 'no pluginContext.log()');
});

test('every device has its own moving picture', () => {
  const h = boot(CFG);
  const order = h.ask().all.order;
  assert.deepStrictEqual(order, ['dust', 'pump', 'mist', 'air']);
  const block = WINDOW_SCRIPT.slice(WINDOW_SCRIPT.indexOf('var SCENES = {'), WINDOW_SCRIPT.indexOf('function renderScene'));
  const drawn = (block.match(/^    (\w+): function \(\) \{/gm) || []).map((m) => m.trim().split(':')[0]);
  assert.deepStrictEqual(drawn.slice().sort(), order.slice().sort(), 'one picture per device, no more, no fewer');
});

test('the pictures always move, and only the state card says whether a device runs', () => {
  // Asked for by the owner: the picture shows what a device does and never waits for the relay.
  assert.ok(/renderScene\(cur\);/.test(WINDOW_SCRIPT), 'the picture is drawn for the open tab, whatever its relay does');
  assert.ok(!/\.sde-scene\.on\b|\.sde-scene:not\(/.test(WINDOW_STYLE), 'no off-look and no on-only motion is left behind');
  const moving = WINDOW_STYLE.split('\n').filter((l) => /animation\s*:/.test(l) && /^\s*\.sde-scene /.test(l));
  assert.ok(moving.length >= 10, 'the pictures have their animations');
  // So the state has to be right where it is shown: on-and-settled only for a Shelly that answered with its relay on.
  const stateOf = WINDOW_SCRIPT.slice(WINDOW_SCRIPT.indexOf('function stateOf(key) {'), WINDOW_SCRIPT.indexOf('/* ---------- the device in motion'));
  const settledOn = stateOf.split('\n').filter((l) => /on: true/.test(l) && /pending: false/.test(l));
  assert.strictEqual(settledOn.length, 1);
  assert.ok(/^\s*if \(r\.output === true\) return \{ dot: ' on', head: 'Running'/.test(settledOn[0]), 'only a reported "on" reads Running');
  const order = ['!d.settings.host', 'r.switching === true', 'r.switching === false', 'r.reachable === false', 'r.output === true'].map((t) => stateOf.indexOf(t));
  assert.ok(order.every((n, i) => n > 0 && (i === 0 || n > order[i - 1])), 'no address, switching and unreachable are all ruled out first');
});

test('Close is in the bottom bar next to Save, and stays there on every view', () => {
  const head = WINDOW.slice(WINDOW.indexOf('<div class="sde-head">'), WINDOW.indexOf('<div class="sde-tabs"'));
  const foot = WINDOW.slice(WINDOW.indexOf('<div class="sde-foot"'), WINDOW.indexOf('<script>'));
  assert.ok(!/<button/.test(head), 'no button at the top');
  assert.ok(/<div class="sde-foot" id="sde-foot">/.test(foot), 'the bottom bar is not hidden to begin with');
  assert.ok(foot.indexOf('id="sde-close"') > 0 && foot.indexOf('id="sde-close"') < foot.indexOf('id="sde-save"'), 'Close, then Save');
  assert.ok(/\.sde-foot \{[^}]*justify-content: flex-end;/.test(WINDOW_STYLE) && !/#sde-close \{[^}]*margin-(right|left): auto/.test(WINDOW_STYLE), 'both at the right, nothing pushes Close away from Save');
  assert.strictEqual((WINDOW.match(/id="sde-close"/g) || []).length, 1);
  assert.ok(!/\$\('sde-foot'\)\.hidden/.test(WINDOW_SCRIPT), 'no view hides the bar, so the window can always be closed');
  assert.ok(/\$\('sde-close'\)\.addEventListener\('click', function \(\) \{ window\.postMessage\(\{ type: 'close-plugin-dialog' \}, '\*'\); \}\);/.test(WINDOW_SCRIPT), 'it closes the way ncSender expects');
});

test('the window floats with a small even margin and takes the rest of the screen, with a layout for every width and height', () => {
  const host = (WINDOW_STYLE.match(/\.plugin-dialog-container \{[^}]*\}/) || [''])[0];
  ['--sde-gap: clamp(8px, 3vmin, 40px)', 'width: calc(100vw - 2 * var(--sde-gap)) !important', 'height: calc(100vh - 2 * var(--sde-gap)) !important', 'height: calc(100dvh - 2 * var(--sde-gap)) !important', 'max-height: none !important', 'min-width: 0 !important']
    .forEach((d) => assert.ok(host.indexOf(d) > 0, "ncSender's dialog gets " + d));
  assert.ok(!/border-radius|box-shadow/.test(host), "ncSender's rounded corners and shadow are left alone, so it reads as a floating window");
  const frame = WINDOW_STYLE.slice(WINDOW_STYLE.indexOf('  .sde {'), WINDOW_STYLE.indexOf('.sde *,'));
  assert.ok(/width: 100%; flex: 1 1 auto; min-height: 0;/.test(frame), 'the plugin fills that dialog');
  assert.ok(!/max-width|max-height|\d{3,}px/.test(frame), 'no fixed size and no cap is left on the frame');
  assert.ok(/\.plugin-dialog-content \{[^}]*overflow: hidden !important/.test(WINDOW_STYLE), 'one scrollbar, not two');
  assert.ok(/\.sde-cards \{ columns: 4 400px;/.test(WINDOW_STYLE), 'as many columns of settings as fit');
  ['(max-width: 819px), (orientation: portrait)', '(max-width: 660px)', '(max-width: 599px)', '(max-width: 380px)', '(max-height: 800px)', '(max-height: 520px)']
    .forEach((q) => assert.ok(WINDOW_STYLE.indexOf('@media ' + q) > 0, 'a layout for ' + q));
  assert.ok(/@container \(max-width: 560px\) \{ \.sde-two \{ grid-template-columns: 1fr; \}/.test(WINDOW_STYLE), 'paired fields stack in a narrow card');
  assert.ok(!/user-scalable\s*=\s*no|maximum-scale/.test(WINDOW), 'zooming is never blocked');
});

test('a new Shelly address is saved only after the amps notice was confirmed', () => {
  const save = WINDOW_SCRIPT.slice(WINDOW_SCRIPT.indexOf("$('sde-save').addEventListener('click'"), WINDOW_SCRIPT.indexOf('function doSave()'));
  assert.ok(/forms\[key\]\.host && forms\[key\]\.host !== forms\[key\]\.ackHost/.test(save), 'asked for every address that differs from the confirmed one');
  assert.ok(/if \(need\.length\) \{\s*asking = need;[^}]*show\('ack'\);[^}]*return;\s*\}\s*doSave\(\);/.test(save), 'the save does not go out while the notice is up');
  assert.ok(/\$\('sde-ack-ok'\)[\s\S]*?forms\[key\]\.ackHost = forms\[key\]\.host;[\s\S]*?doSave\(\);/.test(save), 'confirming records the address, then saves');
  const back = save.slice(save.indexOf("$('sde-ack-back')"), save.indexOf("$('sde-ack-ok')"));
  assert.ok(back.length > 20 && !/doSave|ackHost/.test(back), 'Go back saves nothing and confirms nothing');
  assert.strictEqual((WINDOW_SCRIPT.match(/doSave\(\)/g) || []).length, 3, 'only Save and the confirmation can save (plus the function itself)');
  assert.ok(/show\(asking \? 'ack' : 'main'\)/.test(WINDOW_SCRIPT), 'a status refresh does not take the notice away');
  const notice = WINDOW.slice(WINDOW.indexOf('data-view="ack"'), WINDOW.indexOf('data-view="main"'));
  ['Check the amps before you connect a machine', '120 V (USA, Canada)', 'contactor', 'electrician', 'rating plate'].forEach((t) => assert.ok(notice.indexOf(t) > 0, 'the notice says: ' + t));
});

test('the limit reminder is always under the address and never invents a number', () => {
  assert.ok(/<span class="sde-limit" id="sde-limit"><\/span>/.test(WINDOW), 'always in the address card');
  assert.ok(!/\$\('sde-limit'\)\.hidden/.test(WINDOW_SCRIPT), 'nothing hides it');
  const fn = WINDOW_SCRIPT.slice(WINDOW_SCRIPT.indexOf('function limitFor('), WINDOW_SCRIPT.indexOf('/** In the state card'));
  assert.ok(/t\.host === hostName/.test(fn) && /hostName === d\.settings\.host/.test(fn), 'a limit is only shown for the very address it was read from');
  assert.ok(/found\.known && found\.limit\)/.test(fn) && /doesn't know this model's limit/.test(fn) && /A Shelly 1 switches up to 16 A, a Mini 8 A/.test(fn), 'known, not known, and not asked yet each have their own words');
  assert.ok(!/<a\s/i.test(WINDOW), 'no link in the window: a click must never navigate ncSender away');
});

test('less motion is respected, and the pictures need nothing from the internet', () => {
  assert.ok(/@media \(prefers-reduced-motion: reduce\) \{ \.sde-scene \* \{ animation: none !important;/.test(WINDOW_STYLE), 'still pictures for someone who asked for less motion');
  const block = WINDOW_SCRIPT.slice(WINDOW_SCRIPT.indexOf('var SCENES = {'), WINDOW_SCRIPT.indexOf('function renderScene'));
  assert.ok(!/https?:\/\/(?!www\.w3\.org\/2000\/svg)/.test(block), 'drawn in the window itself: no picture is loaded from a server');
  assert.ok(!/<(img|image|script|iframe|link)\b/i.test(block), 'no outside files');
});

test('the picture is decoration only: it has no control and is hidden from screen readers', () => {
  assert.ok(/<div class="sde-scene" id="sde-scene" aria-hidden="true">/.test(WINDOW), 'aria-hidden');
  const block = WINDOW_SCRIPT.slice(WINDOW_SCRIPT.indexOf('var SCENES = {'), WINDOW_SCRIPT.indexOf('function renderScene'));
  assert.ok(!/<(button|a|input|select)\b|onclick|addEventListener/i.test(block), 'nothing in a picture can be clicked, so it can never switch a device');
});

let failed = 0;
tests.forEach((t) => {
  try { t.fn(); console.log('ok   ' + t.name); }
  catch (e) { failed++; console.log('FAIL ' + t.name + '\n     ' + String(e && e.stack || e).split('\n').slice(0, 4).join('\n     ')); }
});
console.log(failed ? failed + ' of ' + tests.length + ' failed' : 'all ' + tests.length + ' passed');
process.exit(failed ? 1 : 0);
