// 本機預覽用：在瀏覽器裡假裝成 google.script.run，資料放在記憶體裡。
// 只模擬 Code.js 的行為重點（比對、插列、空位、回傳整包資料），不碰任何試算表。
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
  function dataset() {
    var talks = {};
    tk.rows.forEach(function (r, j) {
      var t = rowToTalk(r, tk.idx); if (!t.event_key) return;
      t.ref = { row: j + 2, snap: snap(tk, r) }; t.placeholder = hole(t);
      (talks[t.event_key] = talks[t.event_key] || []).push(t);
    });
    var events = [];
    ev.rows.forEach(function (r, i) { var e = rowToEvent(r, ev.idx); if (!e.key || !e.date) return; e.ref = { row: i + 2, snap: snap(ev, r) }; events.push(e); });
    return { events: events, talks: talks };
  }
  function fresh(extra) { var o = extra || {}; o.data = dataset(); o.ms = 0; return o; }

  var api = {
    api_bootstrap: function () {
      return fresh({ user: 'preview@example.org', sheetUrl: '#', options: { series: SERIES, status: EVENT_STATUS, formats: FORMATS, licenses: LICENSES } });
    },
    api_refresh: function () { return fresh(); },
    api_saveEvent: function (data, ref) {
      var others = ev.rows.filter(function (r, i) { return !ref || i !== ref.row - 2; }).map(function (r) { return rowToEvent(r, ev.idx); });
      var errs = validateEvent(data, others); if (errs.length) throw new Error(errs.join('\n'));
      var cells = eventToCells(data), r;
      if (ref) { r = check(ev, ref); var old = r[ev.idx.key]; put(ev, r, cells); tk.rows.forEach(function (x) { if (x[tk.idx.event_key] === old) x[tk.idx.event_key] = cells.key; }); }
      else { r = blank(ev); put(ev, r, cells); ev.rows.push(r); ev.rows.sort(function (a, b) { return isoDate(a[ev.idx.date]) < isoDate(b[ev.idx.date]) ? -1 : 1; }); }
      return fresh({ key: cells.key });
    },
    api_saveTalk: function (key, data, ref) {
      var errs = validateTalk(data); if (errs.length) throw new Error(errs.join('\n'));
      var cells = talkToCells(data, key);
      if (ref) { put(tk, check(tk, ref), cells); return fresh(); }
      var j = tk.rows.findIndex(function (r) { return r[tk.idx.event_key] === key && hole(rowToTalk(r, tk.idx)); });
      if (j >= 0) { put(tk, tk.rows[j], cells); return fresh(); }
      var last = -1; tk.rows.forEach(function (r, n) { if (r[tk.idx.event_key] === key) last = n; });
      var r = blank(tk); put(tk, r, cells); tk.rows.splice(last < 0 ? tk.rows.length : last + 1, 0, r); return fresh();
    },
    api_deleteTalk: function (ref) { check(tk, ref); tk.rows.splice(ref.row - 2, 1); return fresh(); },
    api_reorderTalks: function (key, refs) {
      refs.forEach(function (ref) { check(tk, ref); });
      var slots = refs.map(function (r) { return r.row; }).sort(function (a, b) { return a - b; });
      var src = refs.map(function (r) { return tk.rows[r.row - 2].slice(); });
      slots.forEach(function (row, i) { tk.rows[row - 2] = src[i]; });
      return fresh();
    },
    api_rebuildRundown: function () { return { ms: 0 }; },
  };

  function runner(ok, bad) {
    var target = {};
    Object.keys(api).forEach(function (fn) {
      target[fn] = function () {
        var args = JSON.parse(JSON.stringify(Array.prototype.slice.call(arguments)));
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
