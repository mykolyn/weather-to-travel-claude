import { searchPlaces, reversePlace, getRoutes, getForecasts, getAlerts } from './api.js';
import { sampleRoute, evaluate, scan, band, CAT_VAR, BREAKS, withBreaks } from './model.js';
import { weatherIcon, icon } from './icons.js';
import { drawPoster } from './poster.js';
import { track } from './analytics.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const store = {
  get(k, fallback = null) { try { const v = localStorage.getItem(k); return v == null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};
const esc = s => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

// ===================================================================
// Units & formatting
// ===================================================================
const defaultUnits = /^(en-US|en-LR|my)/.test(navigator.language || 'en-US') ? 'imperial' : 'metric';
let units = store.get('wtt-units', defaultUnits);

const fmt = {
  temp: c => (c == null ? '—' : `${Math.round(units === 'imperial' ? c * 9 / 5 + 32 : c)}°`),
  tempDelta: c => Math.round(units === 'imperial' ? c * 9 / 5 : c),
  speed: k => (k == null ? '—' : units === 'imperial' ? `${Math.round(k * 0.621371)} mph` : `${Math.round(k)} km/h`),
  dist: m => {
    const v = units === 'imperial' ? m / 1609.344 : m / 1000;
    return `${v < 10 ? v.toFixed(1) : Math.round(v).toLocaleString()} ${units === 'imperial' ? 'mi' : 'km'}`;
  },
  distShort: m => `${Math.round(units === 'imperial' ? m / 1609.344 : m / 1000)}`,
  distUnit: () => (units === 'imperial' ? 'mi' : 'km'),
  duration: s => {
    const m = Math.round(s / 60);
    const h = Math.floor(m / 60);
    return h ? `${h} h ${String(m % 60).padStart(2, '0')} min` : `${m} min`;
  },
  // Times are shown in the local time of the place they refer to. Every function takes an
  // optional IANA zone; the default is the trip's starting zone (or the browser's before a plan).
  time: (ts, tz) => dtf(undefined, { hour: 'numeric', minute: '2-digit' }, tz).format(ts * 1000),
  hour: (ts, tz) => dtf(undefined, { hour: 'numeric' }, tz).format(ts * 1000),
  day: (ts, tz) => {
    const diff = Math.round((Date.parse(ymd(ts, tz)) - Date.parse(ymd(Date.now() / 1000, tz))) / 864e5);
    if (diff === 0) return 'Today';
    if (diff === 1) return 'Tomorrow';
    return dtf(undefined, { weekday: 'short' }, tz).format(ts * 1000);
  },
  dayTime: (ts, tz) => `${fmt.day(ts, tz)} ${fmt.time(ts, tz)}`,
  dayHour: (ts, tz) => `${fmt.day(ts, tz)} ${fmt.hour(ts, tz)}`,
};

// ---------- Time zones ----------
let tripTz = null; // IANA zone of the current trip's starting point
const dtfCache = new Map();
function dtf(locale, opts, tz) {
  const zone = tz || tripTz || undefined;
  const key = `${locale}|${zone}|${JSON.stringify(opts)}`;
  let f = dtfCache.get(key);
  if (!f) {
    try { f = new Intl.DateTimeFormat(locale, { ...opts, timeZone: zone }); }
    catch { f = new Intl.DateTimeFormat(locale, opts); } // unknown zone name: fall back to the browser's
    dtfCache.set(key, f);
  }
  return f;
}
/** 'YYYY-MM-DDTHH:MM' wall-clock time in a zone. */
function tsToWall(ts, tz) {
  const p = Object.fromEntries(dtf('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, tz)
    .formatToParts(ts * 1000).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
}
/** The instant (unix s) at which a zone's clocks read the given wall-clock time. */
function wallToTs(wall, tz) {
  const asUtc = Date.parse(`${wall}:00Z`) / 1000;
  if (!Number.isFinite(asUtc)) return NaN;
  let ts = asUtc;
  for (let i = 0; i < 2; i++) ts = asUtc - (Date.parse(`${tsToWall(ts, tz)}:00Z`) / 1000 - ts);
  return ts;
}
const ymd = (ts, tz) => tsToWall(ts, tz).slice(0, 10);
const hourOf = (ts, tz) => Number(tsToWall(ts, tz).slice(11, 13));
const tzAbbr = (ts, tz) => dtf('en-US', { timeZoneName: 'short' }, tz).formatToParts(ts * 1000).find(p => p.type === 'timeZoneName')?.value || '';
const splitTime = (ts, tz) => {
  const parts = dtf(undefined, { hour: 'numeric', minute: '2-digit' }, tz).formatToParts(ts * 1000);
  const main = parts.filter(p => p.type !== 'dayPeriod').map(p => p.value).join('').trim();
  const period = parts.find(p => p.type === 'dayPeriod')?.value || '';
  return { main, period };
};

// ===================================================================
// Theme, units toggles
// ===================================================================
const root = document.documentElement;
const isDark = () => root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;

$('#themeToggle').addEventListener('click', () => {
  root.dataset.theme = isDark() ? 'light' : 'dark';
  try { localStorage.setItem('wtt-theme', root.dataset.theme); } catch { /* ignore */ }
  map.setTiles();
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => map.setTiles());

function syncUnitButtons() {
  $$('.seg-btn[data-units]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.units === units)));
}
$$('.seg-btn[data-units]').forEach(b => b.addEventListener('click', () => {
  units = b.dataset.units;
  store.set('wtt-units', units);
  syncUnitButtons();
  if (trip) render({ animate: false });
}));
syncUnitButtons();

// ===================================================================
// Toast
// ===================================================================
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

// ===================================================================
// Place combobox
// ===================================================================
class Combo {
  constructor(input, list) {
    this.input = input;
    this.list = list;
    this.place = null;
    this.items = [];
    this.active = -1;
    this.timer = null;
    this.ctrl = null;
    input.addEventListener('input', () => this.onInput());
    input.addEventListener('keydown', e => this.onKey(e));
    input.addEventListener('focus', () => { if (this.items.length && !this.place) this.open(); });
    input.addEventListener('blur', () => setTimeout(() => this.close(), 150));
    list.addEventListener('mousedown', e => e.preventDefault());
    list.addEventListener('click', e => {
      const li = e.target.closest('[role="option"]');
      if (li) this.pick(Number(li.dataset.i));
    });
  }
  set(place) {
    this.place = place;
    this.input.value = place ? place.name + (place.detail ? `, ${place.detail}` : '') : '';
    this.input.closest('.field').classList.toggle('has-place', !!place);
    this.close();
  }
  onInput() {
    this.place = null;
    this.input.closest('.field').classList.remove('has-place');
    clearError();
    clearTimeout(this.timer);
    const q = this.input.value.trim();
    if (q.length < 2) { this.items = []; this.close(); return; }
    this.timer = setTimeout(() => this.search(q), 220);
  }
  async search(q) {
    this.ctrl?.abort();
    this.ctrl = new AbortController();
    this.list.innerHTML = `<li class="suggest-state">${icon('spark', 'spin')}Searching…</li>`;
    this.open();
    try {
      const other = this === combos.from ? combos.to.place : combos.from.place;
      this.items = await searchPlaces(q, { signal: this.ctrl.signal, near: other });
      this.active = this.items.length ? 0 : -1;
      this.renderList();
    } catch (err) {
      if (err.name === 'AbortError') return;
      this.list.innerHTML = '<li class="suggest-state">Search is unavailable right now.</li>';
    }
  }
  renderList() {
    if (!this.items.length) {
      this.list.innerHTML = '<li class="suggest-state">No matches. Try a city name.</li>';
      return;
    }
    const id = this.list.id;
    this.list.innerHTML = this.items.map((p, i) => `
      <li role="option" id="${id}-${i}" data-i="${i}" aria-selected="${i === this.active}">
        ${icon(this === combos.from ? 'pin' : 'flag')}
        <span><strong>${esc(p.name)}</strong>${p.detail ? `<small>${esc(p.detail)}</small>` : ''}</span>
      </li>`).join('');
    this.input.setAttribute('aria-activedescendant', this.active >= 0 ? `${id}-${this.active}` : '');
    this.open();
  }
  onKey(e) {
    const openNow = this.list.classList.contains('open') && this.items.length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!openNow) return;
      e.preventDefault();
      const n = this.items.length;
      this.active = (this.active + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
      this.renderList();
    } else if (e.key === 'Enter' && openNow && this.active >= 0 && !this.place) {
      e.preventDefault();
      this.pick(this.active);
    } else if (e.key === 'Escape') {
      this.close();
    }
  }
  pick(i) {
    const p = this.items[i];
    if (!p) return;
    this.set(p);
    if (this === combos.from && !combos.to.place) combos.to.input.focus();
  }
  open() { this.list.classList.add('open'); this.input.setAttribute('aria-expanded', 'true'); }
  close() { this.list.classList.remove('open'); this.input.setAttribute('aria-expanded', 'false'); }
  /** Resolve the typed text to a place if the user never picked one. */
  async resolve() {
    if (this.place) return this.place;
    const q = this.input.value.trim();
    if (!q) return null;
    const res = await searchPlaces(q);
    if (!res.length) throw Object.assign(new Error(`We couldn't find "${q}". Try a nearby city.`), { kind: 'input' });
    this.set(res[0]);
    return res[0];
  }
}

const combos = {};
combos.from = new Combo($('#fromInput'), $('#fromList'));
combos.to = new Combo($('#toInput'), $('#toList'));

$('#swapBtn').addEventListener('click', e => {
  const a = combos.from.place, b = combos.to.place;
  const at = combos.from.input.value, bt = combos.to.input.value;
  if (b) combos.from.set(b); else { combos.from.set(null); combos.from.input.value = bt; }
  if (a) combos.to.set(a); else { combos.to.set(null); combos.to.input.value = at; }
  e.currentTarget.classList.remove('spun');
  void e.currentTarget.offsetWidth;
  e.currentTarget.classList.add('spun');
});

$('#locateBtn').addEventListener('click', () => {
  const btn = $('#locateBtn');
  if (!navigator.geolocation) { toast('Location isn\'t available in this browser.'); return; }
  btn.classList.add('busy');
  navigator.geolocation.getCurrentPosition(async pos => {
    const { latitude: lat, longitude: lon } = pos.coords;
    const named = await reversePlace(lat, lon).catch(() => null);
    combos.from.set({ name: named?.name || 'My location', detail: named?.detail || '', lat, lon });
    btn.classList.remove('busy');
    if (!combos.to.place) combos.to.input.focus();
  }, () => {
    btn.classList.remove('busy');
    toast('Couldn\'t get your location — type a place instead.');
  }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 });
});

// ===================================================================
// Departure time
// ===================================================================
const departInput = $('#departInput');
const pad = n => String(n).padStart(2, '0');
// The field shows wall-clock time at the starting point (the browser's zone until a trip is planned).
const toLocalInput = ts => tsToWall(ts);
const fromLocalInput = v => Math.floor(wallToTs(v));
const nowRounded = () => { const t = Math.floor(Date.now() / 1000); return t - (t % 900) + 900; };

// An exact instant when the time was set by the app (chips, chart, links); null once the user
// types a time — typed times mean "at the starting point" and are resolved when its zone is known.
let departAbs = null;
function setDepart(ts) {
  departInput.value = toLocalInput(ts);
  departAbs = ts;
  $$('.quick .chip').forEach(c => c.classList.remove('on'));
}
function refreshDepartBounds() {
  const now = Math.floor(Date.now() / 1000);
  departInput.min = toLocalInput(now - (now % 3600));
  departInput.max = toLocalInput(now + 7 * 86400);
}
refreshDepartBounds();
setDepart(nowRounded());
$('.chip[data-quick="now"]').classList.add('on');

$$('.quick .chip').forEach(chip => chip.addEventListener('click', () => {
  let ts;
  if (chip.dataset.quick === 'now') ts = nowRounded();
  else if (chip.dataset.quick === '1h') ts = nowRounded() + 3600;
  else {
    // "Tomorrow 8 AM" is a wall-clock time at the starting point.
    departInput.value = `${ymd(Date.now() / 1000 + 86400)}T08:00`;
    departAbs = null;
    $$('.quick .chip').forEach(c => c.classList.remove('on'));
    chip.classList.add('on');
    return;
  }
  setDepart(ts);
  chip.classList.add('on');
}));
departInput.addEventListener('input', () => { departAbs = null; $$('.quick .chip').forEach(c => c.classList.remove('on')); });

// ===================================================================
// Samples & recents
// ===================================================================
const SAMPLES = [
  { label: 'San Jose → San Francisco', from: { name: 'San Jose', detail: 'CA', lat: 37.3382, lon: -121.8863 }, to: { name: 'San Francisco', detail: 'CA', lat: 37.7793, lon: -122.4193 } },
  { label: 'Denver → Moab', from: { name: 'Denver', detail: 'CO', lat: 39.7392, lon: -104.9903 }, to: { name: 'Moab', detail: 'UT', lat: 38.5733, lon: -109.5498 } },
  { label: 'Seattle → Portland', from: { name: 'Seattle', detail: 'WA', lat: 47.6062, lon: -122.3321 }, to: { name: 'Portland', detail: 'OR', lat: 45.5152, lon: -122.6784 } },
  { label: 'Apple Park → Disneyland', from: { name: 'Apple Park', detail: 'Cupertino, CA', lat: 37.3349, lon: -122.009 }, to: { name: 'Disneyland', detail: 'Anaheim, CA', lat: 33.8121, lon: -117.919 } },
];

function renderSamples() {
  const recents = store.get('wtt-recent', []).slice(0, 3);
  const chips = [
    ...recents.map((r, i) => `<button type="button" class="chip chip-recent" data-recent="${i}" title="Recent trip">${icon('history')}${esc(r.from.name)} → ${esc(r.to.name)}</button>`),
    ...SAMPLES.filter(s => !recents.some(r => r.from.name === s.from.name && r.to.name === s.to.name))
      .map((s) => `<button type="button" class="chip" data-sample="${SAMPLES.indexOf(s)}">${esc(s.label)}</button>`),
  ];
  $('#samplesList').innerHTML = chips.slice(0, 5).join('');
}
$('#samplesList').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  const t = b.dataset.recent != null ? store.get('wtt-recent', [])[b.dataset.recent] : SAMPLES[b.dataset.sample];
  if (!t) return;
  combos.from.set(t.from);
  combos.to.set(t.to);
  $('#planner').requestSubmit();
});
function rememberTrip(from, to) {
  const list = store.get('wtt-recent', []).filter(r => !(r.from.name === from.name && r.to.name === to.name));
  list.unshift({ from, to });
  store.set('wtt-recent', list.slice(0, 5));
  renderSamples();
}
renderSamples();

// ===================================================================
// Form submit → plan
// ===================================================================
const formError = $('#formError');
function showError(msg) { formError.textContent = msg; formError.hidden = false; }
function clearError() { formError.hidden = true; }

$('#planner').addEventListener('submit', async e => {
  e.preventDefault();
  clearError();
  const btn = $('#submitBtn');
  btn.classList.add('busy');
  try {
    const [from, to] = await Promise.all([combos.from.resolve(), combos.to.resolve()]);
    if (!from || !to) {
      showError(!from ? 'Where are you starting from?' : 'Where are you headed?');
      (!from ? combos.from : combos.to).input.focus();
      return;
    }
    if (Math.abs(from.lat - to.lat) + Math.abs(from.lon - to.lon) < 0.005) {
      showError('Start and destination are the same place.');
      return;
    }
    const wall = departAbs == null ? departInput.value : null;
    let depart = departAbs ?? fromLocalInput(departInput.value);
    if (!Number.isFinite(depart)) depart = nowRounded();
    const now = Date.now() / 1000;
    if (depart > now + 7 * 86400 + 86400) { showError('Forecasts reach about a week out. Pick a departure within 7 days.'); return; }
    plan(from, to, depart, { wall });
  } catch (err) {
    showError(err.kind === 'input' ? err.message : 'Place search is unavailable right now. Please try again.');
  } finally {
    btn.classList.remove('busy');
  }
});

// ===================================================================
// Planning pipeline
// ===================================================================
let trip = null;       // { from, to, options: [{ route, points, forecasts, alerts, names }], active, depart, breaks }
let runCtrl = null;

const els = {
  results: $('#results'), loading: $('#loading'), error: $('#errorCard'), trip: $('#trip'),
};

function setPhase(phase) {
  els.loading.hidden = phase !== 'loading';
  els.error.hidden = phase !== 'error';
  els.trip.hidden = phase !== 'trip';
  els.results.dataset.phase = phase;
}
function setStep(step) {
  const order = ['route', 'sky', 'names'];
  const at = order.indexOf(step);
  $$('#loadingSteps li').forEach((li, i) => {
    li.classList.toggle('done', i < at);
    li.classList.toggle('active', i === at);
  });
}

let breaksPref = store.get('wtt-breaks', 'off');
if (!BREAKS[breaksPref]) breaksPref = 'off';

let lastPlan = null;

function showPlanError(title, text) {
  $('#errorTitle').textContent = title;
  $('#errorText').textContent = text;
  setPhase('error');
}

async function plan(from, to, depart, { route = 0, breaks = breaksPref, wall = null } = {}) {
  runCtrl?.abort();
  const ctrl = new AbortController();
  runCtrl = ctrl;
  const { signal } = ctrl;
  lastPlan = [from, to, depart, { route, breaks, wall }];
  // Safety net: never leave the spinner up indefinitely.
  const watchdog = setTimeout(() => {
    if (runCtrl === ctrl && els.results.dataset.phase === 'loading') {
      ctrl.abort();
      showPlanError('This is taking too long', 'The weather or routing service is slow right now. Please try again.');
    }
  }, 45000);

  els.results.hidden = false;
  setPhase('loading');
  setStep('route');
  map.ensure();
  map.clear();
  map.preview(from, to);
  requestAnimationFrame(() => els.results.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' }));

  try {
    const options = await loadOptions(from, to, signal, () => setStep('sky'));

    // Town names for the chosen route + official alerts for all routes, in parallel.
    setStep('names');
    const active = Math.min(Math.max(0, route | 0), options.length - 1);
    const [names] = await Promise.all([
      nameStops(options[active].points, from, to, signal),
      fetchAlerts(options, signal),
    ]);
    options[active].names = names;
    if (signal.aborted) return;

    // A typed departure means that time on the clock at the starting point.
    const tz0 = options[active].forecasts[0]?.tz || null;
    if (wall) {
      const t = wallToTs(wall, tz0 || undefined);
      if (Number.isFinite(t)) depart = t;
    }
    if (depart < Date.now() / 1000 - 3600) { depart = nowRounded(); toast('Departure was in the past — using now.'); }
    tripTz = tz0;
    trip = { from, to, options, active, depart, breaks: BREAKS[breaks] ? breaks : 'off' };
    setDepart(depart);
    track('plan');
    rememberTrip(from, to);
    writeURL();
    setPhase('trip');
    render({ animate: true, fresh: true });
    setTimeout(() => {
      const top = els.results.getBoundingClientRect().top;
      if (Math.abs(top - topbar.offsetHeight) > 12) {
        window.scrollTo({ top: scrollY + top - topbar.offsetHeight, behavior: reduceMotion ? 'auto' : 'smooth' });
      }
    }, 450);
  } catch (err) {
    if (signal.aborted) return; // replaced by a newer plan (or the watchdog already reported)
    if (err.kind !== 'noroute' && navigator.onLine) console.error(err);
    const offline = !navigator.onLine;
    showPlanError(
      err.kind === 'noroute' ? 'No road between those two' : offline ? 'You\'re offline' : 'Something went sideways',
      offline
        ? 'This trip hasn\'t been saved on this device yet. Trips you\'ve already opened work without a signal.'
        : (err.message || 'Please try again.'),
    );
  } finally {
    clearTimeout(watchdog);
  }
}

/** Routes + forecasts for a trip (no town names or alerts yet). */
async function loadOptions(from, to, signal, onRoutes) {
  const routes = await getRoutes(from, to, { signal });
  const options = routes.map(r => ({ route: r, points: sampleRoute(r), names: null, alerts: [] }));
  onRoutes?.();
  // One forecast request covers every checkpoint on every route.
  const fcs = await getForecasts(options.flatMap(o => o.points), { signal });
  let k = 0;
  options.forEach(o => { o.forecasts = fcs.slice(k, k + o.points.length); k += o.points.length; });
  return options;
}

/** Run async jobs with limited concurrency, giving up (keeping partial results) after `ms`. */
async function pool(jobs, size, ms) {
  const queue = [...jobs];
  const worker = async () => { while (queue.length) await queue.shift()(); };
  await Promise.race([
    Promise.all(Array.from({ length: size }, worker)),
    new Promise(r => setTimeout(r, ms)),
  ]);
}

async function nameStops(points, from, to, signal) {
  const names = new Array(points.length).fill(null);
  names[0] = from;
  names[points.length - 1] = to;
  await pool(points.slice(1, -1).map((p, j) => async () => {
    names[j + 1] = await reversePlace(p.lat, p.lon, { signal }).catch(() => null);
  }), 4, 9000);
  return names;
}

/** NWS alerts for every checkpoint (deduplicated by ~10 km grid cell). */
async function fetchAlerts(options, signal) {
  const cells = new Map();
  options.forEach(o => {
    o.alerts = o.points.map(() => []);
    o.points.forEach((p, i) => {
      const key = `${Math.round(p.lat * 4) / 4},${Math.round(p.lon * 4) / 4}`; // ~25 km cells
      if (!cells.has(key)) cells.set(key, { p, hits: [] });
      cells.get(key).hits.push([o, i]);
    });
  });
  await pool([...cells.values()].map(cell => async () => {
    const list = await getAlerts(cell.p.lat, cell.p.lon, { signal }).catch(() => []);
    cell.hits.forEach(([o, i]) => { o.alerts[i] = list; });
  }), 5, 10000);
}

/** Everything the UI needs for one route option at the current departure + breaks. */
function view(i = trip.active) {
  const o = trip.options[i];
  const b = withBreaks(o.points, o.route.duration, BREAKS[trip.breaks]);
  const evald = evaluate(b.points, o.forecasts, trip.depart, o.alerts);
  return { o, ...b, evald };
}

async function switchRoute(i) {
  if (!trip || i === trip.active || !trip.options[i]) return;
  const o = trip.options[i];
  if (!o.names) {
    $(`#routeCards [data-i="${i}"]`)?.classList.add('busy');
    o.names = await nameStops(o.points, trip.from, trip.to);
  }
  trip.active = i;
  track('switch-route');
  writeURL();
  render({ animate: true, fresh: true });
}

function setBreaks(key) {
  if (!BREAKS[key] || !trip) return;
  trip.breaks = breaksPref = key;
  track(`breaks-${key}`);
  store.set('wtt-breaks', key);
  writeURL();
  render({ animate: false });
}

// ===================================================================
// Rendering
// ===================================================================
function render({ animate = false, fresh = false } = {}) {
  const { from, to, depart } = trip;
  const v = view();
  const { o, evald } = v;
  const stops = evald.stops.map((s, k) => ({ ...s, place: o.names?.[k], tz: o.forecasts[k]?.tz || tripTz || undefined }));
  // Say which zone a time is in whenever it could be misread: the trip crosses zones, or it
  // isn't in the viewer's own zone.
  const abbrs = stops.map(s => tzAbbr(s.eta, s.tz));
  trip.showTz = new Set(abbrs).size > 1 || abbrs[0] !== tzAbbr(stops[0].eta, Intl.DateTimeFormat().resolvedOptions().timeZone);
  stops.forEach((s, k) => { s.abbr = abbrs[k]; });
  const nowHour = Math.floor(Date.now() / 3600000) * 3600;
  const options = scan(v.points, o.forecasts, nowHour, 72, v.duration, o.alerts);
  const best = options.reduce((a, b) => (b.score != null && (a == null || b.score > a.score) ? b : a), null);

  // Header + stats
  $('#tripFrom').textContent = from.name;
  $('#tripTo').textContent = to.name;
  const [dv, du] = fmt.dist(o.route.distance).split(' ');
  $('#statDist').innerHTML = `${dv}<small>${du === 'mi' ? 'miles' : 'kilometres'}</small>`;
  const mins = Math.round(v.duration / 60);
  const nb = v.breaks.length;
  $('#statTime').innerHTML = `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}<small>${nb ? `incl. ${nb} break${nb > 1 ? 's' : ''}` : 'hrs : min'}</small>`;
  const endStop = stops[stops.length - 1];
  const zl = a => (trip.showTz && a ? ` · ${a}` : '');
  $('#statLeave').innerHTML = `${esc(fmt.time(depart))}<small>${esc(fmt.day(depart) + zl(abbrs[0]))}</small>`;
  $('#statArrive').innerHTML = `${esc(fmt.time(depart + v.duration, endStop.tz))}<small>${esc(fmt.day(depart + v.duration, endStop.tz) + zl(endStop.abbr))}</small>`;
  $('#tzNote').hidden = !trip.showTz;
  $$('#breaksSeg .seg-btn').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.breaks === trip.breaks)));

  const alts = renderRoutes();
  const origin = o.forecasts[0];
  const isNight = ts => {
    const last = (origin?.sun || []).filter(e => e.t <= ts).pop();
    return last ? last.kind === 'sunset' : (hourOf(ts) < 6 || hourOf(ts) >= 20);
  };
  const pick = pickTime(evald.score, best, options, isNight);
  renderVerdict(evald, stops, best, animate, alts, options, pick);
  syncSaveButton();
  renderOptimizer(options, pick, depart, isNight, evald.score);
  renderAdvice(stops, evald, sunEvents(stops, o.forecasts));
  renderTimeline(stops, animate, v.breaks, o.route, sunEvents(stops, o.forecasts));
  renderStrip(stops);
  updateHero(stops);
  lastRender = { stops, evald, v };
  map.drawTrip(o.route, stops, {
    animate: fresh,
    alts: trip.options.map((x, i) => ({ i, coords: x.route.coords })).filter(x => x.i !== trip.active),
  });
}

