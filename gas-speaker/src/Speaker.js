// AI Monday 連結版：講者頁＋連結版編輯器（GAS 網頁應用程式，伺服器端）
//
// 這個專案以「擁有者」身分執行、匿名可開，所以不用登入、不會有 Google 的授權警告。網址分兩種：
//   ?k=講者連結碼   → 講者頁（這個檔案）
//   ?e=編輯者連結碼 → 編輯器（Code.js、Index.html，由 gas/build.mjs 從 gas/src 複製過來，跟登入版同一份）
// 編輯器的每個對外函式都會先驗身分（requireUser_），拿講者連結的人沒辦法直接呼叫它們。
//
// 以下是講者頁：
// 一個講題一條連結（?k=講者連結碼）。講者不用登入、不會看到 Google 的授權警告，因為這個專案
// 以「擁有者」身分執行、開放匿名存取（appsscript.json）。代價是不知道來的是誰，所以：
//   - 只認連結碼：碼對不上、被停用（編輯器清掉了）、講座結束超過 LINK_DAYS 天，都看不到也送不出
//   - 只寫「講者修改（待確認）」分頁，從不寫「講題」表：揪松團在編輯器逐欄採用、按儲存才生效
//   - 送出前用跟編輯器同一份 lib.js 檢查；同一條連結一小時最多送 SUBMIT_LIMIT 次；每欄有長度上限
//
// 要讀寫哪份試算表寫在 Config.js（不進 repo）。lib.js 由 gas/build.mjs 從編輯器那邊複製過來。

