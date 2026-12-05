// AI Monday 編輯器：GAS 網頁應用程式（伺服器端）
//
// 資料仍然存在「場次」「講題」兩張表，格式完全不變，所以 civictech-tw-data 的同步程式不用改。
// 這支程式只是幫忙填：一個表單填完一場，代號由它配對；存檔後在背景重建「rundown（自動）」分頁。
//
// 部署設定（appsscript.json）：以「存取網頁應用程式的使用者」身分執行。
// 寫入試算表用的是填寫者自己的權限，沒有編輯權限的人自然寫不進去，不用另外維護白名單。
//
// 怎麼確定改的是對的那一列：前端拿到每一列時，同時拿到那一列當下的內容（snap）。
// 存檔前先比對，不一樣就代表有人在試算表裡動過，停下來請他重新整理，不要蓋掉別人的修改。
//
// 速度：GAS 每次讀試算表都要來回一趟（約 50～150ms），所以
//   - 一個請求裡每張表只整張讀一次，寫入用批次，範本列的格式一次讀整列
//   - 一場的場次與講題一次存（api_saveEventAll），回傳最新的全部資料，前端不用再打第二次
//   - rundown 不在存檔的路上重建，前端存完再另外叫 api_rebuildRundown，不等它
//   - 開頁時就把全部資料塞進 HTML（doGet），切換場次不用問伺服器

var SHEET_EVENTS = '場次';
var SHEET_TALKS = '講題';
var SHEET_RUNDOWN = 'rundown（自動）';

// 編輯器的網頁。doGet 不在這個檔案：三個專案共用這份程式，各自的入口不同
//   gas/src/Main.js（Google 帳號登入版）、gas-speaker/src/Speaker.js（連結版＋講者頁）；試算表側邊欄不需要
// opts = { debug, key }：key 是連結版的編輯者連結碼，前端之後每次呼叫伺服器都要帶著它
function editorPage_(opts) {
  opts = opts || {};
  var t = HtmlService.createTemplateFromFile('Index');
  var boot = null;
  try { boot = api_bootstrap(); } catch (err) { boot = { error: String(err.message || err).replace(/^AUTH:/, '') }; }
  // 直接嵌進 <script>：先把 < 跳脫，內容裡出現 </script> 也不會提早結束
  t.boot = JSON.stringify(boot).replace(/</g, '\\u003c');
  t.debug = !!opts.debug;
  t.sidebar = 'false';
  t.key = JSON.stringify(opts.key || '');
  return t.evaluate()
    .setTitle('AI Monday 編輯器')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover');
}

