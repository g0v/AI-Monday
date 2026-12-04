// AI Monday 編輯器：GAS 網頁應用程式（伺服器端）
//
// 資料仍然存在「場次」「講題」兩張表，格式完全不變，所以 civictech-tw-data 的同步程式不用改。
// 這支程式只是幫忙填：一個表單填完一場，代號由它配對；每次存檔後重新產生「rundown（自動）」分頁。
//
// 部署設定（appsscript.json）：以「存取網頁應用程式的使用者」身分執行。
// 寫入試算表用的是填寫者自己的權限，沒有編輯權限的人自然寫不進去，不用另外維護白名單。
//
// 怎麼確定改的是對的那一列：前端拿到每一列時，同時拿到那一列當下的內容（snap）。
// 存檔前先比對，不一樣就代表有人在試算表裡動過，停下來請他重新整理，不要蓋掉別人的修改。

var SHEET_EVENTS = '場次';
var SHEET_TALKS = '講題';
var SHEET_RUNDOWN = 'rundown（自動）';

function doGet() {
  return HtmlService.createTemplateFromFile('Index').evaluate()
    .setTitle('AI Monday 編輯器')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover');
}

// ---------- 試算表存取 ----------

function book_() {
  // 先看指令碼屬性，再看 Config.js；都沒有就用指令碼附著的那份試算表
  var id = PropertiesService.getScriptProperties().getProperty('SHEET_ID') || (typeof SHEET_ID !== 'undefined' && SHEET_ID);
  return id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
}

function table_(name, cols, required) {
  var sh = book_().getSheetByName(name);
  if (!sh) throw new Error('找不到「' + name + '」分頁');
  var range = sh.getDataRange();
  var shown = range.getDisplayValues();
  var idx = headerIndex(shown[0], cols);
  var missing = missingCols(idx, cols, required);
  if (missing.length) throw new Error('「' + name + '」分頁找不到欄位：' + missing.join('、'));
  return { sheet: sh, idx: idx, header: shown[0], rows: shown.slice(1) };
}
function events_() { return table_(SHEET_EVENTS, EVENT_COLS, ['key', 'date', 'series', 'status', 'start_time', 'end_time']); }
function talks_() { return table_(SHEET_TALKS, TALK_COLS, ['event_key', 'speakers', 'title']); }

// 一列在這張表認得的欄位的內容，用來比對「有沒有人動過」
function snap_(t, row) {
  return Object.keys(t.idx).filter(function (k) { return t.idx[k] >= 0; })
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
  var lock = LockService.getDocumentLock() || LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw new Error('有其他人正在存檔，請稍後再試一次。');
  try { return fn(); } finally { lock.releaseLock(); }
}

