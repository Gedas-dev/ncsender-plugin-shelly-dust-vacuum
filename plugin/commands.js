/**
 * Shelly Dust & Vacuum: switches up to four Shelly relays (Gen2 or newer,
 * e.g. Shelly 1 Gen3, Shelly 1 Mini Gen3): a dust extractor, a vacuum pump,
 * mist coolant and a laser's air assist. Each has its own Shelly, its own
 * settings and, if wanted, its own switch on ncSender's main screen.
 *
 * Runs in ncSender's plugin engine, so:
 *  - no fetch: a Shelly is reached through pluginContext.http, which needs
 *    the "network" permission in manifest.json;
 *  - every network call is a callback, never a wait: plugin code runs under
 *    a lock the machine's commands also take;
 *  - the plugin window (config.html) talks to this file through onRequest().
 *
 * Switching a device automatically (on for the dust extractor, off for the
 * vacuum pump unless turned on in its settings):
 *  - ON as soon as the start code (M3/M4, or M8 / M7) is on its way to the
 *    controller, or when a job starts ("job" trigger).
 *  - OFF once the stop code (M5/M9, M2/M30) has been sent AND the machine has
 *    come to rest. The sender streams a program ahead of the cut, so the stop
 *    code goes by while the last moves are still being made; waiting for the
 *    machine to rest keeps the device on until they are done. The
 *    "keep running" delay is added on top. A feed hold or an open door is not
 *    rest while those last moves are still to come (see "reached" below).
 *  - Also OFF when a job is stopped, on an alarm, a soft reset, or when the
 *    controller disconnects (each of those stops the spindle without an M5).
 * A device that is not switched automatically is only ever switched by hand.
 *
 * Mist coolant and air assist differ from the extractor in two ways, both
 * settings of any device:
 *  - "offMode: now" switches off when the program reaches the stop code (plus
 *    the delay) instead of waiting for the machine to rest, so the device can
 *    go off and on between operations.
 *  - "startWaitSec" (the mist coolant device only, on a coolant trigger) adds
 *    a dwell (G4) after the start code, so the mist reaches the cutter before
 *    the cut begins. This is the one place this file adds a line to what is
 *    sent. Never in laser mode, where a dwell with the beam on would burn;
 *    and never for the air assist, which is a laser's device.
 * The "laser" trigger follows M3/M4 only while ncSender is in laser mode
 * (the spindle trigger does the opposite).
 *
 * Three safety options, all off unless turned on in the window:
 *  - "watchdog" (dust extractor only): every switch-on carries a 90-second
 *    flip-back timer (Switch.Set ... toggle_after=90) that this file renews
 *    about every 30 seconds. If ncSender or its computer stops, nothing
 *    renews it and the Shelly switches the extractor off by itself.
 *  - "guard": a job is paused (feed hold) when the device didn't switch on,
 *    or is found off or out of reach while it should be running.
 *  - "needed": when a job starts, a device that is switched by hand (the
 *    vacuum pump) is checked: a notice, or a paused job, if it is off.
 *
 * The main-screen switch, one per device:
 *  - ncSender 2.0.246 (Pro 2.0.347) and newer: each device with an address is
 *    registered as an output of its own (pluginContext.outputs). ncSender
 *    lists it in Settings > Auxiliary Outputs; a switch added for it there
 *    calls onSet here, and this file reports every change with setState, so
 *    the switch shows the real state. No controller output is used.
 *  - Older ncSender: the switches are controller outputs (M64 Pn on, M65 Pn
 *    off). Give a device a spare output and add a switch for it: flipping it
 *    sends M64/M65 Pn, which this file sees and passes on to the Shelly; and
 *    when the device is switched any other way, this file sends M64/M65 Pn
 *    itself so the switch shows it. The output is only a marker.
 *
 * Mist coolant and air assist can run on Francis's Wireless I/O board
 * (ncWirelessIO, low voltage only) instead of a Shelly: see "the Wireless I/O
 * board" below. The dust extractor and the vacuum pump are always a Shelly.
 *
 * onBeforeCommand only reads the commands. It returns them untouched and
 * never throws: a plugin that throws there stops the job.
 */

var TICK_MS = 500;
var POLL_WINDOW_MS = 2000;     // how often a relay's state is read while the window is open
var POLL_IDLE_MS = 10000;      // ... and while it is closed
var SETTLE_MS = 1500;          // the machine must be at rest this long before a stop counts
var RETRY_MS = 3000;
var MAX_ATTEMPTS = 15;         // a minute or two of retries, then give up
var HTTP_TIMEOUT_MS = 4000;
var GIVE_UP_MS = 8000;         // a request the host never answers, not even with its own timeout, is given up after this
var MAX_RECENT = 8;
var PANEL_GAP_MS = 1000;       // at most one M64/M65 a second per switch
var RESET = '\u0018';          // soft reset (Ctrl-X)
var WATCHDOG_SEC = 90;         // the Shelly switches off by itself this long after the last renewal
var REARM_MS = 30000;          // how often that timer is renewed
var GUARD_ATTEMPTS = 3;        // failed switch-ons before a guarded job is paused
var LOST_MS = 45000;           // out of reach this long: the watchdog is about to switch it off
var SILENT_MS = 15000;         // a guarded device out of reach this long during a job is reported once

var TRIGGERS = {
  spindle: { on: [3, 4], off: [5, 2, 30], started: 'Spindle started', stopped: 'Spindle stopped' },
  flood: { on: [8], off: [9, 2, 30], started: 'Flood coolant on', stopped: 'Coolant off' },
  mist: { on: [7], off: [9, 2, 30], started: 'Mist coolant on', stopped: 'Coolant off' },
  laser: { on: [3, 4], off: [5, 2, 30], started: 'Laser started', stopped: 'Laser stopped' },
  job: null
};
var MAX_START_WAIT = 10;       // seconds
var NEAR_LIMIT = 0.8;          // from this share of the relay's limit on, the load counts as close to it
var LOAD_HOLD_MS = 15000;      // ... once it has stayed there this long: a motor's start-up surge is over by then
var XIO_NAME = 'xio';          // the Wireless I/O board, as ncSender's Wireless USB knows it
var XIO_OUTPUTS = 4;           // OUT1..OUT4
var PIN_OUTPUTS = 8;           // the controller's outputs P0..P7 (M64 / M65)
var PIN_WAIT_MS = 15000;       // a jog or a hold passes: how long a switch waits for the machine before it counts as a failed try
var XIO_CONFIRM_MS = 4000;     // the board reports its outputs about every 2 s: no report of the switch by then counts as a failed try
var XIO_REPORT_MS = 2500;      // a switch this long ago is in the board's last report for certain
var XIO_LAG_MS = 100;          // a report that came in this soon after a switch was on its way before it
var IDENTIFY_RETRY_MS = 60000; // how soon a Shelly that didn't say what it is is asked again

// The vacuum pump holds the work down: by default nothing but a hand switches it.
// It must never stop by a timer either: no watchdog for it.
var KINDS = [
  { key: 'dust', name: 'dust extractor', title: 'Dust extractor', label: 'Dust Extractor', enabled: true, timer: true, trigger: 'spindle', offMode: 'rest' },
  { key: 'pump', name: 'vacuum pump', title: 'Vacuum pump', label: 'Vacuum Pump', enabled: false, timer: false, trigger: 'spindle', offMode: 'rest' },
  // These two follow their own codes, and go off with them rather than with the machine.
  // Both are low-voltage devices too (a mist pump, an air valve), so they can run on the Wireless I/O board instead.
  { key: 'mist', name: 'mist coolant', title: 'Mist coolant', label: 'Mist Coolant', enabled: true, timer: true, trigger: 'mist', offMode: 'now', wait: true, board: true },
  { key: 'air', name: 'air assist', title: 'Air assist', label: 'Air Assist', enabled: true, timer: true, trigger: 'laser', offMode: 'now', board: true }
];

var DEFAULTS = {
  host: '', channel: 0, enabled: true, trigger: 'spindle', offDelaySec: 5, notify: true, panelPin: -1,
  watchdog: false, guard: false, needed: 'no', offMode: 'rest', startWaitSec: 0,
  ackHost: '',  // the address the amps notice was confirmed for; a new address asks again
  via: 'shelly',  // 'shelly', 'xio' or 'pin': a Shelly relay, an output of Francis's Wireless I/O board (ncWirelessIO), or an output of the controller itself
  out: 0,         // the Wireless I/O output, 0..3 (OUT1..OUT4 on the board)
  ackOut: -1,     // the output the low-voltage notice was confirmed for; -1 none
  pin: 0,         // the controller's own output, 0..7 (P0..P7): switched with M64 / M65
  ackPin: -1      // the controller output the signal-only notice was confirmed for; -1 none
};

function newDevice(kind) {
  return {
    key: kind.key,
    name: kind.name,
    title: kind.title,
    label: kind.label,     // its name in ncSender's list of outputs
    autoByDefault: kind.enabled,
    canTimer: !!kind.timer,
    canWait: !!kind.wait,  // may add a dwell after its start code (mist coolant only)
    canBoard: !!kind.board, // may run on the Wireless I/O board (mist coolant and air assist; the extractor and the pump are mains machines)
    preset: { trigger: kind.trigger || DEFAULTS.trigger, offMode: kind.offMode || DEFAULTS.offMode },
    cfg: null,
    // The relay as last heard from, and what is still to be sent to it.
    relay: {
      target: null,        // true / false while a switch is still to be confirmed, else null
      busy: false,         // a Switch.Set is in flight
      attempts: 0,
      retryAt: 0,
      notified: false,     // the operator has been told about this failure
      output: null,        // true / false, or null while the Shelly can't be reached
      known: null,         // the last state the Shelly confirmed; kept while it can't be reached
      epoch: 0,            // counts switches, so an older status reading can be told apart
      reachable: null,
      error: null,
      polling: false,
      lastPollAt: 0,
      armedAt: 0,          // when the watchdog timer was last set by this file; 0 when it isn't
      timer: null,         // the Shelly's own timer as last read: { startedAt, duration } or null
      lostSince: 0,        // when the Shelly first stopped answering; 0 while it answers
      sentAt: 0,           // Wireless I/O: when the last switch was sent, waiting for the board to report it
      sentOn: null,        // ... and which way it went
      // What the relay is, and what runs through it (a metering relay only).
      info: null,          // { model, app, id, name, ver, mac, gen } as the Shelly gave it, once it has
      infoBusy: false,
      infoAt: 0,           // when it was last asked
      limit: null,         // { amps, total } read from the model number; null for a model not known here
      amps: null,          // the current right now; null on a relay that doesn't measure it
      watts: null,
      tempC: null,         // the relay's own temperature, which every Shelly switch reports
      tempF: null,
      peak: null,          // the highest current since it was switched on
      faults: [],          // what the Shelly's own protection reports: overpower, overtemp ...
      faultsTold: '',
      load: null,          // 'ok' / 'near' / 'over' against the limit; null when either is unknown
      nearSince: 0,
      overSince: 0,
      loadTold: null,      // the operator has been told about 'near' or 'over' in this run
      // What the relay does when the Shelly powers up (Switch.GetConfig initial_state), for the Devices page.
      powerOn: null,
      powerOnAt: 0,
      powerOnBusy: false
    },
    // What the safety options go by.
    watch: {
      expect: false,       // the device should be running: it was switched on and not switched off here
      tripped: false,      // a job was paused for it already; not again until it is switched on anew
      missing: null,       // { what, problem }: it stopped while the job was paused; looked at again when the job goes on
      silentTold: false,   // the operator has been told that it is out of reach
      checkAt: 0           // a job has just started: look at the device's real state first
    },
    // A pending automatic switch-off.
    auto: {
      pendingOff: 0,       // a stop was seen at this time; waiting for the machine to rest
      offAt: 0,            // the machine is at rest; switch off at this time
      offWhy: '',
      source: null,        // who sent the stop code ('job', a macro ...); null when it was not a code
      line: 0,             // ... and on which line of the program
      reached: true,       // the controller is past that code: every move before it is done
      byCode: false        // it was switched on by its start code, not by hand
    },
    // The main-screen switch: what it shows (as far as this file knows) and what it should show.
    panel: {
      shown: null,         // true / false, or null before anything is known (ncSender starts with it off)
      want: null,
      sentAt: 0
    },
    // The device as an output of ncSender's own (pluginContext.outputs).
    out: {
      registered: false,
      shown: null          // what ncSender was last told it is
    },
    recent: [],            // [{ t, on, why }] newest first
    test: { state: 'idle', host: '', error: null, device: null }
  };
}