let lastRender = null;

/** Mobile: a swipeable strip of stop cards (CSS hides it on wide screens). */
function renderStrip(stops) {
  $('#strip').innerHTML = stops.map((s, k) => `
    <button type="button" class="strip-card" data-k="${k}" style="--c:var(${s.c ? CAT_VAR[s.c.cat] : '--ink-3'})">
      <span class="sc-time">${esc(fmt.time(s.eta, s.tz))}</span>
      <span class="sc-icon">${s.c ? weatherIcon(s.c.cat, s.c.isDay, { size: 40 }) : ''}</span>
      <span class="sc-temp">${s.c ? fmt.temp(s.c.temp) : '—'}</span>
      <span class="sc-name">${esc(placeLabel(s))}</span>
      <span class="sc-cond">${s.c ? esc(s.c.text) : ''}</span>
    </button>`).join('');
}

/** The hero drawing redraws its three skies (start / middle / end of the drive) from the real forecast. */
const HERO_KIND = c => ({
  clear: c.isDay ? 'sun' : 'moon', partly: c.isDay ? 'sun' : 'moon', cloudy: 'cloud', fog: 'fog',
  drizzle: 'rain', rain: 'rain', freezing: 'snow', snow: 'snow', storm: 'storm',
}[c.cat] || 'cloud');

