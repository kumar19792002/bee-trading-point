(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const el = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props || {}); e.append(...kids); return e; };
  function fatal(s) { $('fatal').hidden = false; $('fatal').textContent = s; }

  const TFS = [[1, '1m'], [5, '5m'], [15, '15m'], [30, '30m'], [60, '1H'], [240, '4H'], [1440, '1D']];
  const FIRST = { 1: 2, 5: 4, 15: 8, 30: 12 };   // months loaded at first
  const MOST = { 1: 4, 5: 18, 15: 36, 30: 48 };  // months on the chart at once; scrolling slides this window
  const RECENT = 8000; // candles kept while replaying: the library re-reads all of them on every new one
  const PACE = { '-5': 8, '-4': 6, '-3': 4, '-2': 3, '-1': 2, 0: 1, 1: 0.6, 2: 0.35, 3: 0.2, 4: 0.1, 5: 0.05 }; // seconds per candle
  const TICKS = 120; // price changes per minute in Live mode
  const NY = 'America/New_York', LOCAL = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const ZONES = [['ny', NY, 'New York'], ['utc', 'UTC', 'UTC'], ['london', 'Europe/London', 'London'], ['local', LOCAL, 'My time (' + LOCAL.split('/').pop().replace(/_/g, ' ') + ')']];
  const DEFAULTS = {
    v: 2,
    ema: { on: true, length: 9, color: '#e8b84a', width: 1, style: 'solid' },
    pivots: { on: true, type: 'D', back: 30, colorP: '#d9a441', colorR: '#c9737a', colorS: '#5fa89f', width: 1, style: 'solid' },
    sessions: {
      on: true, width: 1, style: 'solid', list: [
        { name: 'Asia', on: true, start: '18:00', end: '03:00', color: '#6d8fd6' },
        { name: 'London', on: true, start: '03:00', end: '08:00', color: '#c98a3d' },
        { name: 'New York', on: true, start: '08:00', end: '17:00', color: '#7fa65a' }]
    },
    risk: { mode: '%', account: 25000, value: 1, point: 100 },
    look: { style: 'candles', up: '#26a69a', down: '#ef5350', bg: '#0b0e11', grid: true, gridColor: '#151b21' },
    zone: 'ny', h12: false, pace: 0, live: false, lots: 0.1, locked: false,
    pauseOnClose: true, magnet: false, color: '#f5b82e', panel: '',
    theme: 'dark', tools: null, ticket: false, panelH: 220, ticketW: 292, seen: false,
    lastTab: 'pos', tk: { dir: 1, type: 'market', sl: '', tp: '' }
  };
  /* chart colors for each theme; a color the user picked is kept when the theme changes */
  const THEMES = {
    dark: { bg: '#0b0e11', grid: '#151b21', text: '#9ba6b1', border: '#242c34', cross: '#69738a', label: '#3a4353', meta: '#11161b' },
    light: { bg: '#ffffff', grid: '#eef0f3', text: '#596371', border: '#dde1e6', cross: '#9aa3ae', label: '#596371', meta: '#f4f5f7' }
  };
  const M = GOLD.months;
  if (!window.LightweightCharts) return fatal('The chart library is missing.\n\nKeep index.html together with its lib, js and data folders.');
  if (!M.length) return fatal('No price data yet.\n\n1. Download XAU/USD "MetaTrader" 1-minute (M1) zips from histdata.com.\n2. Put them, still zipped, in the "zips" folder beside this page.\n3. Double-click "Update data.command" on a Mac or "Update data.bat" on Windows. It needs Python 3.\n4. Reload this page.');

  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const END = M[M.length - 1][3] + 1;
  let set = JSON.parse(JSON.stringify(DEFAULTS)), drawings = [], trades = [], undo = [], redo = [];
  let startT = null; // where the current replay began, for Restart
  let tf = 15, T = END, h1 = null, bars = [], ema = [], win = null, full = false, cut = false, stale = false;
  let selected = null, draft = null, tool = null, cutting = false, cutX = null, drag = null, playing = false, busy = false, saveOk = true;
  let run = uid();     // changes at every jump; stepping back only undoes trades of the current run
  let closeAtT = 0;    // last price at T
  let live = null;     // Live mode: the minute being played, {bar, path, k, since}
  let part = null;     // its candle so far, {t, o, h, l, c, frac}
  let base = null;     // what the chart held before `part` was drawn on it
  let mouse = null;

  /* ---- time display ---- */
  let clock = Core.zoneClock(NY);
  const zone = () => ZONES.find(z => z[0] === set.zone) || ZONES[0];
  const DAYN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function hhmm(wall, secs) {
    const d = new Date(wall * 6e4), p = n => String(n).padStart(2, '0'), h = d.getUTCHours(), s = secs ? ':' + p(d.getUTCSeconds()) : '';
    return set.h12 ? (h % 12 || 12) + ':' + p(d.getUTCMinutes()) + s + (h < 12 ? ' AM' : ' PM') : p(h) + ':' + p(d.getUTCMinutes()) + s;
  }
  const wallStamp = (w, secs) => Core.fmt(w).slice(0, 10) + ' ' + hhmm(w, secs);
  const stamp = (t, secs) => wallStamp(clock.to(t), secs);
  function useZone() { clock = Core.zoneClock(zone()[1]); Core.toLocal = clock.to; GOLD.forgetCandles(); }

  /* ---- chart ---- */
  const LC = LightweightCharts;
  const chart = LC.createChart($('chart'), {
    autoSize: true,
    layout: { textColor: '#9ba6b1', fontSize: 12, attributionLogo: false },
    crosshair: { mode: 0, vertLine: { color: '#69738a', labelBackgroundColor: '#3a4353' }, horzLine: { color: '#69738a', labelBackgroundColor: '#3a4353' } },
    rightPriceScale: { borderColor: '#242c34', minimumWidth: 74 },
    timeScale: {
      borderColor: '#242c34', timeVisible: true, secondsVisible: false, rightOffset: 14, barSpacing: 8, minBarSpacing: 0.3,
      tickMarkFormatter: (s, type) => type >= 3 ? hhmm(s / 60) : null
    },
    localization: { timeFormatter: s => DAYN[new Date(s * 1000).getUTCDay()] + ' ' + (tf === 1440 ? Core.fmt(s / 60).slice(0, 10) : wallStamp(s / 60)) }
  });
  const ts = chart.timeScale();
  const LINE = { solid: 0, dotted: 1, dashed: 2 };
  let series = null, emaLine = null, seriesStyle = '';

  /* ---- indicators ---- */
  const periodCache = {}, boxCache = new Map();
  const periods = type => periodCache[type] || (periodCache[type] = Core.periods(h1, type));
  /* The time before which everything is known. While a Live minute forms, that minute counts as started. */
  const known = () => part ? part.t + 1 : T;
  const now = () => part ? part.t + part.frac : T;
  const price = () => part ? part.c : closeAtT;
  /* Daily pivots need several candles per day, so 4H steps up to weekly and 1D to monthly. */
  function pivotType() {
    const p = set.pivots.type;
    if (p === 'A') return tf <= 15 ? 'D' : tf < 1440 ? 'W' : 'M';
    if (tf === 1440) return 'M';
    return tf === 240 && p === 'D' ? 'W' : p;
  }
  function sessionBox(k, s) {
    const [a, b] = Core.sessionSpan(s), t0 = Core.dayStart(k) + a, end = Core.dayStart(k) + b, t1 = Math.min(end, T);
    const forming = part && part.t >= t0 && part.t < end ? part : null;
    let r = null;
    if (t1 > t0) {
      const done = t1 < T, key = k + s.start + s.end + (tf === 60);
      if (done && boxCache.has(key)) return boxCache.get(key);
      let hi = -1, lo = 1e12, first = 0, last = 0, whole = true, ready = true;
      const scan = (src, x, y) => {
        for (let i = Core.lb(src.t, x), n = src.n; i < n && src.t[i] < y; i++) {
          if (src.h[i] > hi) hi = src.h[i];
          if (src.l[i] < lo) lo = src.l[i];
          if (!first) first = src.t[i];
          last = src.t[i];
        }
      };
      const m0 = GOLD.monthBefore(t0 + 1), m1 = GOLD.monthBefore(t1);
      for (let i = m0; i <= m1; i++) if (!GOLD.has(i)) ready = false;
      if (ready) for (let i = m0; i <= m1; i++) scan(GOLD.get(i), t0, t1);
      else { // far back on 1H: whole hours are enough
        if (tf < 60) whole = false;
        const h = t1 - t1 % 60;
        scan(h1, t0, h);
        if (h < t1) { const i = GOLD.monthBefore(t1); if (GOLD.has(i)) scan(GOLD.get(i), h, t1); }
      }
      r = first ? { t0: first, t1: last, h: hi / 1000, l: lo / 1000 } : null;
      if (done && whole) { if (boxCache.size > 4000) boxCache.clear(); boxCache.set(key, r); }
    }
    if (!forming) return r;
    return r ? { t0: r.t0, t1: forming.t, h: Math.max(r.h, forming.h), l: Math.min(r.l, forming.l) } : { t0: forming.t, t1: forming.t, h: forming.h, l: forming.l };
  }
  function emaFrom(i) {
    const k = 2 / (set.ema.length + 1);
    ema.length = Math.min(ema.length, i);
    for (; i < bars.length; i++) ema.push({ time: bars[i].time, value: i ? bars[i].close * k + ema[i - 1].value * (1 - k) : bars[i].close });
  }

  /* ---- account and positions ---- */
  const sign = n => (n >= 0 ? '+' : '') + n.toFixed(2);
  const usd = (n, plus) => (n < 0 ? '-' : plus ? '+' : '') + '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const riskCash = () => Math.max(0, set.risk.mode === '%' ? balance() * set.risk.value / 100 : +set.risk.value) || 0;
  const balance = () => trades.reduce((a, t) => a + Core.pnl(t), set.risk.account);
  const riskOf = d => d.risk || Math.abs(d.entry - d.sl);
  /* Panel orders carry a size; the position tool sizes itself from the risk setting until it fills. */
  const lots = d => d.lots !== undefined ? d.lots : riskCash() / (riskOf(d) * set.risk.point);
  const cash = (d, points) => points * set.risk.point * lots(d);
  const fillK = d => d.fillK, isFilled = d => d.fillT !== undefined && fillK(d) <= now();
  const running = d => d.type === 'pos' && (d.status === 'pending' || d.status === 'open');
  /* What a position looks like at the current replay time. */
  function positionState(d) {
    if (d.status === 'missed') return 'missed';
    if (d.exitT !== undefined && d.exitK <= now()) return 'closed';
    return isFilled(d) ? 'open' : 'pending';
  }
  const openPts = d => d.dir * (price() - d.entry);
  const openR = d => sign(openPts(d) / d.risk) + 'R';
  const shown = () => drawings.filter(d => d.type !== 'pos' || d.placed <= now());

  const ov = Overlay({
    chart, get series() { return series; }, bars: () => bars, ema: () => ema, tf: () => tf, now: known, drawings: shown, selected: () => selected, draft: () => draft,
    cutX: () => cutX, periods, pivotType, sessionBox, positionState, cash, lots, price, openR, preview, get settings() { return set; }
  });

  function makeSeries() {
    const L = set.look, style = L.style;
    if (series) { ov.attach(null); chart.removeSeries(series); chart.removeSeries(emaLine); }
    const fmt = { priceFormat: { type: 'price', precision: 2, minMove: 0.01 } };
    if (style === 'bars') series = chart.addSeries(LC.BarSeries, { upColor: L.up, downColor: L.down, ...fmt });
    else if (style === 'line') series = chart.addSeries(LC.LineSeries, { color: L.up, lineWidth: 2, ...fmt });
    else series = chart.addSeries(LC.CandlestickSeries, {
      upColor: style === 'hollow' ? 'rgba(0,0,0,0)' : L.up, downColor: L.down, borderVisible: style === 'hollow', borderUpColor: L.up, borderDownColor: L.down, wickUpColor: L.up, wickDownColor: L.down, ...fmt
    });
    emaLine = chart.addSeries(LC.LineSeries, { priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    seriesStyle = style; ov.attach(series);
  }
  function applyLook(data) {
    const L = set.look, E = set.ema, grid = { visible: L.grid, color: L.gridColor };
    chart.applyOptions({ layout: { background: { color: L.bg } }, grid: { vertLines: grid, horzLines: grid } });
    if (seriesStyle !== L.style) { const r = ts.getVisibleLogicalRange(); makeSeries(); if (data) { pushAll(); if (r) ts.setVisibleLogicalRange(r); } }
    if (L.style === 'line') series.applyOptions({ color: L.up });
    else series.applyOptions({ upColor: L.style === 'hollow' ? 'rgba(0,0,0,0)' : L.up, downColor: L.down, ...(L.style === 'bars' ? {} : { borderUpColor: L.up, borderDownColor: L.down, wickUpColor: L.up, wickDownColor: L.down }) });
    emaLine.applyOptions({ visible: E.on, color: E.color, lineWidth: E.width, lineStyle: LINE[E.style] });
  }
  function applyTheme() {
    const th = THEMES[set.theme] || THEMES.dark, line = { color: th.cross, labelBackgroundColor: th.label };
    document.documentElement.dataset.theme = set.theme;
    const meta = document.querySelector('meta[name=theme-color]'); if (meta) meta.content = th.meta;
    chart.applyOptions({ layout: { textColor: th.text }, rightPriceScale: { borderColor: th.border }, timeScale: { borderColor: th.border }, crosshair: { vertLine: line, horzLine: line } });
  }
  function setTheme(name) {
    const a = THEMES[set.theme] || THEMES.dark, b = THEMES[name], L = set.look;
    if (!b) return;
    if (String(L.bg).toLowerCase() === a.bg) L.bg = b.bg;
    if (String(L.gridColor).toLowerCase() === a.grid) L.gridColor = b.grid;
    set.theme = name; applyTheme(); applyLook(); saveSet(); ov.redraw();
  }
  /* the library writes to what it is given, so it gets copies */
  const feed = b => seriesStyle === 'line' ? { time: b.time, value: b.close } : { time: b.time, open: b.open, high: b.high, low: b.low, close: b.close };
  function pushAll() { series.setData(bars.map(feed)); emaLine.setData(ema.map(e => ({ ...e }))); }
  function pushFrom(i) { for (i = Math.max(0, i); i < bars.length; i++) { series.update(feed(bars[i])); emaLine.update({ ...ema[i] }); } }

  /* The user changed an order: forget anything the simulation saw after the current time. */
  function rearm(d) {
    if (d.exitT !== undefined) return;
    if (d.fillT !== undefined && !isFilled(d)) unfill(d);
    d.checkedTo = Math.min(d.checkedTo, T); d.ref = price();
  }
  function unfill(d) {
    delete d.fillT; delete d.fillK; delete d.risk; delete d.risk$; d.status = 'pending';
    if (d.sized) { delete d.lots; delete d.sized; }
  }
  function filledNow(d, t, k) { // a pending order has just been filled
    d.fillT = t; d.fillK = k;
    if (d.lots === undefined) { d.lots = lots(d); d.sized = true; }
    d.risk$ = d.risk * set.risk.point * d.lots;
  }
  function closeTrade(d, x) {
    d.status = 'closed'; d.exit = x.price; d.exitT = x.t; d.exitK = x.k; d.how = x.how; d.r = d.dir * (x.price - d.entry) / d.risk;
    d.t2was = d.t2; d.t2 = Math.max(d.t + tf, x.t);
    const t = {
      id: uid(), posId: d.id, run, dir: d.dir, lots: d.lots, entry: d.entry, sl: +(d.entry - d.dir * d.risk).toFixed(3), tp: d.tp, exit: x.price, fillT: d.fillT, exitT: x.t,
      session: Core.sessionAt(Math.floor(d.fillT), set.sessions.list), how: x.how, r: d.r, risk$: d.risk$, pnl: d.dir * (x.price - d.entry) * set.risk.point * d.lots, unsure: !!x.unsure, notes: d.note || ''
    };
    trades.push(t); saveTrades(); renderLog();
    toast((d.dir > 0 ? 'Long ' : 'Short ') + (x.how === 'Manual' ? 'closed' : x.how === 'TP' ? 'hit its target' : 'was stopped') + ': ' + usd(t.pnl, true) + ' (' + sign(d.r) + 'R), ' + t.session + '. Added to the log.' +
      (x.unsure ? ' The stop was touched in the same minute as another level, so it is counted as a stop.' : ''));
    if (set.pauseOnClose) pause();
  }
  async function runTrades(to) {
    for (const d of drawings) {
      if (!running(d) || d.checkedTo >= to) continue;
      for (let i = GOLD.monthBefore(d.checkedTo + 1); i <= GOLD.monthBefore(to); i++) {
        const m = GOLD.get(i) || await GOLD.load(i), was = d.status;
        const x = Core.walk(d, m, Core.lb(m.t, d.checkedTo), Core.lb(m.t, to));
        if (was === 'pending' && d.status === 'open') filledNow(d, d.fillT, d.fillT + 1);
        if (x) { closeTrade(d, { ...x, k: x.t + 1 }); break; }
        if (d.status === 'missed') { toast('An order was not filled: price jumped past its stop or target first.'); break; }
      }
      if (running(d)) d.checkedTo = Math.max(d.checkedTo, to);
    }
  }
  /* Stepping back: whatever happened after the new T has not happened yet. */
  function unwind(from) {
    const drop = [];
    let relog = false;
    for (const d of drawings) {
      if (d.type !== 'pos' || d.placed > from) continue;
      if (d.status === 'closed' && d.exitK > T) {
        const t = trades.find(x => x.posId === d.id);
        if (!t || t.run !== run) continue; // logged in an earlier replay, so it stays
        d.note = t.notes; trades.splice(trades.indexOf(t), 1); relog = true;
        d.status = 'open'; d.t2 = d.t2was || d.t2;
        for (const k of ['exit', 'exitT', 'exitK', 'how', 'r', 't2was']) delete d[k];
      }
      if (d.status === 'missed' && d.endT !== undefined && d.endT + 1 > T) { d.status = 'pending'; delete d.endT; }
      if (!running(d)) continue;
      if (d.fillT !== undefined && d.fillK > T) {
        if (!d.market) unfill(d);
        else { if (d.run === run) drop.push(d); continue; }
      }
      if (d.checkedTo > T) { d.checkedTo = T; d.ref = closeAtT; }
      if (d.placed > T && d.run === run) d.placed = T;
    }
    if (drop.length) {
      drawings = drawings.filter(d => !drop.includes(d));
      if (drop.includes(selected)) selected = null;
      toast('You stepped back past your ' + (drop[0].dir > 0 ? 'buy' : 'sell') + ' at ' + drop[0].entry.toFixed(2) + ', so it was undone.');
    }
    if (relog) { saveTrades(); renderLog(); }
  }

  /* ---- building candles ---- */
  const curMonth = () => GOLD.monthBefore(T);
  const idxOf = t => { let a = 0, b = bars.length; while (a < b) { const m = (a + b) >> 1; if (bars[m].t <= t) a = m + 1; else b = m; } return a - 1; };

  /* view: 'newest', or {t, at, width}: keep minute t at logical distance `at` from the left edge */
  async function build(view) {
    const cm = curMonth(), out = [];
    if (tf <= 30) {
      if (!win) {
        const v = view === 'newest' ? cm : Math.min(cm, GOLD.monthBefore(view.t + 1) + 1);
        win = { a: Math.max(0, v - FIRST[tf] + 1), b: v };
      }
      win.b = Math.min(win.b, cm); win.a = Math.min(win.a, win.b);
      const list = [];
      for (let i = win.a; i <= win.b; i++) list.push(GOLD.load(i));
      const ms = await Promise.all(list);
      ms.forEach((m, j) => {
        if (win.a + j < cm) {
          if (!m.agg[tf]) m.agg[tf] = Core.appendAgg([], m, 0, m.n, tf);
          for (const b of m.agg[tf]) out.push(b);
        } else Core.appendAgg(out, m, 0, Core.lb(m.t, T), tf);
      });
      if (win.b < cm) await GOLD.load(cm);
    } else {
      const hour = T - T % 60, m = await GOLD.load(cm);
      Core.appendAgg(out, h1, 0, Core.lb(h1.t, hour), tf);
      Core.appendAgg(out, m, Core.lb(m.t, hour), Core.lb(m.t, T), tf);
    }
    const was = bars.length && ts.getVisibleLogicalRange();
    const width = view.width || (was ? Math.max(20, was.to - was.from) : Math.min(180, (ts.width() || 900) / 8));
    bars = out; base = null; stale = false;
    ema = []; emaFrom(0);
    if (view !== 'newest' && idxOf(view.t) - view.at < out.length - RECENT + 200) full = true;
    cut = !full && out.length > RECENT;
    if (cut) { bars = out.slice(-RECENT); ema = ema.slice(-RECENT); }
    // both arrays are ready before this, because the library reports the crosshair while it loads
    pushAll();
    if (part) showPart();
    if (view === 'newest') ts.setVisibleLogicalRange({ from: bars.length - width + 14, to: bars.length + 14 });
    else { const i = Math.max(0, idxOf(view.t)); ts.setVisibleLogicalRange({ from: i - view.at, to: i - view.at + width }); }
    if (cm + 1 < M.length) GOLD.load(cm + 1).catch(() => { });
    refresh();
  }
  const following = () => { const r = ts.getVisibleLogicalRange(); return !r || (r.to >= bars.length - 1 && r.from < bars.length); };
  const attached = () => tf > 30 || win.b >= curMonth();
  function place0() { // where the user is looking, to rebuild around
    const r = ts.getVisibleLogicalRange(), i = Math.max(0, Math.min(bars.length - 1, Math.round((r.from + r.to) / 2)));
    return { t: bars[i].t, at: i - r.from, width: r.to - r.from };
  }

  /* One job at a time: loading a month must finish before the next change. */
  async function job(fn) {
    if (busy) return false;
    busy = true;
    try { await fn(); return true; }
    catch (e) { pause(); toast('Could not load data: ' + e.message); return false; }
    finally { busy = false; saveView(); setTimeout(slide); } // scrolling during a load is picked up here
  }

  /* ---- replay ---- */
  function nextMinute() { return nextIn(curMonth()); }
  async function nextIn(i) {
    let m = GOLD.get(i) || await GOLD.load(i), j = Core.lb(m.t, T);
    if (j >= m.n) { m = GOLD.get(i + 1) || await GOLD.load(i + 1); j = 0; }
    return { m, j };
  }
  /* Move T forward to `to` and bring the chart along. */
  async function advance(to) {
    const from = T;
    await runTrades(to);
    T = to;
    const cm = curMonth();
    if (!GOLD.has(cm)) await GOLD.load(cm);
    if (cm + 1 < M.length && !GOLD.has(cm + 1)) GOLD.load(cm + 1).catch(() => { });
    if (full || stale || !attached() && win.b < GOLD.monthBefore(from)) {
      // Scrolled far back. Leave the user there; the new candles load when they return.
      if (!following() || win && tf <= 30 && win.b < GOLD.monthBefore(from)) { stale = true; return refresh(); }
      win = null; full = false; return build('newest');
    }
    if (bars.length >= RECENT * 2) { const v = following() ? 'newest' : place0(); win = null; full = false; return build(v); }
    const old = bars.length;
    for (let k = GOLD.monthBefore(from + 1); k <= cm; k++) { const s = GOLD.get(k) || await GOLD.load(k); Core.appendAgg(bars, s, Core.lb(s.t, from), Core.lb(s.t, T), tf); }
    if (tf <= 30) win.b = Math.max(win.b, cm);
    emaFrom(old - 1); pushFrom(old - 1);
    refresh();
  }
  const step = minutes => job(async () => {
    if (T >= END) { pause(); return toast('This is the end of your data.'); }
    const { m, j } = await nextMinute(), t = m.t[j];
    finishLive();
    await advance(Math.min(END, minutes ? t + minutes : Math.max(t + 1, Core.bucket(t, tf) + tf)));
  });
  const back = () => job(async () => {
    const from = part ? part.t + 1 : T, onlyForming = !!part && !!base && !base.last;
    dropLive();
    if (full || stale || !attached()) { win = null; full = false; await build('newest'); }
    if (!onlyForming) {
      if (bars.length < 3) return;
      const last = bars.pop();
      ema.pop(); series.pop(1); emaLine.pop(1);
      T = last.t;
      if (!GOLD.has(curMonth())) await GOLD.load(curMonth());
    }
    findPrice(); unwind(from); saveDrawings();
    refresh();
  });
  /* mark: this is where a new replay starts, so Restart comes back here */
  const goTo = (t, mark) => job(async () => {
    t = Math.max(M[0][2] + 3 * 1440, Math.min(END, Math.floor(t)));
    if (mark) startT = t;
    finishLive(); dropLive();
    if (t > T) {
      for (const d of drawings) if (d.type === 'pos' && d.status === 'pending' && t - d.checkedTo > 7 * 1440) d.status = 'missed';
      await runTrades(t);
      saveDrawings();
    }
    T = t; run = uid(); win = null; full = false; selected = null;
    await build('newest');
  });
  const setTf = n => n === tf ? null : job(async () => {
    const v = following() ? 'newest' : place0();
    tf = n; win = null; full = false;
    markTf(); await build(v);
  });
  function markTf() {
    for (const b of $('tfs').children) b.classList.toggle('on', +b.dataset.tf === tf);
    ts.applyOptions({ timeVisible: tf < 1440 });
  }

  /* Slide the month window when the user scrolls near its edge. */
  function slide() {
    if (busy || !bars.length) return;
    const r = ts.getVisibleLogicalRange();
    if (!r) return;
    if (cut && r.from < 150) return job(() => { full = true; return build(place0()); });
    const right = r.to > bars.length - 150 && (stale || (tf <= 30 && win.b < curMonth())), left = !right && tf <= 30 && r.from < 150 && win.a > 0;
    if (!left && !right) return;
    job(async () => {
      if (tf > 30) return build(place0());
      const n = FIRST[tf] / 2;
      const next = left ? { a: Math.max(0, win.a - n), b: win.b } : { a: win.a, b: Math.min(curMonth(), win.b + n) };
      if (next.b - next.a + 1 > MOST[tf]) { if (left) next.b = next.a + MOST[tf] - 1; else next.a = next.b - MOST[tf] + 1; }
      const list = []; for (let k = next.a; k <= next.b; k++) list.push(GOLD.load(k));
      await Promise.all(list);
      const v = place0(); // the user may have kept scrolling
      win = next; full = true;
      await build(v);
    });
  }
  ts.subscribeVisibleLogicalRangeChange(() => slide());

  /* ---- Live: one minute at a time, moving through a path inside its real open, high, low, close ---- */
  function hidePart(draw) {
    if (!base) return;
    const n = base.n;
    if (base.last) bars[n - 1] = base.last; else bars.length = n;
    emaFrom(n - 1);
    if (draw) { if (base.last) pushFrom(n - 1); else { series.pop(1); emaLine.pop(1); } }
    base = null;
  }
  function showPart() {
    hidePart(false);
    if (stale || !attached() || (full && !following())) { stale = true; return; }
    const n = bars.length, last = bars[n - 1], b = Core.bucket(part.t, tf);
    if (last.t === b) { base = { n, last }; bars[n - 1] = { ...last, high: Math.max(last.high, part.h), low: Math.min(last.low, part.l), close: part.c }; }
    else { base = { n, last: null }; bars.push({ t: b, time: (tf === 1440 ? b + 360 : clock.to(b)) * 60, open: part.o, high: part.h, low: part.l, close: part.c }); }
    emaFrom(n - 1); pushFrom(base.last ? n - 1 : n);
  }
  function tickTo(k) { // play the current minute's price path up to step k, checking orders at each price
    const b = live.bar;
    while (live.k < k) {
      const i = live.k++, p = live.path[i], q = i ? live.path[i - 1] : p;
      if (!part) part = { t: b.t, o: p / 1000, h: p / 1000, l: p / 1000, c: p / 1000, frac: 0 };
      part.c = p / 1000; part.h = Math.max(part.h, part.c); part.l = Math.min(part.l, part.c); part.frac = Math.min(0.999, (i + 1) / TICKS);
      const tick = { t: [b.t], o: [q], h: [Math.max(p, q)], l: [Math.min(p, q)], c: [p] };
      for (const d of drawings) {
        if (!running(d) || d.checkedTo > b.t || d.placed > now()) continue;
        const was = d.status, seen = d.checkedTo, x = Core.walk(d, tick, 0, 1);
        d.checkedTo = seen; // the minute is not over yet
        if (was === 'pending' && d.status === 'open') filledNow(d, now(), now());
        if (d.status === 'missed') toast('An order was not filled: price jumped past its stop or target first.');
        if (x) { closeTrade(d, { ...x, t: now(), k: now() }); saveDrawings(); }
      }
    }
  }
  /* Run out the rest of the minute at once. Its bar must not be checked again by runTrades. */
  function finishLive() {
    if (!live) return;
    const t = live.bar.t;
    if (part) { tickTo(TICKS); for (const d of drawings) if (running(d) && d.checkedTo <= t && d.placed <= t + 1) d.checkedTo = t + 1; }
    hidePart(true); live = null; part = null;
  }
  function dropLive() { hidePart(true); live = null; part = null; }
  async function liveLoop() {
    if (!playing || !set.live) return;
    if (!busy) {
      if (!live) {
        await job(async () => {
          if (T >= END) { pause(); return toast('This is the end of your data.'); }
          if (full && following()) { win = null; full = false; await build('newest'); }
          const { m, j } = await nextMinute(), g = k => m[k][j];
          live = { bar: { t: g('t') }, path: Core.path(g('o'), g('h'), g('l'), g('c'), g('t'), TICKS), k: 0, since: performance.now() };
        });
      }
      if (live && playing) {
        const k = Math.floor((performance.now() - live.since) / 60000 * TICKS) + 1;
        if (k > TICKS) {
          const next = live.since + 60000;
          await step(1); // finishes this minute
          if (playing && set.live && !live && T < END) { await liveLoopStart(next); }
        } else if (k > live.k) { tickTo(k); if (part) showPart(); refresh(); }
      }
    }
    if (playing && set.live) { clearTimeout(timer); timer = setTimeout(liveLoop, 250); }
  }
  /* keep real time across minutes, but do not race to catch up after the tab was asleep */
  const liveLoopStart = next => job(async () => {
    const { m, j } = await nextMinute(), g = k => m[k][j], t = performance.now();
    live = { bar: { t: g('t') }, path: Core.path(g('o'), g('h'), g('l'), g('c'), g('t'), TICKS), k: 0, since: t - next > 5000 ? t : next };
  });

  let timer = 0;
  function pause() {
    if (playing && live) live.paused = performance.now();
    playing = false; clearTimeout(timer); $('btnPlay').textContent = 'Play'; $('clock').classList.remove('playing');
  }
  function play() {
    if (playing) return pause();
    playing = true; $('btnPlay').textContent = 'Pause'; $('clock').classList.add('playing');
    if (live && live.paused) { live.since += performance.now() - live.paused; delete live.paused; }
    if (set.live) return liveLoop();
    const tick = async () => {
      if (!playing || set.live) return;
      const t = performance.now(); await step();
      if (playing && !set.live) timer = setTimeout(tick, Math.max(0, 1000 * PACE[set.pace] - (performance.now() - t)));
    };
    tick();
  }
  function setPace(n) { set.pace = Math.max(-5, Math.min(5, n)); showPace(); saveSet(); }
  function showPace() {
    $('pace').value = set.pace; $('paceOut').textContent = (set.pace > 0 ? '+' : '') + set.pace;
    $('paceBox').classList.toggle('off', set.live); $('pace').disabled = set.live; $('btnLive').classList.toggle('on', set.live);
  }
  function setLive(on) {
    const was = playing; pause(); set.live = on; showPace(); saveSet();
    toast(on ? 'Live: each 1-minute candle takes a real minute.' : 'Live is off.', 2500);
    if (was) play();
  }

  /* ---- screen updates ---- */
  function findPrice() {
    const i = curMonth(), m = GOLD.get(i);
    if (m) closeAtT = m.c[Math.max(0, Core.lb(m.t, T) - 1)] / 1000;
  }
  function refresh() {
    findPrice();
    const t = now();
    const wd = DAYN[new Date(clock.to(t) * 6e4).getUTCDay()] + ' ', when = stamp(t, !!part), ck = $('clock');
    if (ck.childElementCount !== 2) ck.replaceChildren(el('span', { className: 'wd' }), el('span'));
    if (ck.firstChild.textContent !== wd) ck.firstChild.textContent = wd;
    ck.lastChild.textContent = when;
    const m = M[curMonth()];
    $('warn').textContent = m[4] >= 20 ? m[4] + ' hours are missing from this month\u2019s files' : '';
    if (selected && !shown().includes(selected)) selected = null;
    $('pxSell').textContent = $('pxBuy').textContent = price().toFixed(2);
    legend(null); renderProps(); renderPositions(); ov.redraw();
  }
  function legend(i) {
    if (i === null || i === undefined || i < 0 || i >= bars.length) i = bars.length - 1;
    const b = bars[i]; if (!b) return;
    const prev = i ? bars[i - 1].close : b.open, d = b.close - prev, c = b.close >= b.open ? 'up' : 'down';
    const v = n => el('span', { className: c, textContent: n.toFixed(2) }), dim = s => el('span', { className: 'dim', textContent: s });
    $('legend').replaceChildren(el('b', { textContent: 'XAU/USD ' + TFS.find(x => x[0] === tf)[1] }), '  O ', v(b.open), ' H ', v(b.high), ' L ', v(b.low), ' C ', v(b.close),
      ' ', el('span', { className: d >= 0 ? 'up' : 'down', textContent: sign(d) + ' (' + sign(d / prev * 100) + '%)' }));
    if (set.ema.on && ema[i]) $('legend').append('  EMA ' + set.ema.length + ' ', el('span', { textContent: ema[i].value.toFixed(2), style: 'color:' + set.ema.color }));
    if (set.pivots.on) $('legend').append(dim(' \u00b7 ' + { D: 'Daily', W: 'Weekly', M: 'Monthly' }[pivotType()] + ' pivots'));
    if (set.sessions.on && tf > 60) $('legend').append(dim(' \u00b7 Session boxes show on 1H and below'));
  }
  chart.subscribeCrosshairMove(p => legend(p.logical === undefined ? null : p.logical));
  function toast(s, ms) {
    const t = el('div', { className: 'toast', textContent: s });
    $('toasts').append(t); while ($('toasts').children.length > 4) $('toasts').firstChild.remove();
    setTimeout(() => t.remove(), ms || 6000);
  }
  function hint(s) { $('hint').hidden = !s; $('hint').textContent = s || ''; }

  /* ---- saving ---- */
  const guard = p => p.catch(() => { if (saveOk) { saveOk = false; toast('Your browser is not letting this page save. Use Settings > Save backup before closing.', 20000); } });
  const saveDrawings = () => guard(Save.put('drawings', drawings));
  const saveTrades = () => guard(Save.put('trades', trades));
  const saveSet = () => guard(Save.put('settings', set));
  let viewTimer = 0;
  const saveViewNow = () => guard(Save.put('view', { T, tf, run, start: startT }));
  function saveView() { clearTimeout(viewTimer); viewTimer = setTimeout(() => { saveViewNow(); saveDrawings(); }, 250); }
  let leaving = false; // the page is about to reload with other saved work, which must not be written over
  document.addEventListener('visibilitychange', () => { if (document.hidden && !leaving) { saveViewNow(); saveDrawings(); } });

  /* ---- orders ---- */
  function atr() {
    const b = bars.slice(-15); let s = 0;
    for (let i = 1; i < b.length; i++) s += Math.max(b[i].high - b[i].low, Math.abs(b[i].high - b[i - 1].close), Math.abs(b[i].low - b[i - 1].close));
    return s / Math.max(1, b.length - 1) || 1;
  }
  const fix = n => +n.toFixed(2), stopSize = () => Math.max(0.5, fix(atr() * 1.5));
  function setLots(n) { set.lots = Math.max(0.01, Math.min(1000, Math.round((+n || 0.01) * 100) / 100)); $('lots').value = set.lots.toFixed(2); saveSet(); }
  const lotStep = up => { const x = set.lots, s = x < 0.1 || (!up && x <= 0.1) ? 0.01 : x < 1 || (!up && x <= 1) ? 0.1 : 1; setLots(x + (up ? s : -s)); };
  const phone = () => matchMedia('(max-width:700px), (orientation:landscape) and (max-height:520px)').matches;
  /* at: undefined for a market order, otherwise the price of a limit or stop order.
     sl, tp: distances from the entry in dollars; without them the stop is 1.5 ATR and the target 2R. */
  function placeOrder(dir, at, sl, tp) {
    if (busy || !bars.length) return null;
    remember();
    const market = at === undefined, entry = market ? price() : fix(at), s = sl > 0 ? sl : stopSize(), r = tp > 0 ? tp : s * 2, t = bars[bars.length - 1].t;
    const d = { id: uid(), run, type: 'pos', lines: true, dir, lots: set.lots, t, t2: t + tf * 24, entry, sl: fix(entry - dir * s), tp: fix(entry + dir * r), status: 'pending', placed: now(), checkedTo: T, ref: price() };
    if (market) {
      Object.assign(d, { market: true, status: 'open', risk: Math.abs(entry - d.sl), autoStop: !(sl > 0) });
      filledNow(d, now(), now());
    }
    drawings.push(d); select(d); saveDrawings();
    if (!phone()) showPanel(market ? 'pos' : 'ord'); else renderPositions();
    return d;
  }
  function order(dir, at) {
    const d = placeOrder(dir, at);
    if (d) toast((dir > 0 ? 'Buy ' : 'Sell ') + d.lots + (at === undefined ? ' lots at ' : kind(d) === 'limit' ? ' lots limit at ' : ' lots stop at ') + d.entry.toFixed(2) + '. Drag the red and green lines to set your stop and target.');
  }
  const kind = d => d.dir * (d.entry - price()) < 0 ? 'limit' : 'stop';
  const closeNow = d => { if (busy || positionState(d) !== 'open' || !running(d)) return; closeTrade(d, { price: price(), t: now(), k: now(), how: 'Manual' }); saveDrawings(); refresh(); };
  function closeAll() {
    const list = drawings.filter(d => running(d) && d.placed <= now() && positionState(d) === 'open');
    if (!list.length || busy) return;
    const was = set.pauseOnClose; set.pauseOnClose = false;
    for (const d of list) closeTrade(d, { price: price(), t: now(), k: now(), how: 'Manual' });
    set.pauseOnClose = was; pause(); saveDrawings(); refresh();
    toast('Closed ' + list.length + ' positions at ' + price().toFixed(2) + '.');
  }

  /* ---- account numbers, shown in the panel and the ticket ---- */
  function account() {
    const open = drawings.filter(d => running(d) && d.placed <= now() && positionState(d) === 'open');
    const fl = open.reduce((a, d) => a + cash(d, openPts(d)), 0), bal = balance();
    return { bal, fl, eq: bal + fl, since: bal - set.risk.account, open: open.length };
  }
  function fillCells(box, list) { // a fixed set of label/value cells, only rewritten when a value changes
    if (box.childElementCount !== list.length) box.replaceChildren(...list.map(([k, , , x]) => el('div', { className: x || '' }, el('span', { textContent: k + ' ' }), el('b'))));
    list.forEach(([, v, c], i) => { const b = box.children[i].lastChild; if (b.textContent !== v) b.textContent = v; if (b.className !== (c || '')) b.className = c || ''; });
  }
  const pnlClass = n => n > 0 ? 'up' : n < 0 ? 'down' : '';
  function renderAccount(a) {
    const cells = [['Balance', usd(a.bal)], ['Equity', usd(a.eq)], ['Open P&L', usd(a.fl, true), pnlClass(a.fl)], ['Since start', usd(a.since, true), pnlClass(a.since), 'x']];
    fillCells($('account'), cells);
    if (!$('ticket').hidden) fillCells($('tkAcct'), cells);
  }
  function badge(b, name, n) {
    const s = name + (n ? '|' + n : '');
    if (b.dataset.s === s) return;
    b.dataset.s = s; b.replaceChildren(name, ...(n ? [el('span', { className: 'n', textContent: n })] : []));
  }

  let posShape = '';
  const tabOf = d => d.placed <= now() && positionState(d) === 'open' ? 'pos' : 'ord';
  function renderPositions() {
    const list = drawings.filter(running), a = account();
    badge($('btnPos'), 'Positions', a.open); badge($('btnOrd'), 'Orders', list.length - a.open);
    renderAccount(a);
    if (!$('ticket').hidden) renderTicket();
    $('btnCloseAll').hidden = set.panel !== 'pos' || a.open < 2;
    if (set.panel !== 'pos' && set.panel !== 'ord') return;
    const rows = list.filter(d => tabOf(d) === set.panel);
    $('posNone').hidden = !!rows.length;
    $('posNone').textContent = set.panel === 'pos' ? 'No open positions. Use Buy or Sell on the chart, or the order ticket.'
      : 'No orders waiting. Use the order ticket, or right-click a price (long-press on a phone) for a limit or stop order.';
    // rows are kept between updates, so a click on a button is never lost while prices move
    const shape = set.panel + rows.map(d => d.id + (d.placed > now() ? 'later' : positionState(d))).join();
    if (shape !== posShape) {
      posShape = shape;
      $('posRows').replaceChildren(...rows.map(d => {
        const st = d.placed > now() ? 'later' : positionState(d), row = el('tr', { onclick: e => { if (e.target.tagName !== 'BUTTON' && st !== 'later') select(d); } });
        row.dataset.id = d.id;
        for (let i = 0; i < 9; i++) row.append(el('td'));
        row.append(el('td', {}, st === 'open' ? el('button', { textContent: 'Close', title: 'Close this position at the current price', onclick: () => closeNow(d) })
          : el('button', { textContent: 'Cancel', title: 'Remove this order', onclick: () => remove(d) })));
        return row;
      }));
    }
    rows.forEach((d, i) => {
      const tr = $('posRows').children[i], c = tr.children, st = d.placed > now() ? 'later' : positionState(d), p = openPts(d), v = cash(d, p);
      const put = (n, s, cls) => { if (c[n].textContent !== s) c[n].textContent = s; if (cls !== undefined && c[n].className !== cls) c[n].className = cls; };
      tr.classList.toggle('sel', d === selected);
      put(0, (d.dir > 0 ? 'Long' : 'Short') + (st === 'open' ? '' : d.dir > 0 ? ' (buy ' + kind(d) + ')' : ' (sell ' + kind(d) + ')'), d.dir > 0 ? 'up' : 'down');
      put(1, String(+lots(d).toFixed(2))); put(2, d.entry.toFixed(2)); put(3, price().toFixed(2)); put(4, d.sl.toFixed(2)); put(5, d.tp.toFixed(2));
      put(6, usd(cash(d, d.dir * (d.sl - d.entry)))); put(7, usd(cash(d, d.dir * (d.tp - d.entry)), true));
      if (st === 'open') put(8, usd(v, true) + ' (' + openR(d) + ')', v >= 0 ? 'up' : 'down');
      else put(8, st === 'later' ? 'Placed at ' + stamp(d.placed) + ', later than the replay' : 'Waiting for entry', 'dim');
    });
  }
  function showPanel(name) {
    if (name) set.lastTab = name;
    set.panel = name; saveSet();
    $('panel').classList.toggle('fold', !name);
    $('posView').hidden = name !== 'pos' && name !== 'ord'; $('logView').hidden = name !== 'log';
    for (const [id, k] of [['btnPos', 'pos'], ['btnOrd', 'ord'], ['btnLog', 'log']]) { $(id).classList.toggle('on', name === k); $(id).setAttribute('aria-selected', String(name === k)); }
    $('btnCsv').hidden = name !== 'log';
    posShape = '';
    if (bars.length) renderPositions();
  }
  const tab = name => showPanel(set.panel === name ? '' : name);

  /* ---- order ticket ---- */
  let tkHot = false, tkTyped = false;
  function tkPlan() {
    const k = set.tk, dir = k.dir, px = price(), at = k.type === 'market' ? px : +$('tkPrice').value;
    const sl = +k.sl > 0 ? +k.sl : stopSize(), tp = +k.tp > 0 ? +k.tp : fix(sl * 2);
    let err = '';
    if (k.type !== 'market') {
      if (!(at > 0)) err = 'Enter a price for the ' + k.type + ' order.';
      else if (k.type === 'limit' && dir * (at - px) >= 0) err = (dir > 0 ? 'A buy limit goes below' : 'A sell limit goes above') + ' the current price, ' + px.toFixed(2) + '. Use Stop to enter on a breakout.';
      else if (k.type === 'stop' && dir * (at - px) <= 0) err = (dir > 0 ? 'A buy stop goes above' : 'A sell stop goes below') + ' the current price, ' + px.toFixed(2) + '. Use Limit to enter on a pullback.';
    }
    const entry = fix(at > 0 ? at : px);
    return { dir, type: k.type, entry, sl, tp, slPx: fix(entry - dir * sl), tpPx: fix(entry + dir * tp), err };
  }
  function tkPrefill() { // a sensible price for a new limit or stop order
    const k = set.tk, s = stopSize();
    $('tkPrice').value = k.type === 'market' ? '' : fix(price() + (k.type === 'limit' ? -1 : 1) * k.dir * s).toFixed(2);
    tkTyped = false;
  }
  function renderTicket() {
    const k = set.tk, q = tkPlan(), px = price().toFixed(2), risk$ = q.sl * set.risk.point * set.lots, rew$ = q.tp * set.risk.point * set.lots, bal = balance();
    const put = (id, v) => { const e = $(id); if (e.textContent !== v) e.textContent = v; };
    $('tkSell').lastChild.textContent = px; $('tkBuy').lastChild.textContent = px;
    $('tkSell').classList.toggle('on', k.dir < 0); $('tkBuy').classList.toggle('on', k.dir > 0);
    for (const b of $('tkType').children) b.classList.toggle('on', b.dataset.type === k.type);
    for (const b of $('tkRR').children) b.classList.toggle('on', Math.abs(q.tp / q.sl - +b.dataset.rr) < 0.005);
    $('tkPriceRow').hidden = k.type === 'market';
    if (document.activeElement !== $('tkLots')) $('tkLots').value = set.lots.toFixed(2);
    $('tkSl').placeholder = 'auto ' + stopSize().toFixed(1); $('tkTp').placeholder = 'auto ' + fix(q.sl * 2).toFixed(1);
    put('tkSlPx', q.slPx.toFixed(2)); put('tkTpPx', q.tpPx.toFixed(2));
    const pct = bal > 0 ? ' (' + (risk$ / bal * 100).toFixed(2) + '%)' : '';
    const info = $('tkInfo');
    if (!info.childElementCount) info.append(el('span', { textContent: 'Risk' }), el('b', { className: 'down' }), el('span', { textContent: 'Reward' }), el('b', { className: 'up' }), el('span', { textContent: 'Risk : reward' }), el('b'),
      el('div', { className: 'rr', title: 'Red is the risk, green the reward' }, el('i', { style: 'background:var(--down)' }), el('i', { style: 'background:var(--up)' })));
    const c = info.children;
    c[1].textContent = '-' + usd(risk$).replace('-', '') + pct; c[3].textContent = usd(rew$, true); c[5].textContent = '1 : ' + (q.tp / q.sl).toFixed(2);
    c[6].children[0].style.width = (q.sl / (q.sl + q.tp) * 100) + '%'; c[6].children[1].style.width = (q.tp / (q.sl + q.tp) * 100) + '%';
    const what = (k.dir > 0 ? 'Buy ' : 'Sell ') + (k.type === 'market' ? '' : k.type + ' ') + set.lots.toFixed(2) + (k.type === 'market' ? ' at market' : ' at ' + q.entry.toFixed(2));
    put('tkPlace', what); $('tkPlace').classList.toggle('sell', k.dir < 0); $('tkPlace').disabled = !!q.err;
    $('tkErr').hidden = !q.err; put('tkErr', q.err);
  }
  function placeFromTicket() {
    const q = tkPlan();
    if (q.err) return toast(q.err);
    const d = placeOrder(q.dir, q.type === 'market' ? undefined : q.entry, q.sl, q.tp);
    if (!d) return;
    toast((q.dir > 0 ? 'Bought ' : 'Sold ') + d.lots + ' lots' + (q.type === 'market' ? ' at ' : ' with a ' + q.type + ' order at ') + d.entry.toFixed(2) + ', stop ' + d.sl.toFixed(2) + ', target ' + d.tp.toFixed(2) + '.');
    if (phone()) showTicket(false);
    refresh();
  }
  /* A faint copy of the order on the chart while you set it up */
  function preview() {
    if ($('ticket').hidden || !(tkHot || phone()) || !bars.length) return null;
    const q = tkPlan(), t = bars[bars.length - 1].t;
    if (q.err) return null;
    return { type: 'pos', preview: true, lines: true, dir: q.dir, lots: set.lots, t, t2: t + tf * 24, entry: q.entry, sl: q.slPx, tp: q.tpPx, status: 'pending', risk: q.sl };
  }
  function showTicket(on) {
    set.ticket = on; saveSet();
    $('ticket').hidden = !on; $('btnTicket').classList.toggle('on', on); $('btnTk').classList.toggle('on', on);
    sheet();
    if (on) { if (set.tk.type !== 'market' && !(+$('tkPrice').value > 0)) tkPrefill(); posShape = ''; renderTicket(); renderPositions(); }
    ov.redraw();
  }
  function sheet() { // on a phone the ticket is a sheet over the chart
    $('sheetBack').hidden = !(phone() && !$('ticket').hidden);
  }
  const tkTypeSet = type => { set.tk.type = type; saveSet(); tkPrefill(); renderTicket(); ov.redraw(); };
  $('tkSell').onclick = () => { set.tk.dir = -1; saveSet(); if (!tkTyped) tkPrefill(); renderTicket(); ov.redraw(); };
  $('tkBuy').onclick = () => { set.tk.dir = 1; saveSet(); if (!tkTyped) tkPrefill(); renderTicket(); ov.redraw(); };
  for (const b of $('tkType').children) b.onclick = () => tkTypeSet(b.dataset.type);
  for (const b of $('tkRR').children) b.onclick = () => { const q = tkPlan(); set.tk.sl = q.sl.toFixed(2); set.tk.tp = fix(q.sl * +b.dataset.rr).toFixed(2); $('tkSl').value = (+set.tk.sl).toFixed(1); $('tkTp').value = (+set.tk.tp).toFixed(1); saveSet(); renderTicket(); ov.redraw(); };
  $('tkPrice').oninput = () => { tkTyped = true; renderTicket(); ov.redraw(); };
  const dist = (id, key) => { $(id).oninput = e => { const v = e.target.value.replace(',', '.'); set.tk[key] = +v > 0 ? v : ''; saveSet(); renderTicket(); ov.redraw(); }; };
  dist('tkSl', 'sl'); dist('tkTp', 'tp');
  $('tkLots').onchange = e => { setLots(e.target.value.replace(',', '.')); e.target.blur(); renderTicket(); ov.redraw(); };
  $('tkLotDown').onclick = () => { lotStep(false); renderTicket(); ov.redraw(); }; $('tkLotUp').onclick = () => { lotStep(true); renderTicket(); ov.redraw(); };
  $('tkPlace').onclick = placeFromTicket;
  $('tkClose').onclick = () => showTicket(false);
  $('sheetBack').onclick = () => showTicket(false);
  for (const id of ['tkPrice', 'tkSl', 'tkTp', 'tkLots']) $(id).addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); if (id !== 'tkLots') placeFromTicket(); } });
  $('ticket').addEventListener('pointerenter', () => { tkHot = true; ov.redraw(); });
  $('ticket').addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') { tkHot = false; ov.redraw(); } });
  $('ticket').addEventListener('focusin', () => { tkHot = true; ov.redraw(); });
  $('ticket').addEventListener('focusout', e => { if (!$('ticket').contains(e.relatedTarget) && !$('ticket').matches(':hover')) { tkHot = false; ov.redraw(); } });

  /* resizing: the bottom panel by its top edge, the ticket by its left edge */
  function resizer(grip, start, move) {
    grip.addEventListener('pointerdown', e => {
      e.preventDefault(); const a = start(), x0 = e.clientX, y0 = e.clientY;
      grip.setPointerCapture(e.pointerId);
      const mv = ev => move(a, ev.clientX - x0, ev.clientY - y0);
      const done = () => { grip.removeEventListener('pointermove', mv); grip.removeEventListener('pointerup', done); grip.removeEventListener('pointercancel', done); saveSet(); };
      grip.addEventListener('pointermove', mv); grip.addEventListener('pointerup', done); grip.addEventListener('pointercancel', done);
    });
  }
  const sizePanel = h => { set.panelH = Math.round(Math.max(90, Math.min(innerHeight * 0.7, h))); document.documentElement.style.setProperty('--ph', set.panelH + 'px'); };
  const sizeTicket = w => { set.ticketW = Math.round(Math.max(240, Math.min(440, w))); document.documentElement.style.setProperty('--tkw', set.ticketW + 'px'); };
  resizer($('grip'), () => $('panelBody').offsetHeight, (h, dx, dy) => sizePanel(h - dy));
  resizer($('tkGrip'), () => $('ticket').offsetWidth, (w, dx) => sizeTicket(w - dx));

  /* ---- drawings ---- */
  function remember() { undo.push(JSON.stringify(drawings)); if (undo.length > 60) undo.shift(); redo.length = 0; showUndo(); }
  function showUndo() { $('btnUndo').disabled = !undo.length; $('btnRedo').disabled = !redo.length; }
  function undoLast() {
    if (!undo.length || busy) return;
    redo.push(JSON.stringify(drawings)); restore(undo.pop());
  }
  function redoLast() {
    if (!redo.length || busy) return;
    undo.push(JSON.stringify(drawings)); restore(redo.pop());
  }
  function restore(json) {
    const cur = new Map(drawings.map(d => [d.id, d]));
    // finished trades stay finished, so an undo or redo can never log one twice
    drawings = JSON.parse(json).map(d => {
      const c = cur.get(d.id);
      if (d.type !== 'pos' || d.status === 'closed') return d;
      if (c && c.exitT !== undefined) return c;
      if (trades.some(t => t.posId === d.id)) return null;
      if (d.fillT === undefined || !isFilled(d)) rearm(d); // otherwise the next step checks everything since
      return d;
    }).filter(Boolean);
    posShape = ''; select(null); saveDrawings(); showUndo();
  }
  function select(d) { selected = d; renderProps(); renderPositions(); ov.redraw(); }
  function remove(d) {
    if (d.type !== 'pos' && set.locked) return toast('Drawings are locked. Right-click the chart to unlock them.');
    if (running(d) && positionState(d) === 'open' && !confirm('Remove this open position without logging it? To log the result, use Close instead.')) return;
    remember(); drawings = drawings.filter(x => x !== d); select(null); saveDrawings();
  }
  function removeAll() {
    const keep = drawings.filter(running);
    if (keep.length === drawings.length) return toast('There are no drawings to remove.');
    remember(); drawings = keep; select(null); saveDrawings();
    toast('Drawings removed. Undo brings them back.' + (keep.length ? ' Open positions and orders were kept.' : ''));
  }
  function setLocked(on) { set.locked = on; lockBtn.classList.toggle('on', on); saveSet(); select(null); toast(on ? 'Drawings are locked in place.' : 'Drawings are unlocked.', 2500); }
  function addLine(p) { remember(); const d = { id: uid(), type: 'hline', color: set.color, width: 1, style: 'solid', pts: [{ t: bars[bars.length - 1].t, p }] }; drawings.push(d); select(d); saveDrawings(); }

  const TOOLS = [
    ['hline', 'Horizontal line (Alt+H)', 'M2 10h16'],
    ['hray', 'Horizontal ray (Alt+J)', 'M4 10h14M4 10m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0'],
    ['trend', 'Trend line (Alt+T)', 'M4 16L16 4M4 16m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0M16 4m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0'],
    ['rect', 'Rectangle (Alt+Shift+R)', 'M3 5h14v10H3z'],
    ['fib', 'Fibonacci retracement (Alt+F)', 'M2 4h16M2 8h16M2 12h16M2 16h16M4 16L16 4'],
    ['text', 'Text label (Alt+N)', 'M4 5V4h12v1M10 4v12M8 16h4'],
    ['long', 'Long position (Alt+L)', 'M3 3h14v8H3zM3 11h14v5H3zM10 9V5M8 7l2-2 2 2'],
    ['short', 'Short position (Alt+K)', 'M3 4h14v5H3zM3 9h14v8H3zM10 11v4M8 13l2 2 2-2']
  ];
  const HINTS = { hline: 'Click a price', hray: 'Click where the ray starts', trend: 'Click the two ends', rect: 'Click two corners', fib: 'Click the start of the move, then its end', text: 'Click where the label goes', long: 'Click your entry price', short: 'Click your entry price' };
  function icon(path) { const d = document.createElement('div'); d.innerHTML = '<svg viewBox="0 0 20 20"><path d="' + path + '"/></svg>'; return d.firstChild; }
  function setTool(t) {
    tool = tool === t ? null : t; draft = null; cutting = false; cutX = null;
    for (const b of $('tools').querySelectorAll('[data-tool]')) b.classList.toggle('on', b.dataset.tool === (tool || 'cursor'));
    $('btnCut').classList.remove('on');
    hint(tool ? HINTS[tool] + '. Esc cancels.' : ''); ov.redraw();
  }
  const noTool = () => { tool = null; setTool(null); };
  const toolButton = (title, path, fn) => { const b = el('button', { title, onclick: fn }, icon(path)); b.setAttribute('aria-label', title); $('tools').append(b); return b; };
  toolButton('Select and move (Esc)', 'M5 2l11 9-5 .6L14 17l-2.3 1L9 12.5 5 16z', noTool).dataset.tool = 'cursor';
  $('tools').append(el('hr'));
  for (const [id, title, path] of TOOLS) { if (id === 'long') $('tools').append(el('hr')); toolButton(title, path, () => setTool(id)).dataset.tool = id; }
  $('tools').append(el('hr'));
  const mag = toolButton('Magnet: snap to candle open, high, low, close (M)', 'M4 3v7a6 6 0 0 0 12 0V3h-4v7a2 2 0 0 1-4 0V3zM4 6h4M12 6h4', () => { set.magnet = !set.magnet; mag.classList.toggle('on', set.magnet); saveSet(); });
  const lockBtn = toolButton('Lock drawings in place (K)', 'M4 9h12v8H4zM7 9V6a3 3 0 0 1 6 0v3', () => setLocked(!set.locked));
  toolButton('Remove all drawings', 'M4 6h12M8 6V4h4v2M6 6l1 11h6l1-11', removeAll);

  const xy = e => { const r = $('chart').getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const inPane = p => p.x >= 0 && p.y >= 0 && p.x < ts.width() && p.y < chart.panes()[0].getHeight();
  function point(p) {
    const t = ov.timeAt(p.x); let at = ov.priceAt(p.y);
    if (set.magnet) {
      const b = bars[idxOf(t)];
      if (b && b.t === t) for (const v of [b.open, b.high, b.low, b.close]) if (Math.abs(ov.Y(v) - p.y) < 10) { at = v; break; }
    }
    return { t, p: at };
  }
  function add(d) { remember(); d.id = uid(); drawings.push(d); draft = null; setTool(null); select(d); saveDrawings(); }
  function place(p) {
    const q = point(p);
    if (tool === 'long' || tool === 'short') {
      const dir = tool === 'long' ? 1 : -1, s = stopSize();
      if (Math.abs(ov.Y(price()) - p.y) < 5) q.p = price();
      return add({ type: 'pos', run, dir, t: q.t, t2: q.t + tf * 24, entry: fix(q.p), sl: fix(q.p - dir * s), tp: fix(q.p + dir * s * 2), status: 'pending', placed: now(), checkedTo: T, ref: price() });
    }
    const d0 = { type: tool, color: set.color, width: 1, style: 'solid' };
    if (tool === 'hline' || tool === 'hray') return add({ ...d0, pts: [q] });
    if (tool === 'text') { add({ ...d0, pts: [q], text: 'Text' }); const i = $('props').querySelector('input[type=text]'); if (i) { i.focus(); i.select(); } return; }
    if (!draft) draft = { ...d0, pts: [q, { ...q }] };
    else { draft.pts[1] = q; const d = draft; if (d.pts[0].t !== q.t || d.pts[0].p !== q.p) add(d); }
    ov.redraw();
  }

  const stop = e => { e.stopPropagation(); e.preventDefault(); };
  /* Pointer events, so a finger can draw, select and drag stop and target lines like a mouse.
     eat: this press belongs to a drawing or a tool, so the chart must not pan with it. */
  let eat = false, press = null;
  const tolOf = e => e.pointerType === 'mouse' ? 1 : 2.2;
  const noPress = () => { if (press) clearTimeout(press.timer); press = null; };
  $('chart').addEventListener('pointerdown', e => {
    closeMenu(); hideTip();
    if (!e.isPrimary) { noPress(); return; } // a second finger: pinch zoom
    eat = false; noPress();
    if (e.button || e.ctrlKey) return;
    const p = xy(e);
    if (!inPane(p)) return;
    mouse = p;
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    if (cutting) { stop(e); eat = true; const b = bars[idxOf(ov.timeAt(p.x))]; noTool(); if (b) goTo(Math.min(known(), Core.bucket(b.t, tf) + tf), true); return; }
    if (tool) { stop(e); eat = true; const first = !draft; place(p); drag = first && draft ? { draw: true, p } : null; return; }
    const h = ov.hit(p.x, p.y, false, tolOf(e));
    if (!h) {
      if (selected) select(null);
      // a long press is the right-click of a phone
      if (e.pointerType !== 'mouse') press = { x: e.clientX, y: e.clientY, timer: setTimeout(() => { press = null; openMenu(e.clientX, e.clientY); }, 550) };
      return;
    }
    stop(e); eat = true; select(h.d);
    drag = { d: h.d, part: h.part, p, from: JSON.parse(JSON.stringify(h.d)), before: JSON.stringify(drawings), moved: false };
  }, true);
  for (const k of ['touchstart', 'touchmove', 'touchend']) $('chart').addEventListener(k, e => { if (eat) { e.stopPropagation(); if (e.cancelable && k !== 'touchend') e.preventDefault(); } }, { capture: true, passive: false });
  window.addEventListener('pointermove', e => {
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 8) noPress();
    if (!e.isPrimary) return;
    const p = xy(e); mouse = inPane(p) ? p : null;
    if (drag && drag.d) { moveDrag(p); return; }
    if (draft) { draft.pts[1] = point(p); ov.redraw(); return; }
    if (cutting) { cutX = mouse ? ov.X(ov.timeAt(p.x)) : null; ov.redraw(); return; }
    if (e.buttons || !mouse || e.pointerType !== 'mouse') return;
    const h = !tool && ov.hit(p.x, p.y);
    $('chart').classList.toggle('grab', !!h); $('chart').classList.toggle('level', !!h && /^(sl|tp|entry)$/.test(h.part));
  });
  function up(e) {
    noPress();
    if (!e.isPrimary) return;
    if (drag && drag.draw && draft) { const p = xy(e); if (Math.hypot(p.x - drag.p.x, p.y - drag.p.y) > 6) place(p); }
    if (drag && drag.d && drag.moved) { undo.push(drag.before); redo.length = 0; showUndo(); if (drag.part === 'sl' && drag.d.fillK < now()) delete drag.d.autoStop; if (drag.d.type === 'pos' && drag.part !== 'right') rearm(drag.d); saveDrawings(); refresh(); }
    drag = null;
  }
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
  function moveDrag(p) {
    const { d, part: grip, from } = drag, dx = p.x - drag.p.x, dy = p.y - drag.p.y;
    if (!drag.moved && Math.hypot(dx, dy) < 3) return;
    drag.moved = true;
    const shift = q => ({ t: ov.timeAt(ov.X(q.t) + dx), p: ov.priceAt(ov.Y(q.p) + dy) });
    if (d.type === 'pos') {
      const st = positionState(d), at = point(p).p;
      if (grip === 'right') d.t2 = Math.max(d.t + tf, ov.timeAt(p.x));
      else if (st === 'closed' || st === 'missed') return;
      else if (grip === 'tp') d.tp = at;
      else if (grip === 'sl') d.sl = at;
      else if (st === 'pending') {
        if (d.lines || grip === 'body') { // the whole order moves with its entry
          const by = ov.priceAt(ov.Y(from.entry) + dy) - from.entry;
          if (!d.lines) { d.t = ov.timeAt(ov.X(from.t) + dx); d.t2 = ov.timeAt(ov.X(from.t2) + dx); }
          d.entry = fix(from.entry + by); d.sl = fix(from.sl + by); d.tp = fix(from.tp + by);
        } else d.entry = at;
      }
      legalize(d, grip); renderPositions(); renderProps();
    } else if (grip === 'body') d.pts = from.pts.map(shift);
    else {
      const q = point(p);
      if (grip === 'a') d.pts[0] = q;
      if (grip === 'b') d.pts[1] = q;
      if (grip === 'ab') { d.pts[0].t = q.t; d.pts[1].p = q.p; }
      if (grip === 'ba') { d.pts[1].t = q.t; d.pts[0].p = q.p; }
    }
    ov.redraw();
  }
  /* Keep stop and target on their own sides of the entry. An open trade's stop may go past entry. */
  function legalize(d, grip) {
    const g = 0.1, k = d.dir, pending = positionState(d) === 'pending';
    if (grip === 'entry' && !d.lines) d.entry = fix(k > 0 ? Math.min(Math.max(d.entry, d.sl + g), d.tp - g) : Math.max(Math.min(d.entry, d.sl - g), d.tp + g));
    if (pending && k * (d.entry - d.sl) < g) d.sl = fix(d.entry - k * g);
    if (pending && k * (d.tp - d.entry) < g) d.tp = fix(d.entry + k * g);
    if (!pending && k * (d.tp - d.sl) < g) { if (grip === 'sl') d.sl = fix(d.tp - k * g); else d.tp = fix(d.sl + k * g); }
    // A market order starts with a suggested stop. The first stop you set, within three candles, defines 1R.
    if (d.autoStop && grip === 'sl' && now() - d.fillK <= 3 * tf && k * (d.entry - d.sl) >= g) {
      d.risk = Math.abs(d.entry - d.sl); d.risk$ = d.risk * set.risk.point * d.lots;
      if (!drag && now() > d.fillK) delete d.autoStop;
    }
  }

  function renderProps() {
    const box = $('props'), d = selected, st = d && d.type === 'pos' ? positionState(d) : '';
    box.hidden = !d;
    if (!d) { box.replaceChildren(); box.dataset.id = ''; return; }
    if (box.dataset.id === d.id && box.dataset.st === st && (d.type !== 'pos' || box.childElementCount)) { // same card: only refresh the numbers
      for (const i of box.querySelectorAll('[data-k]')) if (i !== document.activeElement) i.value = d[i.dataset.k].toFixed(2);
      const b = box.querySelector('.main'); if (b) b.textContent = (st === 'open' ? 'Close now at ' : 'Enter now at ') + price().toFixed(2);
      return;
    }
    box.dataset.id = d.id; box.dataset.st = st; box.classList.remove('open');
    const row = (name, ...c) => el('div', { className: 'row' }, el('label', { textContent: name }), ...c), kids = [];
    if (d.type === 'pos') {
      kids.push(el('b', { textContent: (d.dir > 0 ? 'Long' : 'Short') + ' position' }));
      kids.push(el('div', { className: 'state', textContent: { pending: 'Waiting for price to reach the entry', open: 'Open since ' + (d.fillT !== undefined ? stamp(d.fillT) : ''), closed: 'Finished', missed: 'Not filled' }[st] }));
      const num = k => {
        const i = el('input', {
          type: 'number', step: '0.01', value: d[k].toFixed(2), disabled: st === 'closed' || st === 'missed' || (k === 'entry' && st === 'open'),
          onchange: e => { const v = +e.target.value; if (!(v > 0)) { e.target.value = d[k].toFixed(2); return; } remember(); d[k] = fix(v); if (k === 'entry' && d.lines) legalize(d, 'body'); else legalize(d, k); rearm(d); e.target.blur(); saveDrawings(); refresh(); }
        });
        i.dataset.k = k; return i;
      };
      kids.push(row('Entry', num('entry')), row('Stop loss', num('sl')), row('Take profit', num('tp')));
      if (st === 'pending') kids.push(el('button', {
        className: 'main', title: 'Turn this into a market order at the current price', textContent: 'Enter now at ' + price().toFixed(2), onclick: () => {
          if (busy) return;
          remember();
          const by = price() - d.entry; d.entry = price(); d.sl = fix(d.sl + by); d.tp = fix(d.tp + by);
          Object.assign(d, { status: 'open', market: true, run, risk: Math.abs(d.entry - d.sl), checkedTo: T, ref: price() });
          filledNow(d, now(), now()); saveDrawings(); refresh();
        }
      }));
      if (st === 'open' && running(d)) kids.push(el('button', { className: 'main', title: 'Close at the current price and log it', textContent: 'Close now at ' + price().toFixed(2), onclick: () => closeNow(d) }));
    } else {
      if (d.type === 'text') kids.push(row('Text', el('input', { type: 'text', value: d.text, maxLength: 200, oninput: e => { d.text = e.target.value || ' '; ov.redraw(); saveDrawings(); }, onkeydown: e => { if (e.key === 'Enter') e.target.blur(); } })));
      kids.push(row('Color', el('input', { type: 'color', value: d.color, oninput: e => { d.color = set.color = e.target.value; ov.redraw(); saveDrawings(); saveSet(); } })));
      kids.push(el('button', { textContent: 'More settings', title: 'Color, width, style and values (double-click the drawing)', onclick: () => drawDialog(d) }));
    }
    kids.push(el('button', { textContent: 'Delete', title: 'Remove it from the chart (Delete)', onclick: () => remove(d) }));
    kids.push(el('button', { className: 'phone', textContent: 'Edit', title: 'Show the values', onclick: e => { box.classList.toggle('open'); e.target.textContent = box.classList.contains('open') ? 'Less' : 'Edit'; } }));
    box.replaceChildren(...kids);
  }

  /* ---- right-click menu ---- */
  const MAC = /Mac/.test(navigator.platform), keys = s => MAC ? s.replace('Alt', '\u2325').replace('Shift', '\u21e7').replace(/\+/g, ' ') : s;
  function closeMenu() { $('menu').hidden = true; }
  function openMenu(x, y) {
    const p = xy({ clientX: x, clientY: y });
    if (!inPane(p)) return;
    noTool(); hideTip();
    const at = point(p).p, s = at.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }), h = ov.hit(p.x, p.y, true, phone() ? 2.2 : 1), above = at > price();
    const on = ['ema', 'pivots', 'sessions'].filter(k => set[k].on), n = set.lots + ' XAUUSD @ ' + s, item = menuItem;
    const DOWN = 'M4 7l6 4 6-4M4 11l6 4 6-4', UP = 'M4 9l6-4 6 4M4 13l6-4 6 4', hr = () => el('hr');
    const sell = item('Sell ' + n + (above ? ' limit' : ' stop'), () => order(-1, at), 'Alt+Shift+S', DOWN), buy = item('Buy ' + n + (above ? ' stop' : ' limit'), () => order(1, at), 'Alt+Shift+B', UP);
    const ticketAt = item('Order ticket at ' + s + '\u2026', () => { set.tk.type = above === (set.tk.dir > 0) ? 'stop' : 'limit'; showTicket(true); $('tkPrice').value = at.toFixed(2); tkTyped = true; saveSet(); renderTicket(); }, '', 'M5 3h10v14H5zM8 7h4M8 10h4M8 13h2');
    const pos = h && h.d.type === 'pos', openPos = pos && running(h.d) && positionState(h.d) === 'open';
    popup(x, y, [
      item('Reset chart view', newest, 'Alt+R', 'M5 5v4h4M5 9a6 6 0 1 1-1 4'), hr(),
      ...(h ? [
        ...(openPos ? [item('Close this position at ' + price().toFixed(2), () => closeNow(h.d), '', 'M5 5l10 10M15 5L5 15')] : []),
        item(pos ? 'Select this position' : 'Drawing settings\u2026', () => pos ? select(h.d) : drawDialog(h.d)),
        item(pos ? (openPos ? 'Remove without logging' : running(h.d) ? 'Cancel this order' : 'Remove this position') : 'Remove this drawing', () => remove(h.d)), hr()] : []),
      item('Copy price ' + s, () => copy(at.toFixed(2))), item('Add horizontal line at ' + s, () => addLine(at), 'Alt+H', 'M2 10h16'), hr(),
      ...(above ? [sell, buy] : [buy, sell]), ticketAt, hr(),
      item(set.locked ? 'Unlock drawings' : 'Lock drawings', () => setLocked(!set.locked), 'K', 'M4 9h12v8H4zM7 9V6a3 3 0 0 1 6 0v3'), item('Remove all drawings', removeAll),
      item(on.length ? 'Remove ' + on.length + (on.length === 1 ? ' indicator' : ' indicators') : 'Show indicators', () => {
        for (const k of ['ema', 'pivots', 'sessions']) set[k].on = !on.length;
        applyLook(); saveSet(); refresh(); if (on.length) toast('Indicators removed. Right-click again to bring them back.');
      }), hr(),
      item('Chart settings\u2026', lookDialog, '', 'M6 3h8l4 7-4 7H6l-4-7zM10 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6')]);
  }
  function copy(s) {
    const old = () => { const a = el('textarea', { value: s }); document.body.append(a); a.select(); document.execCommand('copy'); a.remove(); };
    (navigator.clipboard ? navigator.clipboard.writeText(s) : Promise.reject()).catch(old).then(() => toast('Copied ' + s, 2000));
  }
  $('chart').addEventListener('contextmenu', e => { e.preventDefault(); if (!drag) openMenu(e.clientX, e.clientY); });
  $('chart').addEventListener('dblclick', e => {
    const p = xy(e);
    if (!inPane(p) || tool || cutting) return;
    const h = ov.hit(p.x, p.y, true);
    if (h) return h.d.type === 'pos' ? select(h.d) : drawDialog(h.d);
    const k = ov.hitIndicator(p.x, p.y);
    if (k) return indDialog(k);
    openMenu(e.clientX, e.clientY);
  });
  window.addEventListener('pointerdown', e => { if (!$('menu').contains(e.target)) closeMenu(); });
  window.addEventListener('blur', closeMenu);
  $('menu').addEventListener('keydown', e => {
    const list = [...$('menu').querySelectorAll('button')], i = list.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { stop(e); list[(i + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length].focus(); }
  });

  /* ---- trade log ---- */
  function renderLog() {
    const s = Core.summary(trades, set.sessions.list), pc = x => x.n ? Math.round(x.wins / x.n * 100) + '%' : '-';
    const cell = (k, v, c) => el('div', {}, el('span', { textContent: k + ' ' }), el('b', { textContent: v, className: c || '' }));
    const col = r => r > 0 ? 'up' : r < 0 ? 'down' : '';
    $('dateHead').textContent = 'Date (' + zone()[2] + ')';
    $('summary').replaceChildren(cell('Trades', s.all.n), cell('Win rate', pc(s.all)), cell('Total', sign(s.all.r) + 'R, ' + usd(s.all.pnl, true), col(s.all.r)),
      ...s.by.map(b => cell(b.name, b.n ? b.n + (b.n === 1 ? ' trade, ' : ' trades, ') + pc(b) + ', ' + sign(b.r) + 'R' : 'no trades', col(b.r))));
    $('logcount').textContent = trades.length ? '' : 'No trades yet. Finished trades are added here on their own.';
    $('btnCsv').disabled = !trades.length;
    $('rows').replaceChildren(...trades.slice().reverse().map(t => el('tr', {},
      el('td', { textContent: stamp(t.fillT) }), el('td', { textContent: t.session }), el('td', { textContent: t.dir > 0 ? 'Long' : 'Short', className: t.dir > 0 ? 'up' : 'down' }), el('td', { textContent: t.lots === undefined ? '' : +t.lots.toFixed(2) }),
      ...['entry', 'sl', 'tp', 'exit'].map(k => el('td', { textContent: t[k].toFixed(2) })),
      el('td', { textContent: sign(t.r) + 'R ' + t.how + (t.unsure ? ' *' : ''), className: col(t.r), title: t.unsure ? 'The stop and another level were touched in the same minute, so this counts as a stop.' : '' }),
      el('td', { textContent: usd(Core.pnl(t), true), className: col(t.r) }),
      el('td', {}, el('input', { value: t.notes, placeholder: 'Add a note', onchange: e => { t.notes = e.target.value; saveTrades(); } })),
      el('td', {}, el('button', { textContent: 'Show', title: 'Go to this trade on the chart', onclick: () => { pause(); goTo(Math.ceil(t.exitT) + tf); } }),
        el('button', { textContent: 'Remove', title: 'Delete this trade from the log', onclick: () => { if (confirm('Remove this trade from the log?')) { trades = trades.filter(x => x !== t); saveTrades(); renderLog(); renderPositions(); } } })))));
  }
  function download(name, text, type) {
    const a = el('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  /* ---- dialogs ---- */
  const dlg = $('dlg');
  function dialog(title, body, buttons, cls) { pause(); closeMenu(); hideTip(); dlg.onkeydown = null; dlg.onclose = null; dlg.className = cls || ''; dlg.replaceChildren(el('h2', { textContent: title }), ...body, el('div', { className: 'end' }, ...(buttons || [el('button', { className: 'main', title: 'Close (Esc)', textContent: 'Done', onclick: () => dlg.close() })]))); if (!dlg.open) dlg.showModal(); dlg.scrollTop = 0; }
  const field = (name, ...c) => el('div', { className: 'f' }, el('label', { textContent: name }), ...c);
  const check = (on, fn) => el('input', { type: 'checkbox', checked: on, onchange: e => fn(e.target.checked) });
  const color = (v, fn) => el('input', { type: 'color', value: v, oninput: e => fn(e.target.value) });
  const pick = (v, list, fn) => { const s = el('select', { onchange: e => fn(e.target.value) }); for (const [a, b] of list) s.append(el('option', { value: a, textContent: b, selected: String(a) === String(v) })); return s; };
  const widthPick = (o, fn) => pick(o.width || 1, [[1, '1 px'], [2, '2 px'], [3, '3 px'], [4, '4 px']], v => { o.width = +v; fn(); });
  const stylePick = (o, fn) => pick(o.style || 'solid', [['solid', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted']], v => { o.style = v; fn(); });

  function goDialog() {
    const w = Core.fmt(clock.to(T)), d = el('input', { type: 'date', value: w.slice(0, 10), min: Core.fmt(M[0][2]).slice(0, 10), max: Core.fmt(END).slice(0, 10) }), t = el('input', { type: 'time', value: w.slice(11) });
    const go = () => { const v = Date.parse(d.value + 'T' + (t.value || '00:00') + ':00Z') / 6e4; if (!isFinite(v)) return; dlg.close(); goTo(clock.from(v), true); };
    dialog('Go to date', [field('Date', d), field('Time, ' + zone()[2], t), el('p', { textContent: 'Candles after this moment stay hidden. Your data runs from ' + Core.fmt(M[0][2]).slice(0, 10) + ' to ' + Core.fmt(END).slice(0, 10) + '.' })],
      [el('button', { textContent: 'Show all candles', title: 'Go to the end of your data, so you can pick any candle with Select start', onclick: () => { dlg.close(); goTo(END); } }), el('span', { className: 'grow' }),
        el('button', { textContent: 'Cancel', title: 'Close (Esc)', onclick: () => dlg.close() }), el('button', { className: 'main', title: 'Start the replay here (Enter)', textContent: 'Start here', onclick: go })]);
    dlg.onkeydown = e => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); go(); } };
    d.focus();
  }
  function indDialog(focus) {
    const E = set.ema, P = set.pivots, S = set.sessions, ch = () => { applyLook(); saveSet(); boxCache.clear(); refresh(); }, reEma = () => { hidePart(false); ema = []; emaFrom(0); pushAll(); if (part) showPart(); ch(); };
    const time = (s, k) => el('input', { type: 'time', value: s[k], onchange: e => { if (e.target.value) { s[k] = e.target.value; ch(); renderLog(); } } });
    const parts = {
      ema: [el('h3', { textContent: 'EMA' }),
        field('Show', check(E.on, v => { E.on = v; ch(); }), 'Length', el('input', { type: 'number', min: 1, max: 1000, value: E.length, onchange: e => { E.length = Math.max(1, Math.min(1000, Math.round(+e.target.value) || 9)); e.target.value = E.length; reEma(); } })),
        field('Line', color(E.color, v => { E.color = v; ch(); }), widthPick(E, ch), stylePick(E, ch))],
      pivots: [el('h3', { textContent: 'Pivot points, traditional' }),
        field('Show', check(P.on, v => { P.on = v; ch(); }), pick(P.type, [['D', 'Daily'], ['W', 'Weekly'], ['M', 'Monthly'], ['A', 'Auto by timeframe']], v => { P.type = v; ch(); })),
        field('Colors', 'P', color(P.colorP, v => { P.colorP = v; ch(); }), 'R', color(P.colorR, v => { P.colorR = v; ch(); }), 'S', color(P.colorS, v => { P.colorS = v; ch(); })),
        field('Line', widthPick(P, ch), stylePick(P, ch)),
        field('Periods back', el('input', { type: 'number', min: 1, max: 200, value: P.back, onchange: e => { P.back = Math.max(1, Math.min(200, Math.round(+e.target.value) || 30)); e.target.value = P.back; ch(); } })),
        el('p', { textContent: 'Daily pivots become weekly on 4H and monthly on 1D, where a day is too narrow to draw.' })],
      sessions: [el('h3', { textContent: 'Session boxes' }),
        field('Show', check(S.on, v => { S.on = v; ch(); }), widthPick(S, ch), stylePick(S, ch)),
        ...S.list.map(s => field(s.name, check(s.on, v => { s.on = v; ch(); }), time(s, 'start'), 'to', time(s, 'end'), color(s.color, v => { s.color = v; ch(); }))),
        el('p', { textContent: 'Set these in New York time. The boxes stay on the same candles in every time zone. They show on 1m to 1H, and the trade log uses them to name the session.' })]
    };
    dialog('Indicators', (focus ? [focus, ...['ema', 'pivots', 'sessions'].filter(k => k !== focus)] : ['ema', 'pivots', 'sessions']).flatMap(k => parts[k]));
  }
  function drawDialog(d) {
    select(d);
    const NAMES = { hline: 'Horizontal line', hray: 'Horizontal ray', trend: 'Trend line', rect: 'Rectangle', fib: 'Fibonacci retracement', text: 'Text label' };
    remember();
    const ch = () => { ov.redraw(); saveDrawings(); }, body = [];
    if (d.type === 'text') body.push(field('Text', el('input', { type: 'text', value: d.text, maxLength: 200, oninput: e => { d.text = e.target.value || ' '; ch(); } })));
    body.push(field('Color', color(d.color, v => { d.color = set.color = v; ch(); saveSet(); })));
    if (d.type !== 'text') body.push(field('Line', widthPick(d, ch), stylePick(d, ch)));
    d.pts.forEach((q, i) => {
      const name = d.pts.length > 1 ? 'Point ' + (i + 1) : 'Price';
      const px = el('input', { type: 'number', step: '0.01', value: q.p.toFixed(2), disabled: set.locked, onchange: e => { if (+e.target.value > 0) { q.p = fix(+e.target.value); ch(); } } });
      const w = Core.fmt(clock.to(q.t), 'T');
      body.push(field(name, px, ...(d.type === 'hline' ? [] : [el('input', { type: 'datetime-local', value: w, disabled: set.locked, onchange: e => { const v = Date.parse(e.target.value + 'Z') / 6e4; if (isFinite(v)) { q.t = clock.from(v); ch(); } } })])));
    });
    dialog(NAMES[d.type], body, [el('button', { textContent: 'Delete', title: 'Remove this drawing', onclick: () => { dlg.close(); remove(d); } }), el('button', { className: 'main', title: 'Close (Esc)', textContent: 'Done', onclick: () => dlg.close() })]);
  }
  function lookDialog() {
    const L = set.look, ch = () => { applyLook(true); saveSet(); ov.redraw(); };
    dialog('Chart settings', [
      field('Candle style', pick(L.style, [['candles', 'Candles'], ['hollow', 'Hollow candles'], ['bars', 'Bars'], ['line', 'Line']], v => { L.style = v; ch(); })),
      field('Colors', 'Up', color(L.up, v => { L.up = v; ch(); }), 'Down', color(L.down, v => { L.down = v; ch(); })),
      field('Background', color(L.bg, v => { L.bg = v; ch(); })),
      field('Grid', check(L.grid, v => { L.grid = v; ch(); }), color(L.gridColor, v => { L.gridColor = v; ch(); })),
      el('button', { textContent: 'Back to the original look', title: 'Reset colors, grid and candle style', onclick: () => { const th = THEMES[set.theme] || THEMES.dark; Object.assign(L, DEFAULTS.look, { bg: th.bg, gridColor: th.grid }); ch(); lookDialog(); } })
    ]);
  }
  function moreDialog() {
    const R = set.risk, ch = () => { saveSet(); refresh(); };
    const num = (v, fn) => el('input', { type: 'number', min: 0, step: 'any', value: v, onchange: e => { fn(Math.max(0, +e.target.value || 0)); ch(); } });
    const file = el('input', { type: 'file', accept: '.json', hidden: true, onchange: async e => {
      try {
        const b = JSON.parse(await e.target.files[0].text());
        if ((b.app !== 'bullion-replay' && b.app !== 'bee-trading-point') || !Array.isArray(b.drawings) || !Array.isArray(b.trades)) throw 0;
        if (!confirm('Replace your current drawings, trades and settings with this backup?')) return;
        clearTimeout(viewTimer); leaving = true;
        await Promise.all([Save.put('drawings', b.drawings), Save.put('trades', b.trades), Save.put('settings', b.settings), Save.put('view', b.view)]);
        location.reload();
      } catch (x) { toast('That file is not a Bee Trading Point backup.'); dlg.close(); }
    } });
    dialog('Settings', [
      el('h3', { textContent: 'Account' }),
      field('Starting balance ($)', num(R.account, v => R.account = v)),
      field('$ per point per lot', num(R.point, v => R.point = v || 100), el('span', { className: 'dim', textContent: 'A point is a $1 move in gold. A standard lot is 100 oz, so $100.' })),
      el('h3', { textContent: 'Appearance' }),
      field('Theme', pick(set.theme, [['dark', 'Dark'], ['light', 'Light']], v => setTheme(v))),
      field('Time zone', pick(set.zone, ZONES.map(z => [z[0], z[2]]), v => setZone(v))),
      field('Clock', pick(set.h12 ? 12 : 24, [[24, '24-hour'], [12, '12-hour']], v => setH12(v === '12'))),
      el('h3', { textContent: 'Position tool' }),
      field('Risk per trade', num(R.value, v => R.value = v), pick(R.mode, [['%', '% of balance'], ['$', 'dollars']], v => { R.mode = v; ch(); })),
      el('p', { textContent: 'The long and short tools size themselves from this. The Buy and Sell buttons use the lot size beside them.' }),
      el('h3', { textContent: 'Replay' }),
      field('Pause', check(set.pauseOnClose, v => { set.pauseOnClose = v; ch(); }), 'when a trade closes'),
      el('h3', { textContent: 'Your work' }),
      el('p', { textContent: 'Drawings, trades and settings are saved in this browser. A backup file also lets you move them to another computer.' }),
      el('div', { className: 'f' }, el('button', { textContent: 'Save backup', title: 'Download everything as one file', onclick: () => download('bee-trading-point-backup.json', JSON.stringify({ app: 'bee-trading-point', drawings, trades, settings: set, view: { T, tf, run } }), 'application/json') }),
        el('button', { textContent: 'Load backup', title: 'Replace your work with a backup file', onclick: () => file.click() }), file,
        el('button', { textContent: 'Chart look', title: 'Colors, grid and candle style', onclick: lookDialog })),
      el('div', { className: 'f' }, el('button', { className: 'danger', textContent: 'Reset account', title: 'Delete the trade history and open positions; keep drawings and settings', onclick: resetAccount }),
        el('button', { className: 'danger', textContent: 'Erase everything', title: 'Delete drawings, trades and settings and start fresh', onclick: eraseAll }),
        el('button', { textContent: 'Show the welcome again', onclick: welcome })),
      el('h3', { textContent: 'Licenses' }),
      el('p', {}, 'Charts are drawn with an open-source library, whose license requires this notice: TradingView Lightweight Charts\u2122, Copyright (c) 2025 TradingView, Inc. ', el('a', { href: 'https://www.tradingview.com/', target: '_blank', rel: 'noopener', textContent: 'https://www.tradingview.com/' }), ' Apache License 2.0. This app is not affiliated with them.'),
      el('p', { textContent: 'Dark neutral colors: from the REA website theme by morluto, MIT License. Prices: histdata.com, ' + M[0][0] + ' to ' + M[M.length - 1][0] + '.' })
    ]);
  }
  function resetAccount() {
    const open = drawings.filter(running).length;
    if (!confirm('Reset the account to ' + usd(set.risk.account) + '?\n\nThis deletes the ' + trades.length + (trades.length === 1 ? ' trade' : ' trades') + ' in your history' + (open ? ' and ' + open + ' open positions and orders' : '') + '. Drawings and settings stay. Save a backup first if you may want them back.')) return;
    trades = []; drawings = drawings.filter(d => d.type !== 'pos'); undo.length = redo.length = 0; showUndo(); select(null);
    saveTrades(); saveDrawings(); renderLog(); posShape = ''; refresh(); dlg.close();
    toast('The account is back to ' + usd(set.risk.account) + '.');
  }
  async function eraseAll() {
    if (!confirm('Erase everything?\n\nDrawings, trades, settings and your place in the replay are deleted from this browser. This cannot be undone unless you saved a backup.')) return;
    clearTimeout(viewTimer); leaving = true;
    await Promise.all(['drawings', 'trades', 'settings', 'view'].map(k => guard(Save.put(k, null))));
    location.reload();
  }
  function welcome() {
    const li = (b, t) => el('li', {}, el('b', { textContent: b + ' ' }), t);
    dialog('Welcome to Bee Trading Point', [el('div', { className: 'welcome' },
      el('p', { textContent: 'Practice trading gold on real past prices. Candles after your start stay hidden until you reveal them, so you trade without knowing what comes next.' }),
      el('ol', {}, li('Pick a start.', 'Random, Select start, or Go to date.'), li('Reveal candles.', 'Press Play, or step forward one candle at a time.'),
        li('Trade.', 'Buy or Sell on the chart, or open the order ticket for limit and stop orders. Drag the red and green lines to move your stop and target.'),
        li('Review.', 'Performance shows your win rate, profit factor, drawdown and equity curve.')),
      el('p', { textContent: 'No account to create. Your drawings, trades and settings stay in this browser.' }))],
      [el('button', { textContent: 'Look around first', onclick: () => dlg.close() }), el('button', { className: 'main', textContent: 'Start at a random date', onclick: () => { dlg.close(); randomStart(); } })]);
    set.seen = true; saveSet();
  }

  /* ---- performance ---- */
  function statsDialog() {
    const z = Core.stats(trades, set.risk.account), S = Core.summary(trades, set.sessions.list), pc = x => x.n ? Math.round(x.wins / x.n * 100) + '%' : '-';
    const kpi = (k, v, c, sub) => el('div', { className: 'kpi' }, el('span', { textContent: k }), el('b', { textContent: v, className: c || '' }), el('small', { textContent: sub || '\u00a0' }));
    const body = [];
    if (!z.n) body.push(el('p', { textContent: 'No finished trades yet. A trade shows up here as soon as it closes: at its stop, at its target, or when you close it.' }));
    body.push(el('div', { className: 'kpis' },
      kpi('Net P&L', usd(z.net, true), pnlClass(z.net), sign(z.netPct) + '% of ' + usd(set.risk.account)),
      kpi('Win rate', z.n ? z.winRate.toFixed(1) + '%' : '-', '', z.wins + ' won, ' + z.losses + ' lost' + (z.flat ? ', ' + z.flat + ' even' : '')),
      kpi('Profit factor', z.pf === Infinity ? 'No losses' : z.n ? z.pf.toFixed(2) : '-', '', 'Money won divided by money lost'),
      kpi('Max drawdown', z.maxDD ? usd(-z.maxDD) : '$0.00', z.maxDD ? 'down' : '', z.maxDDPct.toFixed(2) + '% below the high'),
      kpi('Average result', z.n ? sign(z.avgR) + 'R' : '-', pnlClass(z.avgR), 'Per trade, in multiples of the risk'),
      kpi('Average R:R', z.rrN ? '1 : ' + z.avgRR.toFixed(2) : '-', '', 'Target against stop, as placed'),
      kpi('Total trades', String(z.n), '', 'Long ' + z.long.n + ', short ' + z.short.n),
      kpi('Average win', z.wins ? usd(z.avgWin, true) : '-', z.wins ? 'up' : '', z.wins ? 'Longest run ' + z.winRun + (z.winRun === 1 ? ' win' : ' wins') : ''),
      kpi('Average loss', z.losses ? usd(-z.avgLoss) : '-', z.losses ? 'down' : '', z.losses ? 'Longest run ' + z.lossRun + (z.lossRun === 1 ? ' loss' : ' losses') : '')));
    const box = el('div', { className: 'eq' }, el('canvas', { role: 'img', ariaLabel: 'Equity after each trade' }), el('div', { className: 'eqtip', hidden: true }));
    body.push(el('h3', { textContent: 'Equity after each trade' }), box);
    const table = (head, rows) => el('table', {}, el('thead', {}, el('tr', {}, ...head.map(h => el('th', { textContent: h })))), el('tbody', {}, ...rows.map(r => el('tr', {}, ...r.map(([v, c]) => el('td', { textContent: v, className: c || '' }))))));
    const line = (name, x) => [[name], [String(x.n)], [pc(x)], [x.n ? sign(x.r) + 'R' : '-', pnlClass(x.r)], [x.n ? usd(x.pnl, true) : '-', pnlClass(x.pnl)]];
    body.push(el('div', { className: 'cols' },
      el('div', {}, el('h3', { textContent: 'By session' }), table(['Session', 'Trades', 'Win rate', 'Result', 'P&L'], S.by.map(b => line(b.name, b)))),
      el('div', {}, el('h3', { textContent: 'Long and short' }), table(['Side', 'Trades', 'Win rate', 'Result', 'P&L'], [line('Long', z.long), line('Short', z.short)]))));
    if (z.n) {
      const last = trades.slice(-8).reverse();
      body.push(el('h3', { textContent: 'Latest trades' }), table(['Opened (' + zone()[2] + ')', 'Side', 'Session', 'Result', 'P&L'], last.map(t => [[stamp(t.fillT)], [t.dir > 0 ? 'Long' : 'Short', t.dir > 0 ? 'up' : 'down'], [t.session], [sign(t.r) + 'R ' + t.how, pnlClass(t.r)], [usd(Core.pnl(t), true), pnlClass(Core.pnl(t))]])));
      body.push(el('p', { textContent: 'Best trade ' + usd(Core.pnl(z.best), true) + ', worst ' + usd(Core.pnl(z.worst), true) + '. Spread and commission are not included.' }));
    }
    dialog('Performance', body, [el('button', { textContent: 'Full history', title: 'Every trade, with notes and CSV export', onclick: () => { dlg.close(); showPanel('log'); } }), el('button', { className: 'main', textContent: 'Done', onclick: () => dlg.close() })], 'big');
    const draw = hover => drawEquity(box, z.curve, set.risk.account, hover);
    requestAnimationFrame(() => draw(-1));
    const cv = box.firstChild, at = e => { const r = cv.getBoundingClientRect(), n = z.curve.length; return n < 2 ? 0 : Math.max(0, Math.min(n - 1, Math.round((e.clientX - r.left - 64) / (r.width - 78) * (n - 1)))); };
    cv.onpointermove = cv.onpointerdown = e => draw(at(e));
    cv.onpointerleave = () => draw(-1);
    const rs = () => draw(-1); window.addEventListener('resize', rs); dlg.onclose = () => window.removeEventListener('resize', rs);
  }
  /* One line, one axis: equity in dollars against trade number, with the starting balance dashed. */
  function drawEquity(box, curve, start, hover) {
    const c = box.firstChild, tip = box.lastChild, W = box.clientWidth, H = box.clientHeight, dpr = devicePixelRatio || 1;
    if (!W || !H) return;
    c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
    const g = c.getContext('2d'), cs = getComputedStyle(document.documentElement), col = k => cs.getPropertyValue(k).trim();
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const L = 64, R = 14, top = 14, B = 24, n = curve.length;
    let lo = Math.min(...curve), hi = Math.max(...curve);
    if (hi - lo < 2) { hi += 50; lo -= 50; }
    const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
    const X = i => L + (n < 2 ? 0 : i / (n - 1) * (W - L - R)), Y = v => top + (hi - v) / (hi - lo) * (H - top - B);
    const money = v => '$' + Math.round(v).toLocaleString('en-US');
    g.font = '11px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif'; g.lineWidth = 1;
    for (let k = 0; k <= 3; k++) {
      const v = lo + pad + (hi - lo - 2 * pad) * k / 3, y = Math.round(Y(v)) + 0.5;
      g.strokeStyle = col('--line'); g.beginPath(); g.moveTo(L, y); g.lineTo(W - R, y); g.stroke();
      g.fillStyle = col('--dim'); g.textAlign = 'right'; g.textBaseline = 'middle'; g.fillText(money(v), L - 8, y);
    }
    g.textBaseline = 'alphabetic'; g.textAlign = 'left'; g.fillText('Start', L, H - 7); g.textAlign = 'right'; if (n > 1) g.fillText('Trade ' + (n - 1), W - R, H - 7);
    g.setLineDash([4, 4]); g.strokeStyle = col('--dim'); g.beginPath(); g.moveTo(L, Y(start)); g.lineTo(W - R, Y(start)); g.stroke(); g.setLineDash([]);
    if (n > 1) {
      g.beginPath(); curve.forEach((v, i) => i ? g.lineTo(X(i), Y(v)) : g.moveTo(X(i), Y(v)));
      g.strokeStyle = col('--gold'); g.lineWidth = 2; g.lineJoin = 'round'; g.stroke();
      g.lineTo(X(n - 1), H - B); g.lineTo(X(0), H - B); g.closePath(); g.fillStyle = 'rgba(245,184,46,.12)'; g.fill();
    }
    tip.hidden = hover < 0 || n < 2;
    if (tip.hidden) return;
    const x = X(hover), y = Y(curve[hover]);
    g.strokeStyle = col('--dim'); g.lineWidth = 1; g.beginPath(); g.moveTo(x, top); g.lineTo(x, H - B); g.stroke();
    g.fillStyle = col('--gold'); g.strokeStyle = col('--bg'); g.lineWidth = 2; g.beginPath(); g.arc(x, y, 4.5, 0, 7); g.fill(); g.stroke();
    const t = trades[hover - 1];
    tip.replaceChildren(el('b', { textContent: hover ? 'Trade ' + hover : 'Start' }), el('br'), 'Equity ' + usd(curve[hover]), ...(t ? [el('br'), usd(Core.pnl(t), true) + ', ' + sign(t.r) + 'R'] : []));
    tip.style.left = Math.min(W - tip.offsetWidth - 6, Math.max(6, x + 10)) + 'px'; tip.style.top = Math.max(6, Math.min(H - tip.offsetHeight - 6, y - tip.offsetHeight - 8)) + 'px';
  }

  function helpDialog() {
    const dl = el('dl');
    for (const [k, v] of [['Right / Left arrow', 'Forward or back one candle'], ['Shift + Right arrow', 'Forward one minute'], ['Space', 'Play or pause'], ['- / +', 'Slower or faster'], ['L', 'Live mode'],
      ['S', 'Select the start candle'], ['Shift + R', 'Random start'], ['R', 'Restart this replay'], ['G', 'Go to a date'], ['1 5 15 30 60 240 or D, then Enter', 'Change timeframe'],
      ['Shift + B / Shift + S', 'Buy or sell now'], ['Alt + Shift + B / S', 'Buy or sell order at the cursor price'], ['O', 'Order ticket'],
      ['Alt + H, J, T, N', 'Horizontal line, ray, trend line, text'], ['Alt + Shift + R', 'Rectangle'], ['Alt + F', 'Fibonacci retracement'], ['Alt + L / Alt + K', 'Long or short position tool'], ['M / K', 'Magnet / lock drawings'],
      ['A', 'Auto-fit the price scale'], ['Alt + R', 'Reset the chart view'], ['F', 'Full screen'],
      ['I, P, T', 'Indicators, positions, trade history'], ['Shift + D', 'Performance'], [', / ?', 'Settings / this list'], ['Delete', 'Remove the selected drawing'],
      ['Cmd or Ctrl + Z', 'Undo'], ['Cmd or Ctrl + Shift + Z', 'Redo'], ['Esc', 'Cancel the tool or deselect']]) dl.append(el('dt', {}, el('kbd', { textContent: k })), el('dd', { textContent: v }));
    dialog('Shortcuts and help', [el('h3', { textContent: 'On a phone or tablet' }),
      el('p', { textContent: 'Drag to scroll and pinch to zoom. Tap a line or a position to select it, then drag it. Long-press the chart for the menu with limit and stop orders. Turn the phone sideways for a bigger chart.' }),
      el('h3', { textContent: 'Keyboard' }), dl, el('h3', { textContent: 'How trades are filled' }),
      el('p', { textContent: 'Buy and Sell use the same price, because the data has no spread. Stops and targets are checked on 1-minute bars whatever timeframe you view. If one minute touches both, it counts as a stop and is marked with *. If price opens past your stop after a gap, the exit is that opening price, so the loss can be more than 1R. Commission is not included.' }),
      el('h3', { textContent: 'About Live mode' }),
      el('p', { textContent: 'The files hold one open, high, low and close per minute, not every price change. Live mode plays an invented path between those four real prices, so movement inside a minute is for practice only. On 5m and above, everything older than the current minute is real.' }),
      el('h3', { textContent: 'Stepping back' }),
      el('p', { textContent: 'Fills and results from the candle you remove are undone, and the trade leaves the log until it happens again. Trades from before your last jump to a new date stay logged.' })]);
  }

  /* ---- controls ---- */
  for (const [n, name] of TFS) { const b = el('button', { textContent: name, title: name + ' candles (type ' + (n === 1440 ? 'D' : n) + ', then Enter)', onclick: () => setTf(n) }); b.dataset.tf = n; $('tfs').append(b); }
  for (let i = -5; i <= 5; i++) $('paces').append(el('option', { value: i }));
  for (const [id, , name] of ZONES) $('zone').append(el('option', { value: id, textContent: name }));
  $('pace').oninput = e => setPace(+e.target.value); $('pace').onchange = e => e.target.blur();
  $('btnLive').onclick = () => setLive(!set.live);
  const reZone = () => { saveSet(); $('btnHour').textContent = set.h12 ? '12h' : '24h'; renderLog(); posShape = ''; $('props').dataset.id = ''; };
  const setZone = v => job(async () => { set.zone = v; useZone(); reZone(); await build(following() ? 'newest' : place0()); }).then(ok => { $('zone').value = set.zone; return ok; });
  $('zone').onchange = e => { const v = e.target.value; e.target.blur(); setZone(v); };
  function setH12(on) { set.h12 = on; reZone(); chart.applyOptions({ localization: { timeFormatter: s => DAYN[new Date(s * 1000).getUTCDay()] + ' ' + (tf === 1440 ? Core.fmt(s / 60).slice(0, 10) : wallStamp(s / 60)) } }); ts.applyOptions({ tickMarkFormatter: (s, type) => type >= 3 ? hhmm(s / 60) : null }); refresh(); }
  $('btnHour').onclick = () => setH12(!set.h12);
  $('btnGo').onclick = goDialog; $('btnInd').onclick = () => indDialog(); $('btnMore').onclick = moreDialog; $('btnHelp').onclick = helpDialog; $('btnUndo').onclick = undoLast; $('btnRedo').onclick = redoLast;
  $('btnStep').onclick = () => { pause(); step(); }; $('btnBack').onclick = () => { pause(); back(); }; $('btnPlay').onclick = play;
  $('btnSell').onclick = () => order(-1); $('btnBuy').onclick = () => order(1);
  $('lotDown').onclick = () => lotStep(false); $('lotUp').onclick = () => lotStep(true); $('lots').onchange = e => { setLots(e.target.value.replace(',', '.')); e.target.blur(); };
  $('lots').onkeydown = e => { if (e.key === 'Enter') e.target.blur(); };
  const newest = () => { chart.priceScale('right').applyOptions({ autoScale: true }); autoBtn(); if (attached() && !full && !stale) { ts.applyOptions({ barSpacing: 8 }); ts.scrollToPosition(14, false); } else job(() => { win = null; full = false; return build('newest'); }); };
  $('btnView').onclick = newest;
  const pickStart = () => { const on = !cutting; noTool(); cutting = on; $('btnCut').classList.toggle('on', on); hint(on ? 'Click the candle to start from. Everything after it will be hidden. Esc cancels.' : ''); };
  $('btnCut').onclick = pickStart;
  $('btnLog').onclick = () => tab('log'); $('btnPos').onclick = () => tab('pos'); $('btnOrd').onclick = () => tab('ord');
  $('btnFold').onclick = () => showPanel(set.panel ? '' : set.lastTab || 'pos');
  $('btnCloseAll').onclick = closeAll;
  $('btnTicket').onclick = $('btnTk').onclick = () => showTicket($('ticket').hidden);
  $('btnStats').onclick = statsDialog;
  $('btnRandom').onclick = randomStart; $('btnRestart').onclick = restart;
  $('btnTheme').onclick = () => setTheme(set.theme === 'light' ? 'dark' : 'light');
  $('btnFull').onclick = fullscreen;
  $('btnDraw').onclick = () => { set.tools = document.body.classList.contains('notools'); saveSet(); applyTools(); };
  $('btnMenu').onclick = e => { const r = e.currentTarget.getBoundingClientRect(); moreMenu(r.right, r.bottom + 4); };

  /* ---- price scale: auto-fit, or set by dragging the axis ---- */
  const autoBtn = () => $('btnAuto').classList.toggle('on', !!chart.priceScale('right').options().autoScale);
  $('btnAuto').onclick = () => { chart.priceScale('right').applyOptions({ autoScale: !chart.priceScale('right').options().autoScale }); autoBtn(); };
  $('chart').addEventListener('pointerup', () => setTimeout(autoBtn));
  $('chart').addEventListener('dblclick', () => setTimeout(autoBtn));
  $('chart').addEventListener('wheel', () => { clearTimeout(autoBtn.t); autoBtn.t = setTimeout(autoBtn, 120); }, { passive: true });

  /* ---- layout ---- */
  function applyTools() {
    const on = set.tools === null ? !phone() : set.tools;
    document.body.classList.toggle('notools', !on); $('btnDraw').classList.toggle('on', on);
  }
  function fullscreen() {
    const d = document, r = d.documentElement;
    if (d.fullscreenElement || d.webkitFullscreenElement) return (d.exitFullscreen || d.webkitExitFullscreen).call(d);
    if (document.body.classList.contains('zen')) return zen(false);
    const f = r.requestFullscreen || r.webkitRequestFullscreen, p = f && f.call(r);
    if (!f) zen(true); else if (p && p.catch) p.catch(() => zen(true));
  }
  /* where the page cannot go full screen (iPhone), hide everything but the chart and its controls */
  function zen(on) {
    document.body.classList.toggle('zen', on); $('btnFull').classList.toggle('on', on);
    if (on) { showTicket(false); toast('Focus mode: the panel and tools are hidden. Use Full screen again to bring them back.', 3500); }
  }
  for (const k of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(k, () => $('btnFull').classList.toggle('on', !!(document.fullscreenElement || document.webkitFullscreenElement)));
  let wasPhone = null;
  window.addEventListener('resize', () => {
    const p = phone();
    if (p !== wasPhone) { wasPhone = p; applyTools(); if (p && !$('ticket').hidden) showTicket(false); }
    sheet(); closeMenu(); hideTip();
  });

  /* ---- replay start points ---- */
  async function randomStart() {
    if (busy) return;
    pause();
    // any minute from a month after the data begins to a week before it ends; a month with more bars is more likely
    const lo = M[0][2] + 30 * 1440, hi = END - 7 * 1440, ok = [];
    M.forEach((m, i) => { if (m[3] > lo && m[2] < hi && m[1] > 1000) ok.push(i); });
    let r = Math.random() * ok.reduce((a, i) => a + M[i][1], 0), i = ok[ok.length - 1];
    for (const k of ok) if ((r -= M[k][1]) < 0) { i = k; break; }
    let m;
    try { m = await GOLD.load(i); } catch (e) { return toast('Could not load data: ' + e.message); }
    const t = Math.max(lo, Math.min(hi, m.t[Math.floor(Math.random() * m.n)]));
    if (await goTo(t, true)) toast('Random start: ' + DAYN[new Date(clock.to(T) * 6e4).getUTCDay()] + ' ' + stamp(T) + '. Everything after it is hidden.', 4000);
  }
  function restart() {
    if (busy) return;
    if (startT === null) return toast('Pick a start first: Select start, Random or Go to date.');
    pause();
    const mine = drawings.filter(d => running(d) && d.placed >= startT);
    if (mine.length && !confirm('Restarting removes ' + mine.length + (mine.length === 1 ? ' open position or order' : ' open positions and orders') + ' from this replay. Finished trades stay in your history. Restart?')) return;
    if (mine.length) { remember(); drawings = drawings.filter(d => !mine.includes(d)); select(null); saveDrawings(); }
    goTo(startT, true).then(ok => { if (ok) toast('Back to the start of this replay: ' + stamp(startT) + '.', 2500); });
  }

  /* ---- menus ---- */
  const menuItem = (text, fn, key, path) => {
    const b = el('button', { onclick: () => { closeMenu(); fn(); } }, path ? icon(path) : el('i'), text); b.setAttribute('role', 'menuitem');
    if (key) b.append(el('kbd', { textContent: keys(key) }));
    return b;
  };
  function popup(x, y, kids, right) {
    const menu = $('menu');
    menu.replaceChildren(...kids); menu.hidden = false;
    const left = right ? x - menu.offsetWidth : x;
    menu.style.left = Math.max(4, Math.min(left, innerWidth - menu.offsetWidth - 6)) + 'px'; menu.style.top = Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 6)) + 'px';
    menu.querySelector('button').focus({ preventScroll: true });
  }
  function moreMenu(x, y) {
    noTool(); hideTip();
    popup(x, y, [
      menuItem('Order ticket', () => showTicket(true), 'O', 'M5 3h10v14H5zM8 7h4M8 10h4M8 13h2'),
      menuItem('Performance', statsDialog, 'Shift+D', 'M4 16V10M9 16V5M14 16v-8M2 17h16'),
      menuItem('Indicators', () => indDialog(), 'I', 'M2 14l5-5 4 3 7-7'), el('hr'),
      menuItem('Redo', redoLast, 'Cmd+Shift+Z', 'M13 5l4 4-4 4M17 9H8a4 4 0 0 0 0 8h3'),
      menuItem('Restart this replay', restart, 'R', 'M4 4v5h5M4.6 9a6 6 0 1 1 1.6 5.6'),
      menuItem('Select start candle', pickStart, 'S', 'M10 3v14M6 7l-4 3 4 3'),
      menuItem('Random start', randomStart, 'Shift+R', 'M3 6h3l8 8h3M3 14h3l8-8h3'),
      menuItem('Go to date', goDialog, 'G', 'M3 5h14v12H3zM3 9h14M7 3v4M13 3v4'),
      menuItem('Scroll to the newest candle', newest, 'Alt+R', 'M4 10h10M10 6l4 4-4 4M17 4v12'), el('hr'),
      menuItem(set.theme === 'light' ? 'Dark theme' : 'Light theme', () => setTheme(set.theme === 'light' ? 'dark' : 'light'), '', 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14v14'),
      menuItem(document.body.classList.contains('zen') || document.fullscreenElement ? 'Leave full screen' : 'Full screen', fullscreen, 'F', 'M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4'),
      menuItem('Settings', moreDialog, ',', 'M6 3h8l4 7-4 7H6l-4-7zM10 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6'),
      menuItem('Shortcuts and help', helpDialog, '?', 'M7.5 7.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7M10 14.5v.5')
    ], true);
  }

  /* ---- tooltips: the button's own title, shown sooner and styled like the app ---- */
  let tipT = 0, tipEl = null, tipFor = null;
  function hideTip() {
    clearTimeout(tipT); tipT = 0; $('tip').hidden = true; tipFor = null;
    if (tipEl) { if (!tipEl.title) tipEl.title = tipEl.dataset.tip; tipEl = null; }
  }
  document.addEventListener('pointerover', e => {
    if (e.pointerType !== 'mouse') return;
    const b = e.target.closest && e.target.closest('[title]:not(#chart *), [data-tip]');
    if (b === tipFor) return;
    hideTip();
    if (!b || b.closest('#menu, dialog')) return;
    tipFor = b;
    tipT = setTimeout(() => {
      const text = b.title || b.dataset.tip; if (!text) return;
      tipEl = b; b.dataset.tip = text; b.title = '';
      const t = $('tip'); t.textContent = text; t.hidden = false;
      const r = b.getBoundingClientRect(), w = t.offsetWidth, h = t.offsetHeight;
      let x = r.left + r.width / 2 - w / 2, y = r.bottom + 6;
      if (b.closest('#tools')) { x = r.right + 8; y = r.top + r.height / 2 - h / 2; }
      else if (b.closest('#replay, #panel, #order')) y = r.top - h - 6;
      if (y + h > innerHeight - 4) y = r.top - h - 6;
      t.style.left = Math.max(4, Math.min(innerWidth - w - 4, x)) + 'px'; t.style.top = Math.max(4, y) + 'px';
    }, 400);
  });
  document.addEventListener('pointerout', e => { if (!e.relatedTarget) hideTip(); });
  document.addEventListener('pointerdown', hideTip, true);
  document.addEventListener('keydown', hideTip, true);
  $('btnCsv').onclick = () => download('gold-trades.csv', '\ufeff' + Core.csv(trades, t => stamp(t), zone()[2]), 'text/csv');

  let typed = '', typedTimer = 0;
  function typeTf(ch) {
    typed = ch === 'd' ? 'D' : (typed + ch).slice(-4);
    hint('Timeframe: ' + typed + '  (Enter to apply)'); clearTimeout(typedTimer);
    typedTimer = setTimeout(() => { typed = ''; hint(); }, 2500);
  }
  const atCursor = dir => mouse ? order(dir, point(mouse).p) : toast('Point at a price on the chart first.');
  window.addEventListener('keydown', e => {
    if (dlg.open || (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== 'range')) return;
    const k = e.key, act = fn => { e.preventDefault(); fn(); };
    if (!$('menu').hidden) { if (k === 'Escape') act(closeMenu); if (k === 'Escape' || k === 'Enter' || k === ' ' || k === 'Tab') return; closeMenu(); }
    if ((e.metaKey || e.ctrlKey) && e.code === 'KeyZ') return act(e.shiftKey ? redoLast : undoLast);
    if ((e.metaKey || e.ctrlKey) && e.code === 'KeyY') return act(redoLast);
    if (e.metaKey || e.ctrlKey) return;
    if (e.altKey) { // e.code, because Option changes the typed letter on a Mac
      const c = e.code.slice(3), sh = { R: () => setTool('rect'), S: () => atCursor(-1), B: () => atCursor(1) }, un = { H: () => setTool('hline'), J: () => setTool('hray'), T: () => setTool('trend'), F: () => setTool('fib'), N: () => setTool('text'), L: () => setTool('long'), K: () => setTool('short'), R: newest };
      const fn = (e.shiftKey ? sh : un)[c];
      if (fn) act(fn);
      return;
    }
    if (e.shiftKey && e.code === 'KeyB') return act(() => { if (!e.repeat) order(1); });
    if (e.shiftKey && e.code === 'KeyS') return act(() => { if (!e.repeat) order(-1); });
    if (e.shiftKey && e.code === 'KeyR') return act(() => { if (!e.repeat) randomStart(); });
    if (e.shiftKey && e.code === 'KeyD') return act(() => { if (!e.repeat) statsDialog(); });
    const plain = { g: goDialog, s: pickStart, l: () => setLive(!set.live), i: () => indDialog(), p: () => $('btnPos').click(), t: () => $('btnLog').click(), m: () => mag.click(), k: () => setLocked(!set.locked), ',': moreDialog, '?': helpDialog, r: restart, o: () => showTicket($('ticket').hidden), f: fullscreen, a: () => $('btnAuto').click(), '-': () => setPace(set.pace - 1), '+': () => setPace(set.pace + 1), '=': () => setPace(set.pace + 1) };
    if (k === 'ArrowRight') act(() => { pause(); step(e.shiftKey ? 1 : 0); });
    else if (k === 'ArrowLeft') act(() => { pause(); back(); });
    else if (k === ' ') act(() => { if (!e.repeat) { if (document.activeElement) document.activeElement.blur(); play(); } });
    else if (k === 'Escape') { noTool(); select(null); typed = ''; if (phone() && !$('ticket').hidden) showTicket(false); }
    else if ((k === 'Delete' || k === 'Backspace') && selected) act(() => remove(selected));
    else if (/^\d$/.test(k) || k === 'd' || k === 'D') typeTf(k.toLowerCase());
    else if (k === 'Enter' && typed) act(() => { const n = typed === 'D' ? 1440 : +typed; typed = ''; hint(); TFS.some(x => x[0] === n) ? setTf(n) : toast('Timeframes: 1, 5, 15, 30, 60, 240 and D.'); });
    else if (plain[k.toLowerCase()] && !e.repeat) act(plain[k.toLowerCase()]);
  });
  // a clicked button must not keep the keyboard, or Space would press it again
  document.addEventListener('click', e => { const b = e.target.closest && e.target.closest('button'); if (b && e.detail && !dlg.contains(b) && document.activeElement === b) b.blur(); });

  /* ---- start ---- */
  function merge(a, b) { // saved settings over defaults, so new settings get a value
    for (const k in b) if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a[k]) merge(a[k], b[k]); else if (k in a) a[k] = b[k];
    return a;
  }
  /* Work saved by the first version of the app */
  function upgrade(s) {
    if (s && !s.v) {
      if (set.risk.account === 10000) set.risk.account = DEFAULTS.risk.account;
      if (set.color === '#d9a441') set.color = DEFAULTS.color;
      set.panel = s.logOpen ? 'log' : ''; set.v = 2;
    }
    for (const d of drawings) if (d.type === 'pos') {
      if (d.fillT !== undefined && d.fillK === undefined) d.fillK = d.market ? d.fillT : d.fillT + 1;
      if (d.exitT !== undefined && d.exitK === undefined) d.exitK = d.how === 'Manual' ? d.exitT : d.exitT + 1;
      if (d.fillT !== undefined && d.lots === undefined && d.risk) d.lots = d.risk$ / (d.risk * 100);
      if (running(d) && d.fillK > T && d.fillK < T + 1) d.fillK = d.fillT = T; // closed in the middle of a Live minute
      if (running(d) && d.placed > T && d.placed < T + 1) d.placed = T;
    }
  }
  (async () => {
    try {
      await Save.open();
      const [s, d, t, v] = await Promise.all(['settings', 'drawings', 'trades', 'view'].map(Save.get));
      if (s) merge(set, s);
      if (d) drawings = d;
      if (t) trades = t;
      if (v) { T = Math.min(END, v.T); if (TFS.some(x => x[0] === v.tf)) tf = v.tf; run = v.run || run; startT = v.start || null; }
      upgrade(s);
    } catch (e) { guard(Promise.reject(e)); }
    try { h1 = await GOLD.script('hourly'); } catch (e) { return fatal('The price data is incomplete: ' + e.message + '.\n\nRun "Update data.command" again.'); }
    if (!ZONES.some(z => z[0] === set.zone)) set.zone = 'ny';
    useZone(); $('zone').value = set.zone; reZone(); applyTheme(); applyLook(); showPace(); setLots(set.lots);
    mag.classList.toggle('on', set.magnet); lockBtn.classList.toggle('on', set.locked);
    sizePanel(set.panelH); sizeTicket(set.ticketW); wasPhone = phone(); applyTools(); showUndo();
    markTf(); setTool(null); showPanel(set.panel); renderLog();
    await job(() => build('newest'));
    showTicket(!!set.ticket && !phone()); autoBtn();
    document.body.dataset.ready = '1';
    if (!set.seen) welcome();
  })();
  /* for tests and the browser console */
  window.App = { state: () => ({ T, now: now(), tf, win, full, stale, n: bars.length, bars, ema, drawings, trades, busy, set, live, part, price: price(), balance: balance() }), step, back, goTo, setTf, ov, chart, sessionBox, periods, pivotType, playing: () => playing, warp: ms => { if (live) live.since -= ms; }, randomStart, restart, startT: () => startT, stats: () => Core.stats(trades, set.risk.account) };
})();