// 新的一列照「範本列」的方式寫：範本那格是公式就複製公式，否則寫值並沿用儲存格格式。
// 試算表的代號、日期欄可能是公式或日期格式，這樣不管它現在是哪一種，新資料都會跟舊資料長得一樣
function writeRow_(t, rowNum, cells, templateRowNum) {
  var sh = t.sheet;
  Object.keys(cells).forEach(function (k) {
    var c = t.idx[k];
    if (c < 0) return;
    var target = sh.getRange(rowNum, c + 1);
    var tplValue = null, tplFormat = '';
    if (templateRowNum) {
      var tpl = sh.getRange(templateRowNum, c + 1);
      var f = tpl.getFormulaR1C1();
      if (f) { target.setFormulaR1C1(f); return; }
      tplValue = tpl.getValue(); tplFormat = tpl.getNumberFormat();
      if (templateRowNum !== rowNum) target.setNumberFormat(tplFormat);
    }
    target.setValue(valueFor_(k, cells[k], tplValue, tplFormat));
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

// 新的一列要繼承格式、下拉選單：用 insertRowAfter，再拿隔壁一列當範本
function insertAt_(sh, beforeRowNum, lastRowNum) {
  if (beforeRowNum > lastRowNum) { sh.insertRowAfter(lastRowNum); return { row: lastRowNum + 1, tpl: lastRowNum >= 2 ? lastRowNum : null }; }
  sh.insertRowBefore(beforeRowNum);
  return { row: beforeRowNum, tpl: beforeRowNum + 1 };
}

// ---------- 給前端的 API ----------

function api_bootstrap() {
  var ev = events_();
  var tk = talks_(), talkCount = {};
  tk.rows.forEach(function (r) {
    var t = rowToTalk(r, tk.idx);
    if (t.event_key && !isHole_(t)) talkCount[t.event_key] = (talkCount[t.event_key] || 0) + 1;
  });
  var list = ev.rows.map(function (r, i) {
    if (isBlank_(r)) return null;
    var e = rowToEvent(r, ev.idx);
    return { key: e.key, date: e.date, series: e.series, theme: e.theme, status: e.status, start_time: e.start_time, talks: talkCount[e.key] || 0 };
  }).filter(Boolean);
  var series = SERIES.slice();
  list.forEach(function (e) { if (e.series && series.indexOf(e.series) < 0) series.push(e.series); });
  return {
    user: Session.getActiveUser().getEmail(),
    sheetUrl: book_().getUrl(),
    events: list,
    options: { series: series, status: EVENT_STATUS, formats: FORMATS, licenses: LICENSES },
  };
}

function api_getEvent(key) {
  var ev = events_(), tk = talks_();
  var i = ev.rows.findIndex(function (r) { return String(r[ev.idx.key]) === key; });
  if (i < 0) throw new Error('找不到場次「' + key + '」，可能剛被改名或刪掉了。請回列表重新整理。');
  var talks = [];
  tk.rows.forEach(function (r, j) {
    if (String(r[tk.idx.event_key]) !== key) return;
    var t = rowToTalk(r, tk.idx);
    t.ref = { row: j + 2, snap: snap_(tk, r) };
    t.placeholder = isHole_(t);
    talks.push(t);
  });
  var e = rowToEvent(ev.rows[i], ev.idx);
  e.ref = { row: i + 2, snap: snap_(ev, ev.rows[i]) };
  return { event: e, talks: talks };
}

// ref 為 null＝新增。回傳新的場次代號
function api_saveEvent(data, ref) {
  return withLock_(function () {
    var ev = events_();
    var others = ev.rows.map(function (r, i) { return { i: i, e: rowToEvent(r, ev.idx) }; })
      .filter(function (o) { return o.e.date && (!ref || o.i !== ref.row - 2); })
      .map(function (o) { return o.e; });
    var errs = validateEvent(data, others);
    if (errs.length) throw new Error(errs.join('\n'));
    var cells = eventToCells(data);
    var oldKey = null, rowNum;

    if (ref) {
      var row = check_(ev, ref);
      oldKey = String(row[ev.idx.key]);
      // 日期或系列沒變就不重寫代號：保留試算表裡原本的寫法（公式或手打的字）
      var old = rowToEvent(row, ev.idx);
      if (old.date === data.date && old.series === data.series) delete cells.key;
      // 原本就沒有的欄位不動，例如有些人會在備註寫給自己看的東西
      ['meeting_url', 'memo'].forEach(function (k) { if (data[k] == null) delete cells[k]; });
      if (old.date === data.date) delete cells.date;
      rowNum = ref.row;
      writeRow_(ev, rowNum, cells, rowNum); // 拿自己當範本：原本是公式的格子照舊是公式

    } else {
      // 插在日期順序對的位置
      var before = ev.rows.findIndex(function (r) { var d = isoDate(r[ev.idx.date]); return d && d > data.date; });
      var lastData = lastDataRow_(ev);
      var at = insertAt_(ev.sheet, before < 0 ? lastData + 1 : before + 2, lastData);
      rowNum = at.row;
      copyLook_(ev.sheet, at.tpl, rowNum);
      writeRow_(ev, rowNum, cells, at.tpl);
    }
    SpreadsheetApp.flush();
    var newKey = ev.sheet.getRange(rowNum, ev.idx.key + 1).getDisplayValue();

    // 代號變了（改了日期或系列），講題表裡指向舊代號的列要跟著改
    if (oldKey && newKey !== oldKey) {
      var tk = talks_();
      tk.rows.forEach(function (r, j) {
        if (String(r[tk.idx.event_key]) === oldKey) tk.sheet.getRange(j + 2, tk.idx.event_key + 1).setValue(newKey);
      });
    }
    rebuildRundown_();
    return newKey;
  });
}

function lastDataRow_(t) {
  for (var i = t.rows.length - 1; i >= 0; i--) if (!isBlank_(t.rows[i])) return i + 2;
  return 1;
}
// 新的一列沿用範本列的格式與下拉選單
function copyLook_(sh, tplRow, rowNum) {
  if (!tplRow) return;
  var w = sh.getLastColumn();
  var src = sh.getRange(tplRow, 1, 1, w), dst = sh.getRange(rowNum, 1, 1, w);
  src.copyTo(dst, SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
  src.copyTo(dst, SpreadsheetApp.CopyPasteType.PASTE_DATA_VALIDATION, false);
}

// 新增講題：同一場有預留的空列就先填它；沒有就插在這場最後一個講題後面
function api_saveTalk(eventKey, data, ref) {
  return withLock_(function () {
    var errs = validateTalk(data);
    if (errs.length) throw new Error(errs.join('\n'));
    var tk = talks_();
    var cells = talkToCells(data, eventKey);
    if (ref) {
      var row = check_(tk, ref);
      if (String(row[tk.idx.event_key]) !== eventKey) throw new Error('STALE:這個講題已經不屬於這一場了。請重新整理。');
      delete cells.event_key;
      writeRow_(tk, ref.row, cells, ref.row);
    } else {
      var ev = events_();
      if (!ev.rows.some(function (r) { return String(r[ev.idx.key]) === eventKey; })) throw new Error('找不到場次「' + eventKey + '」。');
      var mine = [];
      tk.rows.forEach(function (r, j) { if (String(r[tk.idx.event_key]) === eventKey) mine.push(j); });
      var hole = mine.filter(function (j) { return isHole_(rowToTalk(tk.rows[j], tk.idx)); })[0];
      if (hole != null) {
        delete cells.event_key;
        writeRow_(tk, hole + 2, cells, hole + 2);
      } else {
        var after = mine.length ? mine[mine.length - 1] + 2 : talkInsertPoint_(tk, ev, eventKey);
        tk.sheet.insertRowAfter(after);
        var tplRow = after >= 2 ? after : null;
        copyLook_(tk.sheet, tplRow, after + 1);
        writeRow_(tk, after + 1, cells, tplRow);
      }
    }
    rebuildRundown_();
    return true;
  });
}

// 這場還沒有任何講題列：插在「日期比它早的場次」的最後一個講題後面
function talkInsertPoint_(tk, ev, eventKey) {
  var dateOf = {};
  ev.rows.forEach(function (r) { dateOf[String(r[ev.idx.key])] = isoDate(r[ev.idx.date]); });
  var mine = dateOf[eventKey], best = 1;
  tk.rows.forEach(function (r, j) {
    var d = dateOf[String(r[tk.idx.event_key])];
    if (d && d <= mine) best = j + 2;
  });
  return best;
}

function api_deleteTalk(ref) {
  return withLock_(function () {
    var tk = talks_();
    check_(tk, ref);
    tk.sheet.deleteRow(ref.row);
    rebuildRundown_();
    return true;
  });
}

// 上下移動：交換兩列的內容（只動這張表認得的欄位）
function api_swapTalks(refA, refB) {
  return withLock_(function () {
    var tk = talks_();
    var a = check_(tk, refA), b = check_(tk, refB);
    if (String(a[tk.idx.event_key]) !== String(b[tk.idx.event_key])) throw new Error('STALE:兩個講題不在同一場，請重新整理。');
    var cols = Object.keys(tk.idx).filter(function (k) { return tk.idx[k] >= 0 && k !== 'event_key'; });
    cols.forEach(function (k) {
      var c = tk.idx[k] + 1;
      var ra = tk.sheet.getRange(refA.row, c), rb = tk.sheet.getRange(refB.row, c);
      var va = ra.getValue(), vb = rb.getValue();
      ra.setValue(vb); rb.setValue(va);
    });
    rebuildRundown_();
    return true;
  });
}

// ---------- rundown（自動） ----------

function rebuildRundown_() {
  SpreadsheetApp.flush();
  var ev = events_(), tk = talks_();
  var events = ev.rows.filter(function (r) { return !isBlank_(r); })
    .map(function (r) { return rowToEvent(r, ev.idx); })
    .filter(function (e) { return e.date && e.key; })
    .sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
  var byKey = {};
  // 預留的空位也照樣列出，rundown 上顯示「（待邀約）」
  tk.rows.forEach(function (r) {
    var t = rowToTalk(r, tk.idx);
    if (t.event_key) (byKey[t.event_key] = byKey[t.event_key] || []).push(t);
  });
  var out = buildRundown(events, byKey);

  var book = book_();
  var sh = book.getSheetByName(SHEET_RUNDOWN) || book.insertSheet(SHEET_RUNDOWN);
  var W = RUNDOWN_HEADER.length;
  var all = sh.getRange(1, 1, Math.max(sh.getMaxRows(), 1), Math.max(sh.getMaxColumns(), W));
  all.breakApart(); all.clear(); all.clearDataValidations();
  var n = out.values.length + 1;
  if (sh.getMaxRows() < n) sh.insertRowsAfter(sh.getMaxRows(), n - sh.getMaxRows());

  var body = sh.getRange(1, 1, n, W);
  // 全部寫成文字：講者名字、時間都不要被試算表自動轉型
  body.setNumberFormat('@');
  body.setValues([RUNDOWN_HEADER].concat(out.values));
  body.setVerticalAlignment('top').setWrap(true).setFontSize(10);
  sh.getRange(1, 1, 1, W).setFontWeight('bold').setBackground('#18181b').setFontColor('#ffffff');
  sh.setFrozenRows(1);

  out.blocks.forEach(function (b) {
    var top = b.top + 2;
    sh.getRange(top, 1, b.height, 1).merge().setFontWeight('bold');
    sh.getRange(top, 2, 1, W - 1).setBackground('#e7ecfc').setFontWeight('bold');
    sh.getRange(top + b.height - 1, 1, 1, W).setBorder(null, null, true, null, null, null, '#c4c4cc', SpreadsheetApp.BorderStyle.SOLID);
  });
  [110, 56, 180, 360, 48, 160, 160, 80].forEach(function (w, i) { sh.setColumnWidth(i + 1, w); });

  // 只是提醒，不是鎖死：這頁每次存檔都會被重寫，直接改會被蓋掉
  if (!sh.getProtections(SpreadsheetApp.ProtectionType.SHEET).length) {
    sh.protect().setDescription('這頁由 AI Monday 編輯器自動產生，直接改會被蓋掉。請用編輯器改。').setWarningOnly(true);
  }
}

// 手動重建 rundown（在 Apps Script 編輯器裡執行，或之後掛定時觸發）
function rebuildRundown() { rebuildRundown_(); }