function updateHero(stops) {
  const svg = $('#sceneSvg');
  const known = stops.filter(s => s.c);
  if (!svg || known.length < 2) return;
  const D = known[known.length - 1].d || 1;
  const thirds = [[], [], []];
  known.forEach(s => thirds[Math.max(0, Math.min(2, Math.floor((s.d / D) * 3 - 1e-9)))].push(s));
  // A third with no checkpoint borrows its neighbour's.
  for (let i = 0; i < 3; i++) if (!thirds[i].length) thirds[i] = thirds[i - 1]?.length ? thirds[i - 1] : thirds[i + 1] || known;
  // Each zone shows its roughest stop (or, if all calm, its middle stop).
  const reps = thirds.map(list => {
    const worst = list.reduce((a, b) => (b.h > a.h ? b : a));
    return worst.h >= 0.15 ? worst : list[Math.floor(list.length / 2)];
  });
  ['a', 'b', 'c'].forEach((zone, i) => {
    const kind = HERO_KIND(reps[i].c);
    svg.querySelectorAll(`.wx-v[data-zone="${zone}"]`).forEach(g => g.classList.toggle('on', g.dataset.kind === kind));
  });
  const shortName = s => { const n = placeLabel(s); return n.length > 13 ? `${n.slice(0, 12)}…` : n; };
  svg.querySelectorAll('.tag').forEach((g, i) => {
    const s = reps[i];
    const text = g.querySelector('text'), rect = g.querySelector('rect');
    const what = s.h >= 0.3 && s.why ? s.why : fmt.temp(s.c.temp);
    text.textContent = `${fmt.time(s.eta, s.tz)} · ${shortName(s)} · ${what}`;
    const w = Math.max(88, text.getComputedTextLength() + 30);
    const cx = Number(text.getAttribute('x'));
    rect.setAttribute('width', w.toFixed(0));
    rect.setAttribute('x', (cx - w / 2).toFixed(1));
    g.classList.toggle('tag-warn', s.h >= 0.3);
  });
  const cap = $('#sceneCap');
  cap.textContent = `Your drive: ${trip.from.name} → ${trip.to.name} · ${fmt.dayTime(trip.depart)}`;
  cap.hidden = false;
  svg.setAttribute('aria-label', `Your drive from ${trip.from.name} to ${trip.to.name}: ` +
    reps.map(s => `${s.c.text.toLowerCase()} near ${placeLabel(s)}`).join(', then ') + '.');
}

function renderRoutes() {
  const block = $('#routesBlock');
  if (trip.options.length < 2) { block.hidden = true; return []; }
  block.hidden = false;
  const rows = trip.options.map((o, i) => {
    const v = view(i);
    return { i, o, score: v.evald.score, dur: v.duration };
  });
  const fastest = rows.reduce((a, b) => (b.dur < a.dur ? b : a)).i;
  const top = rows.reduce((a, b) => ((b.score ?? -1) > (a.score ?? -1) ? b : a)).i;
  $('#routeCards').innerHTML = rows.map(r => {
    const extra = Math.round((r.dur - rows[fastest].dur) / 60);
    const tags = (r.i === fastest ? '<em>Fastest</em>' : `<em class="muted">${extra > 0 ? `+${extra} min` : 'Same time'}</em>`) +
      (r.i === top && top !== fastest ? '<em class="good">Best weather</em>' : '');
    return `
    <button type="button" class="route-card ${r.i === trip.active ? 'on' : ''}" data-i="${r.i}" aria-pressed="${r.i === trip.active}" data-band="${band(r.score)}">
      <span class="rc-top">
        <span class="rc-label">${esc(r.o.route.label)}</span>
        <span class="rc-score" title="Road score">${r.score ?? '—'}</span>
      </span>
      <span class="rc-meta">${esc(fmt.duration(r.dur))} · ${esc(fmt.dist(r.o.route.distance))}</span>
      <span class="rc-tags">${tags}</span>
    </button>`;
  }).join('');
  return rows;
}

