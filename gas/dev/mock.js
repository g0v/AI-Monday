// 本機預覽用：在瀏覽器裡假裝成 google.script.run，資料放在記憶體裡。
// 只模擬 Code.js 的行為重點（比對、插列、空位），不碰任何試算表。
// window.__SHEETS = { events: [header, ...rows], talks: [header, ...rows] } 由 preview.mjs 注入
(function () {
  var S = window.__SHEETS;
  var ev = { header: S.events[0], rows: S.events.slice(1) }, tk = { header: S.talks[0], rows: S.talks.slice(1) };
  ev.idx = headerIndex(ev.header, EVENT_COLS); tk.idx = headerIndex(tk.header, TALK_COLS);
  function snap(t, r) { return Object.keys(t.idx).filter(function (k) { return t.idx[k] >= 0; }).map(function (k) { return String(r[t.idx[k]]); }).join('␞'); }
  function hole(t) { return !t.speakers.length && !t.title && !t.description && !t.duration_min; }
  function check(t, ref) { var r = t.rows[ref.row - 2]; if (!r || snap(t, r) !== ref.snap) throw new Error('STALE:這一筆剛剛在試算表裡被改過了。請重新整理，看過最新的內容再改。'); return r; }
  function put(t, r, cells) { Object.keys(cells).forEach(function (k) { if (t.idx[k] >= 0) r[t.idx[k]] = k === 'date' ? dateText(cells[k]) : String(cells[k]); }); }
  function blank(t) { return t.header.map(function () { return ''; }); }

  var api = {
    api_bootstrap: function () {
      var cnt = {};
      tk.rows.forEach(function (r) { var t = rowToTalk(r, tk.idx); if (t.event_key && !hole(t)) cnt[t.event_key] = (cnt[t.event_key] || 0) + 1; });
      return { user: 'preview@example.org', sheetUrl: '#', options: { series: SERIES, status: EVENT_STATUS, formats: FORMATS, licenses: LICENSES },
        events: ev.rows.map(function (r) { var e = rowToEvent(r, ev.idx); return { key: e.key, date: e.date, series: e.series, theme: e.theme, status: e.status, start_time: e.start_time, talks: cnt[e.key] || 0 }; }) };
    },
    api_getEvent: function (key) {
      var i = ev.rows.findIndex(function (r) { return r[ev.idx.key] === key; });
      if (i < 0) throw new Error('找不到場次');
      var e = rowToEvent(ev.rows[i], ev.idx); e.ref = { row: i + 2, snap: snap(ev, ev.rows[i]) };
      var talks = [];
      tk.rows.forEach(function (r, j) { if (r[tk.idx.event_key] !== key) return; var t = rowToTalk(r, tk.idx); t.ref = { row: j + 2, snap: snap(tk, r) }; t.placeholder = hole(t); talks.push(t); });
      return { event: e, talks: talks };
    },
    api_saveEvent: function (data, ref) {
      var others = ev.rows.filter(function (r, i) { return !ref || i !== ref.row - 2; }).map(function (r) { return rowToEvent(r, ev.idx); });
      var errs = validateEvent(data, others); if (errs.length) throw new Error(errs.join('\n'));
      var cells = eventToCells(data), r;
      if (ref) { r = check(ev, ref); var old = r[ev.idx.key]; put(ev, r, cells); tk.rows.forEach(function (x) { if (x[tk.idx.event_key] === old) x[tk.idx.event_key] = cells.key; }); }
      else { r = blank(ev); put(ev, r, cells); ev.rows.push(r); ev.rows.sort(function (a, b) { return isoDate(a[ev.idx.date]) < isoDate(b[ev.idx.date]) ? -1 : 1; }); }
      return cells.key;
    },
    api_saveTalk: function (key, data, ref) {
      var errs = validateTalk(data); if (errs.length) throw new Error(errs.join('\n'));
      var cells = talkToCells(data, key);
      if (ref) { put(tk, check(tk, ref), cells); return true; }
      var j = tk.rows.findIndex(function (r) { return r[tk.idx.event_key] === key && hole(rowToTalk(r, tk.idx)); });
      if (j >= 0) { put(tk, tk.rows[j], cells); return true; }
      var last = -1; tk.rows.forEach(function (r, n) { if (r[tk.idx.event_key] === key) last = n; });
      var r = blank(tk); put(tk, r, cells); tk.rows.splice(last < 0 ? tk.rows.length : last + 1, 0, r); return true;
    },
    api_deleteTalk: function (ref) { check(tk, ref); tk.rows.splice(ref.row - 2, 1); return true; },
    api_swapTalks: function (a, b) {
      check(tk, a); check(tk, b);
      var ra = tk.rows[a.row - 2], rb = tk.rows[b.row - 2];
      Object.keys(tk.idx).forEach(function (k) { var c = tk.idx[k]; if (c < 0 || k === 'event_key') return; var v = ra[c]; ra[c] = rb[c]; rb[c] = v; });
      return true;
    },
  };

  function runner(ok, bad) {
    var target = {};
    Object.keys(api).forEach(function (fn) {
      target[fn] = function () {
        var args = arguments;
        setTimeout(function () { // 假裝網路延遲，才看得到「儲存中…」
          try { var r = api[fn].apply(null, args); ok && ok(JSON.parse(JSON.stringify(r === undefined ? null : r))); }
          catch (e) { bad && bad(e); }
        }, window.__DELAY == null ? 150 : window.__DELAY);
      };
    });
    target.withSuccessHandler = function (f) { return runner(f, bad); };
    target.withFailureHandler = function (f) { return runner(ok, f); };
    return target;
  }
  window.google = { script: { run: runner(), history: { push: function () {}, replace: function () {}, setChangeHandler: function () {} } } };
})();
