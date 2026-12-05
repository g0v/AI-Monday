// 本機預覽用：在瀏覽器裡假裝成 google.script.run，資料放在記憶體裡。
// 只模擬 Code.js 的行為重點（比對、插列、空位、回傳整包資料），不碰任何試算表。
// window.__SHEETS = { events: [header, ...rows], talks: [header, ...rows] } 由 preview.mjs 注入
(function () {
  var S = window.__SHEETS;
  var ev = { header: S.events[0], rows: S.events.slice(1) }, tk = { header: S.talks[0], rows: S.talks.slice(1) };
  ev.idx = headerIndex(ev.header, EVENT_COLS); tk.idx = headerIndex(tk.header, TALK_COLS);
  function snap(t, r) { return Object.keys(t.idx).filter(function (k) { return t.idx[k] >= 0 && k !== 'link_code'; }).map(function (k) { return String(r[t.idx[k]]); }).join('␞'); }
  function hole(t) { return !t.speakers.length && !t.title && !t.description && !t.duration_min; }
  function check(t, ref) { var r = t.rows[ref.row - 2]; if (!r || snap(t, r) !== ref.snap) throw new Error('STALE:這一筆剛剛在試算表裡被改過了。請重新整理，看過最新的內容再改。'); return r; }
  function put(t, r, cells) { Object.keys(cells).forEach(function (k) { if (t.idx[k] >= 0) r[t.idx[k]] = k === 'date' ? dateText(cells[k]) : String(cells[k]); }); }
  function blank(t) { return t.header.map(function () { return ''; }); }
  // 講者連結碼不在試算表 CSV 裡：放在記憶體，跟著列走（模擬「講者連結碼」欄）
  var codeCol = tk.header.indexOf('講者連結碼');
  if (codeCol < 0) { tk.header.push('講者連結碼'); tk.rows.forEach(function (r) { r.push(''); }); tk.idx = headerIndex(tk.header, TALK_COLS); }
  // 假的待確認：window.__PENDING = [{ code, field, value }]，預覽時用來看審核畫面
  var pend = [];
  function dataset() {
    var talks = {}, byCode = {};
    pend.forEach(function (p) { if (p.status === '待確認') (byCode[p.code] = byCode[p.code] || []).push(p); });
    tk.rows.forEach(function (r, j) {
      var t = rowToTalk(r, tk.idx); if (!t.event_key) return;
      t.ref = { row: j + 2, snap: snap(tk, r) }; t.placeholder = hole(t);
      t.pending = (t.link_code && byCode[t.link_code]) || [];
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

  (window.__PENDING_SEED || []).forEach(function (seed, i) {
    var j = tk.rows.findIndex(function (r) { return r[tk.idx.event_key].indexOf(seed.event) === 0 && rowToTalk(r, tk.idx).title.indexOf(seed.title) === 0; });
    if (j < 0) return;
    var code = 'a'.repeat(31) + i, cur = rowToTalk(tk.rows[j], tk.idx);
    tk.rows[j][tk.idx.link_code] = code;
    talkDiff(cur, Object.assign(talkNorm(cur), seed.change)).forEach(function (d, k) {
      pend.push({ row: 100 + i * 10 + k, code: code, time: '2026-12-01 14:03', field: d.field, label: d.label, oldText: d.oldText, newText: d.newText, value: d.value, status: '待確認' });
    });
  });
  var api = {
    api_bootstrap: function () {
      return fresh({ user: 'preview@example.org', sheetUrl: '#', speakerUrl: 'https://script.google.com/macros/s/PREVIEW/exec', options: { series: SERIES, status: EVENT_STATUS, formats: FORMATS, licenses: LICENSES } });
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
      (p.decisions || []).forEach(function (d) { var x = pend.filter(function (q) { return q.row === d.row && q.code === d.code && q.field === d.field && q.status === '待確認'; })[0]; if (x) x.status = d.taken ? '已採用' : '不採用'; });
      return fresh({ key: key });
    },
    api_deleteEvent: function (p) {
      var key = check(ev, p.eventRef)[ev.idx.key];
      (p.knownRefs || []).forEach(function (r) { if (check(tk, r)[tk.idx.event_key] !== key) throw new Error('STALE:這場的講題在試算表裡被改過了。'); });
      (p.knownRefs || []).map(function (r) { return r.row; }).sort(function (a, b) { return b - a; }).forEach(function (r) { tk.rows.splice(r - 2, 1); });
      ev.rows.splice(p.eventRef.row - 2, 1);
      return fresh();
    },
    api_linkCreate: function (ref) {
      var r = check(tk, ref), c = tk.idx.link_code;
      if (!r[c]) r[c] = Array.from({ length: 32 }, function () { return '0123456789abcdef'[Math.floor(Math.random() * 16)]; }).join('');
      return fresh({ code: r[c] });
    },
    api_linkRevoke: function (ref) { check(tk, ref)[tk.idx.link_code] = ''; return fresh(); },
    api_review: function (p) {
      var r = check(tk, p.talkRef);
      if (r[tk.idx.link_code] !== p.code) throw new Error('STALE:這個講題的講者連結已經換過或停用了。');
      var talk = rowToTalk(r, tk.idx), next = talkNorm(talk), taken = 0;
      (p.decisions || []).forEach(function (d) { if (!d.taken) return; var o = {}; o[d.field] = d.value; next[d.field] = talkNorm(Object.assign({}, talk, o))[d.field]; taken++; });
      if (taken) { var errs = validateTalk(next); if (errs.length) throw new Error(errs.join('\n')); var cells = talkToCells(Object.assign({}, next, { link_code: talk.link_code }), talk.event_key); delete cells.event_key; put(tk, r, cells); }
      (p.decisions || []).forEach(function (d) { var x = pend.filter(function (q) { return q.row === d.row && q.code === p.code && q.status === '待確認'; })[0]; if (x) x.status = d.taken ? '已採用' : '不採用'; });
      return fresh();
    },
    // 側邊欄：測試時用 window.__SEL 假裝選到某一格
    api_selection: function () { return window.__SEL || null; },
    api_highlight: function (sel) { (window.__GLOW = window.__GLOW || []).push(sel); return null; },
    api_rebuildRundown: function () { return { ms: 0 }; },
  };

  // 連結版：編輯者名單與 api_call（驗連結碼再轉給真正的函式），規則跟 Code.js 一樣
  var editors = [
    { row: 2, name: '管理員', key: 'a'.repeat(32), admin: true, enabled: true, created: '2026-12-05 10:00', lastUsed: '2026-12-05 11:20' },
    { row: 3, name: '小明', key: 'b'.repeat(32), admin: false, enabled: true, created: '2026-12-05 10:05', lastUsed: '' },
  ];
  var me = null;
  function edList() { return { editors: JSON.parse(JSON.stringify(editors)), linkBase: 'https://script.google.com/macros/s/OWNER/exec', me: me ? me.name : 'preview@example.org' }; }
  function needAdmin() { if (me && !me.admin) throw new Error('AUTH:只有管理者可以管理編輯者。'); }
  api.api_editors = function () { needAdmin(); return edList(); };
  api.api_editorAdd = function (name, admin) {
    needAdmin(); if (!String(name).trim()) throw new Error('請填名字');
    editors.push({ row: editors.length + 2, name: name, key: Array.from({ length: 32 }, function () { return '0123456789abcdef'[Math.floor(Math.random() * 16)]; }).join(''), admin: !!admin, enabled: true, created: '2026-12-05 12:00', lastUsed: '' });
    return edList();
  };
  api.api_editorSet = function (row, key, patch) {
    needAdmin(); var e = editors.filter(function (x) { return x.row === row && x.key === key; })[0];
    if (!e) throw new Error('STALE:編輯者名單剛被改過'); if (patch.enabled != null) e.enabled = patch.enabled; if (patch.admin != null) e.admin = patch.admin; return edList();
  };
  var baseBoot = api.api_bootstrap;
  api.api_bootstrap = function () { var r = baseBoot(); r.admin = me ? me.admin : true; r.viaLink = !!me; r.user = me ? me.name : r.user; return r; };
  api.api_call = function (key, fn, args) {
    var who = editors.filter(function (e) { return e.key === key && e.enabled; })[0];
    if (!who) throw new Error('AUTH:這條編輯連結已經停用或不存在。請跟管理者要一條新的。');
    me = who; return api[fn].apply(null, args || []);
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