/** Sunrises/sunsets that happen while you're on the road, located at the stretch you'll be on. */
function sunEvents(stops, forecasts) {
  const out = [];
  for (let k = 0; k < stops.length - 1; k++) {
    const a = stops[k], b = stops[k + 1];
    (forecasts[k]?.sun || []).forEach(e => {
      if (e.t >= a.eta && e.t < b.eta) out.push({ ...e, near: a, next: b });
    });
  }
  return out;
}

function placeLabel(s) {
  return s.place?.name || `mile ${fmt.distShort(s.d)}`;
}

/** How much to trust a forecast, by how far ahead the drive ends. */
function confidence(endTs) {
  const h = (endTs - Date.now() / 1000) / 3600;
  if (h <= 36) return ['high', 'Forecast confidence: high'];
  if (h <= 84) return ['medium', 'Forecast confidence: medium · check again the day before'];
  return ['low', 'Forecast confidence: low · this far out, expect it to change'];
}

/**
 * The answer first: go as planned, leave at a better time, or take the other road.
 * The score and its explanation back the call up rather than leading.
 */
/**
 * A departure worth suggesting: clearly better than the plan (8+ points), as close to the plan as
 * possible, and in daylight when there's a choice — not a perfect score at 2 AM two days away.
 */
function pickTime(score, best, options, isNight) {
  if (score == null || !best || best.score - score < 8) return null;
  const target = Math.max(score + 8, Math.min(best.score, 85));
  const cost = o => Math.abs(o.dep - trip.depart) / 3600 + (isNight(o.dep) ? 5 : 0);
  return options.filter(o => o.score != null && o.score >= target && Math.abs(o.dep - trip.depart) >= 3600)
    .sort((a, b) => cost(a) - cost(b))[0] || null;
}

function renderVerdict(evald, stops, best, animate, alts = [], options = [], pick = null) {
  const score = evald.score;
  const b = band(score);
  const v = $('#verdict');
  v.dataset.band = b;
  const titles = { good: 'Clear run', fair: 'Mostly smooth', mixed: 'Mixed bag', rough: 'Rough ride', none: 'Beyond the forecast' };
  v.dataset.bandTitle = titles[b];

  const known = stops.filter(s => s.c);
  const w = known.length ? known.reduce((a, b) => (b.h > a.h ? b : a)) : null;
  const where = w ? `near ${placeLabel(w)} around ${fmt.time(w.eta, w.tz)}` : '';
  let text;
  if (score == null) text = 'This trip runs past the edge of the available forecast. Try an earlier departure.';
  else if (b === 'good') text = w?.why ? `Easy going, with just a touch of ${w.why} ${where}.` : 'Dry roads and easy skies the whole way.';
  else if (b === 'fair') text = `Watch for ${w.why || 'changing conditions'} ${where}.`;
  else if (b === 'mixed') text = `Expect ${w.why || 'unsettled weather'} ${where}.`;
  else text = `${cap(w.why || 'rough weather')} ${where}.`;

  // Candidates that would clearly improve the drive (8+ points).
  const route = alts.filter(r => r.i !== trip.active && r.score != null && score != null && r.score - score >= 8)
    .sort((a, b) => b.score - a.score)[0];
  const time = pick;

  let title, action = null;
  if (score == null) {
    title = 'Beyond the forecast';
  } else if (route && (!time || route.score >= time.score)) {
    title = `Go ${route.o.route.label}`;
    text += ` The ${route.o.route.label.replace(/^via /, '')} route scores ${route.score} instead of ${score}, leaving at the same time.`;
    action = [`Switch to ${route.o.route.label.replace(/^via /, '')}`, () => switchRoute(route.i)];
  } else if (time) {
    const dh = Math.round((time.dep - trip.depart) / 3600);
    const when = fmt.dayHour(time.dep).replace('Today ', 'today at ').replace('Tomorrow ', 'tomorrow at ').replace(/^(\w{3}) (\d)/, '$1 at $2');
    title = Math.abs(dh) <= 6
      ? `Leave ${Math.abs(dh)} hour${Math.abs(dh) === 1 ? '' : 's'} ${dh > 0 ? 'later' : 'earlier'}`
      : `Leave ${when}`;
    text += ` Leaving ${when} scores ${time.score} instead of ${score}.`;
    action = [`Switch to ${fmt.dayHour(time.dep)}`, () => changeDeparture(time.dep)];
  } else if (score >= 85) {
    title = 'Good to go';
  } else if (score >= 65) {
    title = 'Go, with one thing to watch';
  } else if (score >= 45) {
    title = 'Go, but allow extra time';
    text += ' No clearly better time or route in the next 72 hours.';
  } else {
    title = 'Rough any time soon';
    text += ' Nothing clearly better in the next 72 hours. If you can, wait for the forecast to change.';
  }
  if (evald.coverage < 1 && score != null) text += ' (Later stops are past the forecast horizon.)';
  $('#verdictTitle').textContent = title;
  $('#verdictText').textContent = text;

  const btn = $('#decisionBtn');
  btn.hidden = !action;
  if (action) {
    $('#decisionBtnLabel').textContent = action[0];
    btn.onclick = () => { track('decision-accepted'); action[1](); };
  }

  $('#bandPill').textContent = score == null ? titles[b] : `${titles[b]} · ${score}/100`;
  const conf = $('#confPill');
  const [level, label] = confidence(stops[stops.length - 1].eta);
  conf.textContent = label;
  conf.dataset.level = level;
  conf.hidden = score == null;

  renderWhy(score, known, w);

  const target = score ?? 0;
  $('#ringFill').style.strokeDashoffset = String(100 - target);
  countUp($('#scoreNum'), target, animate && !reduceMotion ? 900 : 0);
}
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * "Why 77?" — the score is 100 minus two penalties (see model.js: 62% roughest point, 38% average):
 * how bad the single worst stretch is, and how rough the drive is on average.
 */
function renderWhy(score, known, worst) {
  const box = $('#why');
  if (score == null || !known.length) { box.hidden = true; return; }
  box.hidden = false;
  $('#whySummary').textContent = `Why ${score}?`;
  const lost = 100 - score;
  const peak = Math.min(lost, Math.round(62 * worst.h));
  const rest = lost - peak;
  const rows = [];
  if (peak > 0) {
    rows.push([`−${peak}`, 'Roughest point', `${cap(worst.why || worst.c.text.toLowerCase())} near ${placeLabel(worst)} around ${fmt.time(worst.eta, worst.tz)}.`]);
  }
  if (rest > 0) {
    const others = known.filter(s => s !== worst && s.h >= 0.15).sort((a, b) => b.h - a.h).slice(0, 2)
      .map(s => `${s.why || s.c.text.toLowerCase()} near ${placeLabel(s)}`);
    rows.push([`−${rest}`, 'The rest of the drive', others.length
      ? `Conditions averaged over all ${known.length} checkpoints, including ${others.join(' and ')}.`
      : `Conditions averaged over all ${known.length} checkpoints.`]);
  }
  if (!rows.length) rows.push(['−0', 'Nothing to subtract', `Calm at all ${known.length} checkpoints when you pass them.`]);
  $('#whyList').innerHTML = rows.map(([pts, title, text]) =>
    `<li><b>${esc(pts)}</b><span><strong>${esc(title)}</strong>${esc(text)}</span></li>`).join('');
}

function countUp(el, to, ms) {
  cancelAnimationFrame(el._raf);
  const from = ms ? 0 : to;
  const t0 = performance.now();
  const tick = now => {
    const p = ms ? Math.min(1, (now - t0) / ms) : 1;
    const e = 1 - Math.pow(1 - p, 3);
    el.textContent = String(Math.round(from + (to - from) * e));
    if (p < 1) el._raf = requestAnimationFrame(tick);
  };
  el._raf = requestAnimationFrame(tick);
}

