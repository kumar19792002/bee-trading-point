/* Loads the data files and saves the user's work.
   A page opened from disk may not fetch() files beside it, but it may add <script> tags,
   so every data file is a small script that calls GOLD.put(). */
(function () {
  'use strict';
  const KEEP = 60; // months of 1-minute bars held in memory
  const cache = new Map(), waiting = new Map(), got = {};

  const GOLD = window.GOLD = {
    months: [], // [name, bars, first minute, last minute, missing hours]
    index(list) { GOLD.months = list; },
    put(name, n, data) { got[name] = Core.decode(data, n); },

    has: i => cache.has(i),
    get(i) { // already loaded month, marked as recently used
      const m = cache.get(i);
      if (m) { cache.delete(i); cache.set(i, m); }
      return m;
    },
    script(name) {
      return new Promise((ok, no) => {
        const s = document.createElement('script');
        s.src = 'data/' + name + '.js';
        s.onload = () => { const m = got[name]; delete got[name]; s.remove(); m ? ok(m) : no(new Error('data/' + name + '.js is damaged')); };
        s.onerror = () => { s.remove(); no(new Error('data/' + name + '.js could not be read')); };
        document.head.appendChild(s);
      });
    },
    load(i) {
      const m = GOLD.get(i);
      if (m) return Promise.resolve(m);
      if (!waiting.has(i)) {
        waiting.set(i, GOLD.script(GOLD.months[i][0]).then(d => {
          d.agg = {}; cache.set(i, d);
          while (cache.size > KEEP) cache.delete(cache.keys().next().value);
          return d;
        }).finally(() => waiting.delete(i)));
      }
      return waiting.get(i);
    },
    /* candles carry display times, so a new time zone needs them rebuilt */
    forgetCandles() { for (const m of cache.values()) m.agg = {}; },
    /* month holding the last bar that starts before t */
    monthBefore(t) {
      const M = GOLD.months; let i = M.length - 1;
      while (i > 0 && M[i][2] >= t) i--;
      return i;
    }
  };

  /* ---- IndexedDB, one key-value table ---- */
  let db = null;
  window.Save = {
    open: () => new Promise((ok, no) => {
      const r = indexedDB.open('bullion-replay', 1) /* the app's first name; changing it would lose saved work */;
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => { db = r.result; ok(); };
      r.onerror = () => no(r.error);
    }),
    get: k => new Promise((ok, no) => {
      const r = db.transaction('kv').objectStore('kv').get(k);
      r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
    }),
    put(k, v) {
      if (!db) return Promise.resolve();
      return new Promise((ok, no) => {
        const x = db.transaction('kv', 'readwrite');
        x.objectStore('kv').put(JSON.parse(JSON.stringify(v)), k);
        x.oncomplete = ok; x.onerror = x.onabort = () => no(x.error);
      });
    }
  };
})();