var devices = [];
for (var di = 0; di < KINDS.length; di++) devices.push(newDevice(KINDS[di]));

// What the machine was doing at the last tick.
var machine = {
  seen: false,
  lastJob: '',
  lastStatus: '',
  lastConnected: false,
  checkRun: false,         // the job now running (or just ended) is a Check run: it cuts nothing
  restSince: 0             // when the machine was first seen at rest; 0 while it moves
};

var loaded = false;        // settings read from pluginContext.storage
var lastAsked = 0;         // when the window last asked for the status

function buildInitialConfig(raw) { return raw || {}; }

/* ---------- host ---------- */

function host() { return typeof pluginContext !== 'undefined' && pluginContext ? pluginContext : null; }

function hasHttp() {
  var h = host();
  return !!(h && h.http && typeof h.http.request === 'function' && h.storage);
}

// pluginContext.log is deliberately not used anywhere in this file: it crashes
// the packaged ncSender app. What would be logged is kept here instead, and
// handed to the window with the status (as "journal").
var journal = [];
function log(message) {
  journal.unshift({ t: Date.now(), text: String(message) });
  if (journal.length > 20) journal.length = 20;
}

function serverState() {
  var h = host();
  try { return h && typeof h.getServerState === 'function' ? h.getServerState() : null; } catch (e) { return null; }
}

function deviceByKey(key) {
  for (var i = 0; i < devices.length; i++) if (devices[i].key === key) return devices[i];
  return null;
}

/* ---------- settings ---------- */

/** "http://192.168.1.50/" -> "192.168.1.50"; "" when it isn't an address. */
function cleanHost(value) {
  var text = String(value === undefined || value === null ? '' : value).trim();
  text = text.replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  return /^[A-Za-z0-9]([A-Za-z0-9.\-]*[A-Za-z0-9])?(:\d{1,5})?$/.test(text) ? text : '';
}

function clampInt(value, lo, hi, fallback) {
  var n = parseInt(value, 10);
  if (!isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, n));
}

function sanitize(raw, autoByDefault, canTimer, preset, canWait, canBoard) {
  var src = raw && typeof raw === 'object' ? raw : {};
  var auto = autoByDefault === undefined ? DEFAULTS.enabled : !!autoByDefault;
  var first = preset || DEFAULTS;
  // On the Wireless I/O board there is no Shelly: no address, so nothing Shelly-only (firmware, amps, the timer) applies.
  // On a controller output there is none either: it only gives a signal (a trigger input, the coil of a relay).
  var via = src.via === 'xio' && canBoard === true ? 'xio' : src.via === 'pin' ? 'pin' : 'shelly';
  var noShelly = via !== 'shelly';
  return {
    host: noShelly ? '' : cleanHost(src.host),
    channel: clampInt(src.channel, 0, 7, DEFAULTS.channel),
    enabled: src.enabled === undefined ? auto : !!src.enabled,
    trigger: typeof src.trigger === 'string' && TRIGGERS.hasOwnProperty(src.trigger) ? src.trigger : first.trigger,
    offDelaySec: clampInt(src.offDelaySec, 0, 600, DEFAULTS.offDelaySec),
    notify: src.notify === undefined ? DEFAULTS.notify : !!src.notify,
    panelPin: clampInt(src.panelPin, -1, 15, DEFAULTS.panelPin),
    watchdog: canTimer !== false && !noShelly && !!src.watchdog,
    guard: !!src.guard,
    needed: src.needed === 'warn' || src.needed === 'pause' ? src.needed : DEFAULTS.needed,
    offMode: src.offMode === 'rest' || src.offMode === 'now' ? src.offMode : first.offMode,
    startWaitSec: canWait === false ? 0 : clampInt(src.startWaitSec, 0, MAX_START_WAIT, DEFAULTS.startWaitSec),
    // Settings from before 0.7 have no such field: an address that was already in use counts as confirmed.
    ackHost: noShelly ? '' : (typeof src.ackHost === 'string' ? cleanHost(src.ackHost) : cleanHost(src.host)),
    via: via,
    out: clampInt(src.out, 0, XIO_OUTPUTS - 1, DEFAULTS.out),
    ackOut: clampInt(src.ackOut, -1, XIO_OUTPUTS - 1, DEFAULTS.ackOut),
    pin: clampInt(src.pin, 0, PIN_OUTPUTS - 1, DEFAULTS.pin),
    ackPin: clampInt(src.ackPin, -1, PIN_OUTPUTS - 1, DEFAULTS.ackPin)
  };
}

/**
 * Set up: a Shelly with an address, or a Wireless I/O or controller output whose notice was confirmed.
 * Only a set-up device is ever switched, and only one that is set up is listed with ncSender.
 */
function isSet(s) { return !!s && (s.via === 'xio' ? s.ackOut === s.out : s.via === 'pin' ? s.ackPin === s.pin : !!s.host); }

/** Settings as saved: { devices: { dust: {...}, pump: {...} } }. Before 0.3 it was the dust extractor's alone. */
function readSaved(saved) {
  var out = {};
  var byKey = saved && typeof saved === 'object' && saved.devices && typeof saved.devices === 'object' ? saved.devices : null;
  for (var i = 0; i < devices.length; i++) {
    var d = devices[i];
    var raw = byKey ? byKey[d.key] : (d.key === 'dust' ? saved : null);
    out[d.key] = sanitize(raw, d.autoByDefault, d.canTimer, d.preset, d.canWait, d.canBoard);
  }
  return out;
}

function load() {
  if (loaded) return;
  loaded = true;
  var saved = null;
  try { if (hasHttp()) saved = pluginContext.storage.get(); } catch (e) { }
  var all = readSaved(saved);
  for (var i = 0; i < devices.length; i++) devices[i].cfg = all[devices[i].key];
  syncOutputs();
}

/* ---------- reading G-code ---------- */

/** The M-codes in one line of G-code, in order: "N10 M03 S18000 (go)" -> [3]. */
function mCodes(line) {
  if (line.indexOf('M') < 0 && line.indexOf('m') < 0) return [];
  var text = line.replace(/\([^)]*\)/g, ' ').replace(/;.*$/, '').toUpperCase();
  // Named parameters and subroutine names can hold an M and a digit.
  text = text.replace(/<[^>]*>/g, ' ').replace(/^\s+/, '');
  var first = text.charAt(0);
  if (first === '$' || first === '[' || first === '%') return [];
  var codes = [];
  var re = /(^|[^A-Z])M\s*(\d+)(\.\d+)?/g;
  var m;
  while ((m = re.exec(text)) !== null) {
    if (!m[3]) codes.push(parseInt(m[2], 10));
    re.lastIndex--;        // "M9M5": the 9 is also what stands before the next M
  }
  return codes;
}

/** "M64 P2" -> { on: true, pin: 2 }, "M65 P2" -> { on: false, pin: 2 }; null for anything else. */
function pinCommand(line) {
  if (line.indexOf('6') < 0) return null;
  var text = line.replace(/\([^)]*\)/g, ' ').replace(/;.*$/, '').toUpperCase();
  var m = /(^|[^A-Z])M0*6([45])\s*P\s*(\d+)(?![\d.])/.exec(text);
  return m ? { on: m[2] === '4', pin: parseInt(m[3], 10) } : null;
}

/* ---------- the Shelly ---------- */

function rpcUrl(s, method, query) {
  return 'http://' + s.host + '/rpc/' + method + (query ? '?' + query : '');
}

/** The query of a Switch.Set; a switch-on can carry the watchdog's flip-back timer. */
function setQuery(s, on, timed) {
  return 'id=' + s.channel + '&on=' + (on ? 'true' : 'false') + (on && timed ? '&toggle_after=' + WATCHDOG_SEC : '');
}

/**
 * One request to a Shelly. False when it could not even be sent. It never throws,
 * and neither does the answer: a host that fails must not take the plugin's timer,
 * the window or a running job down with it.
 *
 * Every request is answered exactly once. If the host never calls back, not even with
 * its own timeout, giveUp() answers for it: otherwise a relay would stay "busy" for good
 * and could not be switched off any more.
 */
var waiting = [];
function request(url, done) {
  var call = { at: Date.now(), over: false, finish: null };
  call.finish = function (res) {
    if (call.over) return;
    call.over = true;
    try { done(res); } catch (e) { log('answer: ' + (e && e.message ? e.message : e)); }
  };
  var sent = false;
  try { sent = pluginContext.http.request({ url: url, timeoutMs: HTTP_TIMEOUT_MS }, call.finish) !== false; } catch (e) { sent = false; }
  if (!sent) { call.over = true; return false; }
  if (!call.over) waiting.push(call);
  return true;
}

/** Answer, as "no answer", every request the host has left hanging for too long. */
function giveUp(now) {
  if (!waiting.length) return;
  var still = [];
  var late = [];
  for (var i = 0; i < waiting.length; i++) {
    var call = waiting[i];
    if (call.over) continue;
    if (now - call.at >= GIVE_UP_MS) late.push(call); else still.push(call);
  }
  waiting = still;
  for (var j = 0; j < late.length; j++) late[j].finish({ ok: false, status: 0, body: '', error: 'no answer' });
}

/** Text from an answer, or '' when it is anything else. */
function str(value, max) { return typeof value === 'string' ? value.slice(0, max || 80) : ''; }

function parseJson(text) {
  try { var v = JSON.parse(text); return v && typeof v === 'object' ? v : null; } catch (e) { return null; }
}

/** What went wrong with an answer, in words; null when it is fine. */
function problemOf(res, hostName, expectKey) {
  if (res && res.ok) {
    var body = parseJson(res.body);
    if (body && (!expectKey || body.hasOwnProperty(expectKey))) return null;
    return hostName + " answered, but not like a Shelly Gen2 or newer.";
  }
  if (res && res.status === 401) return "The Shelly asks for a password. Turn off authentication on the device: this plugin can't sign in.";
  if (res && res.status) {
    var err = parseJson(res.body);
    if (err && err.message) return 'The Shelly refused: ' + err.message;
    if (res.status === 404) return hostName + " answered, but not like a Shelly Gen2 or newer.";
    return 'The Shelly answered with an error (' + res.status + ').';
  }
  return "Can't reach the Shelly at " + hostName + (res && res.error ? ' (' + res.error + ')' : '') + '.';
}

function note(d, on, why) {
  d.recent.unshift({ t: Date.now(), on: on, why: why || '' });
  if (d.recent.length > MAX_RECENT) d.recent.length = MAX_RECENT;
}

/** Where a device is connected, for a notice: { Shelly: '192.168.1.50' } or { 'Wireless I/O': 'OUT2' }. */
function where(d) {
  return d.cfg.via === 'xio' ? { 'Wireless I/O': 'OUT' + (d.cfg.out + 1) } : d.cfg.via === 'pin' ? { 'Controller output': 'P' + d.cfg.pin } : { Shelly: d.cfg.host };
}

function warn(d, on, problem, s, wasOn) {
  log('Could not switch the ' + d.name + ' ' + (on ? 'on' : 'off') + ': ' + problem);
  // A Shelly that is unplugged can't be switched off, and doesn't need to be:
  // only say so when the device was last seen running.
  if (!s.notify || (!on && !wasOn)) return;
  var h = host();
  try {
    if (h && typeof h.showNotice === 'function') {
      var details = where(d);
      details.Problem = problem;
      h.showNotice('The ' + d.name + " didn't switch " + (on ? 'on' : 'off'),
        'ncSender keeps trying for a minute or two.', details);
    }
  } catch (e) { }
}

/* ---------- ncSender's own outputs ---------- */

/** pluginContext.outputs, or null on an ncSender that doesn't have it yet. */
function outputsApi() {
  var h = host();
  var o = h ? h.outputs : null;
  return o && typeof o.register === 'function' && typeof o.setState === 'function' ? o : null;
}

/** The switch in ncSender was flipped (or its line came by in a macro or a program). */
function setFromOutput(d, on) {
  try {
    load();
    // Not switched: ncSender puts its switch back. A Check-mode run switches nothing.
    if (!isSet(d.cfg) || machineIs(serverState(), 'check')) return false;
    // ncSender takes the output to be as asked once this returns.
    d.out.shown = on;
    if (on) { if (!startDevice(d, 'Switch in ncSender')) { d.out.shown = false; return false; } }
    else stopNow(d, 'Switch in ncSender');
    return true;
  } catch (e) {
    log('output ' + d.key + ': ' + (e && e.message ? e.message : e));
    return false;
  }
}