// ---------- Departure optimizer ----------
function renderOptimizer(options, pick, depart, isNight = () => false, score = null) {
  const bars = $('#optBars');
  const axis = $('#optAxis');
  const read = $('#optRead');
  const bestBtn = $('#bestBtn');
  if (!options.length) {
    bars.innerHTML = '<p class="opt-empty">This drive is too long to compare departures within the forecast window.</p>';
    axis.innerHTML = '';
    read.innerHTML = '';
    bestBtn.hidden = true;
    $('#optNote').textContent = '';
    return;
  }
  const depHour = Math.floor(depart / 3600) * 3600;
  const selIndex = options.findIndex(o => o.dep === depHour);
  bars.innerHTML = options.map((o, i) => {
    const b = band(o.score);
    const sel = i === selIndex;
    const isPick = pick && o.dep === pick.dep;
    const h = o.score == null ? 4 : Math.max(6, o.score);
    const far = o.dep - Date.now() / 1000 > 48 * 3600;
    const cls = [sel && 'sel', isPick && 'best', isNight(o.dep) && 'night', far && 'far', hourOf(o.dep) === 0 && i > 0 && 'mid'].filter(Boolean).join(' ');
    return `<button type="button" role="option" class="bar ${cls}" data-i="${i}" data-band="${b}"
      aria-selected="${sel}" tabindex="${sel || (i === 0 && selIndex < 0) ? 0 : -1}"
      aria-label="Leave ${fmt.dayHour(o.dep)}, road score ${o.score ?? 'unknown'}${isPick ? ', suggested' : ''}"
      style="--h:${h}%"><span></span></button>`;
  }).join('');

  // Axis: day names at each midnight, a quiet "noon" between.
  const n = options.length;
  axis.innerHTML = options.map((o, i) => {
    const hr = hourOf(o.dep);
    if (hr % 12 !== 0 || i < 2 || i > n - 3) return '';
    const left = ((i + 0.5) / n) * 100;
    return `<span class="${hr === 0 ? 'day' : ''}" style="left:${left}%">${hr === 0 ? esc(fmt.day(o.dep)) : 'noon'}</span>`;
  }).join('');

  // Readout: what the highlighted hour means. Shows your plan until you point at another hour.
  const show = (o, mine) => {
    read.innerHTML = `<span class="opt-chip" data-band="${band(o.score)}">${o.score ?? '—'}</span>
      <span><strong>${esc(fmt.dayHour(o.dep))}</strong>${mine ? ' · your plan' : pick && o.dep === pick.dep ? ' · suggested' : ''}${isNight(o.dep) ? ' · dark at the start' : ''}</span>`;
  };
  const mine = () => show(selIndex >= 0 ? options[selIndex] : { dep: depart, score }, true);
  mine();

  $('#optNote').textContent = 'Next 72 hours · tap an hour to re-plan';
  if (pick) {
    bestBtn.hidden = false;
    $('#bestLabel').textContent = `Suggested: ${fmt.dayHour(pick.dep)} · ${pick.score}`;
    bestBtn.onclick = () => changeDeparture(pick.dep);
  } else bestBtn.hidden = true;

  const at = e => { const btn = e.target.closest?.('.bar'); return btn ? options[btn.dataset.i] : null; };
  bars.onpointerover = e => { const o = at(e); if (o) show(o, o.dep === depHour); };
  bars.onpointerleave = mine;
  bars.onfocusin = e => { const o = at(e); if (o) show(o, o.dep === depHour); };
  bars.onfocusout = mine;
  bars.onclick = e => {
    const btn = e.target.closest('.bar');
    if (btn) changeDeparture(options[btn.dataset.i].dep, btn.dataset.i);
  };
  bars.onkeydown = e => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const cur = Number(document.activeElement?.dataset?.i ?? 0);
    const next = Math.max(0, Math.min(options.length - 1, cur + (e.key === 'ArrowRight' ? 1 : -1)));
    changeDeparture(options[next].dep, next);
  };

  // Keep the selected bar in view.
  const selBtn = bars.querySelector('.bar.sel');
  if (selBtn && bars.scrollWidth > bars.clientWidth) {
    bars.scrollLeft = selBtn.offsetLeft - bars.clientWidth / 2;
  }
}

function changeDeparture(dep, focusIndex) {
  trip.depart = dep;
  setDepart(dep);
  writeURL();
  render({ animate: false });
  if (focusIndex != null) $(`#optBars .bar[data-i="${focusIndex}"]`)?.focus({ preventScroll: true });
}

