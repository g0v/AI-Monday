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
    ev.rows.forEach(function (r, i) { var e = rowToEvent(r, ev.idx); if (!e.key || !e.date || /^#/.test(e.key)) return; e.ref = { row: i + 2, snap: snap(ev, r) }; events.push(e); });
    return { events: events, talks: talks };
  }
  function fresh(extra) {
    var o = extra || {}; o.data = dataset(); o.ms = 0;
    o.data.brokenRows = []; ev.rows.forEach(function (r, i) { var k = String(r[ev.idx.key]).trim(); if (isoDate(r[ev.idx.date]) && (!k || /^#/.test(k))) o.data.brokenRows.push(i + 2); });
    return o;
  }

  var api = {
    api_bootstrap: function () {
      return fresh({ user: 'preview@example.org', sheetUrl: '#', options: { series: SERIES, status: EVENT_STATUS, formats: FORMATS, licenses: LICENSES } });
    },
    api_refresh: function () { return fresh(); },
    // 跟 Code.js 的 api_saveEventAll 同一套規則：先全部比對，再依位子寫回
    api_saveEventAll: function (p) {
      var data = p.event, ref = p.eventRef, talks = p.talks || [], known = p.knownRefs || [];
      var others = ev.rows.filter(function (r, i) { return !ref || i !== ref.row - 2; }).map(function (r) { return rowToEvent(r, ev.idx); });
      var errs = validateEvent(data, others);
      talks.forEach(function (t, i) { if (!talkIsEmpty(t)) validateTalk(t).forEach(function (m) { errs.push('第 ' + (i + 1) + ' 個講題：' + m); }); });
      if (errs.length) throw new Error(errs.join('\n'));
      var oldKey = ref ? check(ev, ref)[ev.idx.key] : null;
      known.forEach(function (r) { if (check(tk, r)[tk.idx.event_key] !== oldKey) throw new Error('STALE:這場的講題在試算表裡被改過了。'); });
      if (oldKey != null && tk.rows.filter(function (r) { return r[tk.idx.event_key] === oldKey; }).length !== known.length) throw new Error('STALE:這場的講題在試算表裡被新增或刪除了。');
      var cells = eventToCells(data), key = cells.key;
      if (ref) put(ev, ev.rows[ref.row - 2], cells);
      else { var r = blank(ev); put(ev, r, cells); ev.rows.push(r); ev.rows.sort(function (a, b) { return isoDate(a[ev.idx.date]) < isoDate(b[ev.idx.date]) ? -1 : 1; }); }
      var slots = known.map(function (r) { return r.row; }).sort(function (a, b) { return a - b; });
      var rows = talks.map(function (t) { return talkToCells(t, key); });
      var n = Math.min(slots.length, rows.length);
      for (var i = 0; i < n; i++) put(tk, tk.rows[slots[i] - 2], rows[i]);
      if (rows.length > slots.length) {
        var at = slots.length ? slots[slots.length - 1] - 1 : tk.rows.length;
        rows.slice(slots.length).forEach(function (c, k) { var r = blank(tk); put(tk, r, c); tk.rows.splice(at + k, 0, r); });
      } else slots.slice(rows.length).sort(function (a, b) { return b - a; }).forEach(function (r) { tk.rows.splice(r - 2, 1); });
      return fresh({ key: key });
    },
    api_deleteEvent: function (p) {
      var key = check(ev, p.eventRef)[ev.idx.key];
      (p.knownRefs || []).forEach(function (r) { if (check(tk, r)[tk.idx.event_key] !== key) throw new Error('STALE:這場的講題在試算表裡被改過了。'); });
      (p.knownRefs || []).map(function (r) { return r.row; }).sort(function (a, b) { return b - a; }).forEach(function (r) { tk.rows.splice(r - 2, 1); });
      ev.rows.splice(p.eventRef.row - 2, 1);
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