function setterFor(d) { return function (on) { return setFromOutput(d, !!on); }; }

/** List every device that has an address with ncSender's outputs; take the others off the list. */
function syncOutputs() {
  var api = outputsApi();
  if (!api) return;
  for (var i = 0; i < devices.length; i++) {
    var d = devices[i];
    var wanted = isSet(d.cfg);
    try {
      if (wanted && !d.out.registered) {
        d.out.registered = api.register({ id: d.key, name: d.label, onSet: setterFor(d) }) !== false;
        d.out.shown = false;       // a new output starts off; it is told if the device runs
      } else if (!wanted && d.out.registered) {
        if (typeof api.remove === 'function') api.remove(d.key);
        d.out.registered = false;
        d.out.shown = null;
      }
    } catch (e) { log('outputs: ' + (e && e.message ? e.message : e)); }
  }
}

/** Tell ncSender what the device is doing now, however it was switched. */
function syncOutput(d) {
  var want = d.panel.want;
  if (!d.out.registered || want === null || want === d.out.shown) return;
  var api = outputsApi();
  if (!api) return;
  d.out.shown = want;
  try { api.setState(d.key, want); } catch (e) { }
}

/** The line that switches a device's output on, for a macro: "(PLUGIN:<id>:out dust 1)". */
function outputCommand(d) {
  var api = outputsApi();
  try { return api && d.out.registered && typeof api.command === 'function' ? String(api.command(d.key, true)) : null; } catch (e) { return null; }
}

/* ---------- safety: pausing a job ---------- */

function tell(title, message, details) {
  var h = host();
  try { if (h && typeof h.showNotice === 'function') h.showNotice(title, message, details); } catch (e) { }
}

/** Feed hold, if a job is running right now. True when it was sent. */
function holdJob(d) {
  var h = host();
  var st = serverState();
  if (!h || typeof h.sendCommand !== 'function' || !st || !st.connected) return false;
  if (String(st.jobStatus || '') !== 'running' || machineIs(st, 'check')) return false;
  try { h.sendCommand('!', 'Feed hold (' + d.title + ')'); } catch (e) { return false; }
  return true;
}

/** The device isn't running though it should be. With "guard" on, a running job is paused, once. */
function trip(d, what, problem) {
  log(d.title + ' ' + what + (problem ? ': ' + problem : ''));
  if (!d.cfg.guard || d.watch.tripped) return;
  var details = where(d);
  if (problem) details.Problem = problem;
  var st = serverState();
  if (st && String(st.jobStatus || '') === 'paused' && !machineIs(st, 'check')) {
    // Paused already: say so now, and look again the moment the job goes on (see goesOn).
    if (d.watch.missing) return;
    d.watch.missing = { what: what, problem: problem };
    note(d, false, 'While the job was paused: ' + what);
    tell('The ' + d.name + ' ' + what, 'The job is paused. Get it running again before you resume.', details);
    return;
  }
  if (!holdJob(d)) {
    // No job running: nothing to pause, nothing to say. A job that is running and could
    // not be paused (the controller took no command) must not go on unnoticed.
    if (!st || String(st.jobStatus || '') !== 'running' || machineIs(st, 'check')) return;
    d.watch.tripped = true;
    note(d, false, "Couldn't pause the job: " + what);
    tell('The ' + d.name + ' ' + what + ", and the job couldn't be paused", 'Pause the job yourself, then get it running again.', details);
    return;
  }
  d.watch.tripped = true;
  note(d, false, 'Job paused: ' + what);
  tell('Job paused: the ' + d.name + ' ' + what, 'Get it running again, then resume the job.', details);
}

/** The job runs again, and a device that stopped during the pause still isn't running: pause it once more. */
function stillMissing(d, problem) {
  var m = d.watch.missing;
  if (!m || machine.lastJob !== 'running') return;
  d.watch.missing = null;
  trip(d, m.what, problem || m.problem);
}

/** A job has just started and this device, switched by hand, isn't running (or can't be asked). */
function startProblem(d, off, problem) {
  var pause = d.cfg.needed === 'pause' && holdJob(d);
  var title = off ? 'The ' + d.name + ' is off' : "Can't check the " + d.name;
  log('Job start: ' + title + (pause ? ' (job paused)' : ''));
  if (pause) note(d, false, 'Job paused: ' + (off ? 'it was off' : "it couldn't be checked"));
  var details = where(d);
  if (problem) details.Problem = problem;
  tell(title, pause ? 'The job is paused. Switch it on, then resume.' : 'The job is running without it.', details);
}

/**
 * Set, renew or take away the watchdog's timer on a relay that is on.
 * Only ever called with the Shelly's own answer that the relay is on (see
 * poll): a Switch.Set here must never switch on a device that was switched
 * off somewhere else a moment ago.
 */
function arm(d, s, timed) {
  var relay = d.relay;
  if (relay.busy || relay.target !== null) return;
  relay.busy = true;
  relay.epoch++;
  var sent = request(rpcUrl(s, 'Switch.Set', setQuery(s, true, timed)), function (res) {
    relay.busy = false;
    relay.epoch++;
    if (d.cfg.host === s.host && d.cfg.channel === s.channel && !problemOf(res, s.host, 'was_on')) {
      relay.armedAt = timed ? Date.now() : 0;
      if (!timed) relay.timer = null;
    }
    // A switch asked for meanwhile goes out now.
    flush(d, Date.now());
  });
  if (sent === false) relay.busy = false;
}

/** Ask for a relay to be on or off. Sends now, and again until it is confirmed. */
function switchRelay(d, on, why) {
  var relay = d.relay;
  relay.target = on;
  relay.attempts = 0;
  relay.retryAt = 0;
  relay.notified = false;
  d.panel.want = on;
  d.watch.expect = on;
  if (on) d.watch.tripped = false;
  else d.watch.missing = null;   // switched off here: meant to be off
  note(d, on, why);
  log(d.title + ' ' + (on ? 'ON' : 'OFF') + (why ? ': ' + why : ''));
  flush(d, Date.now());
}

function flush(d, now) {
  if (d.cfg.via === 'xio') return xioFlush(d, now);
  if (d.cfg.via === 'pin') return pinFlush(d, now);
  var relay = d.relay;
  if (relay.busy || relay.target === null || now < relay.retryAt) return;
  var s = d.cfg;
  if (!s.host || !hasHttp()) { relay.target = null; return; }
  var on = relay.target;
  var wasOn = relay.known === true;
  var timed = on && s.watchdog;
  relay.busy = true;
  relay.epoch++;
  var sent = request(rpcUrl(s, 'Switch.Set', setQuery(s, on, timed)), function (res) {
    relay.busy = false;
    relay.epoch++;
    // The address was changed while this was on its way: the answer is another device's.
    var current = d.cfg;
    if (current.host !== s.host || current.channel !== s.channel) { flush(d, Date.now()); return; }
    var problem = problemOf(res, s.host, 'was_on');
    if (!problem) {
      // On from off, or off: what it carried before says nothing about now. (A second "on" while it runs changes nothing.)
      if (!(wasOn && on)) clearLoad(relay);
      relay.output = on;
      relay.known = on;
      relay.reachable = true;
      relay.error = null;
      relay.lostSince = 0;
      relay.armedAt = timed ? Date.now() : 0;
      if (!timed) relay.timer = null;
      if (relay.target === on) relay.target = null;
      else flush(d, Date.now());
      return;
    }
    relay.reachable = !!(res && res.status);
    relay.error = problem;
    if (!relay.reachable) { relay.amps = null; relay.watts = null; relay.tempC = null; relay.tempF = null; relay.load = null; relay.nearSince = 0; relay.overSince = 0; }
    // Asked for the opposite meanwhile: that is what matters now.
    if (relay.target !== on) { relay.attempts = 0; relay.retryAt = 0; flush(d, Date.now()); return; }
    relay.attempts++;
    if (!relay.notified) { relay.notified = true; warn(d, on, problem, s, wasOn); }
    if (on && relay.attempts === GUARD_ATTEMPTS) trip(d, "didn't switch on", problem);
    if (relay.attempts >= MAX_ATTEMPTS) {
      relay.target = null;
      // The switch must not go on saying "on" for a device that never started.
      if (on) { d.panel.want = false; d.watch.expect = false; }
      log('Gave up switching the ' + d.name + ' ' + (on ? 'on' : 'off'));
    }
    else relay.retryAt = Date.now() + RETRY_MS;
  });
  if (sent === false) {
    relay.busy = false;
    relay.target = null;
    relay.error = 'The Shelly address is not valid.';
  }
}

/** Read a relay's real state, so the window shows a switch made elsewhere (the Shelly app, a wall switch). */
function poll(d, now) {
  if (d.cfg.via === 'xio') return xioPoll(d, now);
  if (d.cfg.via === 'pin') return pinPoll(d, now);
  var relay = d.relay;
  var s = d.cfg;
  if (!s.host || !hasHttp() || relay.polling || relay.busy || relay.target !== null) return;
  // Often while someone is looking, while a guarded job runs, or when a job has just started.
  var jobOn = machine.lastJob === 'running' || machine.lastJob === 'paused';
  var often = now - lastAsked < 5000 || (s.guard && jobOn && d.watch.expect) || d.watch.checkAt;
  var every = often ? POLL_WINDOW_MS : POLL_IDLE_MS;
  if (now - relay.lastPollAt < every) return;
  relay.lastPollAt = now;
  relay.polling = true;
  var epoch = relay.epoch;
  var sent = request(rpcUrl(s, 'Switch.GetStatus', 'id=' + s.channel), function (res) {
    relay.polling = false;
    // Settings changed, or a switch went out, while this was on its way: it is stale.
    if (d.cfg !== s || relay.epoch !== epoch || relay.busy || relay.target !== null) return;
    var problem = problemOf(res, s.host, 'output');
    if (problem) {
      relay.reachable = !!(res && res.status);
      relay.error = problem;
      if (!relay.reachable) {
        relay.output = null;
        relay.amps = null; relay.watts = null; relay.tempC = null; relay.tempF = null; relay.load = null; relay.nearSince = 0; relay.overSince = 0;
        if (!relay.lostSince) relay.lostSince = Date.now();
      }
      if (d.watch.checkAt) { d.watch.checkAt = 0; startProblem(d, false, problem); }
      stillMissing(d, problem);
      return;
    }
    var body = parseJson(res.body);
    var out = !!body.output;
    var before = relay.known;
    relay.reachable = true;
    relay.error = null;
    relay.lostSince = 0;
    relay.output = out;
    relay.known = out;
    relay.timer = typeof body.timer_started_at === 'number'
      ? { startedAt: body.timer_started_at, duration: body.timer_duration } : null;
    d.panel.want = out;
    identify(d, s);
    watchLoad(d, s, body, out);
    var check = d.watch.checkAt;
    d.watch.checkAt = 0;
    if (out) {
      // Switched on somewhere else: from now on it should be running too.
      if (before !== true) d.watch.tripped = false;
      d.watch.expect = true;
      d.watch.missing = null;
      var t = Date.now();
      if (s.watchdog) { if (!relay.armedAt || t - relay.armedAt >= REARM_MS) arm(d, s, true); }
      else if (relay.armedAt) arm(d, s, false);   // the option was turned off while it runs: take the timer away
      return;
    }
    relay.armedAt = 0;
    if (d.watch.expect) {
      // Nothing here switched it off: the Shelly app, a wall switch, its own protection, the watchdog.
      d.watch.expect = false;
      trip(d, 'went off');
    } else stillMissing(d);
    if (check) startProblem(d, true);
  });
  if (sent === false) relay.polling = false;
}

/** False only when the Shelly last confirmed "off" and nothing has asked for "on" since. */
function believedOn(d) { return d.relay.target === true || (d.relay.target === null && d.relay.known !== false); }

/* ---------- the Wireless I/O board (ncWirelessIO) ---------- */

/*
 * Francis's ncWirelessIO board has four low-voltage outputs (5, 12 or 24 V, about 0.8 A each),
 * reached through ncSender's Wireless USB (pluginContext.dongle). "out <n> <0|1>" switches one;
 * the board reports every output about every 2 s in a status line ("... out0=1 out1=0 ... dr=1"),
 * which ncSender keeps as the device's last message. Nothing here waits: the switch is sent,
 * and the next status line that shows it confirms it. "dr=" lists the outputs the Pneumatic ATC
 * uses as a drawbar (the tool clamp): those are never switched from here.
 */
