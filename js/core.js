/* Pure logic: data decoding, candle building, pivots, trade simulation.
   No DOM here, so it can be tested on its own.
   Time is minutes since 1970 on the New York wall clock. Raw prices are integers in 0.001. */
(function (root) {
  'use strict';
  const DAY = 1440, OPEN = 1080; // the trading day opens at 18:00

  function decode(b64, n) {
    const s = atob(b64), m = { n, t: new Int32Array(n), o: new Int32Array(n), h: new Int32Array(n), l: new Int32Array(n), c: new Int32Array(n) };
    let p = 0, t = 0, c = 0;
    const uv = () => { let r = 0, k = 1, b; do { b = s.charCodeAt(p++); r += (b & 127) * k; k *= 128; } while (b > 127); return r; };
    const sv = () => { const v = uv(); return v % 2 ? -(v + 1) / 2 : v / 2; };
    for (let i = 0; i < n; i++) {
      t += uv(); const o = c + sv(); c = o + sv();
      m.t[i] = t; m.o[i] = o; m.c[i] = c; m.h[i] = Math.max(o, c) + uv(); m.l[i] = Math.min(o, c) - uv();
    }
    return m;
  }

  /* first index with t[i] >= x */
  function lb(t, x, n) {
    let a = 0, b = n === undefined ? t.length : n;
    while (a < b) { const m = (a + b) >> 1; if (t[m] < x) a = m + 1; else b = m; }
    return a;
  }

  /* Trading day number (= calendar day it closes on). Stray weekend minutes join Monday or Friday. */
  function dayKey(t) {
    const k = Math.floor((t + DAY - OPEN) / DAY), wd = (k + 4) % 7;
    return wd === 0 ? k + 1 : wd === 6 ? k - 1 : k;
  }
  const dayStart = k => k * DAY - (DAY - OPEN);

  function bucket(t, tf) {
    if (tf <= 60) return t - t % tf;
    if (tf === DAY) return dayStart(dayKey(t));
    return Math.floor((t + DAY - OPEN) / tf) * tf - (DAY - OPEN);
  }

  /* Append source bars [i0,i1) to out as tf candles, continuing out's last candle if it is the same one. */
  function appendAgg(out, src, i0, i1, tf) {
    let last = out.length ? out[out.length - 1] : null;
    for (let i = i0; i < i1; i++) {
      const b = bucket(src.t[i], tf), h = src.h[i] / 1000, l = src.l[i] / 1000, c = src.c[i] / 1000;
      if (last && last.t === b) {
        if (h > last.high) last.high = h;
        if (l < last.low) last.low = l;
        last.close = c;
      } else {
        // daily candles carry the date they close on, like most charting sites
        last = { t: b, time: (tf === DAY ? b + DAY - OPEN : root.Core.toLocal(b)) * 60, open: src.o[i] / 1000, high: h, low: l, close: c };
        out.push(last);
      }
    }
    return out;
  }

  /* ---- pivots ---- */
  function periodKey(k, type) {
    if (type === 'W') return Math.floor((k + 3) / 7);
    if (type === 'M') { const d = new Date(k * 864e5); return d.getUTCFullYear() * 12 + d.getUTCMonth(); }
    return k;
  }
  /* All day / week / month periods with their high, low, close, from the hourly bars. */
  function periods(h1, type) {
    const out = []; let cur = null, pk = null, key = null;
    for (let i = 0; i < h1.n; i++) {
      const k = dayKey(h1.t[i]);
      if (k !== pk) { pk = k; key = periodKey(k, type); }
      if (!cur || cur.key !== key) { cur = { key, start: dayStart(k), end: 0, h: h1.h[i], l: h1.l[i], c: 0 }; out.push(cur); }
      if (h1.h[i] > cur.h) cur.h = h1.h[i];
      if (h1.l[i] < cur.l) cur.l = h1.l[i];
      cur.c = h1.c[i]; cur.end = dayStart(k) + DAY - 60;
    }
    return out;
  }
  function pivotLevels(H, L, C) {
    const P = (H + L + C) / 3;
    return {
      P, R1: 2 * P - L, S1: 2 * P - H, R2: P + (H - L), S2: P - (H - L),
      R3: 2 * P + (H - 2 * L), S3: 2 * P - (2 * H - L),
      R4: 3 * P + (H - 3 * L), S4: 3 * P - (3 * H - L),
      R5: 4 * P + (H - 4 * L), S5: 4 * P - (4 * H - L)
    };
  }

  /* ---- sessions ---- */
  const hm = s => { const a = s.split(':'); return +a[0] * 60 + +a[1]; };
  /* Minutes from the 18:00 day open to the session's start and end. */
  function sessionSpan(s) {
    const a = (hm(s.start) - OPEN + DAY) % DAY; let b = (hm(s.end) - OPEN + DAY) % DAY;
    if (b <= a) b += DAY;
    return [a, b];
  }
  /* Name of the session a time falls in; if they overlap, the one that opened last. */
  function sessionAt(t, sessions) {
    let best = null, at = -1;
    const mod = ((t - OPEN) % DAY + DAY) % DAY;
    for (const s of sessions) {
      const [a, b] = sessionSpan(s);
      const inside = (mod >= a && mod < b) || mod + DAY < b;
      if (inside && a > at) { best = s; at = a; }
    }
    return best ? best.name : 'Off hours';
  }

  /* ---- trade simulation on 1-minute bars ---- */
  /* Position: {dir, entry, sl, tp, status, checkedTo, ref, fillT, risk}. Runs bars [i0,i1).
     Returns {price, t, how, unsure} when the trade closes, otherwise null.
     When one minute touches both SL and TP, the order is unknown, so it counts as SL. */
  function walk(pos, src, i0, i1) {
    const K = x => Math.round(x * 1000), d = pos.dir;
    for (let i = i0; i < i1; i++) {
      const t = src.t[i], o = src.o[i], h = src.h[i], l = src.l[i], c = src.c[i];
      if (t < pos.checkedTo) continue;
      const E = K(pos.entry), S = K(pos.sl), T = K(pos.tp);
      const worst = d > 0 ? l : h, best = d > 0 ? h : l;
      const hitS = d * (worst - S) <= 0, hitT = d * (best - T) >= 0;
      const ref = K(pos.ref);
      pos.checkedTo = t + 1; pos.ref = c / 1000;
      if (pos.status === 'pending') {
        const touched = l <= E && h >= E, gapped = !touched && (ref - E) * (o - E) < 0;
        if (!touched && !gapped) continue;
        // opened already past the stop or target: the setup was gone before it could fill
        if ((ref - E) * (o - E) < 0 && (d * (o - S) <= 0 || d * (o - T) >= 0)) { pos.status = 'missed'; pos.endT = t; return null; }
        pos.status = 'open'; pos.fillT = t; pos.risk = Math.abs(pos.entry - pos.sl);
        const breakout = d * (E - ref) > 0; // price came from the stop's side
        if (hitS) return { price: pos.sl, t, how: 'SL', unsure: breakout || hitT };
        if (hitT && (breakout || d * (c - T) >= 0)) return { price: pos.tp, t, how: 'TP', unsure: false };
        continue;
      }
      if (d * (o - S) <= 0) return { price: o / 1000, t, how: 'SL', unsure: false }; // gapped through the stop
      if (hitS) return { price: pos.sl, t, how: 'SL', unsure: hitT && d * (o - T) < 0 };
      if (hitT) return { price: pos.tp, t, how: 'TP', unsure: false };
    }
    return null;
  }

  /* A believable price path through one minute, for Live mode. The source has no ticks, only
     open, high, low and close. Every path visits all four; which extreme comes first is a coin
     toss, so the movement gives no hint about where the minute will close. */
  function path(o, h, l, c, seed, n) {
    let x = (seed ^ 0x5bd1e995) >>> 0;
    const rnd = () => { x = (x + 0x6d2b79f5) >>> 0; let t = Math.imul(x ^ (x >>> 15), x | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    rnd();
    const hi = rnd() < 0.5, a = 1 + Math.floor((n - 3) * (0.1 + 0.35 * rnd())), b = a + 1 + Math.floor((n - 2 - a) * (0.15 + 0.7 * rnd()));
    const stops = [[0, o], [a, hi ? h : l], [Math.min(b, n - 2), hi ? l : h], [n - 1, c]], out = [], wob = (h - l) * 0.09;
    for (let i = 0, k = 0; i < n; i++) {
      while (k < 2 && i > stops[k + 1][0]) k++;
      const [i0, p0] = stops[k], [i1, p1] = stops[k + 1];
      const exact = i === i0 ? p0 : i === i1 ? p1 : null;
      out.push(exact !== null ? exact : Math.round(Math.max(l, Math.min(h, p0 + (p1 - p0) * (i - i0) / (i1 - i0) + (rnd() - 0.5) * 2 * wob))));
    }
    return out;
  }

  /* ---- time zones ---- */
  const fmts = {};
  function zoneOffset(zone, utc) { // minutes ahead of UTC
    const f = fmts[zone] || (fmts[zone] = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }));
    const p = {}; for (const x of f.formatToParts(utc * 6e4)) p[x.type] = +x.value;
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) / 6e4 - utc;
  }
  const NY = 'America/New_York';
  /* Converts New York wall minutes to another zone's wall minutes and back. */
  function zoneClock(zone) {
    if (zone === NY) return { to: t => t, from: t => t };
    const hours = new Map(), days = new Map();
    const at = t => { const u = t - zoneOffset(NY, t + 300), v = t - zoneOffset(NY, u); return zoneOffset(zone, v) + v - t; };
    const hour = h => { if (!hours.has(h)) hours.set(h, at(h * 60)); return hours.get(h); };
    const diff = t => {
      const d = Math.floor(t / DAY);
      if (!days.has(d)) { const a = hour(d * 24), b = hour(d * 24 + 24); days.set(d, a === b ? a : null); }
      const v = days.get(d);
      return v === null ? hour(Math.floor(t / 60)) : v;
    };
    return { to: t => t + diff(t), from: w => { let t = w - diff(w); t = w - diff(t); return t; } };
  }

  const pnl = t => t.pnl !== undefined ? t.pnl : t.r * t.risk$;
  function summary(trades, sessions) {
    const mk = name => ({ name, n: 0, wins: 0, r: 0, pnl: 0 });
    const all = mk('All'), by = {};
    for (const s of sessions) by[s.name] = mk(s.name);
    for (const t of trades) {
      const g = by[t.session] || (by[t.session] = mk(t.session));
      for (const x of [all, g]) { x.n++; if (t.r > 0) x.wins++; x.r += t.r; x.pnl += pnl(t); }
    }
    return { all, by: Object.values(by) };
  }

  /* Everything the performance page shows, from the trade log in the order the trades closed.
     start: the starting balance. Nothing here is estimated: every number comes from logged trades. */
  function stats(trades, start) {
    const z = { n: 0, wins: 0, losses: 0, flat: 0, net: 0, gw: 0, gl: 0, totalR: 0, rr: 0, rrN: 0, maxDD: 0, maxDDPct: 0, best: null, worst: null, winRun: 0, lossRun: 0, curve: [start] };
    let eq = start, peak = start, run = 0;
    const side = () => ({ n: 0, wins: 0, pnl: 0, r: 0 }), long = side(), short = side();
    for (const t of trades) {
      const p = pnl(t), x = t.dir > 0 ? long : short;
      z.n++; z.net += p; z.totalR += t.r; x.n++; x.pnl += p; x.r += t.r;
      if (p > 0) { z.wins++; z.gw += p; x.wins++; run = run > 0 ? run + 1 : 1; }
      else if (p < 0) { z.losses++; z.gl -= p; run = run < 0 ? run - 1 : -1; }
      else { z.flat++; run = 0; }
      z.winRun = Math.max(z.winRun, run); z.lossRun = Math.max(z.lossRun, -run);
      if (!z.best || p > pnl(z.best)) z.best = t;
      if (!z.worst || p < pnl(z.worst)) z.worst = t;
      const risk = t.dir * (t.entry - t.sl), reward = t.dir * (t.tp - t.entry); // as planned when the trade opened
      if (risk > 0) { z.rr += reward / risk; z.rrN++; }
      eq += p; z.curve.push(eq);
      if (eq > peak) peak = eq;
      z.maxDD = Math.max(z.maxDD, peak - eq);
      if (peak > 0) z.maxDDPct = Math.max(z.maxDDPct, (peak - eq) / peak * 100);
    }
    z.winRate = z.n ? z.wins / z.n * 100 : 0;
    z.pf = z.gl ? z.gw / z.gl : z.gw > 0 ? Infinity : 0;
    z.avgWin = z.wins ? z.gw / z.wins : 0; z.avgLoss = z.losses ? z.gl / z.losses : 0;
    z.avgR = z.n ? z.totalR / z.n : 0; z.avgRR = z.rrN ? z.rr / z.rrN : 0;
    z.netPct = start ? z.net / start * 100 : 0; z.end = eq; z.long = long; z.short = short;
    return z;
  }

  const pad = n => String(n).padStart(2, '0');
  function fmt(t, sep) {
    const d = new Date(t * 6e4);
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) + (sep || ' ') + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes());
  }

  /* when(t) formats a time; zone names it in the headings */
  function csv(trades, when, zone) {
    const q = v => {
      v = String(v === undefined || v === null ? '' : v);
      if (/^[=+@\t]|^-(?![\d.])/.test(v)) v = "'" + v; // keep notes from running as spreadsheet formulas
      return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
    };
    const head = ['Date (' + zone + ')', 'Session', 'Direction', 'Lots', 'Entry', 'SL', 'TP', 'Exit', 'Exit time (' + zone + ')', 'Closed by', 'Result (R)', 'Result ($)', 'Same-minute SL/TP', 'Notes'];
    return [head].concat(trades.map(t => [when(t.fillT), t.session, t.dir > 0 ? 'Long' : 'Short', t.lots === undefined ? '' : +t.lots.toFixed(4), t.entry.toFixed(2), t.sl.toFixed(2), t.tp.toFixed(2),
      t.exit.toFixed(2), when(t.exitT), t.how, t.r.toFixed(2), pnl(t).toFixed(2), t.unsure ? 'yes' : '', t.notes]))
      .map(r => r.map(q).join(',')).join('\r\n');
  }

  root.Core = { DAY, decode, lb, dayKey, dayStart, bucket, appendAgg, periods, pivotLevels, sessionSpan, sessionAt, walk, path, zoneClock, pnl, summary, stats, fmt, csv, toLocal: t => t };
})(typeof window === 'undefined' ? globalThis : window);