// ---------- Advice ----------
function renderAdvice(stops, evald, sun = []) {
  const known = stops.filter(s => s.c);
  const items = [];
  if (!known.length) { $('#advice').innerHTML = ''; return; }
  const temps = known.map(s => s.c.temp);
  const lo = Math.min(...temps), hi = Math.max(...temps);
  const feelsLo = Math.min(...known.map(s => s.c.feels ?? s.c.temp));
  const loStop = known.find(s => s.c.temp === lo), hiStop = known.find(s => s.c.temp === hi);
  const find = pred => known.find(pred);

  // Official NWS alerts in force when you pass through.
  // Same event in several forecast zones -> one card listing every town it touches.
  const byEvent = new Map();
  stops.forEach(s => (s.alerts || []).forEach(a => {
    const e = byEvent.get(a.event) || { a, places: [], end: 0, tz: s.tz };
    const name = placeLabel(s);
    if (!e.places.includes(name)) e.places.push(name);
    e.end = Math.max(e.end, a.end);
    byEvent.set(a.event, e);
  }));
  const rank = { Extreme: 0, Severe: 1, Moderate: 2, Minor: 3 };
  const list = names => (names.length <= 2 ? names.join(' and ') : names.length === 3 ? `${names[0]}, ${names[1]} and ${names[2]}` : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`);
  [...byEvent.values()].sort((x, y) => (rank[x.a.severity] ?? 4) - (rank[y.a.severity] ?? 4)).slice(0, 3).forEach(({ a, places, end, tz }) => {
    const tone = a.severity === 'Extreme' || a.severity === 'Severe' ? 'danger' : a.severity === 'Moderate' ? 'warn' : 'info';
    const until = Number.isFinite(end) ? ` · in effect until ${fmt.dayTime(end, tz)}` : '';
    items.push(['alert', tone, a.event, `Official NWS alert near ${list(places)}${until}.`, 'nws']);
  });

  const icy = find(s => s.why === 'icy roads' || s.c.cat === 'freezing');
  if (icy) items.push(['snowflake', 'danger', 'Ice risk', `Freezing temps with moisture near ${placeLabel(icy)} around ${fmt.time(icy.eta, icy.tz)}. Slow down on bridges and overpasses.`]);
  const snow = find(s => s.c.cat === 'snow');
  if (snow && !icy) items.push(['snowflake', 'warn', 'Snow on the route', `${snow.c.text} near ${placeLabel(snow)}. Check chain controls before you go.`]);
  const storm = find(s => s.c.cat === 'storm');
  if (storm) items.push(['bolt', 'danger', 'Thunderstorms', `Storms near ${placeLabel(storm)} around ${fmt.time(storm.eta, storm.tz)}. If you can, wait it out.`]);
  const wet = find(s => ['rain', 'drizzle'].includes(s.c.cat) || s.c.pop >= 50);
  if (wet) items.push(['umbrella', 'info', 'Bring an umbrella', `${wet.c.pop >= 50 && !['rain', 'drizzle'].includes(wet.c.cat) ? `${wet.c.pop}% chance of rain` : wet.c.text} near ${placeLabel(wet)}.`]);
  const fog = find(s => s.c.cat === 'fog' || (s.c.vis != null && s.c.vis < 1500));
  if (fog) items.push(['fog', 'warn', 'Low visibility', `Fog or haze near ${placeLabel(fog)} — headlights on, extra following distance.`]);
  const gust = known.reduce((a, b) => ((b.c.gust ?? 0) > (a.c.gust ?? 0) ? b : a));
  if ((gust.c.gust ?? 0) >= 50) items.push(['wind', 'warn', 'Gusty crosswinds', `Gusts to ${fmt.speed(gust.c.gust)} near ${placeLabel(gust)}. Keep both hands on the wheel.`]);
  if (fmt.tempDelta(hi - lo) >= (units === 'imperial' ? 15 : 8)) {
    items.push(['thermo', 'info', 'Dress in layers', `Temperatures swing from ${fmt.temp(lo)} in ${placeLabel(loStop)} to ${fmt.temp(hi)} in ${placeLabel(hiStop)}.`]);
  }
  if (feelsLo <= 12) items.push(['jacket', 'info', 'Grab a jacket', `It'll feel as cold as ${fmt.temp(feelsLo)} at points along the way.`]);
  if (hi >= 33) items.push(['heat', 'warn', 'Hot stretch', `Up to ${fmt.temp(hi)} near ${placeLabel(hiStop)}. Pack water; check your coolant.`]);
  const sunset = sun.find(e => e.kind === 'sunset');
  const sunrise = sun.find(e => e.kind === 'sunrise');
  if (sunset) items.push(['moon', 'info', `Sunset at ${fmt.time(sunset.t, sunset.near.tz)}`, `You'll lose the light between ${placeLabel(sunset.near)} and ${placeLabel(sunset.next)}. Headlights on, watch for wildlife.`]);
  if (sunrise) items.push(['sun', 'info', `Sunrise at ${fmt.time(sunrise.t, sunrise.near.tz)}`, `Daylight returns between ${placeLabel(sunrise.near)} and ${placeLabel(sunrise.next)}${sunrise.t - trip.depart > 3600 ? ' — the early stretch is in the dark' : ''}.`]);
  const dark = sunset || sunrise ? 0 : known.filter(s => !s.c.isDay).length;
  if (dark) items.push(['moon', 'info', dark === known.length ? 'Night drive' : 'Part of it\'s after dark', dark === known.length ? 'The whole drive is after dark. Stay alert and take breaks.' : `About ${Math.round((dark / known.length) * 100)}% of the drive is in the dark.`]);
  const sunny = known.filter(s => s.c.cat === 'clear' && s.c.isDay).length;
  if (sunny >= Math.max(1, known.length / 3)) items.push(['glasses', 'info', 'Sunglasses', 'Plenty of bright sky on this drive.']);
  if (!items.length) items.push(['check', 'good', 'Nothing to flag', 'No weather worth worrying about on this route. Just snacks.']);
  if (evald.coverage < 1) items.push(['alert', 'warn', 'Partial forecast', 'Part of this trip is beyond the forecast horizon, so it isn\'t scored.']);

  $('#advice').innerHTML = items.slice(0, 7).map(([ic, tone, title, text, kind]) => `
    <li class="tip tone-${tone} ${kind === 'nws' ? 'tip-nws' : ''}">
      <span class="tip-icon">${icon(ic)}</span>
      <span><strong>${esc(title)}</strong><span>${esc(text)}</span></span>
    </li>`).join('');
}

// ---------- Timeline ----------
function renderTimeline(stops, animate, breaks = [], route = null, sun = []) {
  const last = stops.length - 1;
  // Place each rest stop between the checkpoints it falls between (by driving time).
  const distAt = drive => {
    if (!route) return 0;
    const i = route.cumT.findIndex(t => t >= drive);
    return route.cumD[i < 0 ? route.cumD.length - 1 : i];
  };
  const sunRow = (e, idx) => {
    const t = splitTime(e.t, e.near.tz);
    const up = e.kind === 'sunrise';
    return `<li class="stop stop-break stop-sun ${up ? 'is-rise' : 'is-set'} ${animate ? 'enter' : ''}" style="--i:${idx}">
      <div class="stop-btn" role="note">
        <span class="stop-time"><b>${esc(t.main)}</b><small>${esc(t.period)}</small></span>
        <span class="stop-node" aria-hidden="true"></span>
        <span class="stop-icon">${icon(up ? 'sun' : 'moon')}</span>
        <span class="stop-main"><span class="stop-name">${up ? 'Sunrise' : 'Sunset'}</span>
        <span class="stop-sub">between ${esc(placeLabel(e.near))} and ${esc(placeLabel(e.next))}</span></span>
      </div></li>`;
  };
  const breakRow = (b, idx) => {
    const at = trip.depart + b.at;
    const t = splitTime(at, ([...stops].reverse().find(s => s.eta <= at) || stops[0]).tz);
    return `<li class="stop stop-break ${animate ? 'enter' : ''}" style="--i:${idx}">
      <div class="stop-btn" role="note">
        <span class="stop-time"><b>${esc(t.main)}</b><small>${esc(t.period)}</small></span>
        <span class="stop-node" aria-hidden="true"></span>
        <span class="stop-icon">${icon('cup')}</span>
        <span class="stop-main"><span class="stop-name">${Math.round(b.len / 60)}-min break</span>
        <span class="stop-sub">around ${fmt.distShort(distAt(b.drive))} ${fmt.distUnit()} · stretch, refuel, snack</span></span>
      </div></li>`;
  };
  // Merge checkpoints, breaks and sun events into one time-ordered list.
  const rows = [
    ...stops.map((s, k) => ({ at: s.eta, rank: 0, draw: i => stopRow(s, k, i) })),
    ...breaks.map(b => ({ at: trip.depart + b.at, rank: 1, draw: i => breakRow(b, i) })),
    ...sun.map(e => ({ at: e.t, rank: 2, draw: i => sunRow(e, i) })),
  ].sort((a, b) => a.at - b.at || a.rank - b.rank);
  $('#timeline').innerHTML = rows.map((r, i) => r.draw(i)).join('');
  function stopRow(s, k, rowIndex) {
    const t = splitTime(s.eta, s.tz);
    // Label the zone at the start, the end, and wherever it changes.
    const zone = trip.showTz && (k === 0 || k === last || s.abbr !== stops[k - 1].abbr) ? ` ${s.abbr}` : '';
    const c = s.c;
    const role = k === 0 ? 'Start' : k === last ? 'Arrive' : `${fmt.distShort(s.d)} ${fmt.distUnit()}`;
    const sub = [s.place?.detail, role].filter(Boolean).join(' · ');
    const colorVar = c ? CAT_VAR[c.cat] : '--ink-3';
    const flag = s.h >= 0.35 && s.why ? `<span class="stop-flag">${icon('alert')}${esc(s.why)}</span>` : '';
    return `<li class="stop ${k === 0 ? 'is-start' : ''} ${k === last ? 'is-end' : ''} ${animate ? 'enter' : ''}" style="--i:${rowIndex};--c:var(${colorVar})">
      <button type="button" class="stop-btn" data-k="${k}" aria-label="${esc(placeLabel(s))}, ${esc(fmt.dayTime(s.eta, s.tz) + zone)}${c ? `, ${esc(c.text)}, ${fmt.temp(c.temp)}` : ''}">
        <span class="stop-time"><b>${esc(t.main)}</b><small>${esc(t.period + zone)}</small></span>
        <span class="stop-node" aria-hidden="true"></span>
        <span class="stop-icon">${c ? weatherIcon(c.cat, c.isDay, { size: 40 }) : ''}</span>
        <span class="stop-main">
          <span class="stop-name">${esc(placeLabel(s))}</span>
          <span class="stop-sub">${esc(sub)}</span>
          <span class="stop-cond">${c ? esc(c.text) : 'Beyond forecast'}${flag}</span>
        </span>
        <span class="stop-nums">
          <span class="stop-temp">${c ? fmt.temp(c.temp) : '—'}</span>
          ${c ? `<span class="stop-meta"><span title="Chance of precipitation">${icon('drop')}${c.pop ?? 0}%</span><span title="Wind">${icon('wind')}${fmt.speed(c.wind)}</span></span>` : ''}
        </span>
      </button>
    </li>`;
  }

  $$('#timeline button.stop-btn').forEach(btn => {
    const k = Number(btn.dataset.k);
    btn.addEventListener('click', () => map.focus(k));
    btn.addEventListener('pointerenter', () => map.highlight(k, true));
    btn.addEventListener('pointerleave', () => map.highlight(k, false));
    btn.addEventListener('focus', () => map.highlight(k, true));
    btn.addEventListener('blur', () => map.highlight(k, false));
  });
}

// ===================================================================
// Map (MapLibre GL + OpenFreeMap vector tiles — free, no key)
// ===================================================================
const cssVar = name => getComputedStyle(root).getPropertyValue(name).trim();
const STYLE = { light: 'https://tiles.openfreemap.org/styles/positron', dark: 'https://tiles.openfreemap.org/styles/dark' };
const TRANSPARENT = 'rgba(0,0,0,0)';

const map = {
  m: null, markers: [], stops: [], route: null, colorStops: [], progress: 1, endpoints: [],
  ensure() {
    if (this.m || !window.maplibregl) return;
    this.theme = isDark() ? 'dark' : 'light';
    this.m = new maplibregl.Map({
      container: 'map',
      style: STYLE[this.theme],
      center: [-98.35, 39.5],
      zoom: 3,
      attributionControl: { compact: true },
      cooperativeGestures: false,
      dragRotate: false,
      pitchWithRotate: false,
    });
    this.m.scrollZoom.disable();
    this.m.touchZoomRotate.disableRotation();
    this.m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
    // Wheel zoom only after the user engages the map, so the page still scrolls.
    this.m.on('click', () => this.m.scrollZoom.enable());
    this.m.getContainer().addEventListener('mouseleave', () => this.m.scrollZoom.disable());
    this.m.on('style.load', () => { this.tintStyle(); this.addLayers(); });
    // Click a dashed alternative to switch to it.
    this.m.on('click', 'alts-hit', e => { const i = e.features?.[0]?.properties?.i; if (i != null) switchRoute(Number(i)); });
    this.m.on('mouseenter', 'alts-hit', () => { this.m.getCanvas().style.cursor = 'pointer'; });
    this.m.on('mouseleave', 'alts-hit', () => { this.m.getCanvas().style.cursor = ''; });
    // The basemap references a few POI sprites we don't need; stub them quietly.
    this.m.on('styleimagemissing', e => {
      if (!this.m.hasImage(e.id)) this.m.addImage(e.id, { width: 1, height: 1, data: new Uint8Array(4) });
    });
  },
  setTiles() {
    if (!this.m) return;
    const theme = isDark() ? 'dark' : 'light';
    if (theme === this.theme) return;
    this.theme = theme;
    this.m.setStyle(STYLE[theme]);
  },
  tintStyle() {
    // Nudge the basemap toward the app's warm paper palette.
    const set = (id, prop, val) => { if (this.m.getLayer(id)) try { this.m.setPaintProperty(id, prop, val); } catch { /* ignore */ } };
    if (this.theme === 'light') {
      set('background', 'background-color', '#F1EDE4');
      set('water', 'fill-color', '#CBD8E3');
      set('park', 'fill-color', '#E3E6D3');
      set('landcover_wood', 'fill-color', '#E5E5D5');
    } else {
      set('background', 'background-color', '#11151C');
    }
  },
  addLayers() {
    if (!this.route || !this.m.isStyleLoaded()) return;
    const data = {
      type: 'Feature', properties: {},
      geometry: { type: 'LineString', coordinates: this.route.coords.map(([la, lo]) => [lo, la]) },
    };
    if (this.m.getSource('route')) this.m.getSource('route').setData(data);
    else this.m.addSource('route', { type: 'geojson', data, lineMetrics: true });
    const firstLabel = this.m.getStyle().layers.find(l => l.type === 'symbol')?.id;
    const altData = {
      type: 'FeatureCollection',
      features: (this.alts || []).map(a => ({ type: 'Feature', properties: { i: a.i }, geometry: { type: 'LineString', coordinates: a.coords.map(([la, lo]) => [lo, la]) } })),
    };
    if (this.m.getSource('alts')) this.m.getSource('alts').setData(altData);
    else this.m.addSource('alts', { type: 'geojson', data: altData });
    if (!this.m.getLayer('alts-line')) {
      this.m.addLayer({
        id: 'alts-line', type: 'line', source: 'alts',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': cssVar('--ink-3'), 'line-width': ['interpolate', ['linear'], ['zoom'], 4, 3, 10, 5], 'line-dasharray': [1.2, 1.6], 'line-opacity': 0.85 },
      }, firstLabel);
      this.m.addLayer({
        id: 'alts-hit', type: 'line', source: 'alts',
        paint: { 'line-color': TRANSPARENT, 'line-width': 18 },
      }, firstLabel);
    }
    if (!this.m.getLayer('route-casing')) {
      this.m.addLayer({
        id: 'route-casing', type: 'line', source: 'route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-width': ['interpolate', ['linear'], ['zoom'], 4, 7, 10, 12], 'line-gradient': cssVar('--map-casing') },
      }, firstLabel);
      this.m.addLayer({
        id: 'route-line', type: 'line', source: 'route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-width': ['interpolate', ['linear'], ['zoom'], 4, 3.5, 10, 7], 'line-gradient': cssVar('--ink-3') },
      }, firstLabel);
    }
    this.paint();
  },
  paint() {
    if (!this.m?.getLayer('route-line')) return;
    const p = this.progress;
    // step expression: colour by checkpoint ownership, transparent beyond the draw-in progress.
    const stops = this.colorStops;
    const expr = ['step', ['line-progress'], stops[0]?.color || cssVar('--ink-3')];
    for (let i = 1; i < stops.length; i++) {
      if (stops[i].at >= p) break;
      expr.push(stops[i].at, stops[i].color);
    }
    if (p < 1) expr.push(Math.max(p, 1e-6), TRANSPARENT);
    const casing = p < 1 ? ['step', ['line-progress'], cssVar('--map-casing'), Math.max(p, 1e-6), TRANSPARENT] : cssVar('--map-casing');
    this.m.setPaintProperty('route-line', 'line-gradient', expr.length > 3 ? expr : expr[2]);
    this.m.setPaintProperty('route-casing', 'line-gradient', casing);
  },
  clear() {
    this.markers.forEach(m => m.remove());
    this.endpoints.forEach(m => m.remove());
    this.markers = []; this.endpoints = [];
    this.route = null;
    if (this.m?.getLayer('route-line')) { this.m.removeLayer('route-line'); this.m.removeLayer('route-casing'); this.m.removeSource('route'); }
    if (this.m?.getLayer('alts-line')) { this.m.removeLayer('alts-hit'); this.m.removeLayer('alts-line'); this.m.removeSource('alts'); }
    this.alts = [];
  },
  preview(a, b) {
    if (!this.m) return;
    // Build the box with extend(): passing [a, b] directly treats a start east of the
    // destination as a box wrapping the whole planet (the "world map" bug).
    const box = new maplibregl.LngLatBounds([a.lon, a.lat], [a.lon, a.lat]).extend([b.lon, b.lat]);
    this.m.resize();
    this.m.fitBounds(box, { padding: 80, duration: reduceMotion ? 0 : 900, maxZoom: 10 });
    const mk = (p, cls, letter) => {
      const el = document.createElement('div');
      el.innerHTML = `<div class="end-pin ${cls} pulse"><span>${letter}</span></div>`;
      return new maplibregl.Marker({ element: el }).setLngLat([p.lon, p.lat]).addTo(this.m);
    };
    this.endpoints = [mk(a, 'a', 'A'), mk(b, 'b', 'B')];
  },
  drawTrip(route, stops, { animate, alts = [] }) {
    if (!this.m) return;
    this.alts = alts;
    this.markers.forEach(m => m.remove());
    this.endpoints.forEach(m => m.remove());
    this.markers = []; this.endpoints = [];
    const newRoute = this.route !== route;
    this.route = route;
    this.stops = stops;

    // Each checkpoint owns the stretch of road halfway to its neighbours.
    const D = route.distance || 1;
    this.colorStops = stops.map((s, k) => ({
      at: k === 0 ? 0 : (stops[k - 1].d + s.d) / 2 / D,
      color: s.c ? cssVar(CAT_VAR[s.c.cat]) : cssVar('--ink-3'),
    }));

    if (newRoute) this.progress = animate && !reduceMotion ? 0 : 1;
    if (this.m.isStyleLoaded()) this.addLayers(); else this.m.once('idle', () => this.addLayers());

    const last = stops.length - 1;
    stops.forEach((s, k) => {
      const c = s.c;
      const isEnd = k === 0 || k === last;
      const el = document.createElement('div');
      el.className = 'mk';
      el.innerHTML = isEnd
        ? `<div class="end-pin ${k === 0 ? 'a' : 'b'}"><span>${k === 0 ? 'A' : 'B'}</span>${c ? `<em>${fmt.temp(c.temp)}</em>` : ''}</div>`
        : `<div class="wx-pin" style="--c:var(${c ? CAT_VAR[c.cat] : '--ink-3'})">${c ? weatherIcon(c.cat, c.isDay, { size: 26 }) : ''}<b>${c ? fmt.temp(c.temp) : '—'}</b></div>`;
      el.setAttribute('aria-label', placeLabel(s));
      if (animate && !reduceMotion) {
        el.firstElementChild.classList.add('pop-in');
        el.firstElementChild.style.animationDelay = `${250 + (s.d / D) * 1200}ms`;
      }
      const popup = new maplibregl.Popup({ closeButton: false, offset: 20, maxWidth: '340px' }).setHTML(`
        <div class="pop">
          <div class="pop-icon">${c ? weatherIcon(c.cat, c.isDay, { size: 40 }) : ''}</div>
          <div>
            <strong>${esc(placeLabel(s))}</strong>
            <span>${esc(fmt.dayTime(s.eta, s.tz))}${trip.showTz ? ` ${esc(s.abbr)}` : ''}</span>
            <span>${c ? `${esc(c.text)} · ${fmt.temp(c.temp)} · ${icon('drop')}${c.pop ?? 0}%` : 'Beyond forecast'}</span>
          </div>
        </div>`);
      const marker = new maplibregl.Marker({ element: el, anchor: isEnd ? 'center' : 'left', offset: isEnd ? [0, 0] : [-16, 0] })
        .setLngLat([s.lon, s.lat]).setPopup(popup).addTo(this.m);
      el.style.zIndex = isEnd ? '3' : '1';
      el.addEventListener('mouseenter', () => { this.timelineHighlight(k, true); el.style.zIndex = '5'; });
      el.addEventListener('mouseleave', () => { this.timelineHighlight(k, false); el.style.zIndex = isEnd ? '3' : '1'; });
      el.addEventListener('click', () => this.timelineScroll(k));
      this.markers[k] = marker;
    });

    if (animate) {
      const b = new maplibregl.LngLatBounds();
      route.coords.forEach(([la, lo]) => b.extend([lo, la]));
      alts.forEach(a => a.coords.forEach(([la, lo]) => b.extend([lo, la])));
      this.m.resize();
      this.m.stop(); // cancel any preview move still in flight so the route view always wins
      const wide = matchMedia('(min-width: 961px)').matches;
      this.m.fitBounds(b, { padding: wide ? { top: 70, bottom: 90, left: 70, right: 110 } : 50, duration: reduceMotion ? 0 : 1000, maxZoom: 11 });
      if (!reduceMotion) {
        cancelAnimationFrame(this._raf);
        const t0 = performance.now() + 250, dur = 1300;
        const tick = now => {
          const t = Math.min(1, Math.max(0, (now - t0) / dur));
          this.progress = t < 1 ? 1 - Math.pow(1 - t, 2.2) : 1;
          this.paint();
          if (t < 1) this._raf = requestAnimationFrame(tick);
        };
        this._raf = requestAnimationFrame(tick);
      }
    }
  },
  highlight(k, on) {
    this.markers[k]?.getElement()?.classList.toggle('is-active', on);
  },
  focus(k) {
    const s = this.stops[k];
    if (!s || !this.m) return;
    if (matchMedia('(max-width: 960px)').matches) $('.map-wrap').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    this.markers.forEach(m => m.getPopup()?.isOpen() && m.togglePopup());
    this.m.flyTo({ center: [s.lon, s.lat], zoom: Math.max(this.m.getZoom(), 9), duration: reduceMotion ? 0 : 900 });
    this.markers[k]?.togglePopup();
  },
  timelineHighlight(k, on) {
    $$('#timeline .stop:not(.stop-break)')[k]?.classList.toggle('is-active', on);
  },
  timelineScroll(k) {
    const li = $$('#timeline .stop:not(.stop-break)')[k];
    if (!li || matchMedia('(max-width: 960px)').matches) return;
    li.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'nearest' });
    li.classList.add('flash');
    setTimeout(() => li.classList.remove('flash'), 1200);
  },
};