function dongleApi() {
  var h = host();
  var g = h ? h.dongle : null;
  return g && typeof g.send === 'function' && typeof g.getDevices === 'function' ? g : null;
}

/** The board as ncSender sees it: { linked, outs: { 0: true, ... }, drawbars: mask } or null when ncSender has no Wireless USB API. */
function xioBoard() {
  var api = dongleApi();
  if (!api) return null;
  var list = null;
  try { list = api.getDevices(); } catch (e) { list = null; }
  var board = { linked: false, outs: {}, drawbars: 0 };
  if (!list || typeof list.length !== 'number') return board;
  for (var i = 0; i < list.length; i++) {
    var dev = list[i];
    if (!dev || String(dev.name || '').toLowerCase() !== XIO_NAME) continue;
    board.linked = dev.connected === true;
    var text = typeof dev.lastMessage === 'string' ? dev.lastMessage.slice(0, 400) : '';
    var re = /(^|\s)out(\d)=([01])(?=\s|$)/g, m, outs = {}, any = false;
    while ((m = re.exec(text)) !== null) {
      var n = parseInt(m[2], 10);
      if (n < XIO_OUTPUTS) { outs[n] = m[3] === '1'; any = true; }
    }
    // ncSender keeps only the board's last line, and an input edge ("in 2 1") has none of this:
    // what the last status said is kept until the next one.
    if (any) {
      xioSeen.outs = outs;
      xioSeen.at = typeof dev.lastSeenMs === 'number' && dev.lastSeenMs >= 0 ? Date.now() - dev.lastSeenMs : null;
    }
    var dr = /(^|\s)dr=([0-9a-fA-F]{1,2})(?=\s|$)/.exec(text);
    if (dr) xioSeen.drawbars = parseInt(dr[2], 16) & 15;
    board.outs = xioSeen.outs;
    board.drawbars = xioSeen.drawbars;
    break;
  }
  return board;
}

/** The board's last status: its outputs, and which of them are a drawbar (the tool clamp). Kept between lines without them. */
var xioSeen = { outs: {}, drawbars: 0, at: null };  // at: when that status came in; null when ncSender doesn't say

/** The last status was sent after this switch: an older one still shows the outputs as they were before it. */
function xioFresh(sentAt, now) {
  return xioSeen.at === null ? now - sentAt >= XIO_REPORT_MS : xioSeen.at >= sentAt + XIO_LAG_MS;
}

/** Why this output can't be switched from here, or null. */
function xioProblem(board, n) {
  if (!board) return "This ncSender can't switch the Wireless I/O board from a plugin. Update ncSender.";
  if (board.drawbars & (1 << n)) return 'OUT' + (n + 1) + " is the Pneumatic ATC's tool clamp. Pick another output.";
  if (!board.linked) return "The Wireless I/O board isn't linked to ncSender. Check that it has power and is paired with the Wireless USB.";
  return null;
}

function xioFlush(d, now) {
  var relay = d.relay;
  var s = d.cfg;
  if (relay.target === null || now < relay.retryAt) return;
  if (!isSet(s)) { relay.target = null; return; }
  var on = relay.target;
  var board = xioBoard();
  // Asked for the opposite while the last switch was on its way: send that now, it is what matters.
  if (relay.busy && relay.sentOn !== on) relay.busy = false;
  // Sent already: confirmed by the board's next status, or a failed try once it is overdue.
  if (relay.busy) {
    if (board && board.linked && board.outs[s.out] === on && xioFresh(relay.sentAt, now)) {
      relay.busy = false;
      relay.output = on; relay.known = on; relay.reachable = true; relay.error = null; relay.lostSince = 0;
      relay.target = null;
      return;
    }
    if (now - relay.sentAt < XIO_CONFIRM_MS) return;
    relay.busy = false;
    xioFailed(d, on, xioProblem(board, s.out) || "The Wireless I/O board didn't report the switch.");
    return;
  }
  var problem = xioProblem(board, s.out);
  // The tool clamp is never touched, not even once: no retries either.
  if (board && board.drawbars & (1 << s.out)) { relay.target = null; relay.error = problem; if (on) { d.panel.want = false; d.watch.expect = false; } warn(d, on, problem, s, relay.known === true); return; }
  if (problem) { xioFailed(d, on, problem); return; }
  try { dongleApi().send(XIO_NAME, 'out ' + s.out + ' ' + (on ? 1 : 0)); }
  catch (e) { xioFailed(d, on, "ncSender couldn't send the switch to the Wireless I/O board."); return; }
  relay.epoch++;
  relay.busy = true;
  relay.sentAt = now;
  relay.sentOn = on;
}

/** One try failed: told once, retried, a guarded job paused after a few, given up in the end (as for a Shelly). */
function xioFailed(d, on, problem) {
  var relay = d.relay;
  var s = d.cfg;
  var wasOn = relay.known === true;
  relay.error = problem;
  relay.reachable = /isn't linked|can't switch|isn't connected|can't send/.test(problem) ? false : relay.reachable;
  relay.attempts++;
  if (!relay.notified) { relay.notified = true; warn(d, on, problem, s, wasOn); }
  if (on && relay.attempts === GUARD_ATTEMPTS) trip(d, "didn't switch on", problem);
  if (relay.attempts >= MAX_ATTEMPTS) {
    relay.target = null;
    if (on) { d.panel.want = false; d.watch.expect = false; }
    log('Gave up switching the ' + d.name + ' ' + (on ? 'on' : 'off'));
  } else relay.retryAt = Date.now() + RETRY_MS;
}

/** Read the output's real state from the board's last status: a switch made elsewhere shows here too. */
function xioPoll(d, now) {
  var relay = d.relay;
  var s = d.cfg;
  if (!isSet(s) || relay.busy || relay.target !== null) return;
  relay.lastPollAt = now;
  var board = xioBoard();
  var problem = xioProblem(board, s.out);
  var linked = !!(board && board.linked);
  // The tool clamp's output is still read and shown, but stays an error: it is never switched from here.
  if (!linked || !board.outs.hasOwnProperty(s.out)) {
    relay.reachable = linked ? relay.reachable : false;
    relay.error = problem;
    relay.output = null;
    if (!linked && !relay.lostSince) relay.lostSince = now;
    if (problem && d.watch.checkAt) { d.watch.checkAt = 0; startProblem(d, false, problem); }
    if (problem) stillMissing(d, problem);
    return;
  }
  var out = board.outs[s.out];
  var before = relay.known;
  relay.reachable = true;
  relay.error = problem;
  relay.lostSince = 0;
  relay.output = out;
  relay.known = out;
  d.panel.want = out;
  var check = d.watch.checkAt;
  d.watch.checkAt = 0;
  if (out) {
    if (before !== true) d.watch.tripped = false;
    d.watch.expect = true;
    d.watch.missing = null;
    return;
  }
  if (d.watch.expect) { d.watch.expect = false; trip(d, 'went off'); }
  else stillMissing(d);
  if (check) startProblem(d, true);
}

/* ---------- an output of the controller itself (M64 / M65) ---------- */

/**
 * A controller output gives a signal only: for a trigger input (an iVAC Pro Tool Advantage, say), or the coil of a
 * relay or contactor. It is switched with M64 P<n> and M65 P<n>, which the controller takes while idle and while a
 * job runs. The controller does not report its outputs, so the state shown is the last one sent.
 */

/** For the window: whether ncSender is connected to the controller. */
function machineLinked() {
  var st = serverState();
  return !!(st && st.connected);
}

/** Why the output can't be switched right now, or null. */
function pinProblem(st) {
  var h = host();
  if (!h || typeof h.sendCommand !== 'function') return "This ncSender can't send commands from a plugin. Update ncSender.";
  if (!st || !st.connected) return "The machine isn't connected.";
  var status = String(st.machineStatus || '').toLowerCase();
  if (status.indexOf('idle') !== 0 && status.indexOf('run') !== 0) return 'The machine is in ' + (st.machineStatus || 'an unknown state') + ': its outputs are switched once it is idle or running again.';
  return null;
}

function pinFlush(d, now) {
  var relay = d.relay;
  var s = d.cfg;
  if (relay.target === null || now < relay.retryAt) return;
  if (!isSet(s)) { relay.target = null; return; }
  var on = relay.target;
  var st = serverState();
  var problem = pinProblem(st);
  if (problem) {
    // A jog, a hold or a tool change passes: wait a little before it counts as a failed try.
    if (st && st.connected) {
      if (!relay.pinWaitAt) relay.pinWaitAt = now;
      if (now - relay.pinWaitAt < PIN_WAIT_MS) return;
    }
    relay.pinWaitAt = 0;
    xioFailed(d, on, problem);
    return;
  }
  relay.pinWaitAt = 0;
  var command = (on ? 'M64 P' : 'M65 P') + s.pin;
  try { host().sendCommand(command, command + ' (' + d.title + ' ' + (on ? 'on' : 'off') + ')'); }
  catch (e) { xioFailed(d, on, "ncSender can't send the command to the machine."); return; }
  relay.epoch++;
  relay.busy = false;
  relay.sentAt = now;
  relay.output = on; relay.known = on; relay.reachable = true; relay.error = null; relay.lostSince = 0;
  relay.target = null;
}

/** Nothing to read: the controller doesn't report its outputs. After the machine was away, the output counts as off. */
function pinPoll(d, now) {
  var relay = d.relay;
  var s = d.cfg;
  if (!isSet(s) || relay.busy || relay.target !== null) return;
  relay.lastPollAt = now;
  var st = serverState();
  if (!st || !st.connected) {
    relay.reachable = false;
    relay.error = "The machine isn't connected.";
    relay.output = null;
    if (!relay.lostSince) relay.lostSince = now;
    if (d.watch.checkAt) { d.watch.checkAt = 0; startProblem(d, false, relay.error); }
    return;
  }
  // Back after a disconnect: the controller has restarted or lost its link, so what was switched on is not counted on.
  if (relay.lostSince) relay.known = false;
  if (relay.known === null) relay.known = false;
  var out = relay.known === true;
  relay.reachable = true;
  relay.error = null;
  relay.lostSince = 0;
  relay.output = out;
  d.panel.want = out;
  var check = d.watch.checkAt;
  d.watch.checkAt = 0;
  if (out) { d.watch.expect = true; return; }
  if (d.watch.expect) { d.watch.expect = false; trip(d, 'went off'); }
  if (check) startProblem(d, true);
}

/** For the window: whether this ncSender can reach the board, and what the board reports. */
function xioStatus() {
  var b = xioBoard();
  if (!b) return { available: false, linked: false, outs: {}, drawbars: [] };
  var dr = [];
  for (var n = 0; n < XIO_OUTPUTS; n++) if (b.drawbars & (1 << n)) dr.push(n);
  return { available: true, linked: b.linked, outs: b.outs, drawbars: dr };
}

/* ---------- what the relay can carry ---------- */

/**
 * The relay's switching limit, read from its model number. Null for a model not known here:
 * then nothing is claimed, and the window only reminds the operator to check.
 *
 * Shelly names its switches S<generation>SW-0<channels><X or P><amps><region>:
 * S3SW-001X16EU is a one-channel 16 A relay, S3SW-001P8EU an 8 A one with metering,
 * SNSW-001X15UL the 15 A version for North America. A two-channel 16 A model carries
 * 16 A in total and 10 A on each channel. The Ogemray 25A is a 25 A relay with Shelly inside.
 *
 * A smart plug's model number does not give its amps (the UK plug ends in 12UK and switches
 * 13 A, the Plug M Gen3 in 10EU and switches 13 A), so each plug is listed with the figure
 * from Shelly's own page for it. A plug that is not listed claims nothing.
 */
var PLUG_AMPS = {
  'SNPL-00112EU': 12, // Plus Plug S (Europe)
  'SNPL-10112EU': 12, // Plus Plug S V2 (Europe)
  'SNPL-00112UK': 13, // Plus Plug UK
  'SNPL-00110IT': 10, // Plus Plug IT (Italy)
  'SNPL-00116US': 15, // Plus Plug US
  'S3PL-00112EU': 12, // Plug S Gen3 (Europe)
  'S3PL-10112EU': 12, // AZ Plug (Europe)
  'S3PL-20112EU': 12, // Outdoor Plug S Gen3 (Europe)
  'S3PL-30110EU': 13, // Plug M Gen3 (Europe)
  'S4PL-00116US': 15  // Plug US Gen4
};

