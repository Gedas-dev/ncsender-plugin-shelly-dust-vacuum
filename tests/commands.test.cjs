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
  // Francis's Wireless I/O board, through ncSender's Wireless USB (pluginContext.dongle). It reports its
  // outputs in a status line; a switch shows in the next report (here: at once, unless it is "deaf").
  h.xio = { present: true, linked: true, outs: [0, 0, 0, 0], dr: 0, deaf: false, sends: [], message: null };
  if (opts.xio) pluginContext.dongle = {
    send: (name, payload) => {
      h.xio.sends.push(name + ' ' + payload);
      const m = /^out (\d) ([01])$/.exec(payload);
      if (name === 'xio' && m && h.xio.linked && !h.xio.deaf) h.xio.outs[+m[1]] = +m[2];
    },
    getDevices: () => !h.xio.present ? [] : [{ name: 'xio', connected: h.xio.linked, lastSeenMs: h.xio.linked ? 300 : 60000,
      lastMessage: h.xio.message !== null ? h.xio.message : 'status in0=0 in1=0 ' + h.xio.outs.map((v, n) => 'out' + n + '=' + v).join(' ') + (h.xio.dr ? ' dr=' + h.xio.dr.toString(16) : '') }],
    supportsWait: true
  };
  h.xioSends = () => h.xio.sends.filter((x) => /^xio out /.test(x)).map((x) => x.slice(4));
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
    key = key || req.device || opts.key || 'dust';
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
  h.ver = {};              // the firmware version it reports
  h.offer = {};            // the stable version Shelly offers it, if any
  h.initial = {};          // what its relay does at power-up ('off' unless set)
  h.updates = [];          // every Shelly.Update asked for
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
      else if (r.url.indexOf('GetDeviceInfo') >= 0) {
        const info = Object.assign({}, h.info[at] || { name: null, id: 'shelly1g3-aabbcc', model: 'S3SW-001X16EU', gen: 3, app: 'S1G3', auth_en: false });
        if (h.ver[at]) info.ver = h.ver[at];
        r.done({ ok: true, status: 200, body: JSON.stringify(info), error: null });
      }
      // Firmware: what Shelly offers, what the relay does at power-up, and an update.
      else if (r.url.indexOf('Shelly.CheckForUpdate') >= 0) {
        const v = h.offer[at];
        r.done({ ok: true, status: 200, body: JSON.stringify(v ? { stable: { version: v, build_id: 'x' } } : {}), error: null });
      }
      else if (r.url.indexOf('Switch.GetConfig') >= 0) r.done({ ok: true, status: 200, body: JSON.stringify({ id: 0, name: null, initial_state: h.initial[at] || 'off' }), error: null });
      else if (r.url.indexOf('Shelly.Update') >= 0) { h.updates.push(r.url); r.done({ ok: true, status: 200, body: 'null', error: null }); }
      else r.answered = false;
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
// Settings as they load: the amps notice counted as confirmed for an address in use, and the 0.10 fields at their defaults (a Shelly).
const ACK = (s) => Object.assign({}, s, { ackHost: s.host, via: 'shelly', out: 0, ackOut: -1, pin: 0, ackPin: -1 });
// A line of the running program, the way ncSender hands it over.
const JOB = (line, more) => Object.assign({ jobRunning: true, sourceId: 'job', lineNumber: line }, more || {});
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
  assert.deepStrictEqual(h.stored.devices.dust, { host: '10.0.0.7', channel: 1, enabled: true, trigger: 'spindle', offDelaySec: 600, notify: false, panelPin: -1, watchdog: false, guard: false, needed: 'no', offMode: 'rest', startWaitSec: 0, ackHost: '10.0.0.7', via: 'shelly', out: 0, ackOut: -1, pin: 0, ackPin: -1 });
  assert.deepStrictEqual(h.stored.devices.pump, { host: '', channel: 0, enabled: false, trigger: 'spindle', offDelaySec: 5, notify: true, panelPin: -1, watchdog: false, guard: false, needed: 'no', offMode: 'rest', startWaitSec: 0, ackHost: '', via: 'shelly', out: 0, ackOut: -1, pin: 0, ackPin: -1 });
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
  // A reading the host never answers is given up after 8 s and asked again at the idle pace: never faster, and never stuck.
  assert.ok(closed >= 5 && closed <= 7, 'about one reading per 10 s even when nothing answers: ' + closed);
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
  h.state.machineStatus = 'Idle'; for (let i = 0; i < 40; i++) { h.advance(500); h.answer(); }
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
    h.send('M5', JOB(5)); h.send('M0', JOB(6));   // the program has passed its stop code, and then stands still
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
  assert.deepStrictEqual(all.devices.pump.settings, { host: '', channel: 0, enabled: false, trigger: 'spindle', offDelaySec: 5, notify: true, panelPin: -1, watchdog: false, guard: false, needed: 'no', offMode: 'rest', startWaitSec: 0, ackHost: '', via: 'shelly', out: 0, ackOut: -1, pin: 0, ackPin: -1 });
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
  ['S3PL-00112UK', 'SPSW-201XE16EU', 'SNSW-002P15UL', 'S3SW-001X99EU', 'XS3SW-001X16EU', 'S3SW-001X16EUX', 'S3SW-003P16EU', '', 'SHSW-1']
    .forEach((model) => assert.strictEqual(lim({ model }), null, model));
  [null, undefined, 'S3SW-001X16EU', 7, {}].forEach((info) => assert.strictEqual(lim(info), null));
});

// What a screen in the shop gets when it asks for the meter.
const meterOf = (h, extra) => JSON.parse(vm.runInContext('JSON.stringify(onRequest(' + JSON.stringify(Object.assign({ action: 'meter' }, extra || {})) + '))', h.sb));

test('meter: one flat line per device that has an address, in the window order, and nothing else', () => {
  const h = boot(BOTH);
  let m = meterOf(h);
  assert.deepStrictEqual(Object.keys(m), ['meter', 'devices']);
  assert.strictEqual(m.meter, 1);
  assert.deepStrictEqual(m.devices.map((d) => d.key), ['dust', 'pump'], 'mist and air have no address');
  // not asked yet: nothing is known, nothing is made up
  m.devices.forEach((d) => assert.deepStrictEqual(d, { key: d.key, on: null, reach: null, busy: false, amps: null, watts: null, limit: null, load: null }));
  h.answer();
  m = meterOf(h);
  assert.deepStrictEqual(m.devices.map((d) => [d.key, d.on, d.reach]), [['dust', false, true], ['pump', false, true]]);
  // flat: a small board reads it without a JSON library
  m.devices.forEach((d) => Object.keys(d).forEach((k) => assert.ok(d[k] === null || typeof d[k] !== 'object', k + ' is not flat')));
  assert.deepStrictEqual(h.sets(), [], 'asking switches nothing');
  assert.deepStrictEqual(h.sent, []);
  assert.deepStrictEqual(h.notices, []);
  // nothing set up: an empty list
  assert.deepStrictEqual(meterOf(boot(null)), { meter: 1, devices: [] });
});

test('meter: the amps, the limit and the load of a metering relay, and none of it once it is off', () => {
  const h = metered();
  h.power[DUST] = { current: 6.84, apower: 1571.26 };
  live(h, 3000);
  let d = meterOf(h).devices[0];
  assert.deepStrictEqual(d, { key: 'dust', on: true, reach: true, busy: false, amps: 6.8, watts: 1571.3, limit: 8, load: 'near' });
  // the same figures the window shows
  const st = h.ask();
  assert.strictEqual(st.relay.amps, 6.84);
  assert.strictEqual(st.load, 'near');
  h.power[DUST] = { current: 9.6, apower: 2200 };
  live(h, 3000);
  assert.strictEqual(meterOf(h).devices[0].load, 'over');
  h.ask({ action: 'off' }); h.answer();
  d = meterOf(h).devices[0];
  assert.strictEqual(d.busy, false);
  assert.strictEqual(d.on, false);
  assert.strictEqual(d.amps, null);
  assert.strictEqual(d.load, null);
  assert.strictEqual(d.limit, 8, 'the limit is the relay, it stays known');
});

test('meter: a Shelly that does not answer is out of reach, with no state and no figures', () => {
  const h = metered();
  h.power[DUST] = { current: 5, apower: 1150 };
  live(h, 3000);
  assert.strictEqual(meterOf(h).devices[0].amps, 5);
  for (let i = 0; i < 6; i++) { h.advance(2500); h.fail(); }
  const d = meterOf(h).devices[0];
  assert.deepStrictEqual([d.on, d.reach, d.amps, d.watts, d.load], [null, false, null, null, null]);
  // a password, or an error page: it answers, so it is in reach, but no state is claimed
  const h2 = boot(CFG);
  meterOf(h2); h2.fail({ ok: false, status: 401, body: '', error: null });
  const d2 = meterOf(h2).devices[0];
  assert.strictEqual(d2.reach, true);
  assert.notStrictEqual(d2.on, true);
});

test('meter: a switch on its way shows as busy, and asking keeps the readings coming every 2 seconds', () => {
  const h = boot(CFG);
  h.ask({ action: 'on' });
  assert.strictEqual(meterOf(h).devices[0].busy, true);
  h.answer();
  live(h, 1000);
  assert.strictEqual(meterOf(h).devices[0].busy, false);
  assert.strictEqual(meterOf(h).devices[0].on, true);
  // a screen asking every 2 s for a minute: the Shelly is read about every 2 s, never more
  const before = h.requests.filter((r) => /GetStatus/.test(r.url)).length;
  for (let t = 0; t < 60000; t += 2000) { meterOf(h); h.answer(); h.advance(2000); }
  const reads = h.requests.filter((r) => /GetStatus/.test(r.url)).length - before;
  assert.ok(reads >= 25 && reads <= 32, 'reads in a minute: ' + reads);
  assert.deepStrictEqual(h.sets().length, 1, 'only the one switch-on by hand');
});

test('meter: odd numbers from a Shelly never reach the screen as numbers', () => {
  [{ current: 'x', apower: null }, { current: NaN }, { current: {} }, { current: [3] }, { current: true }].forEach((power) => {
    const h = metered();
    h.power[DUST] = power;
    live(h, 3000);
    const d = meterOf(h).devices[0];
    assert.strictEqual(d.amps, null, JSON.stringify(power));
    assert.ok(d.watts === null || typeof d.watts === 'number');
  });
});

// Every Shelly smart plug with a relay, with the switching current from Shelly's own page for it.
const PLUGS = [
  ['SNPL-00112EU', 12, 'PlusPlugS'], ['SNPL-10112EU', 12, 'PlusPlugS'], ['SNPL-00112UK', 13, 'PlusPlugUK'],
  ['SNPL-00110IT', 10, 'PlusPlugIT'], ['SNPL-00116US', 15, 'PlusPlugUS'],
  ['S3PL-00112EU', 12, 'PlugSG3'], ['S3PL-10112EU', 12, 'AZPlug'], ['S3PL-20112EU', 12, 'OutdoorSG3'],
  ['S3PL-30110EU', 13, 'PlugMG3'], ['S4PL-00116US', 15, 'PlugUSG4']
];
const UK_PLUG = { name: null, id: 'shellyplusplugukg-aabbcc', model: 'SNPL-00112UK', gen: 2, app: 'PlusPlugUK', auth_en: false };

test('smart plugs: each listed model has its own limit, and the model number is never trusted for it', () => {
  const h = boot(CFG);
  const lim = (info) => JSON.parse(JSON.stringify(h.call('relayLimit', info)));
  PLUGS.forEach(([model, amps]) => {
    assert.deepStrictEqual(lim({ model }), { amps, total: null }, model);
    assert.deepStrictEqual(lim({ model: model.toLowerCase() }), { amps, total: null }, model + ' in small letters');
  });
  // the list in the code is exactly this one: a model added there needs its figure checked and written here
  const table = JSON.parse(JSON.stringify(h.sb.PLUG_AMPS));
  const want = {}; PLUGS.forEach(([model, amps]) => { want[model] = amps; });
  assert.deepStrictEqual(table, want);
  // the digits in a plug's model are not its amps: the UK plug says 12 and switches 13, the Plug M says 10 and switches 13
  assert.strictEqual(lim({ model: 'SNPL-00112UK' }).amps, 13);
  assert.strictEqual(lim({ model: 'S3PL-30110EU' }).amps, 13);
  // a plug that is not listed claims nothing, however much it looks like one that is
  ['S3PL-00112UK', 'S4PL-00116EU', 'S4PL-00112EU', 'SNPL-00116EU', 'SNPL-00112', 'SNPL-00112EUX', 'XSNPL-00112EU', ' SNPL-00112EU',
    'S4PL-00416EU', 'S4PL-10416EU',          // the four-socket power strip: its limit per socket is not known here
    'S3PL-30116EU',                          // the Plug PM Gen3 only measures
    'SHPLG-S', 'SHPLG-1', 'SHPLG-U1',        // first-generation plugs speak another language
    'constructor', 'CONSTRUCTOR', 'toString', '__proto__', 'hasOwnProperty', 'valueOf'
  ].forEach((model) => assert.strictEqual(lim({ model }), null, model));
  // a model that is not text
  [12, ['SNPL-00112UK'], { toString: () => 'SNPL-00112UK' }, true, null].forEach((model) => assert.strictEqual(lim({ model }), null));
});

test('a smart plug in use: its limit shows, and its load is judged against it', () => {
  const h = boot(CFG);
  h.info[DUST] = UK_PLUG;
  h.ask({ action: 'on' }); h.answer();
  live(h, 3000);
  let st = h.ask();
  assert.deepStrictEqual(st.limit, { amps: 13, total: null });
  assert.deepStrictEqual(st.device, { model: 'SNPL-00112UK', app: 'PlusPlugUK', name: '', id: UK_PLUG.id || '', ver: '', mac: '', gen: UK_PLUG.gen });
  h.power[DUST] = { current: 10.3, apower: 2370 };       // 13 A plug: 80 % is 10.4 A
  live(h, 120000);
  assert.deepStrictEqual(h.notices, [], 'just under four fifths is not close');
  assert.strictEqual(h.ask().load, 'ok');
  h.power[DUST] = { current: 10.5, apower: 2415 };
  live(h, 60000);
  assert.deepStrictEqual(titles(h), ["The dust extractor is close to its relay's limit"]);
  assert.deepStrictEqual(Object.assign({}, h.notices[0].details), { Drawing: '10.5 A', 'Relay limit': '13 A', Shelly: DUST });
  h.power[DUST] = { current: 13.4, apower: 3080 };
  live(h, 60000);
  assert.deepStrictEqual(titles(h), ["The dust extractor is close to its relay's limit", 'The dust extractor draws more than its relay can switch']);
  assert.strictEqual(h.ask().load, 'over');
  // told, never switched: only the one switch-on by hand was ever sent
  assert.deepStrictEqual(h.sets().filter((q) => /on=false/.test(q)), []);
  assert.deepStrictEqual(h.sent, []);
});

test('Test on a plug tells its limit, and on a plug that only measures says it cannot switch', () => {
  const h = boot(null);
  const tryInfo = (info) => { h.info['10.0.0.7'] = info; h.ask({ action: 'test', host: '10.0.0.7' }); h.answer(); return h.ask().test; };
  PLUGS.forEach(([model, amps, app]) => {
    const t = tryInfo({ id: 'shelly-' + model.toLowerCase(), model, gen: model[1] === 'N' ? 2 : Number(model[1]), app, auth_en: false });
    assert.strictEqual(t.state, 'ok', model);
    assert.deepStrictEqual(t.device.limit, { amps, total: null }, model);
  });
  ['S3PL-30116EU', 's3pl-30116eu'].forEach((model) => {
    const t = tryInfo({ id: 'shellyplugpmg3-aabbcc', model, gen: 3, app: 'PlugPMG3', auth_en: false });
    assert.strictEqual(t.state, 'error');
    assert.strictEqual(t.error, "This is a Shelly Plug PM Gen3. It only measures: it has no relay, so it can't switch a machine.");
    assert.strictEqual(t.device, null);
  });
  // an odd model is still only an unknown Shelly, never "only measures"
  ['constructor', '__proto__', 'toString', 7, null, ['S3PL-30116EU']].forEach((model) => {
    const t = tryInfo({ id: 'x', model, gen: 3, app: 'X', auth_en: false });
    assert.strictEqual(t.state, 'ok');
    assert.strictEqual(t.device.limit, null);
  });
  assert.deepStrictEqual(h.sets(), [], 'Test never switches');
  assert.deepStrictEqual(h.notices, []);
});

test('the general amps hint names the range the listed plugs really cover', () => {
  const h = boot(CFG);
  const all = Object.keys(h.sb.PLUG_AMPS).map((k) => h.sb.PLUG_AMPS[k]);
  const words = 'a smart plug ' + Math.min.apply(null, all) + ' to ' + Math.max.apply(null, all) + ' A';
  assert.strictEqual(words, 'a smart plug 10 to 15 A');
  assert.ok(WINDOW_SCRIPT.indexOf('A Shelly 1 switches up to 16 A, a Mini 8 A, ' + words + '.') >= 0, 'the window says: ' + words);
});