// ===================================================================
// Share / edit / URL state
// ===================================================================
const encPlace = p => [p.name, p.lat.toFixed(5), p.lon.toFixed(5), p.detail || ''].join('~');
const decPlace = s => {
  const [name, lat, lon, detail] = (s || '').split('~');
  const la = parseFloat(lat), lo = parseFloat(lon);
  return name && Number.isFinite(la) && Number.isFinite(lo) ? { name, lat: la, lon: lo, detail: detail || '' } : null;
};
function writeURL() {
  if (!trip) return;
  const p = new URLSearchParams({ from: encPlace(trip.from), to: encPlace(trip.to), leave: String(trip.depart) });
  if (trip.active) p.set('route', String(trip.active));
  if (trip.breaks !== 'off') p.set('breaks', trip.breaks);
  history.replaceState(null, '', `${location.pathname}?${p}`);
}

$('#shareBtn').addEventListener('click', async () => {
  const url = location.href;
  const title = trip ? `${trip.from.name} → ${trip.to.name} · Weather to Travel` : 'Weather to Travel';
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ title, url }); return; } catch { /* cancelled */ }
  }
  try { await navigator.clipboard.writeText(url); toast('Link copied — send it to your co-pilot.'); }
  catch { prompt('Copy this link:', url); }
});

$('#strip').addEventListener('click', e => {
  const c = e.target.closest('.strip-card');
  if (c) map.focus(Number(c.dataset.k));
});

// ---------- Trip poster ----------
const posterDialog = $('#posterDialog');
let posterBlobUrl = null;
$('#posterBtn').addEventListener('click', async () => {
  if (!trip || !lastRender) return;
  const btn = $('#posterBtn');
  btn.classList.add('busy');
  try {
    const { stops, evald, v } = lastRender;
    const D = v.o.route.distance || 1;
    const name = s => placeLabel(s);
    const canvas = await drawPoster({
      from: trip.from.name, to: trip.to.name,
      leaveText: fmt.dayTime(trip.depart),
      arriveText: fmt.dayTime(trip.depart + v.duration, stops[stops.length - 1].tz),
      distanceText: fmt.dist(v.o.route.distance),
      durationText: fmt.duration(v.duration),
      score: evald.score, band: band(evald.score),
      title: $('#verdict').dataset.bandTitle || '', text: $('#verdictText').textContent,
      coords: v.o.route.coords,
      colorStops: stops.map((s, k) => ({ at: k === 0 ? 0 : (stops[k - 1].d + s.d) / 2 / D, color: s.c ? cssVar(CAT_VAR[s.c.cat]) : '#8B8F98' })),
      stops: stops.map(s => ({ lat: s.lat, lon: s.lon, h: s.h, label: `${fmt.time(s.eta, s.tz)} ${name(s)}`, temp: s.c ? (s.h >= 0.35 && s.why ? s.why : fmt.temp(s.c.temp)) : '—', color: s.c ? cssVar(CAT_VAR[s.c.cat]) : '#8B8F98', warn: s.h >= 0.35 })),
      url: 'mykolyn.github.io/weather-to-travel-claude',
    });
    const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
    if (posterBlobUrl) URL.revokeObjectURL(posterBlobUrl);
    posterBlobUrl = URL.createObjectURL(blob);
    $('#posterImg').src = posterBlobUrl;
    const file = `${trip.from.name}-to-${trip.to.name}`.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.png';
    const dl = $('#posterDownload');
    dl.href = posterBlobUrl;
    dl.download = file;
    const share = $('#posterShare');
    const shareFile = new File([blob], file, { type: 'image/png' });
    share.hidden = !(navigator.canShare && navigator.canShare({ files: [shareFile] }));
    share.onclick = () => navigator.share({ files: [shareFile], title: `${trip.from.name} → ${trip.to.name}` }).catch(() => {});
    posterDialog.showModal();
    track('poster');
  } finally {
    btn.classList.remove('busy');
  }
});
$('#posterClose').addEventListener('click', () => posterDialog.close());
posterDialog.addEventListener('click', e => { if (e.target === posterDialog) posterDialog.close(); });