/** Shellys that only measure. They have no relay, so they can't switch a machine. */
var METER_ONLY = {
  'S3PL-30116EU': 'Shelly Plug PM Gen3'
};

function listed(table, model) { return Object.prototype.hasOwnProperty.call(table, model) ? table[model] : null; }

function relayLimit(info) {
  if (!info || typeof info !== 'object') return null;
  var model = str(info.model).toUpperCase();
  var plug = listed(PLUG_AMPS, model);
  if (plug) return { amps: plug, total: null };
  var m = /^S[N34]SW-[01]0([12])([XP])(8|15|16)(EU|UL)$/.exec(model);
  if (m) {
    if (m[1] === '2') return m[3] === '16' ? { amps: 10, total: 16 } : null;
    return { amps: parseInt(m[3], 10), total: null };
  }
  var who = (model + ' ' + str(info.app) + ' ' + str(info.id)).toLowerCase();
  if (model === 'S3PB-000001' || who.indexOf('ogemray25a') >= 0) return { amps: 25, total: null };
  return null;
}

function amps(n) { return (Math.round(n * 10) / 10) + ' A'; }

/**
 * Forget what the relay was carrying. After a switch, a lost Shelly or a new address the
 * old figures are not true any more, and a new run is judged, and reported, afresh.
 */
function clearLoad(relay) {
  relay.amps = null; relay.watts = null; relay.peak = null;
  relay.load = null; relay.nearSince = 0; relay.overSince = 0; relay.loadTold = null;
}

/** Ask the Shelly what it is, once per address. It only tells the window and the load check what the limit is. */
function identify(d, s) {
  var relay = d.relay;
  if (relay.info || relay.infoBusy || !hasHttp()) return;
  var now = Date.now();
  if (relay.infoAt && now - relay.infoAt < IDENTIFY_RETRY_MS) return;
  relay.infoAt = now;
  relay.infoBusy = true;
  var sent = request(rpcUrl(s, 'Shelly.GetDeviceInfo', ''), function (res) {
    relay.infoBusy = false;
    if (d.cfg !== s || problemOf(res, s.host, 'gen')) return;
    var info = parseJson(res.body);
    relay.info = {
      model: str(info.model), app: str(info.app), id: str(info.id), name: str(info.name),
      ver: str(info.ver, 40), mac: str(info.mac, 20),
      gen: typeof info.gen === 'number' && isFinite(info.gen) ? info.gen : null
    };
    relay.limit = relayLimit(relay.info);
  });
  if (sent === false) relay.infoBusy = false;
}

var FAULTS = {
  overtemp: 'it is too hot', overpower: 'too much power runs through it', overcurrent: 'too much current runs through it',
  overvoltage: 'the mains voltage is too high', undervoltage: 'the mains voltage is too low'
};

function loadLevel(a, limit) { return a >= limit ? 'over' : (a >= limit * NEAR_LIMIT ? 'near' : 'ok'); }
function loadRank(level) { return level === 'over' ? 2 : (level === 'near' ? 1 : 0); }

/** The device on the other channel of the same Shelly, when it runs and its amps are known. */
function otherChannel(d) {
  for (var i = 0; i < devices.length; i++) {
    var o = devices[i];
    if (o === d || !o.cfg.host || fwKey(o.cfg.host) !== fwKey(d.cfg.host) || o.cfg.channel === d.cfg.channel) continue;
    if (o.relay.output === true && o.relay.amps !== null) return o;
  }
  return null;
}

/**
 * What a metering relay says about its load, from one status reading. It only ever tells
 * the operator: nothing is switched and no job is paused here. The Shelly has its own
 * protection, and a vacuum pump must never be switched off by a guess.
 */
function watchLoad(d, s, body, on) {
  var relay = d.relay;
  var now = Date.now();
  var i;
  relay.amps = typeof body.current === 'number' && isFinite(body.current) ? Math.abs(body.current) : null;
  relay.watts = typeof body.apower === 'number' && isFinite(body.apower) ? body.apower : null;
  var temp = body.temperature && typeof body.temperature === 'object' ? body.temperature : null;
  relay.tempC = temp && typeof temp.tC === 'number' && isFinite(temp.tC) ? temp.tC : null;
  relay.tempF = temp && typeof temp.tF === 'number' && isFinite(temp.tF) ? temp.tF : null;

  var faults = [];
  if (Array.isArray(body.errors)) {
    for (i = 0; i < body.errors.length && faults.length < 6; i++) if (typeof body.errors[i] === 'string') faults.push(body.errors[i]);
  }
  var key = faults.join(',');
  if (key && key !== relay.faultsTold) {
    var words = [];
    for (i = 0; i < faults.length; i++) words.push(FAULTS.hasOwnProperty(faults[i]) ? FAULTS[faults[i]] : faults[i]);
    note(d, on, 'The Shelly reports a fault: ' + words.join(', '));
    tell("The Shelly of the " + d.name + ' reports a fault', 'Its own protection says ' + words.join(', and ') + '. Check the relay and the machine before you go on.',
      { Fault: faults.join(', '), Shelly: s.host });
  }
  relay.faultsTold = key;
  relay.faults = faults;

  if (!on) { var a = relay.amps, w = relay.watts; clearLoad(relay); relay.amps = a; relay.watts = w; return; }
  if (relay.amps === null) { relay.load = null; return; }
  if (relay.peak === null || relay.amps > relay.peak) relay.peak = relay.amps;
  var lim = relay.limit;
  if (!lim) { relay.load = null; return; }
  // A two-channel Shelly also has a limit for both channels together.
  var other = lim.total ? otherChannel(d) : null;
  var both = other ? relay.amps + other.relay.amps : 0;
  var level = loadLevel(relay.amps, lim.amps);
  var byTotal = other && loadRank(loadLevel(both, lim.total)) > loadRank(level);
  if (byTotal) level = loadLevel(both, lim.total);
  relay.load = level;
  if (level === 'ok') { relay.nearSince = 0; relay.overSince = 0; return; }
  if (!relay.nearSince) relay.nearSince = now;
  if (level === 'over') { if (!relay.overSince) relay.overSince = now; } else relay.overSince = 0;
  var details = { Drawing: amps(relay.amps), 'Relay limit': amps(lim.amps) + (lim.total ? ' on each channel' : ''), Shelly: s.host };
  if (byTotal) {
    var say = level === 'over' && relay.overSince && now - relay.overSince >= LOAD_HOLD_MS ? 'over' : (now - relay.nearSince >= LOAD_HOLD_MS ? 'near' : null);
    if (!say || relay.loadTold === say || relay.loadTold === 'over') return;
    relay.loadTold = say;
    other.relay.loadTold = say;      // one notice for the pair
    details = { 'Both channels': amps(both), 'Limit for both together': amps(lim.total), Shelly: s.host };
    note(d, true, 'Together with the ' + other.name + ': ' + amps(both) + ' of ' + amps(lim.total));
    tell('The ' + d.name + ' and the ' + other.name + (say === 'over' ? ' draw more than their Shelly can switch' : " are close to their Shelly's limit"),
      'Together they draw ' + amps(both) + ' and this Shelly is made for up to ' + amps(lim.total) + ' on both channels together. Give one of them its own relay, or fit a contactor.', details);
    return;
  }
  if (relay.overSince && now - relay.overSince >= LOAD_HOLD_MS && relay.loadTold !== 'over') {
    relay.loadTold = 'over';
    note(d, true, 'Drawing ' + amps(relay.amps) + ': more than the relay can switch (' + amps(lim.amps) + ')');
    tell('The ' + d.name + ' draws more than its relay can switch',
      'It draws ' + amps(relay.amps) + ' and this Shelly is made for up to ' + amps(lim.amps) + '. An overloaded relay overheats, or its contacts weld shut. Fit a bigger relay or a contactor.', details);
  } else if (!relay.loadTold && now - relay.nearSince >= LOAD_HOLD_MS) {
    relay.loadTold = 'near';
    note(d, true, 'Drawing ' + amps(relay.amps) + ': close to the relay\'s limit (' + amps(lim.amps) + ')');
    tell('The ' + d.name + " is close to its relay's limit",
      'It draws ' + amps(relay.amps) + ' and this Shelly switches up to ' + amps(lim.amps) + '. That leaves little margin for a motor. Think about a bigger relay or a contactor.', details);
  }
}

/* ---------- on and off ---------- */

/** Switch on. False when it can't be done now: its Shelly is installing an update, and restarts for it. */
function startDevice(d, why, byCode) {
  var u = d.cfg.host ? fwOf(d.cfg.host).updating : null;
  if (u) {
    if (u.told && u.told[d.key]) return false;
    if (!u.told) u.told = {};
    u.told[d.key] = true;        // once per update, not at every M3
    note(d, false, 'Not switched on: its Shelly is updating');
    tell('The ' + d.name + " can't switch on now", 'Its Shelly is installing an update and restarts for it. Wait until the update is done, then switch it on.', where(d));
    trip(d, "can't switch on", 'Its Shelly is installing an update.');
    return false;
  }
  d.auto.pendingOff = 0;
  d.auto.offAt = 0;
  d.auto.byCode = !!byCode;
  switchRelay(d, true, why);
  return true;
}

/**
 * A stop was seen. The relay is switched once the machine has come to rest, or, with
 * "offMode: now", once the program has reached the stop code (see tick).
 * code: { source, line } of a stop code; left out for a stop that has happened already
 * (a stopped job, an alarm, a reset, a lost controller).
 */
function stopDevice(d, why, code) {
  var auto = d.auto;
  // Stopped for good: whatever code was still to be reached never will be.
  if (!code) auto.reached = true;
  if (auto.pendingOff || auto.offAt) return;
  if (!believedOn(d)) return;
  auto.offWhy = why;
  auto.source = code ? code.source : null;
  auto.line = code ? code.line : 0;
  auto.reached = !code;
  // "now": the stop itself counts, not the machine coming to rest. In a job it counts once it is
  // reached; a line typed by hand or sent by a macro has no line after it to tell by.
  if (d.cfg.offMode === 'now' && !(code && code.line > 0)) auto.offAt = Date.now() + d.cfg.offDelaySec * 1000;
  else auto.pendingOff = Date.now();
}

/**
 * ncSender sends the next line of a program only after the controller has answered the one
 * before it, and a controller answers a stop code (M5, M9) once every move before it is done.
 * So a later line from the same program says that the stop code has been reached.
 */
function passed(list, context) {
  if (!context) return;
  for (var i = 0; i < list.length; i++) {
    var auto = list[i].auto;
    if (auto.reached || !(auto.pendingOff || auto.offAt) || auto.source !== sourceOf(context)) continue;
    if (auto.line > 0 && !(lineOf(context) > auto.line)) continue;
    auto.reached = true;
  }
}

function sourceOf(context) { return context && typeof context.sourceId === 'string' ? context.sourceId : ''; }
/** The line of the running program a command belongs to; 0 for anything else. */
function lineOf(context) {
  return sourceOf(context) === 'job' && typeof context.lineNumber === 'number' && context.lineNumber > 0 ? context.lineNumber : 0;
}

/** Start the "keep running" seconds. */
function offSoon(d, now) {
  d.auto.pendingOff = 0;
  d.auto.offAt = now + d.cfg.offDelaySec * 1000;
}

/** Switched by hand (the window or the main-screen switch): at once, no waiting for the machine. */
function stopNow(d, why) {
  d.auto.pendingOff = 0;
  d.auto.offAt = 0;
  switchRelay(d, false, why);
}

function machineIs(st, name) {
  return !!st && String(st.machineStatus || '').toLowerCase().indexOf(name) === 0;
}

/** The trigger a device follows right now, or null when it is only switched by hand. */
function triggerOf(d) { return isSet(d.cfg) && d.cfg.enabled ? TRIGGERS[d.cfg.trigger] : null; }