test('each Shelly is asked once what it is, and again only at a new address', () => {
  const h = boot(CFG);
  h.ask(); h.answer(true);
  assert.deepStrictEqual(infoAsked(h), ['http://192.168.1.50/rpc/Shelly.GetDeviceInfo'], 'asked after the first status it answered');
  assert.strictEqual(h.ask().limit, null, 'nothing is claimed before it has answered');
  h.answer();
  let st = h.ask();
  assert.deepStrictEqual(st.limit, { amps: 16, total: null });
  assert.deepStrictEqual(st.device, { model: 'S3SW-001X16EU', app: 'S1G3', name: '', id: 'shelly1g3-aabbcc', ver: '', mac: '', gen: 3 });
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
  // a power strip whose limit per socket is not known here: the amps are shown, no warning is invented
  h = boot(CFG);
  h.info[DUST] = { id: 'shellypstripg4-aabbcc', model: 'S4PL-00416EU', gen: 4, app: 'PowerStripG4', auth_en: false };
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
  h.ask({ action: 'off' }); h.answer();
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

/* ---------- found by the bug hunt after 0.7.0 ---------- */

test('a request the host never answers is given up, so the relay can still be switched off', () => {
  const h = boot(CFG);
  h.ask({ action: 'on' });                       // goes out, and the host never calls back: no answer, no timeout
  assert.deepStrictEqual(h.sets(), ['id=0&on=true']);
  h.advance(7000);
  assert.strictEqual(h.sets().length, 1, 'still waiting inside the 8 seconds');
  h.advance(5000);
  assert.strictEqual(h.sets().length, 2, 'given up as "no answer", and tried again');
  assert.ok(/Can't reach the Shelly/.test(h.ask().relay.error), 'the window says so: ' + h.ask().relay.error);
  assert.deepStrictEqual(h.notices.map((n) => n.title), ["The dust extractor didn't switch on"]);
  // the answer that comes after all is ignored: it was already counted as lost
  const late = h.requests.filter((r) => r.url.indexOf('Switch.Set') >= 0)[0];
  late.answered = true; late.done({ ok: true, status: 200, body: '{"was_on":false}', error: null });
  assert.strictEqual(h.ask().relay.output, null, 'a late answer does not overwrite what is known now');
  // and Off still goes out, which it could not while the relay was stuck as busy
  h.ask({ action: 'off' }); h.advance(12000);
  assert.ok(h.sets().some((q) => q === 'id=0&on=false'), 'Off was sent: ' + h.sets().join(' '));
  for (let i = 0; i < 20; i++) { h.advance(500); h.answer(); }
  assert.strictEqual(h.ask().relay.output, false);
  assert.strictEqual(h.ask().relay.switching, null);
  // the same for a reading, a Test and the question what the Shelly is: none hangs for good
  const g = boot(CFG);
  g.ask({ action: 'test', host: '10.9.9.9' });
  assert.strictEqual(g.ask().test.state, 'working');
  g.advance(9000);
  assert.strictEqual(g.ask().test.state, 'error');
  assert.ok(/Can't reach the Shelly at 10\.9\.9\.9/.test(g.ask().test.error));
});

test('a host whose network call throws, or whose answers are nonsense, never breaks the timer or the window', () => {
  const h = boot(CFG);
  const real = h.sb.pluginContext.http.request;
  h.sb.pluginContext.http.request = () => { throw new Error('no network'); };
  assert.doesNotThrow(() => h.advance(30000), 'the timer');
  assert.doesNotThrow(() => h.ask(), 'the status');
  assert.doesNotThrow(() => h.ask({ action: 'on' }), 'On');
  assert.doesNotThrow(() => h.ask({ action: 'test', host: '10.0.0.7' }), 'Test');
  assert.doesNotThrow(() => h.send('M3 S1000'), 'a job line');
  assert.strictEqual(h.ask().relay.error, 'The Shelly address is not valid.');
  assert.strictEqual(h.ask().test.state, 'error');
  // once the network is back it carries on
  h.sb.pluginContext.http.request = real;
  h.ask({ action: 'on' }); h.answer();
  assert.strictEqual(h.ask().relay.output, true);
  // answers that are not answers at all
  [null, undefined, 7, 'ok', {}, { ok: true }, { ok: true, status: 200, body: null }, { ok: true, status: 200, body: '[]' }, { ok: true, status: 200, body: '{"output":' }].forEach((res) => {
    h.advance(12000);
    const waiting = h.requests.filter((r) => !r.answered);
    assert.ok(waiting.length >= 1);
    waiting.forEach((r) => { r.answered = true; assert.doesNotThrow(() => r.done(res), JSON.stringify(res)); });
    assert.doesNotThrow(() => h.ask());
  });
  assert.deepStrictEqual(h.sent, []);
});

test('what a relay carried is forgotten the moment it is switched or lost', () => {
  const h = metered();
  h.power[DUST] = { current: 9.6, apower: 2190, temperature: { tC: 60, tF: 140 } }; live(h, 12000);
  assert.strictEqual(h.ask().load, 'over');
  // switched off: the old load is gone at once, not at the next reading
  h.ask({ action: 'off' });
  h.requests.filter((r) => !r.answered && r.url.indexOf('Switch.Set') >= 0).forEach((r) => { r.answered = true; h.outputs[DUST] = false; r.done({ ok: true, status: 200, body: '{"was_on":true}', error: null }); });
  let st = h.ask();
  assert.strictEqual(st.relay.output, false);
  assert.strictEqual(st.load, null, 'no "over the limit" on a relay that is off');
  assert.strictEqual(st.relay.amps, null);
  assert.strictEqual(st.relay.peak, null);
  // near the limit for 14 s, off, on again: the restart is a new run, its surge is not "15 seconds near the limit"
  const g = metered();
  g.power[DUST] = { current: 7 }; live(g, 14000);
  g.ask({ action: 'off' }); g.answer(); g.ask({ action: 'on' }); g.answer();
  g.power[DUST] = { current: 30 }; live(g, 3000);
  g.power[DUST] = { current: 3 }; live(g, 60000);
  assert.deepStrictEqual(g.notices, [], 'two short spells do not add up to one long one');
  // a second "on" while it runs (every M3 of a job) is not a new run: the notice is not repeated
  const k = metered(Object.assign({}, CFG, { offDelaySec: 0 }));
  k.power[DUST] = { current: 7 }; live(k, 40000);
  assert.strictEqual(k.notices.length, 1);
  for (let i = 0; i < 5; i++) { k.send('M3 S1000'); k.answer(); live(k, 30000); }
  assert.strictEqual(k.notices.length, 1, 'still told once');
  // a switch that gets no answer: nothing stale is left behind
  const u = metered();
  u.power[DUST] = { current: 7, temperature: { tC: 60, tF: 140 } }; live(u, 12000);
  u.ask({ action: 'off' }); u.fail();
  st = u.ask();
  assert.strictEqual(st.relay.reachable, false);
  assert.deepStrictEqual([st.relay.amps, st.relay.tempC, st.load], [null, null, null]);
});

test('Test only takes text as a name: an answer from something that is not a Shelly is not shown as one', () => {
  const h = boot(null);
  const tryInfo = (info) => { h.info['10.0.0.7'] = info; h.ask({ action: 'test', host: '10.0.0.7' }); h.answer(); return h.ask().test; };
  let t = tryInfo({ gen: 3, name: 1000000000, id: ['a'], app: { x: 1 }, model: 5, auth_en: 'x' });
  assert.deepStrictEqual(t.device, { name: 'Shelly', model: '', gen: 3, auth: false, limit: null });
  t = tryInfo({ gen: 'three', name: null, id: 'shelly1minig3-aabbcc', app: 'Mini1G3', model: 'S3SW-001X8EU', auth_en: true });
  assert.deepStrictEqual(t.device, { name: 'shelly1minig3-aabbcc', model: 'Mini1G3', gen: null, auth: true, limit: { amps: 8, total: null } });
  t = tryInfo({ gen: 3, name: 'x'.repeat(500), id: 'y', model: ['S3SW-001X16EU'] });
  assert.strictEqual(t.device.name.length, 80, 'a very long name is cut');
  assert.strictEqual(t.device.limit, null, 'a model that is not text gives no limit');
  // and the same for the Shelly in use
  const g = boot(CFG);
  g.info[DUST] = { gen: 3, model: { toString: 1 }, app: 7, id: null, name: [] };
  g.ask(); g.answer(true); g.answer();
  assert.deepStrictEqual(g.ask().device, { model: '', app: '', name: '', id: '', ver: '', mac: '', gen: 3 });
  assert.strictEqual(g.ask().limit, null);
});

test('no line is added to a job when the machine state cannot be read', () => {
  const mist = () => { const h = boot(FOUR({ mist: Object.assign({}, CFG, { host: MIST, trigger: 'mist', offMode: 'now', offDelaySec: 0, startWaitSec: 2 }) })); h.advance(500); h.answer(false); return h; };
  let h = mist();
  assert.deepStrictEqual(h.send('M7'), ['G4 P2'], 'with a readable state the wait is added as before');
  [() => { throw new Error('unreadable'); }, () => null, () => undefined, () => 5, () => 'Idle', () => ({}), () => ({ machineStatus: 5 })].forEach((reader, n) => {
    h = mist();
    h.sb.pluginContext.getServerState = reader;
    assert.deepStrictEqual(h.send('M7'), [], 'case ' + n + ': it could be a check-mode run, so nothing is added');
    assert.deepStrictEqual(h.sets(MIST), ['id=0&on=true'], 'case ' + n + ': the mist is still switched on');
  });
  // an empty status (not connected yet) is a state that was read
  h = mist();
  h.state.machineStatus = '';
  assert.deepStrictEqual(h.send('M7'), ['G4 P2']);
});

/* ---------- gaps the mutation run showed: code no test was looking at ---------- */

test('guard: with no job running nobody is told "Job paused", and a job that could not be paused is not left unnoticed', () => {
  // no job: silence
  let h = boot(Object.assign({}, CFG, { guard: true }));
  h.ask({ action: 'on' }); h.answer();
  h.outputs[DUST] = false;
  for (let i = 0; i < 40; i++) { h.advance(500); h.answer(); }
  assert.deepStrictEqual(h.sent, []);
  assert.deepStrictEqual(h.notices, [], 'nothing was paused, so nothing says so');
  assert.ok(!h.ask().recent.some((e) => /Job paused/.test(e.why)));
  // Check mode: the same
  h = boot(Object.assign({}, CFG, { guard: true }));
  h.ask({ action: 'on' }); h.answer();
  h.state.machineStatus = 'Check'; h.state.jobStatus = 'running'; h.advance(500);
  h.outputs[DUST] = false;
  for (let i = 0; i < 40; i++) { h.advance(500); h.answer(); }
  assert.deepStrictEqual(h.notices, []);
  // a job is running, but the controller takes no command: say so, once
  const broken = [(h2) => { h2.sb.pluginContext.sendCommand = () => { throw new Error('port closed'); }; }, (h2) => { delete h2.sb.pluginContext.sendCommand; }, (h2) => { h2.state.connected = false; }];
  broken.forEach((breakIt, n) => {
    h = boot(Object.assign({}, CFG, { guard: true }));
    job(h); h.advance(500); h.send('M3'); h.answer();
    for (let i = 0; i < 10; i++) { h.advance(500); h.answer(); }
    breakIt(h);
    h.outputs[DUST] = false;
    for (let i = 0; i < 40; i++) { h.advance(500); h.answer(); }
    assert.deepStrictEqual(h.sent, [], 'case ' + n);
    assert.deepStrictEqual(h.notices.map((x) => x.title), ["The dust extractor went off, and the job couldn't be paused"], 'case ' + n);
    assert.ok(/Pause the job yourself/.test(h.notices[0].message));
    assert.ok(!h.ask().recent.some((e) => /^Job paused/.test(e.why)), 'it does not claim a pause that did not happen');
  });
});

test('guard: a guarded job is read every 2 seconds, an unguarded one every 10', () => {
  const count = (guard) => { const h = boot(Object.assign({}, CFG, { guard })); job(h); h.advance(500); h.send('M3'); h.answer(); h.advance(6000); h.answer();
    const before = h.requests.filter((r) => r.url.indexOf('GetStatus') >= 0).length;
    for (let i = 0; i < 120; i++) { h.advance(500); h.answer(); }
    return h.requests.filter((r) => r.url.indexOf('GetStatus') >= 0).length - before; };
  const guarded = count(true), plain = count(false);
  assert.ok(guarded >= 27 && guarded <= 31, 'about 30 readings a minute: ' + guarded);
  assert.ok(plain >= 5 && plain <= 7, 'about 6 readings a minute: ' + plain);
});

test('every request carries a 4-second timeout, and the recent list never passes 8', () => {
  const h = boot(Object.assign({}, CFG, { watchdog: true }));
  for (let i = 0; i < 30; i++) { h.ask({ action: i % 2 ? 'off' : 'on' }); h.answer(); h.advance(1000); h.answer(); }
  h.ask({ action: 'test', host: '10.0.0.7' }); h.answer();
  assert.ok(h.requests.length > 40);
  h.requests.forEach((r) => assert.strictEqual(r.timeoutMs, 4000, r.url));
  assert.strictEqual(h.ask().recent.length, 8);
  assert.strictEqual(h.ask().recent[0].why, 'Switched off by hand', 'newest first');
});

test('what the window is told after a reading and after a switch: reachable, and unknown when it is not', () => {
  const h = boot(CFG);
  h.ask(); h.answer(false);
  assert.strictEqual(h.ask().relay.reachable, true, 'a reading that came back');
  h.ask({ action: 'on' }); h.answer();
  assert.strictEqual(h.ask().relay.reachable, true, 'a switch that was confirmed');
  assert.strictEqual(h.ask().relay.error, null);
  h.power[DUST] = { current: 2, apower: 400, temperature: { tC: 40, tF: 104 } };
  h.info[DUST] = PM_MINI; live(h, 12000);
  for (let t = 0; t < 30000; t += 500) { h.advance(500); h.fail(); }
  let st = h.ask();
  assert.strictEqual(st.relay.output, null, 'a Shelly that cannot be reached is not shown as on, or as off');
  assert.deepStrictEqual([st.relay.amps, st.relay.watts, st.relay.tempC, st.relay.tempF, st.load], [null, null, null, null, null]);
  // a switch that gets no answer clears the same things
  const g = metered();
  g.power[DUST] = { current: 2, apower: 400, temperature: { tC: 40, tF: 104 } }; live(g, 12000);
  assert.strictEqual(g.ask().relay.watts, 400);
  g.ask({ action: 'off' }); g.fail();
  st = g.ask();
  assert.deepStrictEqual([st.relay.amps, st.relay.watts, st.relay.tempC, st.relay.tempF, st.load], [null, null, null, null, null]);
});

test('the load: the peak is the highest reading of this run, and a dip below 80 % starts the 15 seconds again', () => {
  const h = metered();
  [3, 6.1, 4.4, 5.9].forEach((a) => { h.power[DUST] = { current: a }; live(h, 12000); });
  assert.strictEqual(h.ask().relay.peak, 6.1);
  assert.strictEqual(h.ask().relay.amps, 5.9);
  // 12 s near, 12 s under, 12 s near: never 15 s in one go
  const g = metered();
  [7, 5, 7, 5, 7].forEach((a) => { g.power[DUST] = { current: a }; live(g, 12000); });
  assert.deepStrictEqual(g.notices, []);
  g.power[DUST] = { current: 7 }; live(g, 30000);
  assert.strictEqual(g.notices.length, 1);
  // lost for a while in the middle: the time before does not count
  const k = metered();
  k.power[DUST] = { current: 7 }; live(k, 12000);
  for (let t = 0; t < 25000; t += 500) { k.advance(500); k.fail(); }
  k.advance(500); k.answer();
  assert.deepStrictEqual(k.notices.filter((n) => /limit/.test(n.title)), [], 'back for one reading is not "15 seconds near the limit"');
});

test('a new address starts from nothing: no state, no timer and no "went off" carried over from the old relay', () => {
  const h = boot(Object.assign({}, CFG, { watchdog: true, guard: true }), { outputs: true });
  job(h); h.advance(500); h.send('M3'); h.answer();
  h.power[DUST] = { temperature: { tC: 44, tF: 111 } };
  for (let i = 0; i < 20; i++) { h.advance(500); h.answer(); }
  let st = h.ask();
  assert.strictEqual(st.relay.output, true);
  assert.strictEqual(st.watchdog.armed, true);
  assert.strictEqual(st.relay.tempC, 44);
  // move to another Shelly, whose relay is off; the old one doesn't answer any more
  h.advance(2000); h.fail();
  h.ask({ action: 'save', settings: Object.assign({}, CFG, { watchdog: true, guard: true, host: '10.0.0.9' }) });
  st = h.ask();
  assert.deepStrictEqual([st.relay.output, st.relay.reachable, st.relay.switching, st.relay.error, st.relay.timer, st.relay.tempC, st.relay.amps, st.limit, st.device],
    [null, null, null, null, null, null, null, null, null]);
  assert.strictEqual(st.watchdog.armed, false);
  h.outputs['10.0.0.9'] = false;
  for (let i = 0; i < 60; i++) { h.advance(500); h.answer(); }
  st = h.ask();
  assert.strictEqual(st.relay.output, false);
  assert.deepStrictEqual(h.sent, [], 'the job is not paused because the new relay happens to be off');
  assert.deepStrictEqual(h.notices, []);
  assert.deepStrictEqual(h.sets('10.0.0.9'), [], 'and the new relay is not switched on its own');
});

test('an answer that belongs to an earlier address or an earlier Test is not taken for the current one', () => {
  // a switch on its way while the address changes
  let h = boot(CFG);
  h.ask({ action: 'on' });
  const set = h.requests.filter((r) => r.url.indexOf('Switch.Set') >= 0)[0];
  h.ask({ action: 'save', settings: Object.assign({}, CFG, { host: '10.0.0.9' }) });
  set.answered = true; set.done({ ok: true, status: 200, body: '{"was_on":false}', error: null });
  assert.strictEqual(h.ask().relay.output, null, 'the old relay switched; nothing is known of the new one');
  // the same with only the channel changed
  h = boot(CFG);
  h.ask({ action: 'on' });
  const set2 = h.requests.filter((r) => r.url.indexOf('Switch.Set') >= 0)[0];
  h.ask({ action: 'save', settings: Object.assign({}, CFG, { channel: 1 }) });
  set2.answered = true; set2.done({ ok: true, status: 200, body: '{"was_on":false}', error: null });
  assert.strictEqual(h.ask().relay.output, null);
  // what the Shelly is, asked at the old address
  h = boot(CFG);
  h.ask(); h.answer(false);
  const info = h.requests.filter((r) => r.url.indexOf('GetDeviceInfo') >= 0)[0];
  h.ask({ action: 'save', settings: Object.assign({}, CFG, { host: '10.0.0.9' }) });
  info.answered = true; info.done({ ok: true, status: 200, body: JSON.stringify(PM_MINI), error: null });
  assert.strictEqual(h.ask().limit, null, 'the old relay was an 8 A one; that says nothing about the new one');
  // two Tests: the slow answer to the first does not overwrite the second
  h = boot(null);
  h.ask({ action: 'test', host: '10.0.0.1' });
  const first = h.requests[h.requests.length - 1];
  h.ask({ action: 'test', host: '10.0.0.2' });
  const second = h.requests[h.requests.length - 1];
  second.answered = true; second.done({ ok: true, status: 200, body: JSON.stringify({ id: 'shelly1g3-two', model: 'S3SW-001X16EU', gen: 3, app: 'S1G3', auth_en: false }), error: null });
  first.answered = true; first.done({ ok: true, status: 200, body: JSON.stringify(PM_MINI), error: null });
  const t = h.ask().test;
  assert.strictEqual(t.host, '10.0.0.2');
  assert.strictEqual(t.device.name, 'shelly1g3-two');
  assert.deepStrictEqual(t.device.limit, { amps: 16, total: null });
});

test('the watchdog: a renewal that fails is not counted as a renewal', () => {
  const h = boot(Object.assign({}, CFG, { watchdog: true }));
  h.ask({ action: 'on' }); h.answer();
  for (let i = 0; i < 20; i++) { h.advance(500); h.answer(); }
  const armedBefore = h.ask().watchdog.renewedSecAgo;
  // from now on every renewal is refused, readings still work
  const renewals = () => h.requests.filter((r) => /toggle_after/.test(r.url)).length;
  const start = renewals();
  for (let t = 0; t < 120000; t += 500) { h.advance(500);
    h.requests.filter((r) => !r.answered).forEach((r) => { r.answered = true; if (/toggle_after/.test(r.url)) r.done({ ok: false, status: 500, body: '', error: null }); else r.done({ ok: true, status: 200, body: JSON.stringify({ id: 0, output: true }), error: null }); }); }
  assert.ok(h.ask().watchdog.renewedSecAgo >= 120 + armedBefore - 5, 'the window does not claim a fresh timer: renewed ' + h.ask().watchdog.renewedSecAgo + ' s ago');
  assert.ok(renewals() - start >= 8, 'and it keeps trying at every look: ' + (renewals() - start));
});

test('settings: a failed save is reported and changes nothing; an output is registered again when an address comes back', () => {
  let h = boot(CFG, { outputs: true });
  h.ask();
  h.sb.pluginContext.storage.set = () => { throw new Error('disk full'); };
  let st = h.ask({ action: 'save', settings: Object.assign({}, CFG, { offDelaySec: 99 }) });
  assert.strictEqual(st.saveError, "The settings couldn't be saved.");
  assert.strictEqual(h.ask().settings.offDelaySec, 5, 'the plugin goes on with what it had');
  h.sb.pluginContext.storage.set = () => false;
  st = h.ask({ action: 'save', settings: Object.assign({}, CFG, { offDelaySec: 99 }) });
  assert.strictEqual(st.saveError, "The settings couldn't be saved.");
  // address taken away, then given back
  h = boot(CFG, { outputs: true });
  h.ask();
  assert.ok(h.outs.dust, 'registered');
  h.ask({ action: 'save', settings: Object.assign({}, CFG, { host: '' }) });
  assert.ok(!h.outs.dust, 'removed with the address');
  h.ask({ action: 'save', settings: Object.assign({}, CFG) });
  assert.ok(h.outs.dust, 'and registered again');
  assert.strictEqual(h.ask().output.registered, true);
});

test('settings: every device keeps the way it switches off, the mist and the air assist can have the timer, the pump cannot', () => {
  const h = boot(null);
  const all = {};
  ['dust', 'pump', 'mist', 'air'].forEach((k, i) => { all[k] = Object.assign({}, CFG, { host: '10.0.0.' + (i + 1), watchdog: true, offMode: k === 'dust' || k === 'pump' ? 'now' : 'rest', trigger: 'spindle' }); });
  h.ask({ action: 'save', settings: all });
  assert.deepStrictEqual(['dust', 'pump', 'mist', 'air'].map((k) => h.stored.devices[k].offMode), ['now', 'now', 'rest', 'rest'], 'the opposite of each default is kept');
  assert.deepStrictEqual(['dust', 'pump', 'mist', 'air'].map((k) => h.stored.devices[k].watchdog), [true, false, true, true]);
  assert.deepStrictEqual(['dust', 'pump', 'mist', 'air'].map((k) => h.ask({}, k).canTimer), [true, false, true, true]);
  assert.deepStrictEqual(['dust', 'pump', 'mist', 'air'].map((k) => h.ask({}, k).canWait), [false, false, true, false]);
});

test('the start wait belongs to the coolant codes only: a mist tab set to follow the spindle or the job adds nothing', () => {
  ['spindle', 'job', 'laser'].forEach((trigger) => {
    const h = boot(FOUR({ mist: Object.assign({}, CFG, { host: MIST, trigger, offMode: 'now', offDelaySec: 0, startWaitSec: 5 }) }));
    h.advance(500); h.answer(false);
    ['M3 S1000', 'M7', 'M8', 'M4'].forEach((line) => assert.deepStrictEqual(h.send(line, trigger === 'laser' ? { laserMode: true } : {}), [], trigger + ': ' + line));
  });
  const h = boot(FOUR({ mist: Object.assign({}, CFG, { host: MIST, trigger: 'flood', offMode: 'now', offDelaySec: 0, startWaitSec: 5 }) }));
  h.advance(500); h.answer(false);
  assert.deepStrictEqual(h.send('M8'), ['G4 P5'], 'flood coolant is a coolant code');
});

test('a second stop code while the first is still counting down does not start the countdown again', () => {
  const h = boot(Object.assign({}, CFG, { offMode: 'now', offDelaySec: 10 }));
  h.send('M3'); h.answer();
  h.send('M5');
  for (let t = 0; t < 8000; t += 500) { h.advance(500); h.answer(); h.send('M5'); }
  assert.deepStrictEqual(h.sets(), ['id=0&on=true'], 'not yet');
  for (let t = 0; t < 3000; t += 500) { h.advance(500); h.answer(); h.send('M5'); }
  assert.deepStrictEqual(h.sets(), ['id=0&on=true', 'id=0&on=false'], '10 seconds after the first M5, however many follow');
});

test('On and Off for a tab without an address do nothing at all', () => {
  const h = boot(CFG);
  ['on', 'off'].forEach((action) => h.ask({ action }, 'mist'));
  h.advance(5000);
  assert.deepStrictEqual(h.ask({}, 'mist').recent, []);
  assert.strictEqual(h.ask({}, 'mist').relay.switching, null);
  assert.ok(h.requests.every((r) => r.url.indexOf('192.168.1.50') > 0), 'only the dust extractor was ever talked to');
  // and for a device that does not exist
  assert.doesNotThrow(() => h.call('onRequest', { action: 'on', device: 'toaster' }));
  assert.deepStrictEqual(h.sets(), []);
});

test('two requests left hanging at once are both given up', () => {
  const h = boot(BOTH);
  h.ask({ action: 'on' }, 'dust'); h.ask({ action: 'on' }, 'pump');
  assert.strictEqual(h.sets().length, 2);
  h.advance(12000);
  assert.strictEqual(h.sets(DUST).length, 2, 'the dust extractor is tried again');
  assert.strictEqual(h.sets(PUMP).length, 2, 'and so is the pump');
});

test('a switch-on that is given up puts ncSender\'s own switch back to off', () => {
  const h = boot(CFG, { outputs: true });
  h.ask();
  assert.strictEqual(h.flip('dust', true), true);
  for (let i = 0; i < 80; i++) { h.advance(1000); h.fail(); }
  assert.strictEqual(h.ask().relay.switching, null, 'given up');
  assert.strictEqual(h.outs.dust.on, false, 'the switch does not go on saying "on" for a device that never started');
  assert.ok(h.outCalls.indexOf('dust=false') >= 0);
});

test('guard: after it was got running again, a second stop pauses the job a second time', () => {
  const h = boot(Object.assign({}, CFG, { guard: true }));
  job(h); h.advance(500); h.send('M3'); h.answer();
  for (let i = 0; i < 10; i++) { h.advance(500); h.answer(); }
  h.outputs[DUST] = false;
  for (let i = 0; i < 10; i++) { h.advance(500); h.answer(); }
  assert.deepStrictEqual(h.sent, ['!']);
  // switched on again at the wall, job resumed
  h.outputs[DUST] = true; job(h);
  for (let i = 0; i < 30; i++) { h.advance(500); h.answer(); }
  assert.deepStrictEqual(h.sent, ['!'], 'coming back is not a fault');
  h.outputs[DUST] = false;
  for (let i = 0; i < 30; i++) { h.advance(500); h.answer(); }
  assert.deepStrictEqual(h.sent, ['!', '!'], 'and going off again pauses again');
  assert.strictEqual(h.notices.filter((n) => n.title === 'Job paused: the dust extractor went off').length, 2);
});

test('over the limit, a dip, over again: the 15 seconds start again for "over" too', () => {
  const h = metered();
  [9.5, 3, 9.5, 3, 9.5].forEach((a) => { h.power[DUST] = { current: a }; live(h, 12000); });
  assert.deepStrictEqual(h.notices, []);
  h.power[DUST] = { current: 9.5 }; live(h, 30000);
  assert.deepStrictEqual(titles(h), ['The dust extractor draws more than its relay can switch']);
});

test('defaults: a new tab switches automatically and tells of failures; a Test answer for another address is ignored while the newer one is still out', () => {
  const h = boot(null);
  ['dust', 'mist', 'air'].forEach((k) => assert.strictEqual(h.ask({}, k).settings.enabled, true, k));
  assert.strictEqual(h.ask({}, 'pump').settings.enabled, false, 'the pump is by hand only');
  ['dust', 'pump', 'mist', 'air'].forEach((k) => { const c = h.ask({}, k).settings; assert.deepStrictEqual([c.notify, c.watchdog, c.guard, c.needed, c.host], [true, false, false, 'no', ''], k); });
  // settings saved without "notify" (before it existed) keep telling
  const old = Object.assign({}, CFG); delete old.notify;
  assert.strictEqual(boot(old).ask().settings.notify, true);
  h.ask({ action: 'test', host: '10.0.0.1' }); const first = h.requests[h.requests.length - 1];
  h.ask({ action: 'test', host: '10.0.0.2' });
  first.answered = true; first.done({ ok: true, status: 200, body: JSON.stringify(PM_MINI), error: null });
  const t = h.ask().test;
  assert.deepStrictEqual([t.state, t.host, t.device], ['working', '10.0.0.2', null]);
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
  const order = ['!isSet(d.settings)', 'r.switching === true', 'r.switching === false', 'r.reachable === false', 'r.output === true'].map((t) => stateOf.indexOf(t));
  assert.ok(order.every((n, i) => n > 0 && (i === 0 || n > order[i - 1])), 'not set up, switching and unreachable are all ruled out first');
});

test('Close is at the top right, the same size as every other button, as in every plugin, and is there on every view', () => {
  const head = WINDOW.slice(WINDOW.indexOf('<div class="sde-head">'), WINDOW.indexOf('<div class="sdu-upd"'));    // the update banner follows the head
  assert.ok(WINDOW.indexOf('<div class="sdu-upd"') < WINDOW.indexOf('<div class="sde-tabs"'), 'the update banner sits just under the top bar');
  const foot = WINDOW.slice(WINDOW.indexOf('<div class="sde-foot"'), WINDOW.indexOf('<script>'));
  assert.deepStrictEqual((head.match(/<button[^>]*>/g) || []).map((b) => (/data-page="(\w+)"/.exec(b) || /id="([\w-]+)"/.exec(b))[1]), ['sde-sum', 'settings', 'devices', 'sde-close'], 'the name and its status line, then Settings | Devices, then Close');
  assert.ok(/class="sde-btn sde-close"/.test(head) && !/sde-close" [^>]*hidden/.test(head), 'a full button, never hidden');
  // One button size in the whole window: no rule gives Close, or any other single button, a size of its own.
  assert.ok(!/sde-close[^{}]*\{[^}]*(min-height|padding|font-size|height|width)\s*:/.test(WINDOW_STYLE), 'Close has the standard button size');
  assert.ok(!/\.sde-btn[^{}]*\{[^}]*min-height\s*:/.test(WINDOW_STYLE), 'no button is made taller than the others');
  assert.ok(/#sde-root \.sde-btn \{[^}]*font-size: \.92rem;[^}]*padding: 10px 16px;/.test(WINDOW_STYLE), 'the standard button');
  assert.ok(foot.indexOf('id="sde-save"') > 0 && foot.indexOf('id="sde-close"') < 0, 'Save stays at the bottom');
  assert.strictEqual((WINDOW.match(/id="sde-close"/g) || []).length, 1);
  assert.ok(!/\$\('sde-close'\)\.hidden|\.sde-head\[hidden\]|\$\('sde-head'\)/.test(WINDOW_SCRIPT), 'nothing hides the top bar, so the window can always be closed');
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
  assert.ok(/return cpin\(f\) \? f\.ackPin !== f\.pin : xio\(f\) \? f\.ackOut !== f\.out : !!f\.host && f\.host !== f\.ackHost;/.test(save), 'asked for every address, every board output and every controller output that differs from the confirmed one');
  assert.ok(/if \(need\.length\) \{\s*asking = need;[^}]*show\('ack'\);[^}]*return;\s*\}\s*doSave\(\);/.test(save), 'the save does not go out while the notice is up');
  assert.ok(/\$\('sde-ack-ok'\)[\s\S]*?if \(xio\(forms\[key\]\)\) forms\[key\]\.ackOut = forms\[key\]\.out; else forms\[key\]\.ackHost = forms\[key\]\.host;[\s\S]*?doSave\(\);/.test(save), 'confirming records the address or the output, then saves');
  const back = save.slice(save.indexOf("$('sde-ack-back')"), save.indexOf("$('sde-ack-ok')"));
  assert.ok(back.length > 20 && !/doSave|ackHost|ackOut/.test(back), 'Go back saves nothing and confirms nothing');
  assert.strictEqual((WINDOW_SCRIPT.match(/doSave\(\)/g) || []).length, 3, 'only Save and the confirmation can save (plus the function itself)');
  assert.ok(/show\(asking \? 'ack' : 'main'\)/.test(WINDOW_SCRIPT), 'a status refresh does not take the notice away');
  const notice = WINDOW.slice(WINDOW.indexOf('data-view="ack"'), WINDOW.indexOf('data-view="main"'));
  ['Check the amps before you connect a machine', '120 V (USA, Canada)', 'contactor', 'electrician', 'rating plate'].forEach((t) => assert.ok(notice.indexOf(t) > 0, 'the notice says: ' + t));
  ['The Wireless I/O board is for low voltage only', '5, 12 or 24 V', '0.8 A', 'Mains on the board destroys it', 'coil of a relay or contactor', 'jumper'].forEach((t) => assert.ok(notice.indexOf(t) > 0, 'the low-voltage notice says: ' + t));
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

/* ---------- the Devices page: firmware ---------- */

// The dust extractor off, on firmware 1.4.2, with 1.5.0 on offer; the page has looked once.
function fwReady(saved, opts) {
  opts = opts || {};
  const h = boot(saved || CFG);
  h.ver[DUST] = '1.4.2'; h.offer[DUST] = opts.offer === undefined ? '1.5.0' : opts.offer;
  if (opts.initial) h.initial[DUST] = opts.initial;
  h.ask(); h.answer(false); h.answer();          // status, then what it is
  h.ask({ action: 'devices' }); h.answer();      // the page: updates and the power-on setting
  return h;
}
const fwAsked = (h, what) => h.requests.filter((r) => r.url.indexOf(what) >= 0).length;

test('devices: the version it runs, the one on offer and its power-on setting are shown', () => {
  const h = fwReady();
  const st = h.ask();
  assert.strictEqual(st.device.ver, '1.4.2');
  assert.strictEqual(st.firmware.current, '1.4.2');
  assert.strictEqual(st.firmware.latest, '1.5.0');
  assert.strictEqual(st.firmware.error, null);
  assert.strictEqual(st.firmware.blocked, null, 'off, idle and set to stay off: it may update');
  assert.strictEqual(st.powerOn, 'off');
  assert.ok(fwAsked(h, 'Shelly.CheckForUpdate') === 1);
});

test('devices: Shelly is asked about updates only while the page looks, and then at most every 6 hours', () => {
  const h = boot(CFG);
  h.ver[DUST] = '1.4.2'; h.offer[DUST] = '1.5.0';
  live(h, 60000);
  assert.strictEqual(fwAsked(h, 'Shelly.CheckForUpdate'), 0, 'never by itself');
  h.ask({ action: 'devices' }); h.answer();
  for (let i = 0; i < 20; i++) { h.ask({ action: 'devices' }); h.advance(1000); h.answer(); }
  assert.strictEqual(fwAsked(h, 'Shelly.CheckForUpdate'), 1, 'once, not at every look');
  h.now += 6 * 3600 * 1000;
  h.ask({ action: 'devices' }); h.answer();
  assert.strictEqual(fwAsked(h, 'Shelly.CheckForUpdate'), 2, 'again after 6 hours');
  h.ask({ action: 'fwcheck' }); h.answer();
  assert.strictEqual(fwAsked(h, 'Shelly.CheckForUpdate'), 3, 'Check now asks right away');
});

test('devices: a Shelly with nothing on offer is up to date, and one that cannot reach the internet says so', () => {
  let h = fwReady(null, { offer: null });
  let st = h.ask();
  assert.strictEqual(st.firmware.latest, null);
  assert.strictEqual(st.firmware.blocked, null);
  h.ask({ action: 'fwupdate' });
  assert.strictEqual(h.updates.length, 0, 'nothing to install, nothing is sent');
  assert.strictEqual(h.ask().firmware.failed, 'There is no update for this Shelly.');
  h = boot(CFG); h.ver[DUST] = '1.4.2';
  h.ask(); h.answer(false); h.answer();
  h.ask({ action: 'devices' });
  h.fail({ ok: false, status: 500, body: '{"code":-114,"message":"Resource unavailable"}', error: null }, DUST);
  st = h.ask();
  assert.ok(/needs the internet/.test(st.firmware.error), st.firmware.error);
  assert.strictEqual(st.firmware.latest, null, 'no version is made up');
  h.ask({ action: 'devices' }); h.answer();
  assert.strictEqual(fwAsked(h, 'Shelly.CheckForUpdate'), 1, 'a failed check is not repeated at every look');
  h.now += 120000; h.ask({ action: 'devices' }); h.answer();
  assert.strictEqual(fwAsked(h, 'Shelly.CheckForUpdate'), 2, 'but again two minutes later');
});

test('devices: Update asks the Shelly to install the stable version, then waits for the new version', () => {
  const h = fwReady();
  h.ask({ action: 'fwupdate' });
  h.answer();                                     // the power-on setting, read afresh
  h.answer();                                     // Shelly.Update
  assert.deepStrictEqual(h.updates, ['http://192.168.1.50/rpc/Shelly.Update?stage=%22stable%22']);
  let st = h.ask();
  assert.ok(st.firmware.updating && st.firmware.updating.to === '1.5.0');
  assert.strictEqual(st.firmware.blocked, null);
  // It restarts: no answer for a while, then the old version while it installs, then the new one.
  for (let i = 0; i < 20; i++) { h.advance(1000); h.fail(null, DUST); }
  assert.ok(h.ask().firmware.updating, 'still updating while it does not answer');
  h.advance(5000); h.answer(false);
  assert.ok(h.ask().firmware.updating, 'the old version: still updating');
  h.ver[DUST] = '1.5.0'; h.offer[DUST] = null;
  h.advance(5000); h.answer(false);
  st = h.ask();
  assert.strictEqual(st.firmware.updating, null);
  assert.strictEqual(st.firmware.done.to, '1.5.0');
  assert.strictEqual(st.firmware.current, '1.5.0');
  assert.ok(st.recent.some((e) => e.why === 'Firmware updated to 1.5.0'));
  assert.deepStrictEqual(h.sets(), [], 'nothing was switched');
  assert.deepStrictEqual(h.notices, [], 'no notice for an update that worked');
  h.ask({ action: 'devices' }); h.answer();
  assert.strictEqual(h.ask().firmware.latest, null, 'asked afresh after the update: nothing more on offer');
});

test('devices: no update while the device runs, while a job runs, or when the relay would switch on at restart', () => {
  // running
  let h = fwReady();
  h.ask({ action: 'on' }); h.answer(); live(h, 3000);
  assert.ok(/Switch the dust extractor off first/.test(h.ask().firmware.blocked));
  h.ask({ action: 'fwupdate' }); h.answer();
  assert.strictEqual(h.updates.length, 0);
  assert.ok(/off first/.test(h.ask().firmware.failed));
  // a job
  h = fwReady();
  h.state.jobStatus = 'running'; h.advance(1000); h.answer(false);
  assert.ok(/A job is running/.test(h.ask().firmware.blocked));
  h.state.jobStatus = 'paused'; h.advance(1000);
  h.ask({ action: 'fwupdate' }); h.answer();
  assert.strictEqual(h.updates.length, 0, 'not while paused either');
  // power-on setting On
  h = fwReady(null, { initial: 'on' });
  assert.ok(/would switch on by itself/.test(h.ask().firmware.blocked));
  h.ask({ action: 'fwupdate' }); h.answer();
  assert.strictEqual(h.updates.length, 0);
  // set to On in the Shelly app after the page last looked: read afresh before the update
  h = fwReady();
  h.initial[DUST] = 'on';
  h.ask({ action: 'fwupdate' }); h.answer(); h.answer();
  assert.strictEqual(h.updates.length, 0, 'the setting is read again right before');
  assert.ok(/would switch on by itself/.test(h.ask().firmware.failed));
  // a Shelly out of reach
  h = fwReady();
  h.advance(11000); h.fail(null, DUST);
  assert.ok(/can't be reached/.test(h.ask().firmware.blocked));
});

test('devices: a job started while the setting is read stops the update before it is sent', () => {
  const h = fwReady();
  h.ask({ action: 'fwupdate' });
  h.state.jobStatus = 'running'; h.interval.fn();
  h.answer();
  assert.strictEqual(h.updates.length, 0);
  assert.ok(/A job is running/.test(h.ask().firmware.failed));
  assert.strictEqual(h.ask().firmware.updating, null);
});

test('devices: two devices on one Shelly share its firmware, and both must be off', () => {
  const two = { version: 2, devices: { dust: Object.assign({}, CFG), mist: Object.assign({}, CFG, { channel: 1, trigger: 'mist' }) } };
  const h = boot(two);
  h.ver[DUST] = '1.4.2'; h.offer[DUST] = '1.5.0';
  h.ask(); h.answer(false); h.answer();
  h.ask({ action: 'devices' }); h.answer();
  assert.strictEqual(fwAsked(h, 'Shelly.CheckForUpdate'), 1, 'one Shelly, one question');
  let mist = h.ask({}, 'mist');
  assert.strictEqual(mist.firmware.latest, '1.5.0');
  assert.strictEqual(mist.firmware.shared, true);
  h.ask({ action: 'on' }, 'mist'); h.answer(); live(h, 3000);
  // (the fake Shelly has one relay, so both read as on; the mist is what was switched)
  assert.ok(/off first/.test(h.ask().firmware.blocked), 'the dust tab is held back while the Shelly runs something');
  assert.ok(/off first/.test(h.ask({}, 'mist').firmware.blocked));
  h.ask({ action: 'off' }, 'mist'); h.answer(); live(h, 3000);
  h.ask({ action: 'fwupdate' }); h.answer(); h.answer(); h.answer();
  assert.strictEqual(h.updates.length, 1, 'one update for the one Shelly');
  assert.ok(h.ask({}, 'mist').firmware.updating, 'both tabs show it updating');
});

test('devices: an update that never finishes is reported once after 6 minutes, and can be tried again', () => {
  const h = fwReady();
  h.ask({ action: 'fwupdate' }); h.answer(); h.answer();
  for (let t = 0; t < 360000; t += 5000) { h.advance(5000); h.answer(false); }
  const st = h.ask();
  assert.strictEqual(st.firmware.updating, null);
  assert.ok(/still runs 1\.4\.2/.test(st.firmware.failed), st.firmware.failed);
  assert.deepStrictEqual(titles(h), ["The Shelly didn't update"]);
  live(h, 60000);
  assert.strictEqual(h.notices.length, 1, 'told once');
  assert.strictEqual(st.firmware.blocked, null, 'Update can be pressed again');
  h.ask({ action: 'fwupdate' }); h.answer(); h.answer();
  assert.strictEqual(h.updates.length, 2);
});

test('devices: a refused update, an odd answer or a new address leave nothing behind', () => {
  let h = fwReady();
  h.ask({ action: 'fwupdate' }); h.answer();
  h.fail({ ok: false, status: 500, body: '{"code":-1,"message":"Update in progress"}', error: null }, DUST);
  let st = h.ask();
  assert.strictEqual(st.firmware.updating, null);
  assert.strictEqual(st.firmware.failed, 'The Shelly refused: Update in progress');
  // nonsense answers
  h = boot(CFG); h.ver[DUST] = '1.4.2';
  h.ask(); h.answer(false); h.answer();
  ['[]', '"x"', '{"stable":5}', '{"stable":{"version":7}}', '{"stable":{"version":""}}', ''].forEach((body) => {
    h.ask({ action: 'fwcheck' });
    h.requests.filter((r) => !r.answered && r.url.indexOf('CheckForUpdate') >= 0).forEach((r) => { r.answered = true; r.done({ ok: true, status: 200, body, error: null }); });
    h.answer();
    assert.strictEqual(h.ask().firmware.latest, null, body);
  });
  // a device with no address has no firmware
  assert.strictEqual(h.ask({}, 'pump').firmware, null);
  h.ask({ action: 'fwupdate' }, 'pump');
  assert.strictEqual(h.updates.length, 0);
  // a new address while updating
  h = fwReady();
  h.ask({ action: 'fwupdate' }); h.answer(); h.answer();
  h.ask({ action: 'save', settings: ACK(Object.assign({}, CFG, { host: '192.168.1.60' })) });
  st = h.ask();
  assert.strictEqual(st.firmware.updating, null, 'the new address has its own firmware');
  assert.strictEqual(st.powerOn, null, 'and its own power-on setting, read afresh');
  live(h, 400000);
  assert.deepStrictEqual(h.notices, [], 'no notice about the old Shelly');
});

test('devices: an old ncSender without http, and requests with nonsense, do nothing', () => {
  const h = fwReady();
  ['fwupdate', 'fwcheck', 'devices'].forEach((action) => {
    [undefined, null, 5, 'nope', '__proto__', 'constructor'].forEach((device) => {
      vm.runInContext('onRequest(' + JSON.stringify({ action, device }) + ')', h.sb);
    });
  });
  h.answer();
  assert.strictEqual(h.updates.length, 0, 'no device, no update');
  const n = boot(CFG, { noHttp: true });
  assert.deepStrictEqual(JSON.parse(vm.runInContext('JSON.stringify(onRequest({action:"fwupdate",device:"dust"}))', n.sb)), { unsupported: true });
});

test('devices page: an update is only asked for from "Update now", after the confirmation', () => {
  const asks = WINDOW_SCRIPT.split("action: 'fwupdate'").length - 1;
  assert.strictEqual(asks, 1, 'one place sends it');
  const yes = WINDOW_SCRIPT.slice(WINDOW_SCRIPT.indexOf("$('sde-fw-yes').addEventListener"), WINDOW_SCRIPT.indexOf("$('sde-fw-check').addEventListener"));
  assert.ok(/action: 'fwupdate'/.test(yes) && /if \(confirming !== cur\) return;/.test(yes), 'only from the confirmation of the device shown');
  const go = WINDOW_SCRIPT.slice(WINDOW_SCRIPT.indexOf("$('sde-fw-go').addEventListener"), WINDOW_SCRIPT.indexOf("$('sde-fw-cancel')"));
  assert.ok(!/ask\(/.test(go), 'Update only opens the confirmation');
  assert.ok(/Its relay stays off\. Do not start a job until it is back\./.test(WINDOW_SCRIPT), 'the confirmation says what happens');
  assert.ok(/<button type="button" role="tab" data-page="devices"/.test(WINDOW), 'the Devices page is reached from the top');
});

/* ---------- Find: Shellys on the network ---------- */

// Answer every /shelly question: a Shelly at the given last numbers, nothing elsewhere.
function answerScan(h, shellys) {
  h.requests.filter((r) => !r.answered && /\/shelly$/.test(r.url)).forEach((r) => {
    r.answered = true;
    const n = +/\.(\d+)\/shelly$/.exec(r.url)[1];
    const body = shellys[n];
    r.done(body === undefined ? { ok: false, status: 0, body: '', error: 'Connection refused' } : { ok: true, status: 200, body: typeof body === 'string' ? body : JSON.stringify(body), error: null });
  });
}
const scanOf = (h) => h.ask().all.scan;

test('find: asks every address of the network once, at most 48 at a time, and lists the Shellys', () => {
  const h = boot(null);
  h.ask({ action: 'scan', network: '192.168.7' });
  let asked = h.requests.filter((r) => /\/shelly$/.test(r.url));
  assert.strictEqual(asked.length, 48, 'no more than 48 out at once');
  const shellys = { 20: { id: 'shelly1g3-1', model: 'S3SW-001X16EU', gen: 3, app: 'S1G3', name: 'Dust', auth_en: false }, 33: { type: 'SHSW-1', mac: 'AA' },
    40: { id: 'p', model: 'S3PL-30116EU', gen: 3, app: 'PlugPMG3' }, 41: { id: 'q', model: 'SNPL-00112UK', gen: 2, app: 'PlusPlugUK', auth_en: true }, 90: '<html>router</html>', 91: '{"gen":"x"}' };
  for (let i = 0; i < 10; i++) answerScan(h, shellys);
  asked = h.requests.filter((r) => /\/shelly$/.test(r.url)).map((r) => r.url);
  assert.strictEqual(asked.length, 254, 'every address from .1 to .254');
  assert.strictEqual(new Set(asked).size, 254, 'each once');
  assert.ok(asked.every((u) => /^http:\/\/192\.168\.7\.\d+\/shelly$/.test(u)));
  const sc = scanOf(h);
  assert.strictEqual(sc.running, false);
  assert.deepStrictEqual(sc.found.map((x) => [x.ip, x.supported, x.meterOnly, x.auth, x.plug]),
    JSON.parse(JSON.stringify([['192.168.7.20', true, false, false, false], ['192.168.7.33', false, false, false, false], ['192.168.7.40', true, true, false, false], ['192.168.7.41', true, false, true, true]])), JSON.stringify(sc.found));
  assert.strictEqual(sc.found[0].name, 'Dust');
  assert.deepStrictEqual(h.sets(), [], 'nothing switched');
  assert.strictEqual(h.requests.filter((r) => !/\/shelly$/.test(r.url)).length, 0, 'nothing else asked');
});

test('find: only home networks, and nothing at all from nonsense', () => {
  for (const bad of ['8.8.8', '1.2.3', '172.32.0', '192.169.1', '256.1.1', '192.168', 'abc', '', null, 5, ['192.168.1'], '192.168.1.5; rm', '192.168.001.1x']) {
    const h = boot(null);
    h.ask({ action: 'scan', network: bad });
    assert.strictEqual(h.requests.length, 0, String(bad));
    assert.ok(/home network/.test(scanOf(h).error), String(bad));
  }
  for (const good of ['10.0.0', '172.16.5', '172.31.9.4', ' 192.168.3.55 ']) {
    const h = boot(null);
    h.ask({ action: 'scan', network: good });
    assert.strictEqual(h.requests.length, 48, good);
  }
});

test('find: a second Search while one runs starts nothing new; a host that never answers does not hold it up', () => {
  const h = boot(null);
  h.ask({ action: 'scan', network: '192.168.7' });
  h.ask({ action: 'scan', network: '192.168.8' });
  assert.ok(h.requests.every((r) => /192\.168\.7\./.test(r.url)), 'still the first search');
  // nothing answers at all: the plugin gives each up after 6 s
  for (let t = 0; t < 60; t++) h.advance(1000);
  const sc = scanOf(h);
  assert.strictEqual(sc.running, false, 'finished without any answer');
  assert.strictEqual(sc.done, 254);
  assert.deepStrictEqual(sc.found, []);
  h.ask({ action: 'scan', network: '192.168.8' });
  assert.ok(h.requests.some((r) => /192\.168\.8\./.test(r.url)), 'then a new one can start');
});

test('find: marks a Shelly that is already used, and late answers from an old search are ignored', () => {
  const h = boot(CFG);
  h.ask({ action: 'scan', network: '192.168.1' });
  const old = h.requests.filter((r) => /\/shelly$/.test(r.url));
  for (let t = 0; t < 60; t++) h.advance(1000);
  h.ask({ action: 'scan', network: '192.168.1' });
  // an answer to the first search arrives now
  old[0].done({ ok: true, status: 200, body: JSON.stringify({ id: 'x', model: 'S3SW-001X16EU', gen: 3 }), error: null });
  assert.deepStrictEqual(scanOf(h).found, [], 'not counted');
  for (let i = 0; i < 10; i++) answerScan(h, { 50: { id: 'shelly1g3-aabbcc', model: 'S3SW-001X16EU', gen: 3, app: 'S1G3' } });
  assert.deepStrictEqual(scanOf(h).found.map((x) => x.usedBy), [['dust']]);
});

/* ---------- the Wireless I/O board (ncWirelessIO) ---------- */

// A device on the board: OUT2 (out 1), the low-voltage notice confirmed for it.
const XIO = (extra) => Object.assign({}, CFG, { host: '', via: 'xio', out: 1, ackOut: 1 }, extra || {});
const XIO_ONLY = (key, extra) => { K = key; return { version: 2, devices: { [key]: XIO(extra) } }; };
let K = 'mist';   // the device the last XIO_ONLY set up: the one h.ask talks about

test('Wireless I/O: settings: no Shelly address, no Shelly timer, the output kept to OUT1..OUT4', () => {
  const s = (raw) => JSON.parse(JSON.stringify(boot(null).call('sanitize', raw, true, true, undefined, false, true)));
  const x = s({ via: 'xio', host: '192.168.1.50', ackHost: '192.168.1.50', out: 3, ackOut: 3, watchdog: true });
  assert.deepStrictEqual([x.via, x.host, x.ackHost, x.out, x.ackOut, x.watchdog], ['xio', '', '', 3, 3, false]);
  assert.deepStrictEqual([s({ via: 'xio', out: 9 }).out, s({ via: 'xio', out: -4 }).out, s({ via: 'xio', out: 'two' }).out], [3, 0, 0]);
  assert.deepStrictEqual([s({ via: 'zigbee', host: '10.0.0.7' }).via, s({ via: 'zigbee', host: '10.0.0.7' }).host], ['shelly', '10.0.0.7']);
  assert.deepStrictEqual([s({ ackOut: 7 }).ackOut, s({ ackOut: null }).ackOut], [3, -1]);
  // Set up only once the low-voltage notice was confirmed for this very output.
  const h = boot(null);
  assert.deepStrictEqual([{ via: 'xio', out: 1, ackOut: -1 }, { via: 'xio', out: 1, ackOut: 2 }, { via: 'xio', out: 1, ackOut: 1 }, { via: 'shelly', host: '' }].map((c) => h.call('isSet', c)), [false, false, true, false]);
});

test('Wireless I/O: settings saved by 0.9 and earlier load as a Shelly, unchanged', () => {
  const h = boot(BOTH, { xio: true, key: K });
  const all = h.ask().all;
  assert.deepStrictEqual([all.devices.dust.settings.via, all.devices.dust.settings.host, all.devices.pump.settings.host], ['shelly', DUST, PUMP]);
  job(h); h.advance(500); h.send('M3'); h.answer();
  assert.deepStrictEqual(h.sets(DUST), ['id=0&on=true']);
  assert.deepStrictEqual(h.xio.sends, [], 'nothing is sent to the board');
});

test('Wireless I/O: mist coolant on OUT2 can follow the spindle too, and no Shelly is ever asked', () => {
  const h = boot(XIO_ONLY('mist'), { xio: true, key: K });
  job(h); h.advance(500);
  h.send('M3 S18000');
  assert.deepStrictEqual(h.xioSends(), ['out 1 1'], 'sent with the start code');
  h.advance(500);
  let st = h.ask();
  assert.deepStrictEqual([st.relay.output, st.relay.switching, st.relay.reachable, st.relay.error], [true, null, true, null]);
  h.send('M5'); h.advance(500);
  assert.deepStrictEqual(h.xioSends(), ['out 1 1'], 'still on while the machine moves');
  h.state.machineStatus = 'Idle'; h.state.jobStatus = 'completed';
  h.advance(1500 + 5000 + 1000);
  assert.deepStrictEqual(h.xioSends(), ['out 1 1', 'out 1 0'], 'off once at rest and after the delay');
  assert.strictEqual(h.ask().relay.output, false);
  assert.strictEqual(h.requests.length, 0, 'no Shelly request of any kind');
  assert.deepStrictEqual(h.xio.outs, [0, 0, 0, 0]);
});

test('Wireless I/O: mist coolant on at M7, off at M9, and the start wait still dwells', () => {
  const h = boot(XIO_ONLY('mist', { trigger: 'mist', offMode: 'now', offDelaySec: 0, startWaitSec: 2, out: 2, ackOut: 2 }), { xio: true, key: K });
  job(h); h.advance(500);
  assert.deepStrictEqual(h.send('M7'), ['G4 P2']);
  assert.deepStrictEqual(h.xioSends(), ['out 2 1']);
  h.advance(500);
  h.send('M9'); h.advance(500);
  assert.deepStrictEqual(h.xioSends(), ['out 2 1', 'out 2 0'], 'no waiting for the machine to rest');
  assert.deepStrictEqual(h.send('M7', { laserMode: true }), [], 'never a dwell in laser mode');
});

test('Wireless I/O: air assist follows the laser only', () => {
  const h = boot(XIO_ONLY('air', { trigger: 'laser', offMode: 'now', offDelaySec: 0, out: 3, ackOut: 3 }), { xio: true, key: K });
  job(h); h.advance(500);
  h.send('M3 S1000');
  assert.deepStrictEqual(h.xioSends(), [], 'not in spindle mode');
  h.send('M4 S1000', { laserMode: true }); h.advance(500);
  h.send('M5', { laserMode: true }); h.advance(500);
  assert.deepStrictEqual(h.xioSends(), ['out 3 1', 'out 3 0']);
});

test('Wireless I/O: nothing is switched until the low-voltage notice was confirmed for that output', () => {
  const h = boot(XIO_ONLY('mist', { ackOut: -1 }), { xio: true, outputs: true, key: K });
  job(h); h.advance(500);
  h.send('M3'); h.advance(2000);
  h.ask({ action: 'on' }); h.advance(500);
  assert.deepStrictEqual(h.xioSends(), []);
  assert.deepStrictEqual(Object.keys(h.outs), [], 'not listed as a switch in ncSender either');
  // Another output picked: confirmed for OUT2, not for OUT3.
  h.ask({ action: 'save', settings: XIO({ out: 2, ackOut: 1 }) });
  h.send('M3'); h.advance(500);
  assert.deepStrictEqual(h.xioSends(), []);
  h.ask({ action: 'save', settings: XIO({ out: 2, ackOut: 2 }) });
  h.send('M3'); h.advance(500);
  assert.deepStrictEqual(h.xioSends(), ['out 2 1']);
});

test("Wireless I/O: the Pneumatic ATC's tool clamp output is never switched", () => {
  const h = boot(XIO_ONLY('mist', { out: 0, ackOut: 0 }), { xio: true, key: K });
  h.xio.dr = 1;                     // OUT1 is a drawbar
  job(h); h.advance(500);
  h.send('M3'); h.advance(10000);
  h.ask({ action: 'on' }); h.ask({ action: 'off' }); h.advance(10000);
  assert.deepStrictEqual(h.xioSends(), []);
  const st = h.ask();
  assert.ok(/OUT1 is the Pneumatic ATC's tool clamp/.test(st.relay.error), st.relay.error);
  assert.strictEqual(st.relay.switching, null, 'refused at once, not tried again and again');
  assert.deepStrictEqual(st.all.xio.drawbars, [0]);
  assert.ok(h.notices.some((n) => /didn't switch on/.test(n.title) && /tool clamp/.test(n.details.Problem) && n.details['Wireless I/O'] === 'OUT1'));
});

test('Wireless I/O: an input edge line ("in 2 1") in between does not make the plugin forget the clamp or the outputs', () => {
  const h = boot(XIO_ONLY('mist', { out: 0, ackOut: 0, enabled: false }), { xio: true, key: 'mist' });
  h.xio.dr = 1; h.xio.outs[0] = 1; h.advance(500);
  assert.strictEqual(h.ask().relay.output, true);
  h.xio.message = 'in 2 1'; h.advance(500);
  const st = h.ask();
  assert.deepStrictEqual([st.relay.output, st.all.xio.drawbars], [true, [0]], 'still known from the last status');
  h.ask({ action: 'off' }); h.ask({ action: 'on' }); h.advance(2000);
  assert.deepStrictEqual(h.xioSends(), [], 'the clamp is still never switched');
});

test('Wireless I/O: a board that is not linked is told once, retried, and a guarded job is paused', () => {
  const h = boot(XIO_ONLY('mist', { guard: true }), { xio: true, key: K });
  h.xio.linked = false;
  job(h); h.advance(500);
  h.send('M3');
  assert.deepStrictEqual(h.xioSends(), [], 'nothing sent to a board that is not there');
  assert.strictEqual(h.notices.length, 1);
  assert.ok(/isn't linked/.test(h.notices[0].details.Problem));
  h.advance(3000); assert.deepStrictEqual(h.sent, []);
  h.advance(3000); assert.deepStrictEqual(h.sent, ['!'], 'paused after the third try');
  assert.ok(h.notices.some((n) => n.title === "Job paused: the mist coolant didn't switch on"));
  // The board comes back: the next try switches it.
  h.xio.linked = true; h.advance(3500);
  assert.deepStrictEqual(h.xioSends(), ['out 1 1']);
  assert.strictEqual(h.ask().relay.output, true);
  assert.strictEqual(h.notices.filter((n) => /didn't switch/.test(n.title) && !/Job paused/.test(n.title)).length, 1, 'told once');
});

test('Wireless I/O: a switch the board never reports is sent again, then given up', () => {
  const h = boot(XIO_ONLY('mist'), { xio: true, key: K });
  h.xio.deaf = true;
  job(h); h.advance(500);
  h.send('M3');
  h.advance(3500); assert.deepStrictEqual(h.xioSends(), ['out 1 1'], 'waits for the report first');
  h.advance(4000); assert.deepStrictEqual(h.xioSends(), ['out 1 1', 'out 1 1'], 'then again');
  assert.ok(/didn't report the switch/.test(h.ask().relay.error));
  h.advance(200000);
  const n = h.xioSends().length;
  assert.strictEqual(n, 15, 'fifteen tries, then it gives up');
  h.advance(30000); assert.strictEqual(h.xioSends().length, n);
  const st = h.ask();
  assert.deepStrictEqual([st.relay.switching], [null]);
});

test('Wireless I/O: on and straight off again: the off goes out at once, and no failure is reported', () => {
  const h = boot(XIO_ONLY('mist', { enabled: false }), { xio: true, key: K });
  h.xio.deaf = true;                 // the board has not reported the "on" yet
  h.advance(500);
  h.ask({ action: 'on' }); h.ask({ action: 'off' });
  h.xio.deaf = false; h.advance(500);
  assert.deepStrictEqual(h.xioSends(), ['out 1 1', 'out 1 0']);
  h.advance(10000);
  assert.deepStrictEqual([h.ask().relay.output, h.ask().relay.error, h.notices.length], [false, null, 0]);
});

test('Wireless I/O: switched on or off elsewhere shows here, and a guarded job pauses when it goes off', () => {
  const h = boot(XIO_ONLY('mist', { guard: true, enabled: false }), { xio: true, outputs: true, key: K });
  h.advance(500);
  assert.deepStrictEqual(Object.keys(h.outs), ['mist']);
  h.xio.outs[1] = 1; h.advance(500);
  assert.strictEqual(h.ask().relay.output, true);
  assert.deepStrictEqual(h.outCalls, ['mist=true'], 'the main-screen switch follows');
  job(h); h.advance(500);
  h.xio.outs[1] = 0; h.advance(500);
  assert.deepStrictEqual(h.sent, ['!']);
  assert.ok(h.notices.some((n) => n.title === 'Job paused: the mist coolant went off' && n.details['Wireless I/O'] === 'OUT2'));
  assert.deepStrictEqual(h.xioSends(), [], 'nothing was switched from here');
});

test('Wireless I/O: the switch on the main screen switches the output; Check mode switches nothing', () => {
  const h = boot(XIO_ONLY('air', { enabled: false }), { xio: true, outputs: true, key: K });
  h.advance(500);
  assert.notStrictEqual(h.flip('air', true), false);
  h.advance(500);
  assert.deepStrictEqual(h.xioSends(), ['out 1 1']);
  h.flip('air', false); h.advance(500);
  assert.deepStrictEqual(h.xioSends(), ['out 1 1', 'out 1 0']);
  h.state.machineStatus = 'Check';
  assert.strictEqual(h.flip('air', true), false);
  h.advance(1000);
  assert.deepStrictEqual(h.xioSends(), ['out 1 1', 'out 1 0']);
});

test('Wireless I/O: a job that starts with a device switched by hand off is caught, as with a Shelly', () => {
  const h = boot(XIO_ONLY('air', { enabled: false, needed: 'pause' }), { xio: true, key: K });
  h.advance(500); job(h); h.advance(1000);
  assert.deepStrictEqual(h.sent, ['!']);
  assert.ok(h.notices.some((n) => n.title === 'The air assist is off' && n.details['Wireless I/O'] === 'OUT2'));
  assert.deepStrictEqual(h.xioSends(), [], 'never switched on by the check');
});

test('Wireless I/O: an older ncSender without the Wireless USB API says so and switches nothing', () => {
  const h = boot(XIO_ONLY('mist'), { key: 'mist' });
  job(h); h.advance(500);
  h.send('M3'); h.advance(1000);
  const st = h.ask();
  assert.strictEqual(st.all.xio.available, false);
  assert.ok(/Update ncSender/.test(st.relay.error), st.relay.error);
  assert.strictEqual(h.requests.length, 0);
});

test('Wireless I/O: odd status lines from the board are read safely', () => {
  const h = boot(XIO_ONLY('mist', { enabled: false }), { xio: true, key: K });
  for (const msg of ['', 'garbage', 'out1=7', 'out1=1x', '$OK out 1 1', 'out11=1', 'status out1=1 dr=zz']) {
    h.xio.message = msg; h.advance(500);
    const r = h.ask().relay;
    assert.strictEqual(r.output, msg === 'status out1=1 dr=zz' ? true : null, msg);
  }
  h.xio.present = false; h.advance(500);
  assert.ok(/isn't linked/.test(h.ask().relay.error));
});

test('Wireless I/O: two devices on one output are refused; a Shelly and an output side by side are fine', () => {
  const h = boot(null, { xio: true, key: 'mist' });
  let st = h.ask({ action: 'save', settings: { mist: XIO({ trigger: 'mist' }), air: XIO({ trigger: 'laser' }) } });
  assert.ok(/use the same Wireless I\/O output \(OUT2\)/.test(st.saveError), st.saveError);
  st = h.ask({ action: 'save', settings: { dust: Object.assign({}, CFG), mist: Object.assign({}, CFG, { host: '192.168.1.52', trigger: 'mist', offMode: 'now' }) } });
  assert.strictEqual(st.saveError, null);
  for (let i = 0; i < 4; i++) { h.advance(500); h.answer(); }
  assert.ok(h.ask().device, 'the mist Shelly said what it is');
  // Moving the mist coolant from its Shelly to the board forgets what the Shelly said; the extractor stays on its Shelly.
  st = h.ask({ action: 'save', settings: { dust: Object.assign({}, CFG), mist: XIO({ trigger: 'mist', offMode: 'now' }) } });
  assert.strictEqual(st.saveError, null);
  assert.deepStrictEqual([h.stored.devices.dust.via, h.stored.devices.mist.via, h.stored.devices.mist.out, h.stored.devices.mist.host], ['shelly', 'xio', 1, '']);
  assert.strictEqual(h.ask().device, null);
  h.advance(500);
  assert.strictEqual(h.requests.filter((r) => r.url.indexOf('192.168.1.52') >= 0 && !r.answered).length, 0, 'the old Shelly is not asked any more');
});

test('Wireless I/O: only for the mist coolant and the air assist; the extractor and the pump stay on a Shelly', () => {
  const h = boot({ version: 2, devices: { dust: XIO(), pump: XIO({ out: 2, ackOut: 2 }) } }, { xio: true });
  const all = h.ask().all;
  assert.deepStrictEqual([all.devices.dust.settings.via, all.devices.pump.settings.via], ['shelly', 'shelly'], 'old or edited settings can not put them there');
  assert.deepStrictEqual(['dust', 'pump', 'mist', 'air'].map((k) => all.devices[k].canBoard), [false, false, true, true]);
  h.ask({ action: 'save', settings: { dust: XIO() } });
  assert.strictEqual(h.stored.devices.dust.via, 'shelly');
  job(h); h.advance(500); h.send('M3'); h.ask({ action: 'on', device: 'pump' }); h.advance(2000);
  assert.deepStrictEqual(h.xio.sends, [], 'nothing reaches the board for them');
  assert.ok(/id="sde-via-row"/.test(fs.readFileSync(path.join(__dirname, '..', 'plugin', 'config.html'), 'utf8')) && /if \(b\.getAttribute\('data-via'\) === 'xio'\) \{ b\.hidden = !d\.canBoard;/.test(fs.readFileSync(path.join(__dirname, '..', 'plugin', 'config.html'), 'utf8')), 'the window only offers it where the plugin allows it');
});

test('Wireless I/O: hours of time: told once, nothing piles up, nothing is sent again and again', () => {
  const h = boot(XIO_ONLY('air', { trigger: 'laser', offMode: 'now', offDelaySec: 1, guard: true }), { xio: true, key: 'air' });
  h.xio.linked = false; job(h); h.advance(500);
  h.send('M4 S500', { laserMode: true });
  h.advance(3600 * 1000);
  assert.strictEqual(h.notices.filter((n) => /^The air assist didn't switch on$/.test(n.title)).length, 1, 'told once in an hour');
  assert.strictEqual(h.sent.filter((c) => c === '!').length, 1, 'paused once');
  assert.deepStrictEqual(h.xioSends(), [], 'nothing sent to a board that is not there');
  h.xio.linked = true; h.xio.deaf = true;
  h.send('M5', { laserMode: true }); h.send('M4 S500', { laserMode: true });
  h.advance(3600 * 1000);
  assert.ok(h.xioSends().length <= 15, 'given up after fifteen tries: ' + h.xioSends().length);
  h.xio.deaf = false; h.state.jobStatus = null; h.state.machineStatus = 'Idle';
  const before = h.xioSends().length;
  for (let i = 0; i < 100; i++) { h.ask({ action: i % 2 ? 'off' : 'on' }); h.advance(180000); }
  assert.strictEqual(h.xioSends().length - before, 100, 'one line per switch, no more');
  const st = h.ask();
  assert.ok(st.recent.length <= 8 && st.all.journal.length <= 20, 'lists stay short');
  assert.deepStrictEqual([st.relay.output, st.relay.error], [false, null]);
});

test('Wireless I/O: the meter for a shop screen lists a device on the board too', () => {
  const h = boot(XIO_ONLY('mist', { trigger: 'mist', offMode: 'now', enabled: false }), { xio: true, key: K });
  h.xio.outs[1] = 1; h.advance(500);
  assert.deepStrictEqual(meterOf(h).devices, [{ key: 'mist', on: true, reach: true, busy: false, amps: null, watts: null, limit: null, load: null }]);
});

// ---- "Update now" in the window: runs the window's own update code against a fake ncSender ----------
// The fetches answer at once (a synchronous stand-in for promises), so every step can be checked in order.
function updWorld(html, P, closeId, opts) {
  opts = opts || {};
  const start = html.indexOf('// ---- Update this plugin from its own window');
  const from = html.indexOf('(function () {', start), end = html.indexOf('\n  })();\n', from) + 8;
  if (start < 0 || from < 0 || end < 8) throw new Error('update code not found in the window');
  const code = html.slice(from, end);
  const sync = (v, bad) => ({ then(a, b) { try { if (bad) return b ? sync(b(v)) : sync(v, true); const r = a ? a(v) : v; return r && r.then ? r : sync(r); } catch (e) { return sync(e, true); } }, catch(b) { return this.then(null, b); } });
  const w = { calls: [], job: null, info: { hasUpdate: false, currentVersion: '1.0.0' }, updateAnswer: { status: 200, body: { success: true } }, stateDown: false, closed: 0, timers: [], intervals: [] };
  const els = {};
  // as in a page, textContent and innerHTML are one content: setting either replaces it
  const elem = (id) => els[id] || (els[id] = { id, hidden: id === P + '-upd' || id === P + '-upd-list', _c: '', className: '', disabled: false, on: {},
    get textContent() { return this._c.replace(/<[^>]*>/g, ''); }, set textContent(v) { this._c = String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;'); },
    get innerHTML() { return this._c; }, set innerHTML(v) { this._c = String(v); },
    addEventListener(t, f) { this.on[t] = f; }, click() { if (id === closeId) w.closed++; if (this.on.click) this.on.click(); } });
  const res = (status, body) => ({ ok: status >= 200 && status < 300, status, json: () => body === undefined ? sync(new Error('no json'), true) : sync(body) });
  const fetch = (url, o) => {
    const m = (o && o.method) || 'GET'; w.calls.push(m + ' ' + url);
    if (/\/check-update$/.test(url)) return sync(res(200, w.info));
    if (/\/api\/server-state$/.test(url)) return w.stateDown ? sync(new Error('offline'), true) : sync(res(200, { jobLoaded: w.job ? { status: w.job } : null }));
    if (/\/update$/.test(url) && m === 'POST') return sync(res(w.updateAnswer.status, w.updateAnswer.body));
    return sync(res(404, {}));
  };
  const root = { querySelector: (sel) => elem(sel.slice(1)) };
  const fn = new Function('root', 'document', 'fetch', 'setTimeout', 'setInterval', 'clearInterval', 'BASE', 'apiBase', 'PLUGIN_ID', code);
  fn(root, { body: { contains: () => true } }, fetch, (f) => w.timers.push(f), (f) => { w.intervals.push(f); return 1; }, () => {}, 'http://nc', () => 'http://nc', opts.id || 'my.plugin');
  w.el = elem; w.P = P;
  w.open = () => { w.timers.splice(0).forEach((f) => f()); };   // the first check, 1.2 s after opening
  w.later = () => { w.intervals.forEach((f) => f()); };         // the 30-minute re-check
  w.text = () => elem(P + '-upd-text').textContent;
  w.go = () => elem(P + '-upd-go').click();
  w.updates = () => w.calls.filter((c) => /^POST .*\/update$/.test(c)).length;
  return w;
}
const UPD_NEW = { hasUpdate: true, currentVersion: '1.0.0', latestVersion: '1.1.0', releaseNotes: "## What's Changed\n\n### New Features\n- **Update**: from the window.\n\n### Bug Fixes\n- **Text**: <b>no</b> markup.\n" };
const UPD_CASES = [
  ['no update: nothing is shown and nothing is installed', (w, ok) => {
    w.open(); ok(w.el(w.P + '-upd').hidden === true, 'hidden'); w.go(); ok(w.updates() === 0, 'no update call');
    ok(w.calls[0] === 'GET http://nc/api/plugins/my.plugin/check-update', 'asks ncSender for this plugin: ' + w.calls[0]);
  }],
  ['an update: the banner names both versions and opening the window installs nothing', (w, ok) => {
    w.info = UPD_NEW; w.open();
    ok(w.el(w.P + '-upd').hidden === false, 'shown');
    ok(w.text() === 'Version 1.1.0 of this plugin is ready. You have 1.0.0. Your settings are kept.', w.text());
    ok(w.updates() === 0 && w.calls.every((c) => /^GET /.test(c)), 'only questions are sent');
  }],
  ["What's new shows the release notes, with any markup in them shown as text", (w, ok) => {
    w.info = UPD_NEW; w.open(); w.el(w.P + '-upd-notes').click();
    const l = w.el(w.P + '-upd-list');
    ok(l.hidden === false, 'list shown');
    ok(l.innerHTML === '<h5>New Features</h5><li><b>Update</b>: from the window.</li><h5>Bug Fixes</h5><li><b>Text</b>: &lt;b&gt;no&lt;/b&gt; markup.</li>', l.innerHTML);
    w.el(w.P + '-upd-notes').click(); ok(l.hidden === true, 'hidden again');
  }],
  ['a running or paused job blocks the update', (w, ok) => {
    w.info = UPD_NEW; w.open();
    ['running', 'paused'].forEach((j) => { w.job = j; w.go(); ok(w.text() === 'A job is running or paused. Update the plugin when the job has finished.', w.text()); });
    ok(w.updates() === 0, 'no update call');
    w.job = 'completed'; w.go(); ok(w.updates() === 1, 'a finished job does not block');
  }],
  ['if the job state cannot be read, nothing is updated', (w, ok) => {
    w.info = UPD_NEW; w.open(); w.stateDown = true; w.go();
    ok(w.updates() === 0, 'no update call'); ok(/Couldn't ask ncSender whether a job is running/.test(w.text()), w.text());
  }],
  ['a failed update is told, with what ncSender said, and can be tried again', (w, ok) => {
    w.info = UPD_NEW; w.open(); w.updateAnswer = { status: 400, body: { error: 'download failed' } }; w.go();
    ok(w.text() === 'The update did not work: download failed. Try again, or update under Settings > Plugins.', w.text());
    ok(w.el(w.P + '-upd-go').textContent === 'Try again', 'button');
    w.updateAnswer = { status: 500, body: undefined }; w.go(); ok(/ncSender answered 500/.test(w.text()), w.text());
    w.updateAnswer = { status: 200, body: { success: true } }; w.go(); ok(w.updates() === 3 && /^Updated to 1.1.0\./.test(w.text()), w.text());
  }],
  ['after the update: reopen the window, the button closes it, and it is not installed twice', (w, ok) => {
    w.info = UPD_NEW; w.open(); w.go();
    ok(w.text() === 'Updated to 1.1.0. Close this window and open it again to use the new version.', w.text());
    ok(w.el(w.P + '-upd-go').textContent === 'Close', 'button reads Close');
    w.go(); ok(w.closed === 1 && w.updates() === 1, 'Close closes and does not update again');
    const before = w.calls.length; w.later(); ok(w.calls.length === before, 'no more checks after the update');
  }],
  ['an update that appears later is found by the 30-minute check', (w, ok) => {
    w.open(); ok(w.el(w.P + '-upd').hidden === true, 'nothing at first');
    w.info = UPD_NEW; w.later(); ok(w.el(w.P + '-upd').hidden === false, 'shown later');
  }],
  ['nonsense from check-update is ignored', (w, ok) => {
    w.info = UPD_NEW; w.open(); w.info = { hasUpdate: 'yes' }; w.later();
    ok(w.text() === 'Version 1.1.0 of this plugin is ready. You have 1.0.0. Your settings are kept.', 'the last good answer stays');
  }]
];
const UPD_HTML = require('fs').readFileSync(require('path').join(__dirname, '..', 'plugin', 'config.html'), 'utf8');
UPD_CASES.forEach(([name, fn]) => test('update from the window: ' + name, () => fn(updWorld(UPD_HTML, 'sdu', 'sde-close'), (c, what) => { if (!c) throw new Error(what || 'condition is false'); })));
test('iVAC over WiFi: the picture has the Shelly 1 Gen3 terminals in the order on the device, 12 V on 12V and L, the 5 V wire on I and O', () => {
  const { fig } = require('./demo/ivac-fig.cjs');
  const svg = fig({});
  const order = ['O', 'I', 'SW', '12V', 'L', 'N'].map((l) => { const m = new RegExp('<text x="(\\d+)" y="393"[^>]*>' + l + '</text>').exec(svg); assert.ok(m, 'terminal ' + l); return +m[1]; });
  assert.deepStrictEqual(order.slice().sort((a, b) => a - b), order, 'left to right: O, I, SW, 12V, L, N');
  assert.ok(order[2] - order[1] > order[1] - order[0], 'the gap between I and SW');
  const end = (id) => { const m = new RegExp('id="' + id + '" d="[^"]*?(\\d+)V328"').exec(svg); assert.ok(m, 'wire ' + id); return +m[1]; };
  assert.strictEqual(end('w-plus'), order[3], 'plus ends on 12V'); assert.strictEqual(end('w-minus'), order[4], 'minus ends on L');
  assert.strictEqual(end('w-in'), order[1], 'the USB side ends on I'); assert.strictEqual(end('w-out'), order[0], 'the plug side ends on O');
  assert.ok(!/id="w-gnd" d="[^"]*V328/.test(svg), 'the ground wire does not go to the Shelly');
  assert.ok(!/#(3fbf6f|2e9e5b|1fb89a|22c55e|10b981)/i.test(svg + fig({ theme: 'light', on: true })), 'no green in the picture');
});

test('README and guide: the README is short and links the guide, and the guide (PDF) was built for this version', () => {
  const fsG = require('fs'), pathG = require('path'), root = pathG.join(__dirname, '..');
  const version = JSON.parse(fsG.readFileSync(pathG.join(root, 'plugin', 'manifest.json'), 'utf8')).version;
  const readme = fsG.readFileSync(pathG.join(root, 'README.md'), 'utf8');
  assert.ok(readme.includes('**Version ' + version + '**'), 'the README names version ' + version);
  assert.ok(readme.includes('(docs/Shelly-Dust-Vacuum-Guide.pdf)') && readme.split(/\s+/).length < 650, 'the README links the guide and stays short');
  assert.strictEqual((readme.match(/!\[[^\]]*\]\([^)]*\.gif/g) || []).length, 1, 'one animation in the README');
  const pdf = fsG.readFileSync(pathG.join(root, 'docs', 'Shelly-Dust-Vacuum-Guide.pdf')).toString('latin1');
  assert.ok(pdf.slice(0, 5) === '%PDF-' && pdf.includes(' ' + version + ': setup and use)'), 'the PDF was built for version ' + version + ' (python3 docs/guide/build.py)');
  const ivac = fsG.readFileSync(pathG.join(root, 'docs', 'iVAC-WiFi-Guide.pdf')).toString('latin1');
  assert.ok(ivac.slice(0, 5) === '%PDF-' && ivac.includes('plugin ' + version + ': wiring and setup)'), 'the iVAC guide was built for version ' + version + ' (node docs/ivac/build.mjs)');
  assert.ok(readme.includes('(docs/iVAC-WiFi-Guide.pdf)') && fsG.readFileSync(pathG.join(root, '.github', 'workflows', 'release.yml'), 'utf8').includes('docs/iVAC-WiFi-Guide.pdf dist/'), 'the iVAC guide is linked and goes into the release');
  const everything = readme + fsG.readFileSync(pathG.join(root, 'docs', 'guide', 'guide.md'), 'utf8') + fsG.readFileSync(pathG.join(root, 'latest_release.md'), 'utf8')
    + fsG.readFileSync(pathG.join(root, 'docs', 'ivac', 'guide.html'), 'utf8') + fsG.readFileSync(pathG.join(root, 'docs', 'ivac', 'README.md'), 'utf8');
  assert.ok(!/tested in simulation|simulated ncSender|not (yet )?(been )?run on a real/i.test(everything), 'no test-status notes in what users read');
});

test('update from the window: only Update now installs, and only after asking about the job', () => {
  const code = UPD_HTML.slice(UPD_HTML.indexOf('// ---- Update this plugin from its own window'));
  const posts = code.split("method: 'POST'").length - 1;
  if (posts !== 1) throw new Error('one POST in the update code, found ' + posts);
  const go = code.slice(code.indexOf("el('sdu-upd-go').addEventListener"));
  if (!(go.indexOf('jobBusy()') >= 0 && go.indexOf('jobBusy()') < go.indexOf("/update'"))) throw new Error('the job is asked about before the update');
  if (/window\.(confirm|alert)\(/.test(code)) throw new Error('no browser dialogs');
});

/* ---------- 0.11: found by the check of 0.10.1 ---------- */

const run = (h, ms, how) => { for (let t = 0; t < ms; t += 500) { h.advance(500); if (how) how(); else h.answer(); } };
const AUTO_PUMP = (o) => ({ version: 2, devices: { pump: Object.assign({}, CFG, { host: PUMP }, o) } });
const HAND_PUMP = (o) => AUTO_PUMP(Object.assign({ enabled: false }, o));
const cutting = (h) => { h.state.machineStatus = 'Run'; h.state.jobStatus = 'running'; };

test('stop code: a hold or an open door near the end of a job never lets go of the work', () => {
  [['Hold:0', 0], ['Hold:0', 5], ['Door:0', 0], ['Door:0', 5]].forEach(([stands, offDelaySec]) => {
    const h = boot(AUTO_PUMP({ offDelaySec }), { key: 'pump' });
    cutting(h); run(h, 1000);
    h.send('M3 S1000', JOB(3)); run(h, 2000);
    h.send('M5', JOB(50)); run(h, 3000);                    // sent; the moves before it are still being cut
    h.state.machineStatus = stands; h.state.jobStatus = 'paused'; run(h, 60000);
    assert.deepStrictEqual(h.sets(), ['id=0&on=true'], stands + ': still on');
    cutting(h); run(h, 30000);
    assert.deepStrictEqual(h.sets(), ['id=0&on=true'], stands + ': on until the cut is done');
    h.send('M30', JOB(51)); h.state.jobStatus = 'completed'; h.state.machineStatus = 'Idle'; run(h, 8000);
    assert.deepStrictEqual(h.sets(), ['id=0&on=true', 'id=0&on=false'], stands + ': and off after it');
  });
});

test('stop code: a pause that the program asks for after its stop code (M0) does switch off', () => {
  const h = boot(Object.assign({}, CFG, { offDelaySec: 1 }));
  cutting(h); run(h, 1000); h.send('M3', JOB(3)); run(h, 1000);
  h.send('M5', JOB(50)); run(h, 1000); h.send('M0', JOB(51));
  h.state.machineStatus = 'Hold:0'; h.state.jobStatus = 'paused'; run(h, 4000);
  assert.deepStrictEqual(h.sets(), ['id=0&on=true', 'id=0&on=false']);
});

test('stop code: a job stopped, or lost, during the hold switches off all the same', () => {
  ['stopped', 'lost'].forEach((how) => {
    const h = boot(Object.assign({}, CFG, { offDelaySec: 1 }));
    cutting(h); run(h, 1000); h.send('M3', JOB(3)); run(h, 1000); h.send('M5', JOB(50));
    h.state.machineStatus = 'Hold:0'; h.state.jobStatus = 'paused'; run(h, 5000);
    if (how === 'stopped') { h.state.jobStatus = 'stopped'; h.state.machineStatus = 'Idle'; } else h.state.connected = false;
    run(h, 4000);
    assert.deepStrictEqual(h.sets(), ['id=0&on=true', 'id=0&on=false'], how);
  });
});

test('stop code: a short program that is sent whole before the machine moves stays on until it is cut', () => {
  [0, 500, 1000].forEach((still) => ['rest', 'now'].forEach((offMode) => {
    const h = boot(Object.assign({}, CFG, { offDelaySec: 0, offMode })); run(h, 10000);
    h.state.jobStatus = 'running';
    h.send('M3 S1', JOB(1)); h.send('G1 X900 F300', JOB(2)); h.send('M5', JOB(3));
    if (still) run(h, still);
    h.state.machineStatus = 'Run'; run(h, 120000);
    assert.deepStrictEqual(h.sets(), ['id=0&on=true'], still + ' ms at rest first');
    h.send('M30', JOB(4)); h.state.jobStatus = 'completed'; h.state.machineStatus = 'Idle'; run(h, 8000);
    assert.deepStrictEqual(h.sets(), ['id=0&on=true', 'id=0&on=false']);
  }));
  // a spin-up at rest for seconds, then the cut: the countdown that had begun is taken back
  const s = boot(CFG); run(s, 10000); s.state.jobStatus = 'running';
  s.send('M3 S1', JOB(1)); s.send('G1 X900 F300', JOB(2)); s.send('M5', JOB(3)); run(s, 4000); s.state.machineStatus = 'Run'; run(s, 120000);
  assert.deepStrictEqual(s.sets(), ['id=0&on=true']);
});

test('stop code: typed by hand while the machine moves, it waits for the machine, and a hold is not the end', () => {
  const h = boot(Object.assign({}, CFG, { offDelaySec: 2 }));
  h.send('M3'); h.answer(); h.state.machineStatus = 'Run'; run(h, 1000);
  h.send('M5'); run(h, 1000); h.state.machineStatus = 'Hold:0'; run(h, 20000);
  assert.deepStrictEqual(h.sets(), ['id=0&on=true']);
  h.state.machineStatus = 'Idle'; run(h, 5000);
  assert.deepStrictEqual(h.sets(), ['id=0&on=true', 'id=0&on=false']);
  // sent by a macro: its own next line says the code was reached, a line from anyone else does not
  ['client', 'macro'].forEach((from) => {
    const g = boot(Object.assign({}, CFG, { offDelaySec: 0 })); g.send('M3'); g.answer(); g.state.machineStatus = 'Run'; run(g, 1000);
    g.send('M5', { sourceId: 'macro' }); g.send('M0', { sourceId: from }); g.state.machineStatus = 'Hold:0'; run(g, 5000);
    assert.strictEqual(g.sets().length, from === 'macro' ? 2 : 1, from);
  });
  // a reset ends it, whatever the last status still says
  const r = boot(Object.assign({}, CFG, { offDelaySec: 0 })); r.send('M3'); r.answer(); r.state.machineStatus = 'Run'; run(r, 1000);
  r.send('M5'); r.state.machineStatus = 'Hold:0'; run(r, 1000); r.send('\u0018', { sourceId: 'system' }); run(r, 3000);
  assert.deepStrictEqual(r.sets(), ['id=0&on=true', 'id=0&on=false']);
});

test('air assist and mist: off when the program reaches the stop code, not when it is sent', () => {
  [['air', 'M4 S800', 'M5', { laserMode: true }], ['mist', 'M7', 'M9', {}]].forEach(([key, on, off, more]) => {
    const h = boot({ version: 2, devices: { [key]: { host: DUST, offDelaySec: 2 } } }, { key });
    assert.strictEqual(h.ask().settings.offMode, 'now');
    cutting(h); run(h, 1000);
    h.send(on, JOB(1, more)); for (let n = 2; n < 6; n++) h.send('G1 X' + n * 100 + ' F100', JOB(n, more));
    h.send(off, JOB(6, more));
    run(h, 240000);
    assert.deepStrictEqual(h.sets(), ['id=0&on=true'], key + ': four minutes of buffered cutting, still on');
    assert.strictEqual(h.ask().stopping, true);
    h.send('M8', { sourceId: 'client' }); h.send('M7.1', JOB(6, more)); run(h, 5000);
    assert.deepStrictEqual(h.sets(), ['id=0&on=true'], key + ': a line from elsewhere, or the same line, proves nothing');
    h.send('G0 X0', JOB(7, more)); run(h, 1500);
    assert.deepStrictEqual(h.sets(), ['id=0&on=true'], key + ': the seconds afterwards');
    run(h, 1500);
    assert.deepStrictEqual(h.sets(), ['id=0&on=true', 'id=0&on=false'], key + ': off while the machine moves on');
  });
});

test('air assist: a stop code at the very end of the job switches off when the job is over, or the machine rests', () => {
  ['completed', 'running'].forEach((job) => {
    const h = boot({ version: 2, devices: { air: { host: DUST, offDelaySec: 0 } } }, { key: 'air' });
    cutting(h); run(h, 1000); h.send('M4 S800', JOB(1, { laserMode: true })); h.send('M5', JOB(2, { laserMode: true })); run(h, 20000);
    assert.deepStrictEqual(h.sets(), ['id=0&on=true']);
    h.state.jobStatus = job; if (job === 'running') h.state.machineStatus = 'Idle'; run(h, 3000);   // over: even if the machine is jogged right away
    assert.deepStrictEqual(h.sets(), ['id=0&on=true', 'id=0&on=false'], job);
  });
});

test('guard: a pump that goes off while the job is paused is told at once, and the job is paused again on resume', () => {
  const h = boot(HAND_PUMP({ guard: true }), { key: 'pump' });
  h.outputs[PUMP] = true; cutting(h); run(h, 5000);
  h.state.machineStatus = 'Hold:0'; h.state.jobStatus = 'paused'; run(h, 3000);
  h.outputs[PUMP] = false; run(h, 10000);
  assert.deepStrictEqual(h.notices.map((n) => n.title), ['The vacuum pump went off']);
  assert.deepStrictEqual(h.sent, [], 'paused already');
  cutting(h); run(h, 1500);
  assert.deepStrictEqual(h.sent, ['!'], 'held again within a moment');
  assert.strictEqual(h.notices[1].title, 'Job paused: the vacuum pump went off');
  run(h, 60000); assert.strictEqual(h.sent.length, 1); assert.strictEqual(h.notices.length, 2);
});

test('guard: got running again during the pause, or switched off here, the job just goes on', () => {
  ['wall', 'window', 'off here'].forEach((how) => {
    const h = boot(HAND_PUMP({ guard: true }), { key: 'pump' });
    h.outputs[PUMP] = true; cutting(h); run(h, 5000);
    h.state.machineStatus = 'Hold:0'; h.state.jobStatus = 'paused'; run(h, 3000);
    h.outputs[PUMP] = false; run(h, 5000);
    if (how === 'wall') h.outputs[PUMP] = true;             // switched on at the wall, and resumed right away
    else { h.ask({ action: how === 'window' ? 'on' : 'off' }); h.answer(); }
    cutting(h); run(h, 30000);
    assert.deepStrictEqual(h.sent, [], how);
  });
});

test('guard: a switch-on that fails during a pause, and a Shelly lost during it, are caught on resume too', () => {
  const h = boot(HAND_PUMP({ guard: true }), { key: 'pump' });
  cutting(h); run(h, 1000); h.state.machineStatus = 'Hold:0'; h.state.jobStatus = 'paused'; run(h, 1000);
  h.ask({ action: 'on' }); run(h, 12000, () => h.fail());
  assert.deepStrictEqual(h.sent, []); assert.strictEqual(h.notices.length, 2, 'the failure, and that the job needs it');
  cutting(h); run(h, 2000, () => h.fail());
  assert.deepStrictEqual(h.sent, ['!']);
  const g = boot(HAND_PUMP({ guard: true }), { key: 'pump' });
  g.outputs[PUMP] = true; cutting(g); run(g, 5000); g.state.machineStatus = 'Hold:0'; g.state.jobStatus = 'paused'; run(g, 1000);
  g.outputs[PUMP] = false; run(g, 5000); cutting(g); run(g, 3000, () => g.fail());
  assert.deepStrictEqual(g.sent, ['!'], 'went off, and now it does not answer either');
  // the job was stopped instead: nothing is left over for the next one
  const e = boot(HAND_PUMP({ guard: true }), { key: 'pump' });
  e.outputs[PUMP] = true; cutting(e); run(e, 5000); e.state.machineStatus = 'Hold:0'; e.state.jobStatus = 'paused'; run(e, 1000);
  e.outputs[PUMP] = false; run(e, 5000); e.state.jobStatus = 'stopped'; e.state.machineStatus = 'Idle'; run(e, 5000); cutting(e); run(e, 20000);
  assert.deepStrictEqual(e.sent, []);
});

test('guard: went off in one pause, put right, and off again in the next: told again, also on the board', () => {
  const x = { version: 2, devices: { mist: { via: 'xio', out: 1, ackOut: 1, enabled: false, guard: true } } };
  [[boot(HAND_PUMP({ guard: true }), { key: 'pump' }), (h, on) => { h.outputs[PUMP] = on; }], [boot(x, { xio: true, key: 'mist' }), (h, on) => { h.xio.outs[1] = on ? 1 : 0; }]].forEach(([h, put]) => {
    put(h, true); cutting(h); run(h, 5000);
    for (let n = 1; n < 3; n++) {
      h.state.machineStatus = 'Hold:0'; h.state.jobStatus = 'paused'; run(h, 1000); put(h, false); run(h, 12000);
      assert.strictEqual(h.notices.length, n); put(h, true); run(h, 1000); cutting(h); run(h, 5000);
    }
    assert.deepStrictEqual(h.sent, []);
  });
  // off during the pause, and once here: after a failed switch-on there is one notice about the job, not two
  const h = boot(HAND_PUMP({ guard: true }), { key: 'pump' }); h.outputs[PUMP] = true; cutting(h); run(h, 5000);
  h.state.machineStatus = 'Hold:0'; h.state.jobStatus = 'paused'; run(h, 1000); h.outputs[PUMP] = false; run(h, 5000);
  h.ask({ action: 'on' }); run(h, 15000, () => h.fail());
  assert.strictEqual(h.notices.filter((n) => /The job is paused/.test(n.message)).length, 1);
});

test('guard: the same on the Wireless I/O board', () => {
  const x = { version: 2, devices: { mist: { via: 'xio', out: 1, ackOut: 1, enabled: false, guard: true } } };
  const h = boot(x, { xio: true, key: 'mist' });
  h.xio.outs[1] = 1; cutting(h); run(h, 2000); h.state.machineStatus = 'Hold:0'; h.state.jobStatus = 'paused'; run(h, 1000);
  h.xio.outs[1] = 0; run(h, 2000);
  assert.deepStrictEqual(h.notices.map((n) => n.title), ['The mist coolant went off']);
  cutting(h); run(h, 1000); assert.deepStrictEqual(h.sent, ['!']);
});

test('guard: a Shelly that stops answering during a job is told once, and the job goes on', () => {
  const h = boot(HAND_PUMP({ guard: true }), { key: 'pump' });
  h.outputs[PUMP] = true; cutting(h); run(h, 5000);
  run(h, 10000, () => h.fail()); assert.strictEqual(h.notices.length, 0, 'a short gap is nothing');
  run(h, 600000, () => h.fail());
  assert.deepStrictEqual(h.notices.map((n) => n.title), ["Check the vacuum pump: it can't be reached"]);
  assert.deepStrictEqual(h.sent, []);
  run(h, 10000); run(h, 60000, () => h.fail()); assert.strictEqual(h.notices.length, 2, 'lost again: told again');
  const q = boot(HAND_PUMP({}), { key: 'pump' }); q.outputs[PUMP] = true; cutting(q); run(q, 5000); run(q, 60000, () => q.fail());
  assert.strictEqual(q.notices.length, 0, 'not without the guard');
  const n = boot(HAND_PUMP({ guard: true }), { key: 'pump' }); n.outputs[PUMP] = true; run(n, 5000); run(n, 60000, () => n.fail());
  assert.strictEqual(n.notices.length, 0, 'not without a job');
});

test('from the Wireless I/O board to a Shelly while a switch is on its way: the Shelly works at once, and the other way round', () => {
  const board = { via: 'xio', out: 1, ackOut: 1, host: '', enabled: true, trigger: 'mist', offMode: 'now', offDelaySec: 0 };
  const shelly = Object.assign({}, CFG, { trigger: 'mist', offMode: 'now', ackHost: DUST });
  const h = boot({ version: 2, devices: { mist: board } }, { xio: true, key: 'mist' });
  h.xio.deaf = true; run(h, 1000); h.ask({ action: 'on' }); run(h, 500);
  assert.strictEqual(h.ask({ action: 'save', settings: shelly }).saveError, null);
  h.ask({ action: 'on' }); run(h, 1000);
  assert.deepStrictEqual(h.sets(), ['id=0&on=true']); assert.strictEqual(h.ask().relay.output, true);
  const g = boot({ version: 2, devices: { mist: shelly } }, { xio: true, key: 'mist' });
  g.ask({ action: 'on' });                                  // not answered yet
  assert.strictEqual(g.ask({ action: 'save', settings: board }).saveError, null);
  g.ask({ action: 'on' }); run(g, 2000); assert.strictEqual(g.ask().relay.output, true); assert.strictEqual(g.xio.outs[1], 1);
  // board, Shelly, board again, with the Shelly's answer still out: the switch goes to the board at once
  g.ask({ action: 'off' }); run(g, 2000); g.ask({ action: 'on' }); run(g, 2000); g.xio.outs[1] = 0; run(g, 1000);
  g.ask({ action: 'save', settings: shelly }); g.ask({ action: 'on' }); g.ask({ action: 'save', settings: board }); const before = g.xioSends().length;
  g.ask({ action: 'on' }); assert.strictEqual(g.xioSends().length, before + 1);
});

test('a Check run never switches off a device that runs, whatever it ends with', () => {
  [['dust', CFG], ['pump', Object.assign({}, CFG, { trigger: 'job' })], ['mist', Object.assign({}, CFG, { trigger: 'mist', offMode: 'now' })]].forEach(([key, s]) => {
    ['completed', 'stopped', 'alarm', 'reset', 'late'].forEach((end) => {
      const h = boot({ version: 2, devices: { [key]: s } }, { key });
      run(h, 1000); h.ask({ action: 'on' }); h.answer(); run(h, 1000);
      h.state.machineStatus = 'Check'; h.state.jobStatus = 'running'; run(h, 1000);
      ['M3 S1000', 'M7', 'M9', 'M5', 'M30'].forEach((l, n) => h.send(l, JOB(n + 1)));
      if (end === 'reset') h.send('\u0018');
      if (end === 'late') { h.state.machineStatus = 'Idle'; h.advance(500); }   // out of Check a moment before the job is reported over
      h.state.jobStatus = end === 'completed' ? 'completed' : 'stopped'; if (end === 'alarm') h.state.machineStatus = 'Alarm'; else run(h, 1000);
      run(h, 500); h.state.machineStatus = 'Idle'; run(h, 20000);
      assert.deepStrictEqual(h.sets(), ['id=0&on=true'], key + ' ' + end);
      cutting(h); run(h, 1000); h.state.jobStatus = 'stopped'; h.state.machineStatus = 'Idle'; run(h, 10000);
      assert.deepStrictEqual(h.sets().slice(-1), ['id=0&on=false'], key + ': a real job after it counts again');
    });
  });
});

test('laser mode: the laser\'s M5 leaves an extractor that was switched on by hand alone', () => {
  const h = boot(CFG); run(h, 1000); h.ask({ action: 'on' }); h.answer(); run(h, 1000);
  ['M3 S1', 'M5', 'M30'].forEach((l, n) => h.send(l, JOB(n + 1, { laserMode: true }))); run(h, 20000);
  assert.deepStrictEqual(h.sets(), ['id=0&on=true']);
  h.send('M5'); run(h, 10000);
  assert.deepStrictEqual(h.sets(), ['id=0&on=true', 'id=0&on=false'], 'the spindle\'s own M5 still stops it');
  const g = boot(CFG); g.send('M3'); run(g, 1000); g.send('M5', { laserMode: true }); run(g, 10000);
  assert.deepStrictEqual(g.sets(), ['id=0&on=true', 'id=0&on=false'], 'started by the spindle, then laser mode: not left running');
  const a = boot({ version: 2, devices: { air: { host: DUST, offDelaySec: 0 } } }, { key: 'air' });
  run(a, 1000); a.ask({ action: 'on' }); a.answer(); run(a, 500); a.send('M5'); run(a, 5000);
  assert.deepStrictEqual(a.sets(), ['id=0&on=true'], 'nor does the spindle\'s M5 stop the air');
});

test('check at job start: a switch-on that is still being tried does not hold up the answer', () => {
  const h = boot(HAND_PUMP({ needed: 'pause' }), { key: 'pump' }); run(h, 1000);
  h.ask({ action: 'on' }); run(h, 500, () => h.fail()); cutting(h); run(h, 1000, () => h.fail());
  assert.deepStrictEqual(h.sent, ['!']); assert.strictEqual(h.notices[h.notices.length - 1].title, "Can't check the vacuum pump");
  run(h, 60000, () => h.fail()); assert.strictEqual(h.sent.length, 1, 'once');
  const ok = boot(HAND_PUMP({ needed: 'pause' }), { key: 'pump' }); run(ok, 1000);
  ok.ask({ action: 'on' }); cutting(ok); ok.advance(500); run(ok, 10000);
  assert.deepStrictEqual(ok.sent, [], 'a switch-on that is only just on its way is waited for');
  const off = boot(HAND_PUMP({ needed: 'pause' }), { key: 'pump' }); off.outputs[PUMP] = true; run(off, 3000);
  off.ask({ action: 'off' }); cutting(off); off.advance(500);
  assert.deepStrictEqual(off.sent, ['!']); assert.strictEqual(off.notices[0].title, 'The vacuum pump is off', 'being switched off counts as off');
});

test('M-codes written together are all read, and a switch line does not hide the code beside it', () => {
  const h = boot({ version: 2, devices: { dust: CFG, pump: Object.assign({}, CFG, { host: PUMP, enabled: false, panelPin: 1 }) } });
  const m = (line) => Array.from(h.call('mCodes', line));
  assert.deepStrictEqual([m('M3M8'), m('M9M5'), m('N10M03S1000M08'), m('T1M6'), m('M62.1M5'), m('M5M9M30'), m('m5m9')], [[3, 8], [9, 5], [3, 8], [6], [5], [5, 9, 30], [5, 9]]);
  h.send('M8M3S1000'); h.answer(); run(h, 1000); assert.deepStrictEqual(h.sets(DUST), ['id=0&on=true']);
  h.send('M9M5'); run(h, 10000); assert.deepStrictEqual(h.sets(DUST), ['id=0&on=true', 'id=0&on=false']);
  h.send('M64 P1 M3 S1000'); h.answer();
  assert.deepStrictEqual([h.sets(PUMP), h.sets(DUST).length], [['id=0&on=true'], 3]);
});

const updating = (key, o, opts) => {
  const h = boot({ version: 2, devices: { [key]: Object.assign({}, CFG, { host: PUMP }, o) } }, Object.assign({ key }, opts));
  h.ver[PUMP] = '1.4.2'; h.offer[PUMP] = '1.5.0'; run(h, 3000); h.ask({ action: 'devices' }); h.answer(); run(h, 1000);
  h.ask({ action: 'fwupdate' }); h.answer(); h.answer(); run(h, 2000);
  assert.ok(h.ask().firmware.updating); return h;
};

test('devices: nothing is switched on while its Shelly updates; it is told once, and a guarded job is paused', () => {
  let h = updating('pump', { enabled: false }, { outputs: true });
  h.ask({ action: 'on' }); assert.strictEqual(h.flip('pump', true), false); run(h, 2500);
  assert.deepStrictEqual(h.sets(), []); assert.strictEqual(h.outs.pump.on, false);
  assert.deepStrictEqual(h.notices.map((n) => n.title), ["The vacuum pump can't switch on now"]);
  h.ver[PUMP] = '1.5.0'; run(h, 10000); assert.strictEqual(h.ask().firmware.updating, null);
  h.ask({ action: 'on' }); run(h, 1000); assert.deepStrictEqual(h.sets(), ['id=0&on=true'], 'and afterwards it can');
  h = updating('dust', { guard: true, panelPin: 1 });
  cutting(h); run(h, 1000); for (let n = 1; n < 6; n++) { h.send('M3', JOB(n)); run(h, 1000); }
  assert.deepStrictEqual(h.sets(), []); assert.deepStrictEqual(h.sent, ['!']); assert.strictEqual(h.notices.length, 2);
  h.send('M64 P1'); run(h, 2000); assert.ok(h.sent.indexOf('M65 P1') > 0, 'the old kind of switch goes back too: ' + h.sent);
});

test('Wireless I/O: only a report that came in after a switch confirms it', () => {
  const x = { version: 2, devices: { mist: { via: 'xio', out: 1, ackOut: 1, offDelaySec: 0, enabled: true } } };
  const make = (seen) => {
    const h = boot(x, { xio: true, key: 'mist' }); let at = h.now, text = 'status out0=0 out1=0 out2=0 out3=0';
    h.sb.pluginContext.dongle.getDevices = () => [{ name: 'xio', connected: true, lastSeenMs: seen ? h.now - at : undefined, lastMessage: text }];
    h.report = (v) => { text = 'status out0=0 out1=' + v + ' out2=0 out3=0'; at = h.now; }; return h;
  };
  let h = make(true); run(h, 500); h.report(1); run(h, 500); assert.strictEqual(h.ask().relay.output, true);
  h.ask({ action: 'off' }); run(h, 500);
  h = make(true); run(h, 500); h.ask({ action: 'on' }); run(h, 500); h.ask({ action: 'off' }); run(h, 1500);
  assert.strictEqual(h.ask().relay.switching, false, 'the old report still says off: that is no answer');
  h.report(1); run(h, 7000); assert.strictEqual(h.ask().relay.switching, false); assert.ok(h.xioSends().filter((s) => s === 'out 1 0').length >= 2, 'sent again: ' + h.xioSends());
  h.report(0); run(h, 4000); h.report(0); run(h, 1000); assert.strictEqual(h.ask().relay.switching, null); assert.strictEqual(h.ask().relay.output, false);
  // an ncSender that does not say when: the board reports every 2 seconds, so 2.5 s later it is in
  h = make(false); run(h, 500); h.ask({ action: 'on' }); run(h, 500); h.ask({ action: 'off' }); run(h, 1500);
  assert.strictEqual(h.ask().relay.switching, false); run(h, 2000); assert.strictEqual(h.ask().relay.switching, null);
});

test('settings: a device that runs keeps its place until it is switched off; one that does not answer can be moved', () => {
  const h = boot(CFG); h.ask({ action: 'on' }); h.answer(); run(h, 1000);
  const to = (o) => h.ask({ action: 'save', settings: Object.assign({}, CFG, o) }).saveError;
  assert.ok(/^Dust extractor: switch it off first/.test(to({ host: '10.0.0.9' })));
  assert.ok(/switch it off first/.test(to({ channel: 1 })) && /switch it off first/.test(to({ host: '' })));
  assert.strictEqual(h.ask().settings.host, DUST); assert.strictEqual(to({ offDelaySec: 9 }), null, 'anything else can be changed');
  run(h, 12000, () => h.fail()); assert.strictEqual(to({ host: '10.0.0.9', offDelaySec: 9 }), null, 'its address changed: the old one is silent');
  const g = boot({ version: 2, devices: { mist: { via: 'xio', out: 1, ackOut: 1 } } }, { xio: true, key: 'mist' }); g.xio.outs[1] = 1; run(g, 1000);
  assert.ok(/switch it off first/.test(g.ask({ action: 'save', settings: { via: 'xio', out: 2, ackOut: 2 } }).saveError));
});

test('a two-channel Shelly: both channels are added up against its limit for the two together, told once', () => {
  const make = (a, off) => {
    const h = boot({ version: 2, devices: { dust: Object.assign({}, CFG, { enabled: false }), pump: Object.assign({}, CFG, { channel: 1, enabled: false }) } });
    h.info[DUST] = { id: 'x', model: 'S3SW-002P16EU', gen: 3, app: 'S2PMG3' }; h.outputs[DUST] = !off; h.power[DUST] = { current: a, apower: 1 }; run(h, 60000); return h;
  };
  let h = make(6); assert.strictEqual(h.ask().load, 'ok'); assert.strictEqual(h.notices.length, 0, '12 of 16 A');
  h = make(7); assert.strictEqual(h.ask().load, 'near'); assert.deepStrictEqual(h.notices.map((n) => n.title), ["The dust extractor and the vacuum pump are close to their Shelly's limit"]);
  assert.strictEqual(h.notices[0].details['Both channels'], '14 A');
  h.power[DUST].current = 8.1 + 0.4; run(h, 60000); assert.strictEqual(h.ask().load, 'over', '17 of 16 A, though each channel may carry 10');
  assert.strictEqual(h.notices.length, 2); assert.ok(/draw more than their Shelly can switch/.test(h.notices[1].title), h.notices[1].title);
  assert.strictEqual(make(9, true).ask().load, null, 'nothing runs, nothing is judged');
  h = make(7); const pump = h.call('deviceByKey', 'pump'), dust = h.call('deviceByKey', 'dust');
  assert.strictEqual(h.call('otherChannel', dust), pump); pump.relay.output = false; assert.strictEqual(h.call('otherChannel', dust), null, 'an idle channel is not added');
  pump.relay.output = true; pump.relay.amps = null; assert.strictEqual(h.call('otherChannel', dust), null);
});

test('the window: On is off during an update, and its texts say what the plugin does', () => {
  assert.ok(/\$\('sde-on'\)\.disabled = !hasHost \|\| !!\(d\.firmware && d\.firmware\.updating\)/.test(UPD_HTML));
  assert.ok(!/ahead of the cut/.test(UPD_HTML) && /reaches the stop code, plus the seconds above/.test(UPD_HTML));
});

test('release: the registry entry names this version, and a push never replaces the files of a published version', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), m = JSON.parse(read('plugin/manifest.json')), e = JSON.parse(read('docs/registry-entry.json'));
  ['id', 'name', 'version', 'description', 'minAppVersion', 'repository', 'category'].forEach((k) => assert.strictEqual(e[k], m[k], k));
  assert.deepStrictEqual(e.platforms, m.platforms);
  const w = read('.github/workflows/release.yml');
  assert.ok(/if \[ "\$REBUILD" = "true" \]; then\s*\n\s*gh release upload "\$TAG" dist\/\* --clobber/.test(w), 'only a rebuild asked for by hand');
  assert.strictEqual((w.match(/--clobber/g) || []).length, 1);
  assert.ok(/REBUILD: \$\{\{ github\.event_name == 'workflow_dispatch' && !inputs\.announce \}\}/.test(w));
  const notes = read('latest_release.md');
  assert.ok(notes.startsWith("## What's Changed\n") && !/`|\|---/.test(notes) && notes.trim().endsWith('/v' + m.version + '/docs/window.gif)'));
});

/* ---------- an output of the controller itself (M64 / M65) ---------- */

// A device on controller output P3, the signal-only notice confirmed for it. Any of the four devices can be on one.
const CPIN = (extra) => Object.assign({}, CFG, { host: '', via: 'pin', pin: 3, ackPin: 3 }, extra || {});
const CPIN_ONLY = (key, extra) => { K = key; return { version: 2, devices: { [key]: CPIN(extra) } }; };
const pinSends = (h) => h.sent.filter((c) => /^M6[45] P\d+$/.test(c));

test('controller output: the dust extractor follows the spindle with M64 and M65, and no Shelly is asked', () => {
  const h = boot(CPIN_ONLY('dust', { offDelaySec: 5, offMode: 'now' }), { key: K });
  job(h); h.advance(500);
  h.send('M3 S12000'); h.advance(500);
  assert.deepStrictEqual(pinSends(h), ['M64 P3']);
  let st = h.ask();
  assert.strictEqual(st.relay.output, true); assert.strictEqual(st.relay.reachable, true);
  h.send('M5'); h.advance(4000);
  assert.deepStrictEqual(pinSends(h), ['M64 P3'], 'the off delay runs first');
  h.advance(2000);
  assert.deepStrictEqual(pinSends(h), ['M64 P3', 'M65 P3']);
  assert.strictEqual(h.ask().relay.output, false);
  assert.deepStrictEqual(h.requests, [], 'no network at all');
  assert.deepStrictEqual(h.notices.filter((n) => /didn't|couldn't|problem/i.test(n.title)), []);
});

test('controller output: On and Off by hand, and old settings without the new fields load as a Shelly', () => {
  const h = boot(CPIN_ONLY('pump', { enabled: false }), { key: K });
  h.advance(500);
  h.ask({ action: 'on' }); h.advance(500);
  h.ask({ action: 'off' }); h.advance(500);
  assert.deepStrictEqual(pinSends(h), ['M64 P3', 'M65 P3']);
  const old = boot({ version: 2, devices: { dust: { host: '10.0.0.7', channel: 0, enabled: true, trigger: 'spindle', offDelaySec: 5 } } });
  const s = old.ask().settings;
  assert.strictEqual(s.via, 'shelly'); assert.strictEqual(s.host, '10.0.0.7'); assert.strictEqual(s.pin, 0); assert.strictEqual(s.ackPin, -1);
});

test('controller output: nothing is sent until the signal-only notice was confirmed for that output', () => {
  const h = boot(CPIN_ONLY('dust', { ackPin: -1 }), { outputs: true, key: K });
  job(h); h.advance(500);
  h.send('M3'); h.advance(2000);
  h.ask({ action: 'on' }); h.advance(500);
  assert.deepStrictEqual(pinSends(h), []);
  assert.deepStrictEqual(Object.keys(h.outs), [], 'not listed as a switch in ncSender either');
  h.ask({ action: 'save', settings: CPIN({ pin: 5, ackPin: 3 }) });
  h.send('M3'); h.advance(500);
  assert.deepStrictEqual(pinSends(h), [], 'confirmed for P3, not for P5');
  h.ask({ action: 'save', settings: CPIN({ pin: 5, ackPin: 5 }) });
  h.send('M3'); h.advance(500);
  assert.deepStrictEqual(pinSends(h), ['M64 P5']);
});

test('controller output: never sent while the machine is disconnected, in alarm, holding or jogging', () => {
  for (const status of ['Alarm', 'Hold', 'Jog', 'Home', 'Door', 'Check', 'Sleep', '']) {
    const h = boot(CPIN_ONLY('dust', { enabled: false }), { key: K });
    h.state.machineStatus = status;
    h.ask({ action: 'on' }); h.advance(60000);
    assert.deepStrictEqual(pinSends(h), [], status);
    assert.strictEqual(h.ask().relay.output === true, false, status + ': not shown as on');
  }
  const h = boot(CPIN_ONLY('dust', { enabled: false }), { key: K });
  h.state.connected = false;
  h.ask({ action: 'on' }); h.advance(60000);
  assert.deepStrictEqual(pinSends(h), []);
  const st = h.ask();
  assert.strictEqual(st.relay.reachable, false);
  assert.ok(/isn't connected/.test(st.relay.error), st.relay.error);
  assert.ok(h.notices.some((n) => /didn't switch on/.test(n.title) && n.details['Controller output'] === 'P3'), JSON.stringify(h.notices));
});

test('controller output: a short jog or hold only delays the switch; it is sent once the machine is idle again', () => {
  const h = boot(CPIN_ONLY('dust', { enabled: false }), { key: K });
  h.state.machineStatus = 'Jog';
  h.ask({ action: 'on' }); h.advance(5000);
  assert.deepStrictEqual(pinSends(h), []);
  assert.deepStrictEqual(h.notices, [], 'no notice for a wait this short');
  h.state.machineStatus = 'Idle'; h.advance(1000);
  assert.deepStrictEqual(pinSends(h), ['M64 P3'], 'sent once, not once per try');
  h.advance(60000);
  assert.deepStrictEqual(pinSends(h), ['M64 P3']);
});

test('controller output: after the machine was away the output counts as off, and is never switched back on by itself', () => {
  const h = boot(CPIN_ONLY('pump', { enabled: false }), { key: K });
  h.ask({ action: 'on' }); h.advance(1000);
  assert.strictEqual(h.ask().relay.output, true);
  h.state.connected = false; h.advance(20000);
  assert.strictEqual(h.ask().relay.reachable, false);
  h.state.connected = true; h.advance(60000);
  assert.strictEqual(h.ask().relay.output, false, 'the controller restarted: not counted as on');
  assert.deepStrictEqual(pinSends(h), ['M64 P3'], 'nothing sent again');
});

test('controller output: two devices, or a device and a main-screen switch, never share an output', () => {
  const h = boot({ version: 2, devices: { dust: CPIN(), pump: CPIN({ pin: 4, ackPin: 4 }) } });
  let r = h.ask({ action: 'save', settings: { dust: CPIN(), pump: CPIN() } });
  assert.ok(/same controller output \(P3\)/.test(r.saveError || r.error || ''), JSON.stringify(r.saveError || r.error));
  r = h.ask({ action: 'save', settings: { dust: CPIN(), pump: Object.assign({}, CFG, { host: '10.0.0.9', panelPin: 3 }) } });
  assert.ok(/P3 is used both/.test(r.saveError || r.error || ''), JSON.stringify(r.saveError || r.error));
  r = h.ask({ action: 'save', settings: { dust: CPIN({ panelPin: 3 }), pump: CPIN({ pin: 4, ackPin: 4 }) } });
  assert.ok(/P3 is the output that switches it/.test(r.saveError || r.error || ''), JSON.stringify(r.saveError || r.error));
  assert.strictEqual(h.stored.devices.pump.pin, 4, 'nothing of the refused saves was kept');
});

test('controller output: nonsense in the new fields is made safe, and a controller output has no Shelly-only options', () => {
  const s = (raw) => boot().call('sanitize', raw, true, true, null, true, false);
  assert.deepStrictEqual([s({ via: 'pin', pin: 99 }).pin, s({ via: 'pin', pin: -4 }).pin, s({ via: 'pin', pin: 'x' }).pin, s({ via: 'pin', ackPin: 99 }).ackPin, s({ via: 'pin', ackPin: null }).ackPin], [7, 0, 0, 7, -1]);
  const p = s({ via: 'pin', host: '10.0.0.7', watchdog: true, pin: 2, ackPin: 2 });
  assert.deepStrictEqual([p.via, p.host, p.ackHost, p.watchdog], ['pin', '', '', false]);
  assert.strictEqual(s({ via: 'nonsense' }).via, 'shelly');
  assert.strictEqual(s({ via: 'xio' }).via, 'shelly', 'the board stays for the devices that may use it');
  const h = boot();
  assert.deepStrictEqual([{ via: 'pin', pin: 1, ackPin: -1 }, { via: 'pin', pin: 1, ackPin: 2 }, { via: 'pin', pin: 1, ackPin: 1 }].map((c) => h.call('isSet', c)), [false, false, true]);
});

test('controller output: with the guard on, an extractor that cannot be switched pauses the job, as with a Shelly', () => {
  const h = boot(CPIN_ONLY('dust', { guard: true }), { key: K });
  job(h); h.advance(500);
  h.state.connected = true; h.state.machineStatus = 'Run';
  // ncSender stops taking plugin commands: every try fails.
  h.sb.pluginContext.sendCommand = (c) => { if (/^M6[45]/.test(c)) throw new Error('refused'); h.sent.push(c); };
  h.send('M3 S12000'); h.advance(30000);
  assert.deepStrictEqual(pinSends(h), []);
  assert.ok(h.sent.indexOf('!') >= 0, 'feed hold: ' + JSON.stringify(h.sent));
});

test('controller output: hours of time: told once, nothing piles up, nothing is sent again and again', () => {
  const h = boot(CPIN_ONLY('dust', { enabled: false }), { key: K });
  h.ask({ action: 'on' }); h.advance(1000);
  for (let i = 0; i < 6 * 3600; i += 30) h.advance(30000);
  assert.deepStrictEqual(pinSends(h), ['M64 P3'], 'on for hours: sent once');
  assert.deepStrictEqual(h.notices, []);
  h.state.machineStatus = 'Alarm';
  h.ask({ action: 'off' });
  for (let i = 0; i < 6 * 3600; i += 30) h.advance(30000);
  assert.deepStrictEqual(pinSends(h), ['M64 P3'], 'in alarm for hours: nothing sent');
  assert.strictEqual(h.notices.length, 1, JSON.stringify(h.notices));
  assert.ok(/switch off/.test(h.notices[0].title) && /Alarm/.test(h.notices[0].details.Problem), JSON.stringify(h.notices[0]));
  assert.ok(h.ask().recent.length <= 20);
});

let failed = 0;
tests.forEach((t) => {
  try { t.fn(); console.log('ok   ' + t.name); }
  catch (e) { failed++; console.log('FAIL ' + t.name + '\n     ' + String(e && e.stack || e).split('\n').slice(0, 4).join('\n     ')); }
});
console.log(failed ? failed + ' of ' + tests.length + ' failed' : 'all ' + tests.length + ' passed');
process.exit(failed ? 1 : 0);