// ===================================================================
// Saved drives: keep a plan, and see on your next visit whether its forecast changed
// ===================================================================
const SAVED_KEY = 'wtt-saved';
const savedId = t => `${t.from.name}|${t.to.name}|${Math.floor(t.depart / 3600)}`;
const getSaved = () => store.get(SAVED_KEY, []).filter(t => t?.from && t?.to && t.depart > Date.now() / 1000 - 3 * 3600);
const setSaved = list => { store.set(SAVED_KEY, list.slice(0, 5)); renderSaved(); };
const tripLink = t => {
  const p = new URLSearchParams({ from: encPlace(t.from), to: encPlace(t.to), leave: String(t.depart) });
  if (t.route) p.set('route', String(t.route));
  if (t.breaks && t.breaks !== 'off') p.set('breaks', t.breaks);
  return `${location.origin}${location.pathname}?${p}`;
};

function syncSaveButton() {
  const btn = $('#saveBtn');
  const on = !!trip && getSaved().some(t => t.id === savedId(trip));
  btn.setAttribute('aria-pressed', String(on));
  btn.title = on ? 'Saved — tap to remove' : 'Save & watch';
}

$('#saveBtn').addEventListener('click', () => {
  if (!trip || !lastRender) return;
  const id = savedId(trip);
  const list = getSaved();
  if (list.some(t => t.id === id)) {
    setSaved(list.filter(t => t.id !== id));
    toast('Removed from saved drives.');
  } else {
    const score = lastRender.evald.score;
    list.unshift({ id, from: trip.from, to: trip.to, depart: trip.depart, route: trip.active, breaks: trip.breaks, tz: tripTz, score, now: score, checkedAt: Date.now() });
    setSaved(list);
    track('save-trip');
    toast('Saved. Open the app again before you go and we\'ll show whether the forecast changed.');
  }
  syncSaveButton();
});

function renderSaved() {
  const list = getSaved();
  $('#saved').hidden = !list.length;
  $('#savedList').innerHTML = list.map((t, i) => {
    const delta = t.now != null && t.score != null ? t.now - t.score : 0;
    const changed = Math.abs(delta) >= 8;
    const scoreText = t.now == null ? '—' : changed ? `${t.score} → ${t.now}` : `${t.now}`;
    const canRemind = t.depart - Date.now() / 1000 > 3 * 3600;
    return `<li class="saved-item ${changed ? (delta < 0 ? 'is-worse' : 'is-better') : ''}">
      <button type="button" class="saved-open" data-open="${i}">
        <span class="saved-when">${esc(fmt.dayHour(t.depart, t.tz || undefined))}</span>
        <span class="saved-name">${esc(t.from.name)} → ${esc(t.to.name)}</span>
        ${changed ? `<span class="saved-note">${delta < 0 ? 'Forecast got worse' : 'Forecast improved'}</span>` : ''}
      </button>
      <span class="saved-score" data-band="${band(t.now)}" title="Road score${changed ? ' (when saved → now)' : ''}">${scoreText}</span>
      ${canRemind ? `<button type="button" class="saved-btn" data-remind="${i}" aria-label="Add a calendar reminder to re-check this drive" title="Remind me to re-check">${icon('bell')}</button>` : ''}
      <button type="button" class="saved-btn" data-remove="${i}" aria-label="Remove saved drive" title="Remove">${icon('x')}</button>
    </li>`;
  }).join('');
}

$('#savedList').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  const list = getSaved();
  if (b.dataset.remove != null) { list.splice(Number(b.dataset.remove), 1); setSaved(list); syncSaveButton(); return; }
  if (b.dataset.remind != null) { downloadReminder(list[Number(b.dataset.remind)]); return; }
  const t = list[Number(b.dataset.open)];
  if (!t) return;
  combos.from.set(t.from);
  combos.to.set(t.to);
  setDepart(t.depart);
  plan(t.from, t.to, t.depart, { route: t.route || 0, breaks: t.breaks || 'off' });
});

/** A calendar event the evening before (or 2 h before) that links back to the drive. */
function downloadReminder(t) {
  const now = Date.now() / 1000;
  const at = t.depart - 12 * 3600 > now + 3600 ? t.depart - 12 * 3600 : t.depart - 2 * 3600;
  const stamp = ts => new Date(ts * 1000).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const text = v => String(v).replace(/([,;\\])/g, '\\$1');
  const ics = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Weather to Travel//EN', 'BEGIN:VEVENT',
    `UID:${t.id.replace(/[^a-z0-9]/gi, '-')}@weather-to-travel`, `DTSTAMP:${stamp(now)}`,
    `DTSTART:${stamp(at)}`, `DTEND:${stamp(at + 900)}`,
    `SUMMARY:${text(`Re-check the forecast: ${t.from.name} → ${t.to.name}`)}`,
    `DESCRIPTION:${text(`Road score was ${t.score ?? 'unknown'} when you saved it. See what changed: ${tripLink(t)}`)}`,
    `URL:${tripLink(t)}`, 'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Re-check your drive', 'TRIGGER:PT0M', 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
  a.download = 'recheck-drive.ics';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  track('reminder');
}

/** On arrival, quietly re-score saved drives (at most 3, at most every 30 min each). */
async function recheckSaved() {
  const due = getSaved().filter(t => Date.now() - (t.checkedAt || 0) > 30 * 60_000).slice(0, 3);
  for (const t of due) {
    try {
      const options = await loadOptions(t.from, t.to);
      const o = options[Math.min(t.route || 0, options.length - 1)];
      await fetchAlerts([o]);
      const b = withBreaks(o.points, o.route.duration, BREAKS[t.breaks] || BREAKS.off);
      const now = evaluate(b.points, o.forecasts, t.depart, o.alerts).score;
      setSaved(getSaved().map(x => (x.id === t.id ? { ...x, now, checkedAt: Date.now() } : x)));
    } catch { /* offline or busy: keep the last known score */ }
  }
}
renderSaved();
if (getSaved().length) setTimeout(recheckSaved, 1200);

$('#routeCards').addEventListener('click', e => {
  const card = e.target.closest('.route-card');
  if (card) switchRoute(Number(card.dataset.i));
});
$('#breaksSeg').addEventListener('click', e => {
  const b = e.target.closest('[data-breaks]');
  if (b) setBreaks(b.dataset.breaks);
});

const backToPlanner = () => {
  $('#planner').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
  setTimeout(() => combos.to.input.focus({ preventScroll: true }), reduceMotion ? 0 : 500);
};
$('#editBtn').addEventListener('click', backToPlanner);
$('#errorBack').addEventListener('click', backToPlanner);
$('#errorRetry').addEventListener('click', () => { if (lastPlan) plan(...lastPlan); });

// Installable + works offline (see sw.js).
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
addEventListener('offline', () => toast('You\'re offline — trips you\'ve opened before still work.'));
addEventListener('online', () => toast('Back online.'));

const topbar = $('.topbar');
const onScroll = () => topbar.classList.toggle('scrolled', scrollY > 8);
addEventListener('scroll', onScroll, { passive: true });
onScroll();

// ===================================================================
// Decorative: feature icons, reveal-on-scroll, scene motion
// ===================================================================
$$('[data-wx]').forEach(el => { el.innerHTML = weatherIcon(el.dataset.wx, el.dataset.night == null, { size: Number(el.dataset.size) || 56 }); });
// The landing page's example chart (illustrative data).
{
  const demo = $('#demoBars');
  if (demo) {
    const scores = [52, 50, 47, 45, 44, 46, 49, 55, 63, 74, 88, 94, 96, 97, 96, 95, 93, 92, 90, 86, 80, 71, 64, 60, 58, 57, 55, 56, 60, 66, 73, 82, 90, 93, 95, 94];
    demo.innerHTML = scores.map((v, i) => `<i class="${i === 6 ? 'you' : ''} ${i === 10 ? 'pick' : ''} ${i < 7 || (i >= 18 && i < 31) ? 'night' : ''}" data-band="${band(v)}" style="--h:${v}%"></i>`).join('');
  }
}

if ('IntersectionObserver' in window && !reduceMotion) {
  const io = new IntersectionObserver(entries => entries.forEach(en => {
    if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); }
  }), { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
  $$('.reveal').forEach((el, i) => { el.style.setProperty('--d', `${(i % 4) * 70}ms`); io.observe(el); });
} else {
  $$('.reveal').forEach(el => el.classList.add('in'));
}
// Hero drawing: animate only while visible (and never with reduced motion).
{
  const stack = $('#sceneSvg');
  const svgs = stack ? [...stack.querySelectorAll('svg')] : [];
  let onScreen = true;
  const sync = () => {
    const run = onScreen && !document.hidden && !reduceMotion;
    stack?.classList.toggle('is-paused', !run);
    svgs.forEach(s => (run ? s.unpauseAnimations?.() : s.pauseAnimations?.()));
  };
  // Ambient detail (rain, clouds, sun, tags) plays on arrival and while you're over the drawing,
  // then settles after a while; the car (compositor-only, ~free) keeps driving.
  let restTimer;
  const wake = () => {
    stack?.classList.remove('is-resting');
    clearTimeout(restTimer);
    restTimer = setTimeout(() => stack?.classList.add('is-resting'), 12000);
  };
  stack?.addEventListener('pointermove', wake, { passive: true });
  stack?.addEventListener('pointerenter', wake, { passive: true });
  wake();
  if (stack && 'IntersectionObserver' in window) {
    new IntersectionObserver(([e]) => { onScreen = e.isIntersecting; sync(); }).observe(stack);
  }
  document.addEventListener('visibilitychange', sync);
  sync();
}

// ===================================================================
// Boot from a shared link
// ===================================================================
(function boot() {
  const q = new URLSearchParams(location.search);
  const from = decPlace(q.get('from')), to = decPlace(q.get('to'));
  if (!from || !to) return;
  combos.from.set(from);
  combos.to.set(to);
  let dep = parseInt(q.get('leave'), 10);
  const now = Date.now() / 1000;
  if (!Number.isFinite(dep) || dep < now - 3600 || dep > now + 7 * 86400) dep = nowRounded();
  setDepart(dep);
  plan(from, to, dep, { route: parseInt(q.get('route'), 10) || 0, breaks: q.get('breaks') || breaksPref });
})();