function inspect(commands, context) {
  load();
  if (!commands || !commands.length) return;
  // The devices that care about commands at all: most setups, most lines, none or one.
  var watching = [];
  for (var w = 0; w < devices.length; w++) {
    if (isSet(devices[w].cfg) && (triggerOf(devices[w]) || devices[w].cfg.panelPin >= 0)) watching.push(devices[w]);
  }
  if (!watching.length) return;
  passed(watching, context);
  for (var i = 0; i < commands.length; i++) {
    var text = commands[i] ? commands[i].command : null;
    if (typeof text !== 'string') continue;
    var wait = 0;              // seconds to dwell after this command (mist reaching the cutter)
    // Most lines are moves: skip them without taking them apart.
    if (text.indexOf('M') < 0 && text.indexOf('m') < 0 && text.indexOf(RESET) < 0) continue;
    var lines = text.split('\n');
    for (var j = 0; j < lines.length; j++) {
      var line = lines[j];
      var n, d;
      if (line.indexOf(RESET) >= 0) {
        var checking = machineIs(serverState(), 'check');
        for (n = 0; n < watching.length; n++) {
          // A reset may clear the outputs: say again what the switch should show.
          watching[n].panel.shown = null;
          // Out of a Check run: nothing was running, so nothing stops.
          if (triggerOf(watching[n]) && !checking) stopDevice(watching[n], 'Reset');
        }
        continue;
      }
      var io = pinCommand(line);
      if (io) {
        for (n = 0; n < watching.length; n++) {
          d = watching[n];
          if (d.cfg.panelPin !== io.pin) continue;
          if (machineIs(serverState(), 'check')) continue;
          // The command itself moves the switch; nothing more to send to it.
          d.panel.shown = io.on;
          if (io.on) startDevice(d, 'Main-screen switch (M64 P' + io.pin + ')');
          else stopNow(d, 'Main-screen switch (M65 P' + io.pin + ')');
        }
      }
      var codes = mCodes(line);
      for (var k = 0; k < codes.length; k++) {
        var code = codes[k];
        for (n = 0; n < watching.length; n++) {
          d = watching[n];
          var trigger = triggerOf(d);
          if (!trigger) continue;
          var starts = trigger.on.indexOf(code) >= 0;
          if (!starts && trigger.off.indexOf(code) < 0) continue;
          // In laser mode M3/M4/M5 are the laser's, not the spindle's. A device that was started by
          // its own code is still stopped, should the mode have been changed in between.
          var lasing = !!(context && context.laserMode);
          var others = (d.cfg.trigger === 'spindle' && lasing) || (d.cfg.trigger === 'laser' && !lasing);
          if (others && (starts || !d.auto.byCode)) continue;
          if (starts) {
            var st = serverState();
            // A check-mode run cuts nothing.
            if (machineIs(st, 'check')) continue;
            // A line is only ever added to a job when the machine's state could be read:
            // without it there is no telling a check-mode run from a real one.
            var stateKnown = !!st && typeof st === 'object' && typeof st.machineStatus === 'string';
            // Only where it is off (or being switched off): a second M7 while it runs needs no wait.
            var running = d.relay.target === true || (d.relay.target === null && d.relay.known === true);
            if (d.canWait && d.cfg.startWaitSec > 0 && stateKnown && !lasing && !running && (d.cfg.trigger === 'mist' || d.cfg.trigger === 'flood')) {
              wait = Math.max(wait, d.cfg.startWaitSec);
            }
            startDevice(d, trigger.started + ' (M' + code + ')', true);
          } else if (!machineIs(serverState(), 'check')) {
            stopDevice(d, trigger.stopped + ' (M' + code + ')', { source: sourceOf(context), line: lineOf(context) });
          }
        }
      }
    }
    if (wait > 0) {
      var dwell = 'G4 P' + wait;
      // A list that can't take a line loses the wait, nothing else: the rest is still looked at.
      try {
        commands.splice(i + 1, 0, { command: dwell, displayCommand: dwell + '  (wait for the coolant)', isOriginal: false, meta: {} });
        i++;                   // the line just added is not looked at
      } catch (e) { log('start wait: ' + (e && e.message ? e.message : e)); }
    }
  }
}

/**
 * Make a main-screen switch show what its device is doing, by sending its
 * output's own M64 / M65. Only while the controller takes commands (idle,
 * running or jogging): a line sent into an alarm is refused, and one sent
 * into a pause waits there. Until then the switch is simply behind.
 */
function syncPanel(d, now, st) {
  var s = d.cfg;
  var panel = d.panel;
  if (s.panelPin < 0 || !isSet(s) || panel.want === null || panel.want === panel.shown) return;
  // ncSender starts with every output off: nothing to say.
  if (panel.shown === null && panel.want === false) { panel.shown = false; return; }
  var h = host();
  if (!h || typeof h.sendCommand !== 'function' || !st || !st.connected) return;
  var status = String(st.machineStatus || '').toLowerCase();
  if (status.indexOf('idle') !== 0 && status.indexOf('run') !== 0 && status.indexOf('jog') !== 0) return;
  if (now - panel.sentAt < PANEL_GAP_MS) return;
  panel.sentAt = now;
  panel.shown = panel.want;
  var command = (panel.want ? 'M64 P' : 'M65 P') + s.panelPin;
  try { h.sendCommand(command, command + ' (' + d.title + ' switch)'); } catch (e) { }
}

function onBeforeCommand(commands, context, _settings) {
  try { inspect(commands, context); }
  catch (e) { log('onBeforeCommand: ' + (e && e.message ? e.message : e)); }
  return commands;
}

/**
 * A guarded device whose Shelly stops answering during a job may have lost its power, and then the
 * device stands still. It may as well be the WiFi alone, so the job is not paused for it: it is told, once.
 */
function silent(d, now, jobOn) {
  if (!d.relay.lostSince || d.relay.reachable) { d.watch.silentTold = false; return; }
  if (!d.cfg.guard || d.cfg.watchdog || !d.watch.expect || d.watch.silentTold || !jobOn) return;
  if (machine.checkRun || d.relay.target !== null || now - d.relay.lostSince < SILENT_MS) return;
  d.watch.silentTold = true;
  var details = where(d);
  if (d.relay.error) details.Problem = d.relay.error;
  note(d, true, 'Out of reach during a job');
  tell('Check the ' + d.name + ": it can't be reached", 'It may still be running, or it may have lost its power. The job goes on.', details);
}

function tick() {
  load();
  var now = Date.now();
  giveUp(now);
  scanTick(now);
  var st = serverState();
  var i, d, s;
  var held = false;          // a feed hold or an open door: the machine stands still, but its moves are not done
  var jobOn = false;
  if (st) {
    var status = String(st.machineStatus || '').toLowerCase();
    var job = String(st.jobStatus || '');
    var connected = !!st.connected;
    var moving = connected && (status.indexOf('run') === 0 || status.indexOf('jog') === 0 || status.indexOf('home') === 0);
    held = connected && (status.indexOf('hold') === 0 || status.indexOf('door') === 0);
    jobOn = connected && (job === 'running' || job === 'paused');
    if (moving) machine.restSince = 0;
    else if (!machine.restSince) machine.restSince = now;

    if (machine.seen) {
      var active = job === 'running' || job === 'paused';
      var wasActive = machine.lastJob === 'running' || machine.lastJob === 'paused';
      // A Check run is one from its start to the moment after its end.
      if (active) machine.checkRun = status.indexOf('check') === 0 || (wasActive && machine.checkRun);
      for (i = 0; i < devices.length; i++) {
        d = devices[i];
        s = d.cfg;
        // A controller that has just connected shows every output as off.
        if (connected && !machine.lastConnected) d.panel.shown = null;
        // A device switched by hand that the job needs: look before the cutting starts.
        if (isSet(s) && !s.enabled && s.needed !== 'no' && job === 'running' && !wasActive && status.indexOf('check') !== 0) {
          d.watch.checkAt = now;
          d.relay.lastPollAt = 0;
        }
        if (!s.enabled || !isSet(s)) continue;
        if (s.trigger === 'job') {
          if (active && !wasActive && status.indexOf('check') !== 0) startDevice(d, 'Job started');
          if (!active && wasActive && !machine.checkRun) stopDevice(d, 'Job ended');
        } else if (wasActive && !machine.checkRun && (job === 'stopped' || job === 'error')) {
          // A stopped job resets the controller: the spindle is off with no M5 sent.
          stopDevice(d, 'Job stopped');
        }
        if (status.indexOf('alarm') === 0 && machine.lastStatus.indexOf('alarm') !== 0 && machine.lastStatus.indexOf('check') !== 0) stopDevice(d, 'Alarm');
        if (!connected && machine.lastConnected) stopDevice(d, 'Controller disconnected');
      }
    }
    machine.seen = true;
    machine.lastJob = job;
    machine.lastStatus = status;
    machine.lastConnected = connected;
  } else if (!machine.restSince) {
    machine.restSince = now;
  }

  watchUpdate(now);
  for (i = 0; i < devices.length; i++) {
    d = devices[i];
    var auto = d.auto;
    // A job that is over has reached every code in it.
    if (!auto.reached && auto.line > 0 && !jobOn) auto.reached = true;
    // Moving again, or held, with the stop code still to come: that was no rest after all.
    if (auto.offAt && !auto.reached && (auto.line > 0 || d.cfg.offMode === 'rest') && (held || !machine.restSince)) { auto.offAt = 0; auto.pendingOff = now; }
    if (auto.pendingOff) {
      // At rest since the code was sent: a program that has only just started stands still for a moment too.
      var rested = machine.restSince && now - Math.max(machine.restSince, auto.pendingOff) >= SETTLE_MS && (auto.reached || !held);
      if (rested || (d.cfg.offMode === 'now' && auto.reached)) offSoon(d, now);
    }
    if (d.auto.offAt && now >= d.auto.offAt) {
      d.auto.offAt = 0;
      switchRelay(d, false, d.auto.offWhy);
    }
    // With the watchdog on, a Shelly that can't be reached is not being renewed: it is about to switch off.
    if (d.cfg.watchdog && d.watch.expect && d.relay.lostSince && now - d.relay.lostSince >= LOST_MS) {
      trip(d, "can't be reached", d.relay.error);
    }
    silent(d, now, jobOn);
    // The job needs this device, and its switch-on is still being tried (or it is being switched off): say so now.
    if (d.watch.checkAt && d.relay.target !== null && (d.relay.target === false || d.relay.attempts > 0)) {
      d.watch.checkAt = 0;
      startProblem(d, d.relay.target === false, d.relay.target ? d.relay.error : null);
    }
    // The job goes on after a pause in which the device stopped: look at it right away.
    if (d.watch.missing && jobOn && machine.lastJob === 'running') {
      if (d.relay.target === true && d.relay.attempts > 0) stillMissing(d, d.relay.error);
      else if (!d.watch.missing.asked) { d.watch.missing.asked = true; d.relay.lastPollAt = 0; }
    } else if (d.watch.missing && !jobOn) d.watch.missing = null;
    flush(d, now);
    poll(d, now);
    syncPanel(d, now, st);
    syncOutput(d);
  }
}

/* ---------- firmware ---------- */

/*
 * The Devices page: what each Shelly runs, whether Shelly has a newer version, and an
 * Update button. The Shelly downloads and installs its update by itself
 * (Shelly.CheckForUpdate, Shelly.Update), so it needs the internet; this file only asks.
 *
 * A Shelly restarts to install an update, and a relay that restarts may change state.
 * So an update is only started while nothing on that Shelly runs, no job is running or
 * paused, and the relay is not set to switch on by itself when it powers up
 * (Switch.GetConfig initial_state "on"). Two devices on one Shelly share its firmware:
 * what is known about it is kept per address.
 */
var FW_CHECK_MS = 6 * 3600 * 1000;   // how long a "latest version" answer is kept
var FW_RETRY_MS = 120000;            // ... and a failed one, before it is asked again
var FW_ASK_MS = 4000;                // how often a Shelly that is updating is asked for its version
var FW_WAIT_MS = 360000;             // an update that hasn't finished after this is reported as failed
var FW_CONFIG_MS = 600000;           // how long a relay's power-on setting is kept
var POWER_ON = { off: 'Off', on: 'On', restore_last: 'As it was before', match_input: 'Follows its switch input' };

var firmware = {};                   // by address (lower case)

function fwKey(hostName) { return String(hostName || '').toLowerCase(); }

function fwOf(hostName) {
  var k = fwKey(hostName);
  if (!firmware.hasOwnProperty(k)) {
    firmware[k] = {
      latest: null, beta: null,      // versions Shelly offers; null when there is none, or not known
      checkedAt: 0, checking: false, error: null,
      updating: null,                // { since, from, askedAt, asking } while an update runs
      done: null,                    // { at, to } the last update that finished
      failed: null                   // words, when the last update didn't finish
    };
  }
  return firmware[k];
}

