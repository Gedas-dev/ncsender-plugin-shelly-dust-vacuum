// The wiring picture for "iVAC Pro over WiFi": a Shelly 1 Gen3 on 12 V whose dry contact switches
// the 5 V trigger wire of iVAC's patch cable. One drawing, used three ways: the animation
// (dark, built up stage by stage), the picture in the guides (dark, complete) and the figures of
// the iVAC PDF (light, whole or a part). Terminal order and the 12 V terminals are from Shelly's
// own wiring picture for the 1 Gen3 on 12 V: O, I, a gap, SW, 12V, L, N, with ground on L.
const THEMES = {
  dark: { bg: '#090b0f', panel: '#1c222d', box: '#222a37', ink: '#e6ecf2', mute: '#94a3b8', line: '#5b6b82', accent: '#4090f7', red: '#ef5a5f', orange: '#f59a3c', gnd: '#cbd5e1', shelly: '#1b3157', shellyLine: '#4d86d9', strip: '#0f1a2e', term: '#e6ecf2', ta: '#2f3540', taInk: '#ffffff', taMute: '#c3ccd8', metal: '#b9c0ca', gold: '#d9a441' },
  light: { bg: '#ffffff', panel: '#ffffff', box: '#eef1f5', ink: '#1b222b', mute: '#51606f', line: '#7d8a99', accent: '#2f78e0', red: '#c0392b', orange: '#d9741a', gnd: '#1b222b', shelly: '#dfe9f7', shellyLine: '#2f5fa8', strip: '#ffffff', term: '#1b222b', ta: '#2b2f36', taInk: '#ffffff', taMute: '#cfd6de', metal: '#b9bdc3', gold: '#d9a441' }
};
const T = { O: 575, I: 625, SW: 715, V12: 765, L: 815, N: 865 };   // terminal centres, left to right as on the device
function fig(opt) {
  opt = opt || {};
  const c = THEMES[opt.theme || 'dark'];
  const all = !opt.show;
  const g = (s, body) => (all || opt.show.indexOf(s) >= 0) ? '<g data-s="' + s + '">' + body + '</g>' : '';
  const term = (x, label, used) => '<g' + (used ? '' : ' opacity=".38"') + '><circle cx="' + x + '" cy="343" r="15" fill="' + c.strip + '" stroke="' + c.term + '" stroke-width="2.5"/><path d="M' + (x - 9) + ' 352L' + (x + 9) + ' 334" stroke="' + c.term + '" stroke-width="2.5"/>' +
    '<text x="' + x + '" y="393" font-size="17" font-weight="700" text-anchor="middle" fill="' + c.ink + '">' + label + '</text></g>';
  const wire = (d, col, id) => '<path' + (id ? ' id="' + id + '"' : '') + ' d="' + d + '" fill="none" stroke="' + col + '" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/>';
  const dot = (x, y, col) => '<circle cx="' + x + '" cy="' + y + '" r="7" fill="' + col + '"/>';
  const box = (x, y, w, h, fill) => '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="10" fill="' + (fill || c.box) + '" stroke="' + c.line + '" stroke-width="1.5"/>';
  const t = (x, y, s, size, o) => { o = o || {}; return '<text x="' + x + '" y="' + y + '" font-size="' + (size || 15) + '"' + (o.b ? ' font-weight="700"' : '') + ' text-anchor="' + (o.a || 'middle') + '" fill="' + (o.f || c.ink) + '"' + (o.cls ? ' class="' + o.cls + '"' : '') + '>' + s + '</text>'; };
  const on = !!opt.on;
  let s = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + (opt.viewBox || '0 0 1280 720') + '" class="ivac' + (on ? ' on' : '') + '" font-family="Inter, \'DejaVu Sans\', Arial, sans-serif" role="img" aria-label="Wiring of a Shelly 1 Gen3 between the iVAC patch cable and the Tool Advantage">' +
    '<style>.ivac .when-on{display:none}.ivac.on .when-on{display:inline}.ivac.on .when-off{display:none}.ivac [data-s]{transition:opacity .45s ease}</style>' +
    '<rect x="0" y="0" width="1280" height="720" fill="' + c.bg + '"/>';

  // Stage 1: the parts.
  s += g(1,
    // 5 V USB adapter of the patch cable kit
    box(40, 50, 200, 96) + t(140, 90, '5 V USB adapter', 17, { b: 1 }) + t(140, 114, 'iVAC patch cable kit', 14, { f: c.mute }) +
    dot(240, 80, c.orange) + dot(240, 116, c.gnd) +
    // Shelly 1 Gen3: body with the cut lower corners, terminal strip on top
    '<path id="shelly" d="M520 300H900V560L850 620H570L520 560Z" fill="' + c.shelly + '" stroke="' + c.shellyLine + '" stroke-width="3" stroke-linejoin="round"/>' +
    '<rect x="545" y="318" width="350" height="50" rx="8" fill="' + c.strip + '" stroke="' + c.shellyLine + '" stroke-width="1.5"/>' +
    '<g id="t-O">' + term(T.O, 'O', 1) + '</g><g id="t-I">' + term(T.I, 'I', 1) + '</g>' + term(T.SW, 'SW', 0) + '<g id="t-12">' + term(T.V12, '12V', 1) + '</g><g id="t-L">' + term(T.L, 'L', 1) + '</g>' + term(T.N, 'N', 0) +
    t(T.L, 415, '⊥', 17, { b: 1 }) + '<g opacity=".38">' + t(T.N, 415, '+', 17, { b: 1 }) + '</g>' +
    // the dry contact between O and I
    '<path d="M' + T.O + ' 404V448M' + T.I + ' 404V448" stroke="' + c.ink + '" stroke-width="2.5" fill="none"/>' + dot(T.O, 448, c.ink).replace('r="7"', 'r="4"') + dot(T.I, 448, c.ink).replace('r="7"', 'r="4"') +
    '<path class="when-off" d="M' + T.O + ' 448L' + (T.I - 6) + ' 430" stroke="' + c.ink + '" stroke-width="3"/>' +
    '<path class="when-on" d="M' + T.O + ' 448H' + T.I + '" stroke="' + c.orange + '" stroke-width="4"/>' +
    t(600, 474, 'contact', 13, { f: c.mute }) +
    t(730, 508, 'Shelly 1 Gen3', 26, { b: 1 }) + t(730, 536, 'SW and N are not used', 15, { f: c.mute }) +
    '<g class="when-on"><rect x="690" y="552" width="80" height="34" rx="17" fill="' + c.accent + '"/>' + t(730, 575, 'ON', 17, { b: 1, f: '#fff' }) + '</g>' +
    '<g class="when-off"><rect x="690" y="552" width="80" height="34" rx="17" fill="none" stroke="' + c.line + '" stroke-width="1.5"/>' + t(730, 575, 'OFF', 17, { b: 1, f: c.mute }) + '</g>' +
    // 12 V adapter
    box(960, 50, 280, 96) + t(1100, 90, '12 V DC power adapter', 17, { b: 1 }) + t(1100, 114, 'stabilized, 0.5 A or more', 14, { f: c.mute }) +
    dot(960, 80, c.red) + dot(960, 116, c.gnd) +
    // Tool Advantage with its trigger jack, and the 3.5 mm plug of the patch cable
    '<rect id="ta" x="40" y="420" width="210" height="130" rx="14" fill="' + c.ta + '" stroke="' + c.line + '" stroke-width="1.5"/>' +
    t(145, 456, 'iVAC Pro', 17, { b: 1, f: c.taInk }) + t(145, 478, 'Tool Advantage', 17, { b: 1, f: c.taInk }) +
    t(145, 506, 'Mode switch: OFF/EXT', 13.5, { f: c.taMute }) +
    '<circle cx="70" cy="528" r="7" class="when-off" fill="#59616e"/><circle cx="70" cy="528" r="7" class="when-on" fill="' + c.accent + '"/>' + t(84, 533, 'LED', 12.5, { f: c.taMute, a: 'start' }) +
    '<rect x="238" y="472" width="14" height="26" rx="3" fill="#8a919c" stroke="' + c.line + '"/>' + t(232, 533, 'trigger port', 12.5, { f: c.taMute, a: 'end' }) +
    '<g id="plug"><rect x="262" y="480" width="18" height="10" rx="5" fill="' + c.gold + '" stroke="' + c.line + '"/><rect x="280" y="479" width="34" height="12" fill="' + c.metal + '" stroke="' + c.line + '"/>' +
    '<rect x="314" y="465" width="58" height="40" rx="6" fill="#3c434f" stroke="' + c.line + '"/></g>' +
    t(271, 462, 'tip', 12.5, { f: c.mute }) + t(297, 462, 'sleeve', 12.5, { f: c.mute, a: 'start' }) + t(318, 528, '3.5 mm mono plug', 13, { f: c.mute, a: 'start' }));

  // Stage 2: 12 V to the Shelly. Plus on 12V, minus on L (marked with the ground sign).
  s += g(2, wire('M960 80H' + T.V12 + 'V328', c.red, 'w-plus') + wire('M960 116H' + T.L + 'V328', c.gnd, 'w-minus') +
    t(868, 68, '+ 12 V', 15, { b: 1, f: c.red }) + t(894, 142, '− ground', 15, { b: 1, f: c.gnd }));

  // Stage 3: the Shelly joins the WiFi, ncSender reaches it there.
  s += g(3, box(1010, 300, 230, 120) + '<rect x="1028" y="316" width="194" height="62" rx="6" fill="' + (opt.theme === 'light' ? '#1c222d' : '#0f141c') + '"/>' + t(1125, 353, 'ncSender', 18, { b: 1, f: '#fff' }) + t(1125, 404, 'Dust &amp; Vacuum plugin', 14, { f: c.mute }) +
    box(1055, 520, 140, 62) + t(1125, 557, 'WiFi router', 16, { b: 1 }) +
    '<path d="M1125 420V520M1055 551L912 470" stroke="' + c.accent + '" stroke-width="3" stroke-dasharray="9 8" fill="none"/>' +
    '<g id="wifi" fill="none" stroke="' + c.accent + '" stroke-width="3.5" stroke-linecap="round"><path d="M848 470a22 22 0 0 1 30 0"/><path d="M838 458a38 38 0 0 1 50 0"/></g><circle cx="863" cy="482" r="5" fill="' + c.accent + '"/>' +
    t(1000, 498, 'WiFi', 16, { b: 1, f: c.accent }));

  // Stage 4: the 5 V wire from the USB side goes to I.
  s += g(4, wire('M240 80H' + T.I + 'V328', c.orange, 'w-in') + t(420, 68, '5 V wire from the USB side, to I', 15, { b: 1, f: c.orange }));

  // Stage 5: the 5 V wire to the plug's tip comes from O.
  s += g(5, wire('M372 496H450V250H' + T.O + 'V328', c.orange, 'w-out') + t(462, 276, 'to the tip,', 15, { b: 1, f: c.orange, a: 'start' }) + t(462, 296, 'from O', 15, { b: 1, f: c.orange, a: 'start' }));

  // Stage 6: the ground wire is joined straight through.
  s += g(6, wire('M240 116H410V476H372', c.gnd, 'w-gnd') + dot(410, 300, c.gnd) + t(396, 296, 'ground wire,', 15, { b: 1, f: c.gnd, a: 'end' }) + t(396, 316, 'joined straight through', 15, { f: c.mute, a: 'end' }));

  // Stage 7: the iVAC system behind the Tool Advantage.
  s += g(7, box(40, 624, 190, 66) + t(135, 652, 'iVAC Pro Switch', 15.5, { b: 1 }) + t(135, 674, 'dust collector off', 13.5, { f: c.mute, cls: 'when-off' }) + t(135, 674, 'dust collector runs', 13.5, { b: 1, f: c.accent, cls: 'when-on' }) +
    box(262, 624, 190, 66) + t(357, 652, 'CNC blast gate', 15.5, { b: 1 }) + t(357, 674, 'closed', 13.5, { f: c.mute, cls: 'when-off' }) + t(357, 674, 'open', 13.5, { b: 1, f: c.accent, cls: 'when-on' }) +
    '<path d="M110 550V624M190 550L330 624" stroke="' + c.accent + '" stroke-width="3" stroke-dasharray="9 8" fill="none"/>' + t(122, 598, 'iVAC radio', 14, { b: 1, f: c.accent, a: 'start' }));
  return s + '</svg>';
}
module.exports = { fig, THEMES };