var SUBMIT_LIMIT = 10;
var MAX_LEN = 5000;

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.e) {
    var who = editorAuth_(p.e);
    if (!who) return closedPage_('這條編輯連結已經停用', '請跟 AI Monday 工作小組的管理者要一條新的。');
    CURRENT_ = who;
    return editorPage_({ key: p.e });
  }
  var k = String(p.k || '').trim();
  var boot;
  try { boot = load_(k); } catch (err) { boot = { ok: false, reason: 'error' }; console.error(err); }
  if (boot.ok) boot.k = k; // 頁面在 iframe 裡讀不到網址上的 ?k=，由這裡帶過去
  var t = HtmlService.createTemplateFromFile('Page');
  t.boot = JSON.stringify(boot).replace(/</g, '\\u003c');
  return t.evaluate().setTitle('AI Monday 講者資料')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover');
}
function closedPage_(title, text) {
  return HtmlService.createHtmlOutput('<meta name="viewport" content="width=device-width, initial-scale=1"><div style="font:16px/1.6 system-ui,sans-serif;max-width:420px;margin:20vh auto;padding:0 20px;text-align:center"><h1 style="font-size:20px">' + title + '</h1><p style="color:#5d5d68">' + text + '</p></div>')
    .setTitle('AI Monday').addMetaTag('viewport', 'width=device-width, initial-scale=1');
}
// include_、book_ 用 Code.js（編輯器）的那一份：同一個專案裡同名函式會互相蓋掉
function today_() { return Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd'); }

function spTable_(name, cols) {
  var sh = book_().getSheetByName(name);
  var shown = sh.getDataRange().getDisplayValues();
  return { sheet: sh, idx: headerIndex(shown[0], cols), rows: shown.slice(1) };
}

// 連結碼 → 這個講題、它的場次。對不上或過期就回傳原因
function find_(k) {
  if (!/^[0-9a-f]{32}$/.test(k)) return { ok: false, reason: 'missing' };
  var tk = spTable_('講題', TALK_COLS);
  if (tk.idx.link_code < 0) return { ok: false, reason: 'missing' };
  var j = tk.rows.findIndex(function (r) { return r[tk.idx.link_code] === k; });
  if (j < 0) return { ok: false, reason: 'stopped' }; // 編輯器停用時會清掉碼，所以找不到＝停用
  var talk = rowToTalk(tk.rows[j], tk.idx);
  var ev = spTable_('場次', EVENT_COLS);
  var er = ev.rows.filter(function (r) { return r[ev.idx.key] === talk.event_key; })[0];
  if (!er) return { ok: false, reason: 'missing' };
  var e = rowToEvent(er, ev.idx);
  if (!linkAlive(e.date, today_())) return { ok: false, reason: 'expired' };
  return { ok: true, talk: talk, event: e };
}

// 講者上次送出、還沒處理的修改：表單預先填上，免得講者以為沒送成功、或重打一次
function lastPending_(k) {
  var sh = book_().getSheetByName(PENDING_SHEET);
  if (!sh || sh.getLastRow() < 2) return [];
  var rows = sh.getRange(2, 1, sh.getLastRow() - 1, PENDING_HEADER.length).getValues();
  var ci = PENDING_HEADER.indexOf('講者連結碼'), si = PENDING_HEADER.indexOf('狀態'), di = PENDING_HEADER.indexOf('資料');
  var out = [];
  rows.forEach(function (r) { if (r[ci] === k && r[si] === PENDING_STATUS.open) { try { out.push(JSON.parse(r[di])); } catch (e) {} } });
  return out;
}

function load_(k) {
  var f = find_(k);
  if (!f.ok) return f;
  var t = f.talk, e = f.event;
  var form = talkNorm(t);
  lastPending_(k).forEach(function (p) { form[p.field] = p.value; });
  return {
    ok: true, expires: linkExpiry(e.date), pendingCount: lastPending_(k).length,
    event: { date: e.date, series: e.series, theme: e.theme, start_time: e.start_time, end_time: e.end_time, format: e.format, venue: e.venue },
    talk: form, options: { licenses: LICENSES },
  };
}

// 講者送出。跟正式資料比，有變的欄位一欄一列寫進待確認；這條連結之前還沒處理的，標成「被新的取代」
function api_submit(k, data) {
  k = String(k || '').trim();
  var cache = CacheService.getScriptCache(), ck = 'n:' + k, n = Number(cache.get(ck) || 0);
  if (n >= SUBMIT_LIMIT) throw new Error('送出太多次了，請一小時後再試。');
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw new Error('系統忙碌中，請稍後再試一次。');
  try {
    var f = find_(k);
    if (!f.ok) throw new Error(f.reason === 'expired' ? '這條連結已經過期了。' : '這條連結已經停用了。');
    var clean = {
      title: String(data.title || ''), description: String(data.description || ''),
      speakers: (data.speakers || []).slice(0, 10).map(function (s) { return { name: String(s.name || ''), affiliation: String(s.affiliation || ''), url: String(s.url || '') }; }),
      duration_min: data.duration_min == null ? '' : String(data.duration_min), slides_url: String(data.slides_url || ''),
      video: String(data.video || ''), license: String(data.license || ''), keywords: String(data.keywords || ''),
    };
    if (JSON.stringify(clean).length > MAX_LEN * 3 || [clean.title, clean.description].some(function (s) { return s.length > MAX_LEN; })) throw new Error('內容太長了。');
    var norm = talkNorm(clean);
    var errs = validateTalk(Object.assign({}, norm, { keywords: norm.keywords }));
    if (errs.length) throw new Error(errs.join('\n'));
    var diff = talkDiff(f.talk, norm);

    var sh = book_().getSheetByName(PENDING_SHEET) || book_().insertSheet(PENDING_SHEET);
    if (sh.getLastRow() === 0) sh.appendRow(PENDING_HEADER);
    // 之前送的、還沒處理的：一律被這一次取代（這次沒改到的欄位，代表講者改回來了）
    if (sh.getLastRow() > 1) {
      var ci = PENDING_HEADER.indexOf('講者連結碼'), si = PENDING_HEADER.indexOf('狀態');
      var rows = sh.getRange(2, 1, sh.getLastRow() - 1, PENDING_HEADER.length).getValues();
      rows.forEach(function (r, i) { if (r[ci] === k && r[si] === PENDING_STATUS.open) sh.getRange(i + 2, si + 1).setValue(PENDING_STATUS.superseded); });
    }
    var now = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd HH:mm');
    var title = f.talk.title || fieldText('speakers', f.talk.speakers);
    var out = diff.map(function (d) {
      // 開頭是 = + - @ 的字，前面加 ' 才不會被試算表當成公式
      var safe = function (v) { return /^[=+\-@]/.test(v) ? "'" + v : v; };
      return [now, k, f.talk.event_key, safe(title), d.label, safe(d.oldText), safe(d.newText), JSON.stringify({ field: d.field, value: d.value }), PENDING_STATUS.open, '', ''];
    });
    if (out.length) sh.getRange(sh.getLastRow() + 1, 1, out.length, PENDING_HEADER.length).setValues(out);
    cache.put(ck, String(n + 1), 3600);
    return { changed: diff.map(function (d) { return d.label; }), expires: linkExpiry(f.event.date) };
  } finally { lock.releaseLock(); }
}