function sharing(hostName) {
  var out = [];
  for (var i = 0; i < devices.length; i++) if (devices[i].cfg.host && fwKey(devices[i].cfg.host) === fwKey(hostName)) out.push(devices[i]);
  return out;
}

function versionOf(v) { return v && typeof v === 'object' && typeof v.version === 'string' && v.version ? v.version.slice(0, 40) : null; }

/** Ask Shelly whether there is a newer version. Only while the Devices page asks, and not more often than FW_CHECK_MS. */
function checkFirmware(d, force) {
  var s = d.cfg;
  if (!s.host || !hasHttp()) return;
  var fw = fwOf(s.host);
  var now = Date.now();
  if (fw.checking || fw.updating) return;
  if (!force && fw.checkedAt && now - fw.checkedAt < (fw.error ? FW_RETRY_MS : FW_CHECK_MS)) return;
  fw.checking = true;
  fw.checkedAt = now;
  var sent = request(rpcUrl(s, 'Shelly.CheckForUpdate', ''), function (res) {
    fw.checking = false;
    var problem = problemOf(res, s.host, null);
    if (problem) {
      fw.error = res && res.status && res.status !== 401 && res.status !== 404
        ? "The Shelly couldn't ask Shelly for updates. It needs the internet for that." : problem;
      return;
    }
    var body = parseJson(res.body);
    fw.error = null;
    fw.latest = versionOf(body.stable);
    fw.beta = versionOf(body.beta);
  });
  if (sent === false) fw.checking = false;
}

/** Ask a relay what it does when it powers up. then(problem) is called exactly once. */
function fetchPowerOn(d, then) {
  var s = d.cfg;
  var relay = d.relay;
  relay.powerOnBusy = true;
  relay.powerOnAt = Date.now();
  var sent = request(rpcUrl(s, 'Switch.GetConfig', 'id=' + s.channel), function (res) {
    relay.powerOnBusy = false;
    if (d.cfg !== s) { then('The settings changed.'); return; }
    var problem = problemOf(res, s.host, null);
    var body = problem ? null : parseJson(res.body);
    relay.powerOn = body && typeof body.initial_state === 'string' && POWER_ON.hasOwnProperty(body.initial_state) ? body.initial_state : null;
    then(problem);
  });
  if (sent === false) { relay.powerOnBusy = false; then("Can't reach the Shelly at " + s.host + '.'); }
}

/** For the Devices page: the power-on setting, read again every FW_CONFIG_MS. */
function readPowerOn(d) {
  if (!d.cfg.host || !hasHttp() || d.relay.powerOnBusy) return;
  if (d.relay.powerOnAt && Date.now() - d.relay.powerOnAt < FW_CONFIG_MS) return;
  fetchPowerOn(d, function () { });
}

/** Why an update can't start now; null when it can. */
function updateBlocked(d) {
  var s = d.cfg;
  if (!s.host) return 'Set this Shelly up first.';
  var fw = fwOf(s.host);
  if (fw.updating) return 'This Shelly is updating already.';
  if (!fw.latest) return 'There is no update for this Shelly.';
  if (!d.relay.info || !d.relay.info.ver) return "The Shelly hasn't said yet which version it runs.";
  if (machine.lastJob === 'running' || machine.lastJob === 'paused') return 'A job is running. Update the Shelly when the machine is idle.';
  var list = sharing(s.host);
  for (var i = 0; i < list.length; i++) {
    var o = list[i];
    if (o.relay.target !== null || o.auto.pendingOff || o.auto.offAt) return 'The ' + o.name + ' is switching. Wait until it is off.';
    if (o.relay.output === null) return "The Shelly can't be reached right now.";
    if (o.relay.output !== false) return 'Switch the ' + o.name + ' off first: the Shelly restarts to install the update.';
    if (o.relay.powerOn === 'on') return 'The ' + o.name + " would switch on by itself when the Shelly restarts (its power-on setting is On). Set it to Off in the Shelly's own app or page first.";
  }
  return null;
}

function tellUpdate(d, title, message) {
  tell(title, message, { Shelly: d.cfg.host });
}

/** Start an update: read the power-on settings afresh, check again, then ask the Shelly to update. */
function startUpdate(d) {
  var why = updateBlocked(d);
  if (why) { if (d.cfg.host) fwOf(d.cfg.host).failed = why; return why; }
  var s = d.cfg;
  var fw = fwOf(s.host);
  var list = sharing(s.host);
  var left = list.length;
  var trouble = null;
  var u = { since: Date.now(), from: d.relay.info ? d.relay.info.ver : '', to: fw.latest, askedAt: Date.now(), asking: false, sent: false };
  fw.failed = null;
  fw.done = null;
  fw.updating = u;
  var go = function () {
    if (fw.updating !== u) return;
    var again = trouble || updateBlocked2(d);
    if (again) { fw.updating = null; fw.failed = again; return; }
    var sent = request(rpcUrl(s, 'Shelly.Update', 'stage=%22stable%22'), function (res) {
      if (fw.updating !== u) return;
      // The Shelly answers with an empty result: any answer that isn't an error means it has started.
      if (!(res && res.ok)) { fw.updating = null; fw.failed = problemOf(res, s.host, null); return; }
      u.sent = true;
      u.askedAt = Date.now();
      for (var i = 0; i < list.length; i++) note(list[i], false, 'Firmware update to ' + u.to + ' started');
    });
    if (sent === false) { fw.updating = null; fw.failed = "Can't reach the Shelly at " + s.host + '.'; }
  };
  for (var i = 0; i < list.length; i++) {
    fetchPowerOn(list[i], function (problem) {
      if (problem && !trouble) trouble = problem;
      if (--left === 0) go();
    });
  }
  return null;
}

/** The same checks as updateBlocked, without the ones the update itself has set. */
function updateBlocked2(d) {
  var fw = fwOf(d.cfg.host);
  var keep = fw.updating;
  fw.updating = null;
  var why = updateBlocked(d);
  fw.updating = keep;
  return why;
}

/** While an update runs: ask the Shelly its version until it reports the new one, or give up. */
function watchUpdate(now) {
  for (var k in firmware) {
    if (!firmware.hasOwnProperty(k)) continue;
    var fw = firmware[k];
    var u = fw.updating;
    if (!u || !u.sent) continue;
    var list = [];
    for (var i = 0; i < devices.length; i++) if (devices[i].cfg.host && fwKey(devices[i].cfg.host) === k) list.push(devices[i]);
    if (!list.length) { fw.updating = null; continue; }
    if (now - u.since >= FW_WAIT_MS) {
      fw.updating = null;
      fw.failed = 'The Shelly still runs ' + (u.from || 'its old version') + '. It may not have been able to download the update: check that it can reach the internet, then try again.';
      tellUpdate(list[0], "The Shelly didn't update", fw.failed);
      continue;
    }
    if (u.asking || now - u.askedAt < FW_ASK_MS) continue;
    askVersion(list, fw, u, now);
  }
}

function askVersion(list, fw, u, now) {
  var d = list[0];
  var s = d.cfg;
  u.asking = true;
  u.askedAt = now;
  var sent = request(rpcUrl(s, 'Shelly.GetDeviceInfo', ''), function (res) {
    u.asking = false;
    if (fw.updating !== u || d.cfg !== s || problemOf(res, s.host, 'gen')) return;
    var info = parseJson(res.body);
    var ver = str(info.ver, 40);
    if (!ver || ver === u.from) return;
    fw.updating = null;
    fw.done = { at: Date.now(), to: ver };
    fw.latest = null;
    fw.checkedAt = 0;      // ask Shelly afresh: there may be a further step
    for (var i = 0; i < list.length; i++) {
      var o = list[i];
      if (o.relay.info) o.relay.info.ver = ver;
      o.relay.lastPollAt = 0;
      note(o, o.relay.output === true, 'Firmware updated to ' + ver);
    }
  });
  if (sent === false) u.asking = false;
}

/** What the Devices page shows for a Shelly's firmware. */
function firmwareStatus(d) {
  if (!d.cfg.host) return null;
  var fw = fwOf(d.cfg.host);
  return {
    current: d.relay.info && d.relay.info.ver ? d.relay.info.ver : null,
    latest: fw.latest,
    beta: fw.beta,
    checking: fw.checking,
    checkedSecAgo: fw.checkedAt && !fw.checking ? Math.max(0, Math.round((Date.now() - fw.checkedAt) / 1000)) : null,
    error: fw.error,
    updating: fw.updating ? { secs: Math.round((Date.now() - fw.updating.since) / 1000), to: fw.updating.to, from: fw.updating.from } : null,
    done: fw.done ? { to: fw.done.to, secAgo: Math.round((Date.now() - fw.done.at) / 1000) } : null,
    failed: fw.failed,
    blocked: fw.latest && !fw.updating ? updateBlocked(d) : null,
    shared: sharing(d.cfg.host).length > 1
  };
}

/* ---------- finding Shellys on the network ---------- */

/*
 * "Find" asks every address of one private network (for example 192.168.1.1 to .254) for /shelly,
 * which every Shelly answers with what it is. Only when the window asks; never by itself. At most
 * SCAN_BATCH questions are out at once and each waits SCAN_TIMEOUT_MS, so a whole network takes a
 * few seconds. Nothing is switched or changed on what is found: it is only listed.
 */
var SCAN_BATCH = 48;
var SCAN_TIMEOUT_MS = 1500;
var SCAN_STALE_MS = 6000;       // a question the host never answers counts as "nothing there" after this
var SCAN_MAX_FOUND = 40;
var scan = { prefix: '', running: false, gen: 0, next: 1, out: [], done: 0, found: [], startedAt: 0, endedAt: 0, error: null };

/** "192.168.1" from what the window sends, only for private networks (10.x, 172.16-31.x, 192.168.x). */
function scanPrefix(text) {
  var m = /^\s*(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\.\d{1,3})?\s*$/.exec(typeof text === 'string' ? text : '');
  if (!m) return null;
  var a = +m[1], b = +m[2], c = +m[3];
  if (a > 255 || b > 255 || c > 255) return null;
  if (!(a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168))) return null;
  return a + '.' + b + '.' + c;
}

function scanStart(text, now) {
  var prefix = scanPrefix(text);
  if (!prefix) { scan.error = 'Enter a home network address, for example 192.168.1 (it starts with 192.168, 10 or 172.16 to 172.31).'; return; }
  if (scan.running) return;
  scan = { prefix: prefix, running: true, gen: scan.gen + 1, next: 1, out: [], done: 0, found: [], startedAt: now, endedAt: 0, error: null };
  scanPump(now);
}

function scanPump(now) {
  while (scan.running && scan.out.length < SCAN_BATCH && scan.next <= 254) scanAsk(scan.prefix + '.' + (scan.next++), now);
  if (scan.running && scan.next > 254 && !scan.out.length) { scan.running = false; scan.endedAt = now; }
}

function scanAsk(ip, now) {
  var gen = scan.gen;
  var call = { ip: ip, at: now, over: false };
  var finish = function (res) {
    if (call.over || gen !== scan.gen) return;
    call.over = true;
    var i = scan.out.indexOf(call);
    if (i >= 0) scan.out.splice(i, 1);
    scan.done++;
    var body = res && res.ok ? parseJson(res.body) : null;
    var found = scanFound(ip, body);
    if (found && scan.found.length < SCAN_MAX_FOUND) scan.found.push(found);
    scanPump(Date.now());
  };
  scan.out.push(call);
  var sent = false;
  try { sent = pluginContext.http.request({ url: 'http://' + ip + '/shelly', timeoutMs: SCAN_TIMEOUT_MS }, finish) !== false; } catch (e) { sent = false; }
  if (!sent) finish(null);
}

/** What a /shelly answer says, or null when it is not a Shelly. */
function scanFound(ip, body) {
  if (!body || typeof body !== 'object') return null;
  var gen = typeof body.gen === 'number' && isFinite(body.gen) ? body.gen : null;
  var gen1 = !gen && typeof body.type === 'string' && typeof body.mac === 'string';
  if (!gen && !gen1) return null;
  var used = [];
  for (var i = 0; i < devices.length; i++) if (devices[i].cfg.host && devices[i].cfg.host.toLowerCase() === ip) used.push(devices[i].key);
  var model = str(gen1 ? body.type : body.model, 40);
  return {
    ip: ip, gen: gen1 ? 1 : gen, model: model, app: str(body.app, 40), name: str(body.name, 60), id: str(body.id, 60),
    auth: body.auth_en === true || body.auth === true,
    supported: !gen1 && gen >= 2,
    plug: !!listed(PLUG_AMPS, model), meterOnly: !!listed(METER_ONLY, model),
    usedBy: used
  };
}