// ---------- 身分 ----------
// 這份程式也放在「以擁有者身分執行、匿名可開」的連結版專案裡（跟講者頁同一個）。
// Apps Script 專案裡每個公開函式，網頁上的人都能直接用 google.script.run 呼叫，
// 所以每個對外的函式第一行都要 requireUser_()：
//   - 用 Google 帳號登入（網頁版、試算表側邊欄）：有 email 就放行
//   - 連結版：api_call 先用編輯者連結碼查「編輯者」分頁，啟用中才設定 CURRENT_
//   - 兩個都沒有（例如拿講者連結的人自己呼叫）：拒絕
var EDITORS_SHEET = '編輯者';
var EDITORS_HEADER = ['名字', '連結碼', '管理者', '狀態', '建立時間', '最後使用'];
var CURRENT_ = null; // 每次呼叫都是新的執行，不會留到下一次
function requireUser_() {
  if (CURRENT_) return CURRENT_;
  var em = '';
  try { em = Session.getActiveUser().getEmail(); } catch (e) {}
  if (em) { CURRENT_ = { name: em, admin: true, viaLink: false }; return CURRENT_; } // 有試算表權限的 Google 帳號當管理者
  throw new Error('AUTH:沒有編輯權限。請用編輯連結打開，或用有試算表權限的 Google 帳號登入。');
}
function requireAdmin_() {
  var u = requireUser_();
  if (!u.admin) throw new Error('AUTH:只有管理者可以管理編輯者。');
  return u;
}
function editorsSheet_(create) {
  var book = book_(), sh = book.getSheetByName(EDITORS_SHEET);
  if (!sh && create) { sh = book.insertSheet(EDITORS_SHEET); sh.appendRow(EDITORS_HEADER); sh.hideSheet(); }
  return sh;
}
// 連結碼 → { name, admin, row }；不存在或停用就是 null。「最後使用」半小時最多寫一次
function editorAuth_(key) {
  key = String(key || '');
  if (!/^[0-9a-f]{32}$/.test(key)) return null;
  var sh = editorsSheet_(false);
  if (!sh || sh.getLastRow() < 2) return null;
  var rows = sh.getRange(2, 1, sh.getLastRow() - 1, EDITORS_HEADER.length).getDisplayValues();
  for (var i = 0; i < rows.length; i++) {
    if (rows[i][1] !== key) continue;
    if (rows[i][3] !== '啟用') return null;
    var cache = CacheService.getScriptCache();
    if (!cache.get('eu:' + key)) {
      sh.getRange(i + 2, 6).setValue(Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd HH:mm'));
      cache.put('eu:' + key, '1', 1800);
    }
    return { name: rows[i][0], admin: rows[i][2] === '是', viaLink: true, row: i + 2 };
  }
  return null;
}
// 連結版前端的每一次呼叫都經過這裡：先驗連結碼，再轉給真正的函式
function api_call(key, fn, args) {
  var who = editorAuth_(key);
  if (!who) throw new Error('AUTH:這條編輯連結已經停用或不存在。請跟管理者要一條新的。');
  CURRENT_ = who;
  var table = {
    api_bootstrap: api_bootstrap, api_refresh: api_refresh, api_saveEventAll: api_saveEventAll, api_deleteEvent: api_deleteEvent,
    api_linkCreate: api_linkCreate, api_linkRevoke: api_linkRevoke, api_review: api_review, api_rebuildRundown: api_rebuildRundown,
    api_editors: api_editors, api_editorAdd: api_editorAdd, api_editorSet: api_editorSet,
  };
  if (!table[fn]) throw new Error('不認得的操作：' + fn);
  return table[fn].apply(null, args || []);
}

// ---------- 編輯者（管理者才能用） ----------
function editorsList_() {
  var sh = editorsSheet_(false);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, EDITORS_HEADER.length).getDisplayValues().map(function (r, i) {
    return { row: i + 2, name: r[0], key: r[1], admin: r[2] === '是', enabled: r[3] === '啟用', created: r[4], lastUsed: r[5] };
  }).filter(function (e) { return e.key; });
}
function api_editors() {
  var me = requireAdmin_();
  return { editors: editorsList_(), linkBase: typeof SPEAKER_URL !== 'undefined' ? SPEAKER_URL : '', me: me.name };
}
function api_editorAdd(name, admin) {
  requireAdmin_();
  name = String(name || '').trim();
  if (!name) throw new Error('請填名字');
  if (name.length > 40) throw new Error('名字太長了');
  return withLock_(function () {
    var sh = editorsSheet_(true);
    if (editorsList_().some(function (e) { return e.name === name && e.enabled; })) throw new Error('已經有一位叫「' + name + '」的編輯者了');
    var key = Utilities.getUuid().replace(/-/g, '');
    sh.appendRow([name, key, admin ? '是' : '否', '啟用', Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd HH:mm'), '']);
    return api_editors();
  });
}
// patch = { enabled?, admin? }；用 row＋key 一起確認是同一個人，免得列被移動後改錯人
function api_editorSet(row, key, patch) {
  var me = requireAdmin_();
  return withLock_(function () {
    var sh = editorsSheet_(false);
    if (!sh) throw new Error('找不到編輯者名單');
    var r = sh.getRange(row, 1, 1, EDITORS_HEADER.length).getDisplayValues()[0];
    if (r[1] !== key) throw new Error('STALE:編輯者名單剛被改過，請重新整理。');
    if (me.viaLink && me.row === row && (patch.enabled === false || patch.admin === false)) throw new Error('不能停用自己，或拿掉自己的管理者身分。');
    if (patch.enabled != null) sh.getRange(row, 4).setValue(patch.enabled ? '啟用' : '停用');
    if (patch.admin != null) sh.getRange(row, 3).setValue(patch.admin ? '是' : '否');
    return api_editors();
  });
}

// ---------- 試算表側邊欄（只在附著於試算表的指令碼裡有作用，見 gas-bound/） ----------
// Google 不允許「點儲存格就自動開側邊欄」（點選觸發的程式沒有權限開視窗），
// 所以從選單開一次；開著的側邊欄每隔一下問 api_selection，跟著選到的那一場、那個講題切換
function onOpen() {
  try {
    SpreadsheetApp.getUi().createMenu('AI Monday')
      .addItem('開啟編輯側邊欄', 'showSidebar')
      .addItem('開啟編輯視窗（可以調大小）', 'showDialog') // 側邊欄固定 300px 寬，嫌窄就用浮動視窗
      .addItem('重新產生 rundown', 'rebuildRundown') // 平常是存檔後才重新產生
      .addToUi();
  } catch (e) { /* 網頁應用程式裡沒有 UI，略過 */ }
}
function embedded_(mode) {
  var t = HtmlService.createTemplateFromFile('Index');
  var boot;
  try { boot = api_bootstrap(); } catch (err) { boot = { error: String(err.message || err) }; }
  t.boot = JSON.stringify(boot).replace(/</g, '\\u003c');
  t.debug = false;
  t.sidebar = JSON.stringify(mode);
  return t.evaluate().setTitle('AI Monday 編輯器');
}
function showSidebar() { requireUser_(); SpreadsheetApp.getUi().showSidebar(embedded_('sidebar')); }
// 浮動視窗：不擋試算表操作、可以拖著移動；大小由視窗裡的「窄／中／寬」按鈕用 google.script.host.setWidth 改
function showDialog() { requireUser_(); SpreadsheetApp.getUi().showModelessDialog(embedded_('dialog').setWidth(560).setHeight(760), 'AI Monday 編輯器'); }
// 目前選到的儲存格對應什麼：{ kind: 'event'|'talk', key: 場次代號, i: 這場的第幾個講題 }，對不到就是 null
function api_selection() {
  requireUser_();
  var sh = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet(), row = sh.getActiveRange().getRow(), name = sh.getName();
  if (row < 2) return null;
  if (name === SHEET_RUNDOWN) {
    var v = sh.getRange(row, RUNDOWN_HEADER.length + 1).getDisplayValue();
    try { var m = JSON.parse(v); return m.kind === 'promo' ? { kind: 'event', key: m.key } : m; } catch (e) { return null; }
  }
  var header = sh.getRange(1, 1, 1, sh.getLastColumn()).getDisplayValues()[0];
  if (name === SHEET_EVENTS) {
    var kc = headerIndex(header, EVENT_COLS).key;
    var key = kc >= 0 ? sh.getRange(row, kc + 1).getDisplayValue() : '';
    return key ? { kind: 'event', key: key } : null;
  }
  if (name === SHEET_TALKS) {
    var ec = headerIndex(header, TALK_COLS).event_key;
    if (ec < 0) return null;
    var keys = sh.getRange(2, ec + 1, row - 1, 1).getDisplayValues().map(function (r) { return r[0]; });
    var k = keys[keys.length - 1];
    if (!k) return null;
    // 這場的第幾個講題＝這一列以上、同一場的列數（預留的空位也算，跟編輯器裡的順序一致）
    return { kind: 'talk', key: k, i: keys.filter(function (x) { return x === k; }).length - 1 };
  }
  return null;
}

// 正在編輯的東西在 rundown 裡「發光」：那一列（講題）或那一塊（場次）暫時換成亮黃底，換別的就還原。
// 這是真的改了格式，同時開著試算表的人都看得到，所以只動 rundown（本來就是程式產生的分頁）。
// 原本的底色記在文件屬性；rundown 重新產生時會一起清掉，避免拿舊的列號去還原
var HL_COLOR = '#ffe58a';
function api_highlight(sel) {
  requireUser_();
  var sh = book_().getSheetByName(SHEET_RUNDOWN);
  if (!sh) return null;
  var props = PropertiesService.getDocumentProperties(), prev = props.getProperty('hl');
  if (prev) { try { var p = JSON.parse(prev); sh.getRange(p.a1).setBackgrounds(p.bg); } catch (e) {} props.deleteProperty('hl'); }
  if (!sel) return null;
  var W = RUNDOWN_HEADER.length, last = sh.getLastRow();
  if (last < 2) return null;
  var map = sh.getRange(1, W + 1, last, 1).getValues(), rows = [];
  map.forEach(function (r, i) {
    var m; try { m = JSON.parse(r[0]); } catch (e) { return; }
    if (!m || m.key !== sel.key || i < 2) return;
    if (sel.kind === 'talk' ? (m.kind === 'talk' && m.i === sel.i) : m.kind !== 'today') rows.push(i + 1);
  });
  // 單場講座區塊不算（它也記著場次代號，但不是表格裡的那一塊）
  rows = rows.filter(function (r) { return r > headRow_(sh, map); });
  if (!rows.length) return null;
  var range = sh.getRange(rows[0], 2, rows[rows.length - 1] - rows[0] + 1, W - 1); // 不含最左邊合併的日期格
  props.setProperty('hl', JSON.stringify({ a1: range.getA1Notation(), bg: range.getBackgrounds() }));
  range.setBackground(HL_COLOR);
  return range.getA1Notation();
}
function headRow_(sh, map) {
  var vals = sh.getRange(1, 1, map.length, 1).getDisplayValues();
  for (var i = 0; i < vals.length; i++) if (vals[i][0] === RUNDOWN_HEADER[0]) return i + 1;
  return 1;
}

// 給 Index.html 的 <?!= include_('LibClient') ?> 用
function include_(name) { return HtmlService.createHtmlOutputFromFile(name).getContent(); }

// ---------- 試算表存取 ----------

var book__ = null;
function book_() {
  if (book__) return book__;
  // 先看指令碼屬性，再看 Config.js；都沒有就用指令碼附著的那份試算表
  var id = PropertiesService.getScriptProperties().getProperty('SHEET_ID') || (typeof SHEET_ID !== 'undefined' && SHEET_ID);
  book__ = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
  return book__;
}

function table_(name, cols, required) {
  var sh = book_().getSheetByName(name);
  if (!sh) throw new Error('找不到「' + name + '」分頁');
  var range = sh.getDataRange();
  var shown = range.getDisplayValues();
  var idx = headerIndex(shown[0], cols);
  var missing = missingCols(idx, cols, required);
  if (missing.length) throw new Error('「' + name + '」分頁找不到欄位：' + missing.join('、'));
  return { sheet: sh, idx: idx, header: shown[0], width: shown[0].length, rows: shown.slice(1), computed: computedCols_(range.getFormulas()) };
}
function events_() { return table_(SHEET_EVENTS, EVENT_COLS, ['key', 'date', 'series', 'status', 'start_time', 'end_time']); }
function talks_() { return table_(SHEET_TALKS, TALK_COLS, ['event_key', 'speakers', 'title']); }

// 整欄由一條陣列公式算出來的欄位（例如「場次」表的代號：A2 一條 ARRAYFORMULA 往下長）。
// 這種欄位一格都不能寫：公式長出來的格子，getFormulas 回報是「沒有公式」，看起來像普通格子，
// 但只要在裡面寫一個值，陣列就長不下去，整欄變成 #REF!（2026-12-05 在副本上真的發生過）
var ARRAY_FORMULA = /ARRAYFORMULA|^=\s*(BYROW|MAP|SCAN|MAKEARRAY|FILTER|SORT|UNIQUE|QUERY|IMPORTRANGE|SEQUENCE)\s*\(/i;
function computedCols_(formulas) {
  var out = {};
  formulas.forEach(function (row) { row.forEach(function (f, c) { if (f && ARRAY_FORMULA.test(f)) out[c] = true; }); });
  return out;
}

// 一列在這張表認得的欄位的內容，用來比對「有沒有人動過」
// 講者連結碼不算：產生或停用連結不應該讓正在編輯的人存檔時被判成「被別人改過」
function snap_(t, row) {
  return Object.keys(t.idx).filter(function (k) { return t.idx[k] >= 0 && k !== 'link_code'; })
    .map(function (k) { return String(row[t.idx[k]]); }).join('␞');
}
// 只有代號、其他全空的列：試算表裡預留的空位
function isHole_(t) { return !t.speakers.length && !t.title && !t.description && !t.duration_min; }
function isBlank_(row) { return row.every(function (c) { return String(c).trim() === ''; }); }

// ref = { row: 試算表列號（從 2 起）, snap }。對不上就丟錯，讓前端請使用者重新整理
function check_(t, ref) {
  var row = t.rows[ref.row - 2];
  if (!row || snap_(t, row) !== ref.snap) {
    throw new Error('STALE:這一筆剛剛在試算表裡被改過了。請重新整理，看過最新的內容再改。');
  }
  return row;
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw new Error('有其他人正在存檔，請稍後再試一次。');
  try { return fn(); } finally { lock.releaseLock(); }
}

// 把一列寫成 cells 的內容。範本列（新增時是隔壁一列、編輯時是自己）的那格是公式就照公式，
// 否則寫值並沿用它的格式。試算表的代號、日期欄可能是公式或日期值，這樣新資料會跟舊資料長得一樣。
// 範本整列一次讀完（三次呼叫），不要逐格讀：逐格讀每次都要來回一趟，一列就要幾秒
function writeRow_(t, rowNum, cells, tplRowNum) {
  var sh = t.sheet, w = t.width;
  var f = [], v = [], nf = [], cur = null;
  if (tplRowNum) {
    var tpl = sh.getRange(tplRowNum, 1, 1, w);
    f = tpl.getFormulasR1C1()[0]; v = tpl.getValues()[0]; nf = tpl.getNumberFormats()[0];
    if (tplRowNum === rowNum) cur = tpl.getDisplayValues()[0];
  }
  Object.keys(cells).forEach(function (k) {
    var c = t.idx[k];
    if (c < 0 || t.computed[c]) return; // 陣列公式算的欄位：不寫，讓公式自己算
    var target = sh.getRange(rowNum, c + 1);
    if (f[c]) { if (tplRowNum !== rowNum) target.setFormulaR1C1(f[c]); return; } // 自己就是公式：它會自己重算
    if (cur && String(cur[c]) === String(cells[k])) return; // 沒變的格子不寫
    if (tplRowNum && tplRowNum !== rowNum && nf[c]) target.setNumberFormat(nf[c]);
    target.setValue(valueFor_(k, cells[k], v[c], nf[c]));
  });
}

// 日期、時間欄：範本是日期值就寫日期值，是文字就寫文字（日期寫成「2026-02-08 (週日)」）
function valueFor_(k, v, tplValue, tplFormat) {
  var asDate = tplValue instanceof Date;
  if (k === 'date' && v) {
    if (asDate) { var p = v.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); }
    v = dateText(v);
  }
  if ((k === 'start_time' || k === 'end_time') && v && asDate) {
    var q = v.split(':').map(Number); return new Date(1899, 11, 30, q[0], q[1]);
  }
  // 「260208 (日) ｜…」「20:00」「-」開頭的字，前面加 ' 才不會被試算表自動轉型或當成公式。
  // 儲存格本來就是純文字格式（@）時不用加，加了反而會把 ' 存進去
  if (typeof v === 'string' && /^[\d=+\-]/.test(v) && tplFormat !== '@') return "'" + v;
  return v;
}

// 新的一列沿用範本列的格式與下拉選單
function copyLook_(sh, tplRow, rowNum) {
  if (!tplRow) return;
  var w = sh.getLastColumn();
  var src = sh.getRange(tplRow, 1, 1, w), dst = sh.getRange(rowNum, 1, 1, w);
  src.copyTo(dst, SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
  src.copyTo(dst, SpreadsheetApp.CopyPasteType.PASTE_DATA_VALIDATION, false);
}

function lastDataRow_(t) {
  for (var i = t.rows.length - 1; i >= 0; i--) if (!isBlank_(t.rows[i])) return i + 2;
  return 1;
}

// ---------- 給前端的資料 ----------

// 全部場次與講題。量很小（一年十幾場），整包給前端，切換場次就不用再問伺服器
function dataset_(ev, tk) {
  var talks = {}, pending = pending_();
  tk.rows.forEach(function (r, j) {
    var t = rowToTalk(r, tk.idx);
    if (!t.event_key) return;
    t.ref = { row: j + 2, snap: snap_(tk, r) };
    t.placeholder = isHole_(t);
    t.pending = (t.link_code && pending[t.link_code]) || [];
    (talks[t.event_key] = talks[t.event_key] || []).push(t);
  });
  var events = [];
  ev.rows.forEach(function (r, i) {
    if (isBlank_(r)) return;
    var e = rowToEvent(r, ev.idx);
    if (!e.key || !e.date || /^#/.test(e.key)) return;
    e.ref = { row: i + 2, snap: snap_(ev, r) };
    events.push(e);
  });
  return { events: events, talks: talks };
}

// 有日期、但代號是空的或錯誤值（#REF! 之類）的列。這些場次編輯器讀不到，要明講，不能默默少顯示
function brokenKeys_(ev) {
  var out = [];
  ev.rows.forEach(function (r, i) {
    var k = String(r[ev.idx.key]).trim();
    if (isoDate(r[ev.idx.date]) && (!k || /^#/.test(k))) out.push(i + 2);
  });
  return out;
}

function fresh_(start, extra) {
  SpreadsheetApp.flush();
  var out = extra || {};
  var ev = events_();
  out.data = dataset_(ev, talks_());
  out.data.brokenRows = brokenKeys_(ev);
  out.ms = Date.now() - start;
  return out;
}

function api_bootstrap() {
  requireUser_();
  var start = Date.now();
  var out = fresh_(start, {
    user: requireUser_().name,
    admin: !!requireUser_().admin, // 管理者才看得到「編輯者」管理頁
    viaLink: !!requireUser_().viaLink,
    sheetUrl: book_().getUrl(),
    // 講者頁的網址（另一個 Apps Script 專案），寫在 Config.js；沒設就不顯示講者連結
    speakerUrl: typeof SPEAKER_URL !== 'undefined' ? SPEAKER_URL : '',
  });
  var series = SERIES.slice();
  out.data.events.forEach(function (e) { if (e.series && series.indexOf(e.series) < 0) series.push(e.series); });
  out.options = { series: series, status: EVENT_STATUS, formats: FORMATS, licenses: LICENSES };
  return out;
}

function api_refresh() { requireUser_(); return fresh_(Date.now()); }

// ---------- 講者自助修改 ----------

// 「講者修改（待確認）」裡還沒處理的，依連結碼分組。分頁不存在就是還沒有人送過
function pending_() {
  var sh = book_().getSheetByName(PENDING_SHEET);
  if (!sh || sh.getLastRow() < 2) return {};
  var rows = sh.getRange(1, 1, sh.getLastRow(), PENDING_HEADER.length).getDisplayValues();
  var h = rows[0], col = {};
  PENDING_HEADER.forEach(function (name) { col[name] = h.indexOf(name); });
  var out = {}, labels = {};
  TALK_FIELDS.forEach(function (f) { labels[f[0]] = f[1]; });
  rows.slice(1).forEach(function (r, i) {
    if (r[col['狀態']] !== PENDING_STATUS.open) return;
    var code = r[col['講者連結碼']], data = r[col['資料']], parsed;
    try { parsed = JSON.parse(data); } catch (e) { return; }
    (out[code] = out[code] || []).push({
      row: i + 2, time: r[col['送出時間']], field: parsed.field, label: labels[parsed.field] || parsed.field,
      oldText: r[col['原本']], newText: r[col['改成']], value: parsed.value,
    });
  });
  return out;
}

// 講題表的「講者連結碼」欄：沒有就在最右邊加一欄（同步程式會略過不認識的欄位，網站不受影響）
function linkCol_(tk) {
  if (tk.idx.link_code >= 0) return tk.idx.link_code;
  tk.sheet.getRange(1, tk.width + 1).setValue(TALK_COLS.link_code);
  tk.idx.link_code = tk.width; tk.width += 1;
  return tk.idx.link_code;
}

// 產生講者連結碼（已經有就沿用）。回傳 { code, data }
function api_linkCreate(ref) {
  requireUser_();
  var start = Date.now();
  return withLock_(function () {
    var tk = talks_();
    var row = check_(tk, ref);
    var c = linkCol_(tk);
    var code = tk.idx.link_code >= 0 && row[c] ? String(row[c]) : '';
    if (!code) {
      code = Utilities.getUuid().replace(/-/g, ''); // 128 位元的隨機碼，猜不到
      tk.sheet.getRange(ref.row, c + 1).setValue(code);
    }
    return fresh_(start, { code: code });
  });
}

// 停用：清掉這個講題的連結碼。之後要再給講者，就產生一條新的
function api_linkRevoke(ref) {
  requireUser_();
  var start = Date.now();
  return withLock_(function () {
    var tk = talks_();
    check_(tk, ref);
    if (tk.idx.link_code >= 0) tk.sheet.getRange(ref.row, tk.idx.link_code + 1).clearContent();
    return fresh_(start);
  });
}

// 存檔時一起記下揪松團對講者修改的決定。只改還是「待確認」、而且碼和欄位都對得上的那幾列
function applyDecisions_(decisions) {
  if (!decisions || !decisions.length) return;
  var sh = book_().getSheetByName(PENDING_SHEET);
  if (!sh) return;
  var h = sh.getRange(1, 1, 1, PENDING_HEADER.length).getValues()[0], col = {};
  PENDING_HEADER.forEach(function (name) { col[name] = h.indexOf(name) + 1; });
  var who = requireUser_().name || '（不明）', now = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd HH:mm');
  decisions.forEach(function (d) {
    var r = sh.getRange(d.row, 1, 1, PENDING_HEADER.length).getDisplayValues()[0];
    var parsed; try { parsed = JSON.parse(r[col['資料'] - 1]); } catch (e) { return; }
    if (r[col['狀態'] - 1] !== PENDING_STATUS.open || r[col['講者連結碼'] - 1] !== d.code || parsed.field !== d.field) return;
    sh.getRange(d.row, col['狀態']).setValue(d.taken ? PENDING_STATUS.taken : PENDING_STATUS.rejected);
    sh.getRange(d.row, col['處理的人']).setValue(who);
    sh.getRange(d.row, col['處理時間']).setValue(now);
  });
}

// 審核頁的「確認」：只寫這一個講題。decisions = [{ row, field, taken, value }]，
// value 是要寫進去的值（講者的版本，或揪松團「改一下再採用」後的版本）。
// 一樣先比對：那一列被別人動過、或連結碼已經換人（講題被搬走、停用），就整批不寫
function api_review(payload) {
  requireUser_();
  var start = Date.now();
  return withLock_(function () {
    var tk = talks_(), ref = payload.talkRef;
    var row = check_(tk, ref);
    if (tk.idx.link_code < 0 || String(row[tk.idx.link_code]) !== payload.code) throw new Error('STALE:這個講題的講者連結已經換過或停用了。請重新整理。');
    var talk = rowToTalk(row, tk.idx), next = talkNorm(talk), taken = 0;
    (payload.decisions || []).forEach(function (d) {
      if (!d.taken) return;
      if (TALK_FIELDS.every(function (f) { return f[0] !== d.field; })) return; // 只收講題的欄位
      next[d.field] = talkNorm(Object.assign({}, talk, (function () { var o = {}; o[d.field] = d.value; return o; })()))[d.field];
      taken++;
    });
    if (taken) {
      var errs = validateTalk(next);
      if (errs.length) throw new Error(errs.join('\n'));
      var cells = talkToCells(Object.assign({}, next, { link_code: talk.link_code }), talk.event_key);
      delete cells.event_key;
      writeRow_(tk, ref.row, cells, ref.row);
    }
    applyDecisions_((payload.decisions || []).map(function (d) { return { row: d.row, code: payload.code, field: d.field, taken: d.taken }; }));
    return fresh_(start);
  });
}

// ---------- 寫入 ----------

// 整場一起存：場次資訊＋這場所有講題（新順序），一次寫進試算表。
// payload = { event, eventRef（新增時為 null）, talks: [講題資料，照上台順序], knownRefs: [開頁時這場的每一列講題] }
//
// 先在同一個鎖裡比對：場次那列、這場的每一列講題都沒被別人動過，而且這場的講題列數沒變，才開始寫。
// 有一處對不上就整批不寫，不會存一半。
// 寫法：這場原本佔的講題列（由上往下）是位子，依新順序填回去；多出來的插在最後一列後面，少的從下面刪掉
function api_saveEventAll(payload) {
  requireUser_();
  var start = Date.now();
  return withLock_(function () {
    var ev = events_(), tk = talks_();
    var data = payload.event, ref = payload.eventRef, talks = payload.talks || [], known = payload.knownRefs || [];
    // 代號欄壞了（公式出錯、被擋住）就什麼都不寫：講題靠代號接到場次，寫下去只會越弄越亂
    var broken = brokenKeys_(ev);
    if (broken.length) throw new Error('「場次」表有 ' + broken.length + ' 列的代號是空的或錯誤值（第 ' + broken.slice(0, 5).join('、') + ' 列）。為了不把資料弄亂，這次沒有存。請先修好試算表的代號欄。');

    var others = ev.rows.map(function (r, i) { return { i: i, e: rowToEvent(r, ev.idx) }; })
      .filter(function (o) { return o.e.date && (!ref || o.i !== ref.row - 2); })
      .map(function (o) { return o.e; });
    var errs = validateEvent(data, others);
    talks.forEach(function (t, i) {
      if (!talkIsEmpty(t)) validateTalk(t).forEach(function (m) { errs.push('第 ' + (i + 1) + ' 個講題：' + m); });
    });
    if (errs.length) throw new Error(errs.join('\n'));

    var oldKey = null, oldRow = null;
    if (ref) { oldRow = check_(ev, ref); oldKey = String(oldRow[ev.idx.key]); }
    known.forEach(function (r) {
      var row = check_(tk, r);
      if (String(row[tk.idx.event_key]) !== oldKey) throw new Error('STALE:這場的講題在試算表裡被改過了。請重新整理。');
    });
    if (oldKey != null) {
      var count = tk.rows.filter(function (r) { return String(r[tk.idx.event_key]) === oldKey; }).length;
      if (count !== known.length) throw new Error('STALE:這場的講題在試算表裡被新增或刪除了。請重新整理。');
    }

    // ---- 場次 ----
    var cells = eventToCells(data), rowNum;
    if (ref) {
      var old = rowToEvent(oldRow, ev.idx);
      // 日期或系列沒變就不重寫代號與日期：保留試算表裡原本的寫法（公式、日期值或手打的字）
      if (old.date === data.date && old.series === data.series) delete cells.key;
      if (old.date === data.date) delete cells.date;
      rowNum = ref.row;
      writeRow_(ev, rowNum, cells, rowNum);
    } else {
      var before = ev.rows.findIndex(function (r) { var d = isoDate(r[ev.idx.date]); return d && d > data.date; });
      var lastData = lastDataRow_(ev), tpl;
      if (before < 0) { ev.sheet.insertRowAfter(lastData); rowNum = lastData + 1; tpl = lastData >= 2 ? lastData : null; }
      // 不要插在陣列公式那一列的前面：公式會被擠到下一列，新的這一列就沒有代號了。
      // 比所有場次都早的活動，改插在公式那一列後面（試算表裡的順序差一格，網站照日期排，不受影響）
      else if (hasAnchor_(ev, before + 2)) { ev.sheet.insertRowAfter(before + 2); rowNum = before + 3; tpl = before + 2; }
      else { ev.sheet.insertRowBefore(before + 2); rowNum = before + 2; tpl = before + 3; }
      copyLook_(ev.sheet, tpl, rowNum);
      writeRow_(ev, rowNum, cells, tpl);
    }
    SpreadsheetApp.flush();
    var key = ev.sheet.getRange(rowNum, ev.idx.key + 1).getDisplayValue();

    // ---- 講題 ----
    var slots = known.map(function (r) { return r.row; }).sort(function (a, b) { return a - b; });
    // 代號是公式算的：讀回來是空的或錯誤值，代表公式壞了。這時寫講題會把講題接到空代號上，寧可整批停下來
    if (!key || /^#/.test(key)) throw new Error('「場次」表的代號欄讀回來是「' + key + '」，公式可能壞了。請先修好試算表再存。');
    var rows = talks.map(function (t) { return talkToCells(t, key); });
    var n = Math.min(slots.length, rows.length);
    for (var i = 0; i < n; i++) writeRow_(tk, slots[i], rows[i], slots[i]);
    if (rows.length > slots.length) {
      var after = slots.length ? slots[slots.length - 1] : talkInsertPoint_(tk, ev, data.date);
      if (after === 1 && hasAnchor_(tk, 2)) after = 2; // 同上：不要插在陣列公式那一列前面
      for (var j = slots.length; j < rows.length; j++) {
        tk.sheet.insertRowAfter(after);
        var tplRow = after >= 2 ? after : null;
        copyLook_(tk.sheet, tplRow, after + 1);
        writeRow_(tk, after + 1, rows[j], tplRow);
        after++;
      }
    } else {
      slots.slice(rows.length).sort(function (a, b) { return b - a; }).forEach(function (r) { deleteRowSafe_(tk, r); });
    }
    applyDecisions_(payload.decisions);
    return fresh_(start, { key: key });
  });
}

// 這場還沒有任何講題列：插在「日期不晚於它的場次」的最後一個講題後面
function talkInsertPoint_(tk, ev, date) {
  var dateOf = {};
  ev.rows.forEach(function (r) { dateOf[String(r[ev.idx.key])] = isoDate(r[ev.idx.date]); });
  var best = 1;
  tk.rows.forEach(function (r, j) {
    var d = dateOf[String(r[tk.idx.event_key])];
    if (d && d <= date) best = j + 2;
  });
  return best;
}

// 這一列是不是放著陣列公式本身（公式的起點，例如 A2）
function hasAnchor_(t, rowNum) {
  if (rowNum < 2 || rowNum > t.sheet.getLastRow()) return false;
  return t.sheet.getRange(rowNum, 1, 1, t.width).getFormulas()[0].some(function (f) { return f && ARRAY_FORMULA.test(f); });
}

// 刪一列。這一列如果放著陣列公式本身（例如「場次」表 A2 的 ARRAYFORMULA），整列刪掉會連公式一起刪，
// 整欄代號全部消失——這種列只清空資料、留下空列，讓公式繼續往下長
function deleteRowSafe_(t, rowNum) {
  var range = t.sheet.getRange(rowNum, 1, 1, t.width);
  var formulas = range.getFormulas()[0];
  if (!formulas.some(function (f) { return f && ARRAY_FORMULA.test(f); })) { t.sheet.deleteRow(rowNum); return 'deleted'; }
  formulas.forEach(function (f, c) { if (!f && !t.computed[c]) t.sheet.getRange(rowNum, c + 1).clearContent(); });
  return 'cleared';
}

// 刪除一整場：場次那列＋這場所有講題列。跟存檔一樣先全部比對，有一處被別人動過就整批不刪
function api_deleteEvent(payload) {
  requireUser_();
  var start = Date.now();
  return withLock_(function () {
    var ev = events_(), tk = talks_(), ref = payload.eventRef, known = payload.knownRefs || [];
    var broken = brokenKeys_(ev);
    if (broken.length) throw new Error('「場次」表有 ' + broken.length + ' 列的代號是空的或錯誤值（第 ' + broken.slice(0, 5).join('、') + ' 列）。為了不把資料弄亂，這次沒有刪。');
    var key = String(check_(ev, ref)[ev.idx.key]);
    known.forEach(function (r) {
      if (String(check_(tk, r)[tk.idx.event_key]) !== key) throw new Error('STALE:這場的講題在試算表裡被改過了。請重新整理。');
    });
    var count = tk.rows.filter(function (r) { return String(r[tk.idx.event_key]) === key; }).length;
    if (count !== known.length) throw new Error('STALE:這場的講題在試算表裡被新增或刪除了。請重新整理。');
    // 由下往上刪，前面的列號才不會跑掉
    known.map(function (r) { return r.row; }).sort(function (a, b) { return b - a; }).forEach(function (r) { deleteRowSafe_(tk, r); });
    deleteRowSafe_(ev, ref.row);
    return fresh_(start);
  });
}

// ---------- rundown（自動） ----------

// 前端存檔成功後另外呼叫、不等它。有人正在存就跳過：下一次存檔會再重建
function api_rebuildRundown() {
  requireUser_();
  var start = Date.now();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return { skipped: true };
  try { rebuildRundown_(); } finally { lock.releaseLock(); }
  return { ms: Date.now() - start };
}

// rundown 版面（由上往下）：
//   最上面「單場講座」區塊（接下來最近的一場，沿用原本 rundown 的版面）→ 空一列 → 表頭 → 每一場一塊
// 最右邊一欄（隱藏）記著每一列是哪一場、第幾個講題，給試算表的側邊欄知道點到的是什麼
var RUNDOWN_MAP_HEADER = '（編輯器用）';
var C = { ink: '#18181b', accent: '#2f55d4', soft: '#e7ecfc', mark: '#fff1b8', line: '#c4c4cc', muted: '#5d5d68' };

function rebuildRundown_() {
  try { PropertiesService.getDocumentProperties().deleteProperty('hl'); } catch (e) {} // 整頁重寫，舊的發光位置作廢
  var d = dataset_(events_(), talks_());
  var events = d.events.slice().sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
  var out = buildRundown(events, d.talks); // 預留的空位也照樣列出，顯示「（待邀約）」
  var today = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd');
  var next = events.filter(function (e) { return e.date >= today; })[0];
  var top = buildToday(next, next ? (d.talks[next.key] || []).filter(function (t) { return !t.placeholder; }) : []);

  var book = book_();
  var sh = book.getSheetByName(SHEET_RUNDOWN) || book.insertSheet(SHEET_RUNDOWN);
  var W = RUNDOWN_HEADER.length, WM = W + 1;
  var base = top.length ? top.length + 1 : 0;       // 表頭前面佔掉的列數（區塊＋空一列）
  var head = base + 1, first = head + 1;             // 表頭列、第一筆資料列（試算表列號）
  var n = head + out.values.length;
  if (sh.getMaxRows() < n) sh.insertRowsAfter(sh.getMaxRows(), n - sh.getMaxRows());
  if (sh.getMaxColumns() < WM) sh.insertColumnsAfter(sh.getMaxColumns(), WM - sh.getMaxColumns());
  var all = sh.getRange(1, 1, sh.getMaxRows(), sh.getMaxColumns());
  all.breakApart(); all.clear(); sh.setFrozenRows(0);

  // ---- 值：一次寫完 ----
  var blank = function () { var r = []; for (var i = 0; i < WM; i++) r.push(''); return r; };
  var matrix = [];
  top.forEach(function (r) {
    var row = blank();
    if (r.type === 'label') { row[0] = r.label; row[1] = r.text; } else row[0] = r.text;
    row[W] = next ? JSON.stringify({ kind: 'event', key: next.key }) : '';
    matrix.push(row);
  });
  if (top.length) matrix.push(blank());
  matrix.push(RUNDOWN_HEADER.concat([RUNDOWN_MAP_HEADER]));
  out.values.forEach(function (v, i) { matrix.push(v.concat([JSON.stringify(out.meta[i])])); });
  var range = sh.getRange(1, 1, matrix.length, WM);
  range.setNumberFormat('@'); // 全部寫成文字：講者名字、時間都不要被試算表自動轉型
  range.setValues(matrix);
  range.setVerticalAlignment('top').setWrap(true).setFontSize(10);

  // ---- 單場講座區塊 ----
  if (top.length) {
    top.forEach(function (r, i) {
      var row = i + 1;
      if (r.type === 'label') {
        sh.getRange(row, 2, 1, W - 1).merge();
        sh.getRange(row, 1).setBackground(C.soft).setFontWeight('bold').setVerticalAlignment('middle');
        sh.getRange(row, 2).setBackground('#ffffff').setFontSize(11);
      } else {
        sh.getRange(row, 1, 1, W).merge();
        sh.getRange(row, 1).setBackground(r.type === 'title' ? C.accent : C.soft).setFontColor(r.type === 'title' ? '#ffffff' : C.ink)
          .setFontWeight('bold').setFontSize(r.type === 'title' ? 13 : 11);
      }
    });
    // 網址可以點；今日講題的場次名稱加粗
    top.forEach(function (r, i) {
      var cell = sh.getRange(i + 1, r.type === 'label' ? 2 : 1);
      var rt = SpreadsheetApp.newRichTextValue().setText(r.text);
      var re = /https?:\/\/\S+/g, m;
      while ((m = re.exec(r.text))) rt.setLinkUrl(m.index, m.index + m[0].length, m[0]);
      if (r.bold) rt.setTextStyle(0, r.bold, SpreadsheetApp.newTextStyle().setBold(true).build());
      cell.setRichTextValue(rt.build());
    });
    sh.getRange(1, 1, top.length, W).setBorder(true, true, true, true, true, true, C.line, SpreadsheetApp.BorderStyle.SOLID);
  }

  // ---- 表頭與每一場 ----
  sh.getRange(head, 1, 1, W).setFontWeight('bold').setBackground(C.ink).setFontColor('#ffffff');
  // 凍結到表頭那一列：捲到下面時，單場講座區塊與「日期、講者、講題」表頭都還看得到
  sh.setFrozenRows(head);
  if (out.blocks.length) {
    var heads = [], dates = [], ends = [], labels = [];
    out.blocks.forEach(function (b) {
      var r0 = first + b.top;
      dates.push(sh.getRange(r0, 1, b.height, 1).getA1Notation());
      heads.push(sh.getRange(r0, 2, 1, W - 1).getA1Notation());
      ends.push(sh.getRange(r0 + b.height - 1, 1, 1, W).getA1Notation());
      if (b.height > 1) sh.getRange(r0, 1, b.height, 1).merge();
      if (b.promo) {
        var p0 = first + b.promo.top;
        // 「[宣傳事項]」一格往下合併，包住右邊每一則；每一則橫跨到最右邊，長的字才不會被切掉
        if (b.promo.height > 1) sh.getRange(p0, 3, b.promo.height, 1).merge();
        labels.push(sh.getRange(p0, 3).getA1Notation());
        for (var k = 0; k < b.promo.height; k++) sh.getRange(p0 + k, 4, 1, W - 3).merge();
      }
    });
    sh.getRangeList(dates).setFontWeight('bold');
    sh.getRangeList(heads).setBackground(C.soft).setFontWeight('bold');
    sh.getRangeList(ends).setBorder(null, null, true, null, null, null, C.line, SpreadsheetApp.BorderStyle.SOLID);
    if (labels.length) sh.getRangeList(labels).setFontColor(C.muted).setVerticalAlignment('middle');
  }
  // 講題格：講題粗體、簡介一般字
  var bold = SpreadsheetApp.newTextStyle().setBold(true).build();
  var rich = out.values.map(function (v, i) {
    var b2 = SpreadsheetApp.newRichTextValue().setText(String(v[3]));
    if (out.meta[i].kind === 'talk' && out.meta[i].bold) b2.setTextStyle(0, out.meta[i].bold, bold);
    return [b2.build()];
  });
  if (rich.length) sh.getRange(first, 4, rich.length, 1).setRichTextValues(rich);

  [110, 56, 180, 360, 48, 160, 160, 80].forEach(function (w, i) { sh.setColumnWidth(i + 1, w); });
  sh.hideColumns(WM);

  // 只是提醒，不是鎖死：這頁每次存檔都會被重寫，直接改會被蓋掉
  if (!sh.getProtections(SpreadsheetApp.ProtectionType.SHEET).length) {
    sh.protect().setDescription('這頁由 AI Monday 編輯器自動產生，直接改會被蓋掉。請用編輯器改。').setWarningOnly(true);
  }
}

// 手動重建 rundown（在 Apps Script 編輯器裡執行，或之後掛定時觸發）
function rebuildRundown() { requireUser_(); rebuildRundown_(); }
