/* Everything painted over the candles: pivots, session boxes, drawings, positions.
   Also finds which drawing is under the mouse. */
(function () {
  'use strict';
  const FONT = '11px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';
  const rgba = (hex, a) => 'rgba(' + [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(',') + ',' + a + ')';
  const DASH = { solid: [], dashed: [7, 5], dotted: [2, 3] };
  const money = n => '$' + Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
  /* Fibonacci retracement: 0 at the second point, 1 at the first, like most charting sites */
  const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
  const fibPrice = (d, k) => d.pts[1].p + (d.pts[0].p - d.pts[1].p) * k;

  /* app: {chart, series, bars(), tf(), now(), settings, ...} */
  window.Overlay = function (app) {
    const ts = app.chart.timeScale();
    let request = () => { }, holder = null;

    /* index of the candle holding minute t; continues past both ends */
    function idx(t) {
      const B = app.bars(), n = B.length;
      if (!n) return 0;
      if (t < B[0].t) return Math.floor((t - B[0].t) / app.tf());
      if (t >= B[n - 1].t) return n - 1 + Math.floor((t - B[n - 1].t) / app.tf());
      let a = 0, b = n;
      while (a < b) { const m = (a + b) >> 1; if (B[m].t <= t) a = m + 1; else b = m; }
      return a - 1;
    }
    const x0 = () => ts.logicalToCoordinate(0), gap = () => ts.options().barSpacing;
    const xi = i => x0() + i * gap();
    const X = t => xi(idx(t));
    const Y = p => app.series.priceToCoordinate(p);
    function timeAt(x) {
      const B = app.bars(), i = Math.round((x - x0()) / gap()), n = B.length;
      return i < 0 ? B[0].t + i * app.tf() : i >= n ? B[n - 1].t + (i - n + 1) * app.tf() : B[i].t;
    }
    const priceAt = y => Math.round(app.series.coordinateToPrice(y) * 100) / 100;

    /* ---- painting ---- */
    let g, W, H, names = [], marks = [];
    // names: labels kept for the top layer, clear of the grid. marks: where indicators are, for double-clicks
    function line(xa, ya, xb, yb, color, width, dash) {
      g.strokeStyle = color; g.lineWidth = width || 1; g.setLineDash(dash || []);
      g.beginPath(); g.moveTo(xa, ya); g.lineTo(xb, yb); g.stroke(); g.setLineDash([]);
    }
    function label(s, x, y, color, back, align) {
      g.font = FONT; g.textAlign = 'left'; g.textBaseline = 'middle';
      const w = g.measureText(s).width;
      if (align === 'right') x -= w; else if (align === 'center') x -= w / 2;
      if (back) { g.fillStyle = back; g.fillRect(x - 5, y - 9, w + 10, 18); }
      g.fillStyle = color; g.fillText(s, x, y);
    }

    function paintSessions() {
      const S = app.settings.sessions, B = app.bars(), r = ts.getVisibleLogicalRange();
      if (!S.on || app.tf() > 60 || !r || !B.length) return;
      const a = B[Math.max(0, Math.min(B.length - 1, Math.floor(r.from)))].t, z = B[Math.max(0, Math.min(B.length - 1, Math.ceil(r.to)))].t;
      const k0 = Core.dayKey(a), k1 = Core.dayKey(z);
      if (k1 - k0 > 150) return; // too small to read
      for (let k = k0; k <= k1; k++) for (const s of S.list) {
        if (!s.on) continue;
        const b = app.sessionBox(k, s);
        if (!b) continue;
        const xa = X(b.t0) - gap() / 2, xb = X(b.t1) + gap() / 2, ya = Y(b.h), yb = Y(b.l);
        if (xb < 0 || xa > W || ya === null) continue;
        g.fillStyle = rgba(s.color, .1); g.fillRect(xa, ya, xb - xa, yb - ya);
        g.strokeStyle = rgba(s.color, .55); g.lineWidth = S.width || 1; g.setLineDash(DASH[S.style] || []); g.strokeRect(xa, ya, xb - xa, yb - ya); g.setLineDash([]);
        marks.push(['sessions', xa, ya, xb, ya], ['sessions', xa, yb, xb, yb], ['sessions', xa, ya, xa, yb], ['sessions', xb, ya, xb, yb], ['sessions', xa, ya - 8, xa + 44, ya - 8]);
        if (xb - xa > 44) names.push([s.name, xa + 3, ya - 8, s.color]);
      }
    }

    function paintPivots() {
      const P = app.settings.pivots, B = app.bars();
      if (!P.on || !B.length) return;
      const type = app.pivotType();
      const L = app.periods(type), now = app.now(), r = ts.getVisibleLogicalRange();
      if (!r) return;
      const at = i => B[Math.max(0, Math.min(B.length - 1, Math.round(i)))].t;
      const from = at(r.from), to = at(r.to); // 'periods back' counts from the right edge of the screen
      let j = L.length - 1;
      while (j > 0 && (L[j].start >= now || L[j].start > to)) j--;
      for (let n = 0; j > 0 && n < P.back; j--, n++) {
        if (L[j].end <= from) break;
        const q = L[j - 1], v = Core.pivotLevels(q.h / 1000, q.l / 1000, q.c / 1000);
        const xa = X(Math.max(L[j].start, B[0].t)) - gap() / 2;
        const xb = (now >= L[j].end ? X(L[j].end - 1) : xi(idx(L[j].end - 1))) + gap() / 2;
        if (xa > W || xb - xa < 3) continue;
        for (const name in v) {
          const y = Y(v[name]);
          if (y === null || y < -10 || y > H + 10) continue;
          const c = name === 'P' ? P.colorP : name[0] === 'R' ? P.colorR : P.colorS;
          line(xa, y, xb, y, c, (P.width || 1) * (name === 'P' ? 1.5 : 1), DASH[P.style]);
          marks.push(['pivots', xa, y, xb, y]);
          if (xb - xa > 90) names.push([name + ' (' + v[name].toFixed(2) + ')', Math.max(xa, 0) + 4, y - 8, c]);
        }
      }
    }

    function handle(x, y) {
      g.fillStyle = app.settings.look.bg || '#0b0e11'; g.strokeStyle = '#f5b82e'; g.lineWidth = 1.5;
      g.beginPath(); g.arc(x, y, 4.5, 0, 7); g.fill(); g.stroke();
    }

    const active = d => { const st = app.positionState(d); return st === 'open' || st === 'pending'; };
    function box(d) { // position geometry; orders from the panel are lines that run to the right edge
      const xa = X(d.t) - gap() / 2;
      const full = d.lines && active(d), xb = full ? Math.max(ts.width(), xa + 30) : Math.max(X(d.t2) + gap() / 2, xa + 30);
      // live order lines run across the whole chart, so they are easy to grab anywhere, also with a finger
      return { xa, xb, xl: full ? 0 : xa, ye: Y(d.entry), ys: Y(d.sl), yt: Y(d.tp) };
    }
    function paintPosition(d, sel) {
      const b = box(d), w = b.xb - b.xa, live = active(d);
      if (b.ye === null || b.xb < 0 || (b.xa > W && !(d.lines && live))) return;
      const risk = d.risk || Math.abs(d.entry - d.sl), shown = app.positionState(d), fade = shown === 'missed' ? .05 : d.lines ? .07 : .17;
      const signed = p => { const v = app.cash(d, p); return (v < 0 ? '-' : '+') + money(v); };
      const up = d.dir * (d.tp - d.entry), down = d.dir * (d.sl - d.entry);
      g.fillStyle = 'rgba(38,166,154,' + fade + ')'; g.fillRect(b.xa, Math.min(b.ye, b.yt), w, Math.abs(b.yt - b.ye));
      g.fillStyle = 'rgba(239,83,80,' + fade + ')'; g.fillRect(b.xa, Math.min(b.ye, b.ys), w, Math.abs(b.ys - b.ye));
      const dash = d.lines && live ? [6, 4] : [], t = d.lines && live ? 1.5 : 1;
      line(b.xl, b.yt, b.xb, b.yt, '#26a69a', t, dash); line(b.xl, b.ys, b.xb, b.ys, '#ef5350', t, dash); line(b.xl, b.ye, b.xb, b.ye, '#9ba6b1', t);
      if (shown === 'closed' || (shown === 'open' && !d.lines)) {
        const last = app.bars()[app.bars().length - 1];
        const ex = shown === 'closed' ? X(d.exitT) : X(last.t), ey = Y(shown === 'closed' ? d.exit : app.price());
        line(X(d.fillT), Y(d.entry), ex, ey, '#d5d9e0', 1, [4, 3]);
      }
      if (sel || shown !== 'closed' || w > 110) {
        const cx = Math.max(Math.min(b.xa + w / 2, W - 170), Math.min(170, b.xb)), above = b.yt < b.ys;
        label('TP ' + d.tp.toFixed(2) + '  ' + (up < 0 ? '' : '+') + up.toFixed(2) + '  ' + signed(up), cx, b.yt + (above ? -11 : 11), '#fff', '#1c7f76', 'center');
        label('SL ' + d.sl.toFixed(2) + '  ' + (down < 0 ? '' : '+') + down.toFixed(2) + '  ' + signed(down), cx, b.ys + (above ? 11 : -11), '#fff', '#b53d3b', 'center');
        let s = (d.dir > 0 ? 'Long ' : 'Short ') + +app.lots(d).toFixed(2) + ' lots  R:R ' + (up / risk).toFixed(2);
        if (shown === 'pending') s += d.preview ? '  Preview' : '  Waiting for entry';
        if (shown === 'open') s += '  ' + signed(d.dir * (app.price() - d.entry)) + ' (' + app.openR(d) + ')';
        if (shown === 'closed') s += '  ' + (d.how === 'Manual' ? 'Closed' : d.how) + ' ' + (d.r >= 0 ? '+' : '') + d.r.toFixed(2) + 'R';
        if (shown === 'missed') s += '  Not filled';
        label(s, cx, b.ye, '#fff', '#3a4353', 'center');
      }
      if (sel && live) { const hx = d.lines ? Math.max(b.xa, 12) : b.xa; handle(hx, b.yt); handle(hx, b.ys); if (shown === 'pending') handle(hx, b.ye); }
      if (sel && !(d.lines && live)) handle(b.xb, b.ye);
    }

    function paintDrawing(d, sel) {
      if (d.type === 'pos') return paintPosition(d, sel);
      const p = d.pts, xa = X(p[0].t), ya = Y(p[0].p), dash = DASH[d.style];
      if (ya === null) return;
      if (d.type === 'hline') { line(0, ya, W, ya, d.color, d.width, dash); if (sel) handle(W / 2, ya); }
      if (d.type === 'hray') { line(xa, ya, W, ya, d.color, d.width, dash); if (sel) handle(xa, ya); }
      if (d.type === 'text') {
        g.font = FONT; label(d.text, xa, ya, d.color);
        if (sel) { const w = g.measureText(d.text).width; g.strokeStyle = '#f5b82e'; g.lineWidth = 1; g.strokeRect(xa - 5, ya - 10, w + 10, 20); }
      }
      if (p.length < 2) return;
      const xb = X(p[1].t), yb = Y(p[1].p);
      if (d.type === 'trend') line(xa, ya, xb, yb, d.color, d.width, dash);
      if (d.type === 'fib') {
        const l = Math.min(xa, xb), r = Math.max(xa, xb), ys = FIB.map(k => Y(fibPrice(d, k)));
        for (let i = 0; i + 1 < FIB.length; i++) { g.fillStyle = rgba(d.color, i % 2 ? .05 : .1); g.fillRect(l, ys[i], r - l, ys[i + 1] - ys[i]); }
        FIB.forEach((k, i) => {
          if (ys[i] === null) return;
          line(l, ys[i], r, ys[i], d.color, k === 0.5 || k === 0.618 ? (d.width || 1) + 0.5 : d.width, dash);
          if (r - l > 60) label(k + ' (' + fibPrice(d, k).toFixed(2) + ')', l + 4, ys[i] - 8, d.color);
        });
        line(xa, ya, xb, yb, d.color, 1, [3, 3]);
      }
      if (d.type === 'rect') {
        g.fillStyle = rgba(d.color, .15); g.fillRect(xa, ya, xb - xa, yb - ya);
        g.strokeStyle = d.color; g.lineWidth = d.width; g.setLineDash(dash || []); g.strokeRect(xa, ya, xb - xa, yb - ya); g.setLineDash([]);
        if (sel) { handle(xa, yb); handle(xb, ya); }
      }
      if (sel) { handle(xa, ya); handle(xb, yb); }
    }

    const layer = (z, fn) => ({ zOrder: () => z, renderer: () => ({ draw: target => target.useMediaCoordinateSpace(s => { g = s.context; W = s.mediaSize.width; H = s.mediaSize.height; g.save(); fn(); g.restore(); }) }) });
    const views = [
      layer('bottom', () => { names = []; marks = []; paintSessions(); paintPivots(); }),
      layer('top', () => {
        for (const n of names) label(...n);
        const sel = app.selected();
        for (const d of app.drawings()) if (d !== sel) paintDrawing(d, false);
        if (sel) paintDrawing(sel, true);
        if (app.draft()) paintDrawing(app.draft(), false);
        const pv = app.preview && app.preview();
        if (pv) { g.globalAlpha = 0.55; paintPosition(pv, false); g.globalAlpha = 1; }
        const cut = app.cutX();
        if (cut !== null) line(cut, 0, cut, H, '#f5b82e', 1, [5, 4]);
      })
    ];
    const tag = (price, color) => ({ coordinate: () => { const y = Y(price); return y === null ? -100 : y; }, text: () => price.toFixed(2), textColor: () => '#fff', backColor: () => color });
    const primitive = {
      attached(p) { request = p.requestUpdate; },
      paneViews: () => views,
      priceAxisViews() {
        const out = [];
        for (const d of app.drawings()) {
          if (d.type === 'hline' || d.type === 'hray') out.push(tag(d.pts[0].p, d.color));
          if (d.type === 'pos' && (d === app.selected() || app.positionState(d) === 'open')) out.push(tag(d.entry, '#3a4353'), tag(d.sl, '#b53d3b'), tag(d.tp, '#1c7f76'));
        }
        return out;
      }
    };
    /* the candle style can change, which replaces the series */
    function attach(s) { if (holder) holder.detachPrimitive(primitive); holder = s; if (s) s.attachPrimitive(primitive); }

    /* ---- hit test: {d, part} or null ---- */
    function hit(mx, my, any, tol) { // any: include locked drawings. tol: larger for fingers
      tol = tol || 1;
      const near = (x, y) => Math.hypot(mx - x, my - y) < 9 * tol;
      const onLine = (xa, ya, xb, yb) => {
        const L = (xb - xa) ** 2 + (yb - ya) ** 2, k = L ? Math.max(0, Math.min(1, ((mx - xa) * (xb - xa) + (my - ya) * (yb - ya)) / L)) : 0;
        return Math.hypot(mx - xa - k * (xb - xa), my - ya - k * (yb - ya)) < 6 * tol;
      };
      const sel = app.selected(), list = app.drawings().filter(d => d !== sel);
      if (sel) list.push(sel);
      for (let i = list.length - 1; i >= 0; i--) {
        const d = list[i];
        if (d.type === 'pos') {
          const b = box(d), inX = mx >= b.xl - 6 && mx <= b.xb + 6;
          if (b.ye === null || !inX) continue;
          if (d === sel || (d.lines && active(d))) {
            if (!(d.lines && active(d)) && near(b.xb, b.ye)) return { d, part: 'right' };
            if (Math.abs(my - b.yt) < 6 * tol) return { d, part: 'tp' };
            if (Math.abs(my - b.ys) < 6 * tol) return { d, part: 'sl' };
            if (near(b.xa, b.ye) || (d.lines && Math.abs(my - b.ye) < 6 * tol)) return { d, part: 'entry' };
            if (d.lines && active(d)) continue; // between the lines the chart still pans
          }
          if (my >= Math.min(b.yt, b.ys) - 4 && my <= Math.max(b.yt, b.ys) + 4) return { d, part: 'body' };
          continue;
        }
        if (app.settings.locked && !any) continue;
        const p = d.pts, xa = X(p[0].t), ya = Y(p[0].p);
        if (ya === null) continue;
        if (d.type === 'hline' && Math.abs(my - ya) < 6 * tol) return { d, part: 'body' };
        if (d.type === 'hray' && Math.abs(my - ya) < 6 * tol && mx > xa - 8) return { d, part: 'body' };
        if (d.type === 'text') { const w = d.text.length * 6.5; if (mx > xa - 6 && mx < xa + w + 6 && Math.abs(my - ya) < 11) return { d, part: 'body' }; }
        if (p.length < 2) continue;
        const xb = X(p[1].t), yb = Y(p[1].p);
        if (near(xa, ya)) return { d, part: 'a' };
        if (near(xb, yb)) return { d, part: 'b' };
        if (d.type === 'trend' && onLine(xa, ya, xb, yb)) return { d, part: 'body' };
        if (d.type === 'fib') {
          const l = Math.min(xa, xb), r = Math.max(xa, xb);
          if (onLine(xa, ya, xb, yb) || FIB.some(k => { const y = Y(fibPrice(d, k)); return y !== null && mx > l - 4 && mx < r + 4 && Math.abs(my - y) < 6 * tol; })) return { d, part: 'body' };
        }
        if (d.type === 'rect') {
          if (near(xa, yb)) return { d, part: 'ab' };
          if (near(xb, ya)) return { d, part: 'ba' };
          const inside = mx > Math.min(xa, xb) && mx < Math.max(xa, xb) && my > Math.min(ya, yb) && my < Math.max(ya, yb);
          if (inside || onLine(xa, ya, xb, ya) || onLine(xa, yb, xb, yb) || onLine(xa, ya, xa, yb) || onLine(xb, ya, xb, yb)) return { d, part: 'body' };
        }
      }
      return null;
    }

    /* 'ema', 'pivots', 'sessions' or null */
    function hitIndicator(mx, my) {
      const B = app.bars(), E = app.ema(), i = Math.floor((mx - x0()) / gap());
      if (app.settings.ema.on) for (const j of [i - 1, i, i + 1]) {
        if (j < 0 || j + 1 >= B.length) continue;
        const xa = xi(j), xb = xi(j + 1), k = Math.max(0, Math.min(1, (mx - xa) / (xb - xa)));
        const ya = Y(E[j].value), yb = Y(E[j + 1].value);
        if (Math.abs(ya + (yb - ya) * k - my) < 6) return 'ema';
      }
      for (const [kind, xa, ya, xb, yb] of marks) if (mx > xa - 5 && mx < xb + 5 && my > ya - 6 && my < yb + 6) return kind;
      return null;
    }

    return { attach, hitIndicator, redraw: () => request(), hit, X, Y, timeAt, priceAt };
  };
})();