function scanTick(now) {
  if (!scan.running) return;
  for (var i = scan.out.length - 1; i >= 0; i--) {
    var call = scan.out[i];
    if (now - call.at >= SCAN_STALE_MS) { call.over = true; scan.out.splice(i, 1); scan.done++; }
  }
  scanPump(now);
}

function scanStatus() {
  return { prefix: scan.prefix, running: scan.running, done: scan.done, total: scan.prefix ? 254 : 0, found: scan.found, error: scan.error, endedSecAgo: scan.endedAt ? Math.round((Date.now() - scan.endedAt) / 1000) : null };
}

/* ---------- the plugin window ---------- */

function testDevice(d, rawHost) {
  var name = cleanHost(rawHost);
  if (!name) { d.test = { state: 'error', host: '', error: "That isn't an IP address or host name.", device: null }; return; }
  d.test = { state: 'working', host: name, error: null, device: null };
  var sent = request('http://' + name + '/rpc/Shelly.GetDeviceInfo', function (res) {
    if (d.test.host !== name || d.test.state !== 'working') return;
    var problem = problemOf(res, name, 'gen');
    if (problem) { d.test = { state: 'error', host: name, error: problem, device: null }; return; }
    var info = parseJson(res.body);
    var meter = listed(METER_ONLY, str(info.model).toUpperCase());
    if (meter) { d.test = { state: 'error', host: name, error: 'This is a ' + meter + ". It only measures: it has no relay, so it can't switch a machine.", device: null }; return; }
    d.test = {
      state: 'ok', host: name, error: null,
      device: {
        name: str(info.name) || str(info.id) || 'Shelly', model: str(info.app) || str(info.model),
        gen: typeof info.gen === 'number' && isFinite(info.gen) ? info.gen : null, auth: info.auth_en === true, limit: relayLimit(info)
      }
    };
  });
  if (sent === false) d.test = { state: 'error', host: name, error: "That isn't an IP address or host name.", device: null };
}

/** Another relay: another address or channel, another output of the board, or from one to the other. */
function movedTo(old, cfg) {
  if (old.via !== cfg.via) return true;
  return cfg.via === 'xio' ? old.out !== cfg.out : cfg.via === 'pin' ? old.pin !== cfg.pin : (old.host.toLowerCase() !== cfg.host.toLowerCase() || old.channel !== cfg.channel);
}

/** Save every device's settings: { dust: {...}, pump: {...} }. Returns what is wrong, or null. */
function saveSettings(raw) {
  var src = raw && typeof raw === 'object' ? raw : {};
  var next = {};
  var i, d;
  for (i = 0; i < devices.length; i++) {
    d = devices[i];
    var given = src[d.key] && typeof src[d.key] === 'object' ? src[d.key] : d.cfg;
    var typed = given.host !== undefined && given.host !== null ? String(given.host).trim() : '';
    next[d.key] = sanitize(given, d.autoByDefault, d.canTimer, d.preset, d.canWait, d.canBoard);
    if (typed && next[d.key].via === 'shelly' && !next[d.key].host) return d.title + ": that isn't an IP address or host name.";
  }
  // A device on a controller output can't use that same output as the marker for its main-screen switch.
  for (i = 0; i < devices.length; i++) {
    var own = next[devices[i].key];
    if (own.via === 'pin' && own.panelPin === own.pin) return devices[i].title + ': P' + own.pin + ' is the output that switches it. Pick another output for its main-screen switch, or none.';
  }
  // Two devices on one relay, or on one switch, would fight over it.
  for (i = 0; i < devices.length; i++) {
    for (var j = i + 1; j < devices.length; j++) {
      var a = next[devices[i].key], b = next[devices[j].key];
      if (a.host && a.host.toLowerCase() === b.host.toLowerCase() && a.channel === b.channel) {
        return devices[i].title + ' and ' + devices[j].title.toLowerCase() + ' use the same Shelly relay. Give each its own Shelly, or its own relay channel.';
      }
      if (a.via === 'pin' && b.via === 'pin' && a.pin === b.pin) {
        return devices[i].title + ' and ' + devices[j].title.toLowerCase() + ' use the same controller output (P' + a.pin + '). Give each its own output.';
      }
      if ((a.via === 'pin' && b.panelPin === a.pin) || (b.via === 'pin' && a.panelPin === b.pin)) {
        return 'P' + (a.via === 'pin' && b.panelPin === a.pin ? a.pin : b.pin) + ' is used both as a controller output and as a main-screen switch. Pick another output for one of them.';
      }
      if (a.via === 'xio' && b.via === 'xio' && a.out === b.out) {
        return devices[i].title + ' and ' + devices[j].title.toLowerCase() + ' use the same Wireless I/O output (OUT' + (a.out + 1) + '). Give each its own output.';
      }
      if (a.panelPin >= 0 && a.panelPin === b.panelPin) {
        return devices[i].title + ' and ' + devices[j].title.toLowerCase() + ' use the same output (P' + a.panelPin + ') for their switch. Pick another output for one of them.';
      }
    }
  }
  // A relay that is on would stay on, with nothing here able to switch it off any more.
  for (i = 0; i < devices.length; i++) {
    d = devices[i];
    if (d.relay.output === true && movedTo(d.cfg, next[d.key])) {
      return d.title + ': switch it off first. At its old place it would keep running, and nothing here could switch it off.';
    }
  }
  var ok = false;
  try { ok = pluginContext.storage.set({ version: 2, devices: next }) !== false; } catch (e) { }
  if (!ok) return "The settings couldn't be saved.";
  for (i = 0; i < devices.length; i++) {
    d = devices[i];
    var old = d.cfg;
    var cfg = next[d.key];
    var moved = movedTo(old, cfg) || isSet(old) !== isSet(cfg);
    var repinned = old.panelPin !== cfg.panelPin;
    d.cfg = cfg;
    if (moved) {
      d.relay.target = null;
      d.relay.output = null;
      d.relay.known = null;
      d.relay.epoch++;
      d.relay.reachable = null;
      d.relay.error = null;
      d.relay.lastPollAt = 0;
      d.relay.armedAt = 0;
      d.relay.timer = null;
      d.relay.lostSince = 0;
      d.relay.sentAt = 0;
      d.relay.sentOn = null;
      // Nothing answers a switch that was on its way to the board; a Shelly's request still ends by itself.
      if (old.via === 'xio') d.relay.busy = false;
      // Another address is another relay: what it is and what it carries are asked again.
      d.relay.info = null; d.relay.infoAt = 0; d.relay.limit = null;
      d.relay.powerOn = null; d.relay.powerOnAt = 0;
      clearLoad(d.relay); d.relay.tempC = null; d.relay.tempF = null; d.relay.faults = []; d.relay.faultsTold = '';
      d.watch.expect = false;
      d.watch.tripped = false;
      d.watch.missing = null;
      d.watch.silentTold = false;
      d.watch.checkAt = 0;
      d.auto.pendingOff = 0;
      d.auto.offAt = 0;
    } else if (old.watchdog !== cfg.watchdog) {
      // Set the timer, or take it away, at the next look rather than in half a minute.
      d.relay.lastPollAt = 0;
      if (cfg.watchdog) d.relay.armedAt = 0;
    }
    // Another output, another switch: it starts off, and is told if the device is running.
    if (moved || repinned) { d.panel.shown = null; d.panel.want = moved ? null : d.relay.known; }
  }
  syncOutputs();
  return null;
}

function statusOf(d, now) {
  var offIn = null;
  if (d.auto.offAt) offIn = Math.max(0, Math.ceil((d.auto.offAt - now) / 1000));
  return {
    title: d.title,
    settings: d.cfg,
    relay: {
      output: d.relay.output,
      reachable: d.relay.reachable,
      switching: d.relay.target,
      error: d.relay.error,
      timer: d.relay.timer,
      amps: d.relay.amps,
      watts: d.relay.watts,
      tempC: d.relay.tempC,
      tempF: d.relay.tempF,
      peak: d.relay.peak,
      faults: d.relay.faults
    },
    device: d.relay.info ? {
      model: d.relay.info.model, app: d.relay.info.app, name: d.relay.info.name,
      id: d.relay.info.id, ver: d.relay.info.ver, mac: d.relay.info.mac, gen: d.relay.info.gen
    } : null,
    powerOn: d.relay.powerOn,
    firmware: firmwareStatus(d),
    limit: d.relay.limit,
    load: d.relay.load,
    canTimer: d.canTimer,
    canWait: d.canWait,
    canBoard: d.canBoard,
    output: { registered: d.out.registered, name: d.label, command: outputCommand(d) },
    watchdog: {
      sec: WATCHDOG_SEC,
      armed: !!d.relay.armedAt,
      renewedSecAgo: d.relay.armedAt ? Math.max(0, Math.round((now - d.relay.armedAt) / 1000)) : null
    },
    stopping: !!d.auto.pendingOff,
    offInSec: offIn,
    recent: d.recent,
    test: d.test
  };
}

function status(saveError) {
  var now = Date.now();
  var out = { version: 2, now: now, saveError: saveError || null, outputs: !!outputsApi(), order: [], devices: {}, journal: journal, scan: scanStatus(), xio: xioStatus(), machine: machineLinked() };
  for (var i = 0; i < devices.length; i++) {
    out.order.push(devices[i].key);
    out.devices[devices[i].key] = statusOf(devices[i], now);
  }
  return out;
}

/**
 * A short reading for a screen in the shop (the Vacuum Gauge's CoreS3 display):
 * each device that has an address, in the window's order, and what it does now.
 * Flat on purpose, so a small board can read it without a JSON library.
 * amps, watts and limit are null when the relay doesn't say or isn't known.
 */
function meterNumber(v) { return typeof v === 'number' && isFinite(v) ? Math.round(v * 10) / 10 : null; }

function meter() {
  var list = [];
  for (var i = 0; i < devices.length; i++) {
    var d = devices[i];
    if (!isSet(d.cfg)) continue;
    var r = d.relay;
    list.push({
      key: d.key,
      on: r.output === true ? true : (r.output === false ? false : null),
      reach: r.reachable === true ? true : (r.reachable === false ? false : null),
      busy: r.target !== null,
      amps: meterNumber(r.amps),
      watts: meterNumber(r.watts),
      limit: r.limit && typeof r.limit.amps === 'number' ? r.limit.amps : null,
      load: r.load === 'near' || r.load === 'over' || r.load === 'ok' ? r.load : null
    });
  }
  return { meter: 1, devices: list };
}

function onRequest(req) {
  if (!hasHttp()) return { unsupported: true };
  load();
  var saveError = null;
  lastAsked = Date.now();
  var d = req && req.device ? deviceByKey(req.device) : null;
  switch (req && req.action) {
    case 'save': saveError = saveSettings(req.settings); break;
    case 'test': if (d) testDevice(d, req.host); break;
    case 'scan': scanStart(req.network, Date.now()); break;
    case 'on':
      if (d && isSet(d.cfg)) startDevice(d, 'Switched on by hand');
      break;
    case 'off':
      if (d && isSet(d.cfg)) stopNow(d, 'Switched off by hand');
      break;
    // The Devices page: it asks for 'devices' while it is open, which looks for updates now and then.
    case 'devices':
      for (var k = 0; k < devices.length; k++) { checkFirmware(devices[k], false); readPowerOn(devices[k]); }
      break;
    case 'fwcheck': if (d) { checkFirmware(d, true); readPowerOn(d); } break;
    case 'fwupdate': if (d) startUpdate(d); break;
  }
  for (var i = 0; i < devices.length; i++) poll(devices[i], Date.now());
  if (req && req.action === 'meter') return meter();
  return status(saveError);
}

if (typeof pluginContext !== 'undefined' && pluginContext && typeof pluginContext.setInterval === 'function') {
  pluginContext.setInterval(function () {
    try { tick(); } catch (e) { log('tick: ' + (e && e.message ? e.message : e)); }
  }, TICK_MS);
}

export { buildInitialConfig, onBeforeCommand, onRequest, tick, mCodes, pinCommand, cleanHost, sanitize, readSaved, isSet };
