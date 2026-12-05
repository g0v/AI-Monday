// 純邏輯：欄位定義、試算表列 ↔ 物件、檢查規則、rundown 排版。
// 不呼叫任何 Google 服務，所以同一份檔案在 GAS 與 Node（測試）都能跑。
//
// 檢查規則刻意跟 civictech-tw-data 的 scripts/sync-aimonday.mjs 對齊：
// 同步程式會警告或擋下的寫法，這裡在送出前就先擋掉，讓試算表裡只有乾淨的資料。
// 改這裡的規則前，先看同步程式那邊怎麼讀。

/* eslint-disable no-unused-vars */

var EVENT_COLS = {
  key: '場次', date: '日期', series: '系列', theme: '場次主題', status: '狀態',
  start_time: '開始時間', end_time: '結束時間', format: '形式', venue: '地點',
  meeting_url: '線上會議網址', notes_url: '共筆', promotions: '宣傳', sponsor: '贊助', memo: '備註',
};
var TALK_COLS = {
  event_key: '場次', speakers: '講者', affiliations: '講者單位', speaker_urls: '講者網址',
  title: '講題', description: '簡介', duration_min: '時間長度', slides_url: '簡報',
  video: '影片', keywords: '關鍵字', license: '影像授權', link_code: '講者連結碼',
};

// ---------- 講者自助修改 ----------
// 講者頁只把修改寫進這張分頁；揪松團在編輯器逐欄採用、按儲存，才寫進「講題」表
var PENDING_SHEET = '講者修改（待確認）';
var PENDING_HEADER = ['送出時間', '講者連結碼', '場次', '講題', '欄位', '原本', '改成', '資料', '狀態', '處理的人', '處理時間'];
var PENDING_STATUS = { open: '待確認', taken: '已採用', rejected: '不採用', superseded: '被新的取代' };
// 講者能改的欄位（講題的全部欄位），照表單上的順序
var TALK_FIELDS = [
  ['title', '講題'], ['description', '簡介'], ['speakers', '講者'], ['duration_min', '時間長度'],
  ['slides_url', '簡報'], ['video', '影片'], ['license', '錄影授權'], ['keywords', '關鍵字'],
];
var LINK_DAYS = 30; // 講座結束後幾天，連結自動失效

// 一個欄位的值 → 給人看的字
function fieldText(field, v) {
  if (field === 'speakers') return (v || []).filter(function (s) { return trimStr(s.name); }).map(function (s) {
    return trimStr(s.name) + (trimStr(s.affiliation) ? '（' + trimStr(s.affiliation) + '）' : '') + (trimStr(s.url) ? ' ' + trimStr(s.url) : '');
  }).join('、');
  if (field === 'keywords') return (v || []).join('、');
  return trimStr(v == null ? '' : String(v));
}
// 講題資料正規化成可比較的形式（講者去掉空的、關鍵字成陣列）
function talkNorm(t) {
  return {
    title: trimStr(t.title), description: trimStr(t.description),
    speakers: (t.speakers || []).map(function (s) { return { name: trimStr(s.name), affiliation: trimStr(s.affiliation), url: trimStr(s.url) }; })
      .filter(function (s) { return s.name || s.affiliation || s.url; }),
    duration_min: t.duration_min === '' || t.duration_min == null ? '' : String(t.duration_min).trim(),
    slides_url: trimStr(t.slides_url), video: t.license === '無錄影' ? '' : trimStr(t.video), license: t.license || '',
    keywords: Array.isArray(t.keywords) ? t.keywords.map(trimStr).filter(Boolean) : String(t.keywords || '').split(/[、,，]/).map(trimStr).filter(Boolean),
  };
}
// 講者送來的 vs 目前的：有變的欄位，一欄一筆
function talkDiff(before, after) {
  var a = talkNorm(before), b = talkNorm(after), out = [];
  TALK_FIELDS.forEach(function (f) {
    var k = f[0];
    if (JSON.stringify(a[k]) === JSON.stringify(b[k])) return;
    out.push({ field: k, label: f[1], oldText: fieldText(k, a[k]), newText: fieldText(k, b[k]), value: b[k] });
  });
  return out;
}
// 連結還能不能用：講座日期過了 LINK_DAYS 天就失效。today 是 'YYYY-MM-DD'（台北時間）
function linkExpiry(eventDate) {
  var p = eventDate.split('-').map(Number);
  var d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + LINK_DAYS));
  return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
}
function linkAlive(eventDate, today) { return !!eventDate && today <= linkExpiry(eventDate); }

var SERIES = ['AI Monday', 'g0v 國會松', 'COSCUP'];
var SERIES_SLUG = { 'AI Monday': 'ai-monday', 'g0v 國會松': 'congressthon', COSCUP: 'coscup' };
var EVENT_STATUS = ['已排定', '邀約中', '已完成', '停辦'];
var TIME_REQUIRED = ['已完成', '已排定'];
var FORMATS = ['線上', '實體', '混合'];
// 表單上的選項 → 寫進試算表的字。「無錄影」是同步程式認得的「確定沒有錄影」
var LICENSES = ['CC-BY', 'CC-BY-ND', 'CC-BY-SA', '待詢問', '無錄影'];
var WEEKDAYS = '日一二三四五六';

// 同步程式的個資掃描：輸出到開放資料的欄位裡有 email 或手機號碼，整份同步會失敗
var PII = [/[\w.+-]+@[\w-]+\.[\w.-]+/, /(?<!\d)09\d{2}-?\d{3}-?\d{3}(?!\d)/];

function trimStr(s) { return s == null ? '' : String(s).replace(/^[ \t　]+|\s+$/g, ''); }
function isUrl(s) { return /^https?:\/\/\S+$/.test(s); }
function lines(s) { return String(s || '').split('\n').map(function (x) { return x.trim(); }); }

// ---------- 日期與代號 ----------

// 「2026-02-08 (週日)」「2026-02-08」或 Date → '2026-02-08'
function isoDate(v) {
  if (v instanceof Date) {
    return v.getFullYear() + '-' + pad2(v.getMonth() + 1) + '-' + pad2(v.getDate());
  }
  var m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? m[0] : '';
}
function pad2(n) { return (n < 10 ? '0' : '') + n; }
function weekday(iso) {
  var p = iso.split('-').map(Number);
  return WEEKDAYS[new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay()];
}
function validDate(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  var p = iso.split('-').map(Number);
  var d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
  return d.getUTCFullYear() === p[0] && d.getUTCMonth() === p[1] - 1 && d.getUTCDate() === p[2];
}
// 試算表現有的寫法：「260208 (日) ｜g0v 國會松」
function eventKey(iso, series) {
  return iso.slice(2).replace(/-/g, '') + ' (' + weekday(iso) + ') ｜' + series;
}
// 「日期」欄是文字時的寫法：「2026-02-08 (週日)」
function dateText(iso) { return iso + ' (週' + weekday(iso) + ')'; }
function slugify(series) {
  return SERIES_SLUG[series] || series.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}
// 同步程式用來當網址的 id：同一天同一系列只能有一場
function eventId(iso, series) { return iso + '-' + slugify(series); }

function normTime(s) {
  var m = trimStr(s).match(/^(\d{1,2}):(\d{2})/);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return pad2(Number(m[1])) + ':' + m[2];
}

// ---------- 列 ↔ 物件 ----------

// header：試算表第一列；回傳 { 內部名稱: 欄位索引 }，找不到的欄位是 -1
function headerIndex(header, cols) {
  var idx = {};
  Object.keys(cols).forEach(function (k) {
    idx[k] = header.findIndex(function (h) { return String(h).replace(/\s+/g, '') === cols[k]; });
  });
  return idx;
}
function missingCols(idx, cols, required) {
  return required.filter(function (k) { return idx[k] === -1; }).map(function (k) { return cols[k]; });
}

function pick(row, idx) {
  var o = {};
  Object.keys(idx).forEach(function (k) { o[k] = idx[k] >= 0 ? trimStr(row[idx[k]]) : ''; });
  return o;
}

// 「宣傳」：每則以 "- " 開頭；沒有 "- " 的行併回上一則（同步程式的讀法）
function parsePromotions(s) {
  var items = [];
  lines(s).forEach(function (line) {
    if (!line) return;
    if (line.charAt(0) === '-') items.push(line.replace(/^-\s*/, ''));
    else if (items.length) items[items.length - 1] += '\n' + line;
    else items.push(line);
  });
  return items;
}
function formatPromotions(items) {
  return items.map(trimStr).filter(Boolean).map(function (t) { return '- ' + t; }).join('\n');
}

function rowToEvent(row, idx) {
  var r = pick(row, idx);
  return {
    key: r.key, date: isoDate(r.date), series: r.series, theme: r.theme, status: r.status,
    start_time: normTime(r.start_time) || r.start_time, end_time: normTime(r.end_time) || r.end_time,
    format: r.format, venue: r.venue, meeting_url: r.meeting_url, notes_url: r.notes_url,
    promotions: parsePromotions(r.promotions), sponsor: r.sponsor, memo: r.memo,
  };
}

// 講者／單位／網址：一人一行、行序對齊；單位或網址只有一行時套用到所有人（同步程式的讀法）
function rowToTalk(row, idx) {
  var r = pick(row, idx);
  var names = lines(r.speakers).filter(Boolean);
  function col(s) {
    if (!s) return names.map(function () { return ''; });
    var vs = lines(s);
    while (vs.length > names.length && vs[vs.length - 1] === '') vs.pop();
    if (vs.length === 1) return names.map(function () { return vs[0]; });
    return names.map(function (_, i) { var v = vs[i] || ''; return v === '-' ? '' : v; });
  }
  var affs = col(r.affiliations), urls = col(r.speaker_urls);
  var video = r.video, license = r.license;
  if (/^(x|無|無錄影|無影片)$/i.test(video)) { video = ''; if (!license) license = '無錄影'; }
  if (/^(x|無|無影片)$/i.test(license)) license = '無錄影';
  // 「cc-by」「CC BY」「CC-BY」都是同一種
  var lic = license.toUpperCase().replace(/\s+/g, '-').replace(/^CCBY/, 'CC-BY').replace(/^CC-BY(ND|SA)$/, 'CC-BY-$1');
  if (LICENSES.indexOf(lic) >= 0) license = lic;
  if (license === '待確認') license = '待詢問';
  return {
    event_key: r.event_key,
    speakers: names.map(function (n, i) { return { name: n, affiliation: affs[i], url: urls[i] }; }),
    title: r.title, description: r.description, duration_min: r.duration_min,
    slides_url: r.slides_url, video: video,
    keywords: r.keywords ? r.keywords.split(/[、,，]/).map(trimStr).filter(Boolean) : [],
    license: license,
    link_code: r.link_code || '',
  };
}

// 物件 → { 內部名稱: 要寫進儲存格的字 }
function eventToCells(e) {
  return {
    key: eventKey(e.date, e.series), date: e.date, series: e.series, theme: trimStr(e.theme),
    status: e.status, start_time: e.start_time || '', end_time: e.end_time || '',
    format: e.format || '', venue: trimStr(e.venue), meeting_url: trimStr(e.meeting_url),
    notes_url: trimStr(e.notes_url), promotions: formatPromotions(e.promotions || []),
    sponsor: trimStr(e.sponsor), memo: trimStr(e.memo),
  };
}

function talkToCells(t, eventKeyValue) {
  var sp = (t.speakers || []).map(function (s) {
    return { name: trimStr(s.name), affiliation: trimStr(s.affiliation), url: trimStr(s.url) };
  }).filter(function (s) { return s.name; });
  // 多位講者時，空的那格寫「-」：同步程式把「-」當成這一位沒有值。
  // 留空的話，尾端的空行會被削掉，剩一行時就會被套用到所有講者
  function join(field) {
    var vs = sp.map(function (s) { return s[field]; });
    if (!vs.some(Boolean)) return '';
    // 大家都一樣（例如同一個團隊）就只寫一次，跟試算表原本的寫法一致
    if (vs.every(function (v) { return v === vs[0]; })) return vs[0];
    return vs.map(function (v) { return v || '-'; }).join('\n');
  }
  return {
    event_key: eventKeyValue,
    speakers: sp.map(function (s) { return s.name; }).join('\n'),
    affiliations: join('affiliation'), speaker_urls: join('url'),
    title: trimStr(t.title), description: trimStr(t.description),
    duration_min: t.duration_min === '' || t.duration_min == null ? '' : Number(t.duration_min),
    slides_url: trimStr(t.slides_url),
    video: t.license === '無錄影' ? '' : trimStr(t.video),
    keywords: (t.keywords || []).map(trimStr).filter(Boolean).join('、'),
    license: t.license || '',
    // 講者連結碼跟著講題走：拖拉換順序時整列內容換位子，碼也要一起換，連結才不會對到別人
    link_code: t.link_code || '',
  };
}

// ---------- 檢查 ----------

function piiIn(fields) {
  for (var i = 0; i < fields.length; i++) {
    for (var j = 0; j < PII.length; j++) {
      var m = String(fields[i][1] || '').match(PII[j]);
      if (m && m[0].indexOf('://') < 0) return fields[i][0] + '裡有 email 或電話（「' + m[0] + '」）。這欄會公開成開放資料，請拿掉';
    }
  }
  return null;
}

// others：其他場次 [{key, date, series}]，用來擋重複。回傳錯誤訊息陣列，空陣列＝可以存
function validateEvent(e, others) {
  var errs = [];
  if (!validDate(e.date || '')) errs.push('日期沒填或不存在');
  if (!trimStr(e.series)) errs.push('系列沒填');
  if (EVENT_STATUS.indexOf(e.status) < 0) errs.push('請選狀態');
  if (e.format && FORMATS.indexOf(e.format) < 0) errs.push('形式只能是線上、實體或混合');
  var start = e.start_time ? normTime(e.start_time) : null;
  var end = e.end_time ? normTime(e.end_time) : null;
  if (e.start_time && !start) errs.push('開始時間看不懂');
  if (e.end_time && !end) errs.push('結束時間看不懂');
  if (TIME_REQUIRED.indexOf(e.status) >= 0 && (!start || !end)) errs.push('狀態是「' + e.status + '」時，開始和結束時間都要填（網站的日曆要用）');
  if (start && end && end <= start) errs.push('結束時間要晚於開始時間');
  if (end && !start) errs.push('有結束時間就要有開始時間');
  if (e.notes_url && !isUrl(trimStr(e.notes_url))) errs.push('共筆要是網址（https:// 開頭）');
  if (e.meeting_url && !isUrl(trimStr(e.meeting_url))) errs.push('線上會議網址要是網址（https:// 開頭）');
  if (!errs.length) {
    var id = eventId(e.date, trimStr(e.series));
    (others || []).forEach(function (o) {
      if (o.date && o.series && eventId(o.date, o.series) === id) errs.push('同一天已經有一場「' + o.series + '」了');
    });
  }
  // 線上會議網址、備註不會輸出成開放資料，不掃
  var pii = piiIn([['場次主題', e.theme], ['地點', e.venue], ['宣傳', (e.promotions || []).join('\n')], ['贊助', e.sponsor]]);
  if (pii) errs.push(pii);
  return errs;
}

function videoOk(s) {
  var m = String(s).match(/^https?:\/\/(?:www\.|m\.)?(?:youtu\.be\/([\w-]{11})|youtube\.com\/(?:watch\?(?:.*&)?v=|live\/|embed\/|shorts\/)([\w-]{11}))/);
  return !!m;
}

// 什麼都沒填的講題：試算表裡預留的空位（網站上顯示「待邀約」），不用檢查
function talkIsEmpty(t) {
  var sp = (t.speakers || []).filter(function (s) { return trimStr(s.name) || trimStr(s.affiliation) || trimStr(s.url); });
  return !sp.length && !trimStr(t.title) && !trimStr(t.description) && (t.duration_min === '' || t.duration_min == null) &&
    !trimStr(t.slides_url) && !trimStr(t.video) && !(t.keywords || []).length && !t.license;
}

function validateTalk(t) {
  var errs = [];
  var sp = (t.speakers || []).filter(function (s) { return trimStr(s.name); });
  (t.speakers || []).forEach(function (s, i) {
    if (!trimStr(s.name) && (trimStr(s.affiliation) || trimStr(s.url))) errs.push('第 ' + (i + 1) + ' 位講者填了單位或網址，但沒有名字');
    if (trimStr(s.url) && !isUrl(trimStr(s.url))) errs.push('第 ' + (i + 1) + ' 位講者的網址要是網址（https:// 開頭）');
  });
  if (sp.some(function (s) { return /\n/.test(s.name) || /\n/.test(s.affiliation || '') || /\n/.test(s.url || ''); })) errs.push('講者的名字、單位、網址不能換行');
  var d = t.duration_min;
  if (d !== '' && d != null && !(Number(d) > 0 && Number.isInteger(Number(d)))) errs.push('時間長度要是正整數（分鐘）');
  if (t.slides_url && !isUrl(trimStr(t.slides_url))) errs.push('簡報要是網址（https:// 開頭）');
  if (t.video && t.license !== '無錄影' && !videoOk(trimStr(t.video))) errs.push('影片要是 YouTube 網址');
  if (t.license && LICENSES.indexOf(t.license) < 0) errs.push('授權請從選項裡選');
  if (!trimStr(t.title) && !sp.length) errs.push('講題和講者至少要填一個（還沒邀到人的空位，講題可以先寫「待邀約」）');
  var pii = piiIn([['講者', sp.map(function (s) { return s.name + ' ' + (s.affiliation || ''); }).join('\n')], ['講題', t.title], ['簡介', t.description], ['關鍵字', (t.keywords || []).join('、')]]);
  if (pii) errs.push(pii);
  return errs;
}

// ---------- rundown ----------

// events：rowToEvent 的結果（依日期排好），talksByKey：{ 場次代號: [rowToTalk 結果] }
// 回傳 { values: 二維陣列, blocks: [{ top, height, headerRow }] }（列號從 0 起算，不含表頭）
var RUNDOWN_HEADER = ['日期', '時間', '講者', '講題', '長度', '簡報', '影片', '授權'];

function addMinutes(hhmm, min) {
  var p = hhmm.split(':').map(Number);
  var t = p[0] * 60 + p[1] + min;
  return pad2(Math.floor(t / 60) % 24) + ':' + pad2(t % 60);
}

function speakerText(t) {
  return t.speakers.map(function (s) { return s.name + (s.affiliation ? '（' + s.affiliation + '）' : ''); }).join('\n');
}

// 每一列都附上 meta：{ kind: 'event'|'talk'|'promo', key: 場次代號, i: 第幾個講題, bold: 講題格要加粗的字數 }
// 側邊欄靠它知道點到的那一格是哪一場、哪個講題；宣傳事項的範圍（promo）用來合併儲存格
function buildRundown(events, talksByKey) {
  var values = [], blocks = [], meta = [];
  var W = RUNDOWN_HEADER.length;
  function row(cells, m) { var r = cells.slice(); while (r.length < W) r.push(''); values.push(r); meta.push(m); }
  events.forEach(function (e) {
    var top = values.length;
    var y = e.date.slice(0, 4), md = Number(e.date.slice(5, 7)) + '/' + Number(e.date.slice(8, 10));
    var when = [e.start_time && e.end_time ? e.start_time + '–' + e.end_time : '', e.format, e.venue].filter(Boolean).join('｜');
    row([y + '\n' + md + '（' + weekday(e.date) + '）\n' + e.series,
      '', e.status, (e.theme || e.series) + (when ? '\n' + when : '')], { kind: 'event', key: e.key });
    var clock = normTime(e.start_time);
    (talksByKey[e.key] || []).forEach(function (t, i) {
      var d = Number(t.duration_min) || 0;
      var title = t.title || (t.speakers.length ? '' : '（待邀約）');
      // 講題格：講題（粗體）＋換行＋簡介
      var cell = title + (t.description ? (title ? '\n' : '') + t.description : '');
      row(['', clock || '', speakerText(t), cell, d || '', t.slides_url,
        t.video || (t.license === '無錄影' ? '無錄影' : ''), t.license === '無錄影' ? '' : t.license], { kind: 'talk', key: e.key, i: i, bold: title.length });
      if (clock && d) clock = addMinutes(clock, d);
      else clock = null; // 有一段沒寫長度，後面的時間就推不出來，不要亂寫
    });
    // 宣傳事項與贊助：左邊一格「[宣傳事項]」合併包住右邊所有列
    var pTop = values.length;
    (e.promotions || []).forEach(function (p) { row(['', '', '', p], { kind: 'promo', key: e.key }); });
    if (e.sponsor) row(['', '', '', '💡感謝 ' + e.sponsor + ' 贊助'], { kind: 'promo', key: e.key });
    var promo = values.length > pTop ? { top: pTop, height: values.length - pTop } : null;
    if (promo) values[pTop][2] = '[宣傳事項]';
    blocks.push({ top: top, height: values.length - top, headerRow: top, promo: promo });
  });
  return { values: values, blocks: blocks, meta: meta };
}

// rundown 最上面的「單場講座」區塊（沿用原本 rundown 的版面）：日期時間、會議室、今日講題、交流頻道
var RUNDOWN_CHANNEL = '歡迎加入 g0v Slack #ai-learning https://g0v.hackmd.io/@jothon/joing0vslack';
// 回傳 [{ type: 'title'|'line'|'label', label, text }]，沒有場次就是空陣列
function buildToday(e, talks) {
  if (!e) return [];
  var p = e.date.split('-').map(Number);
  var rows = [{ type: 'title', text: p[1] + '/' + p[2] + ' 週' + weekday(e.date) + (e.start_time ? ' ' + e.start_time + (e.end_time ? '-' + e.end_time : '') : '') + (e.venue ? '　' + e.venue : '') }];
  if (e.meeting_url) rows.push({ type: 'line', text: '線上會議室 → ' + e.meeting_url });
  var lines = (talks || []).filter(function (t) { return t.speakers.length && t.title; })
    .map(function (t) { return '講者：' + t.speakers.map(function (s) { return s.name; }).join('、') + '，講題：' + t.title; });
  rows.push({ type: 'label', label: '今日講題', text: [e.theme].concat(lines).filter(Boolean).join('\n') || '（還沒有講題）', bold: (e.theme || '').length });
  rows.push({ type: 'label', label: '交流頻道', text: RUNDOWN_CHANNEL });
  return rows;
}

if (typeof module !== 'undefined') {
  module.exports = {
    EVENT_COLS: EVENT_COLS, TALK_COLS: TALK_COLS, SERIES: SERIES, EVENT_STATUS: EVENT_STATUS, FORMATS: FORMATS, LICENSES: LICENSES,
    isoDate: isoDate, eventKey: eventKey, dateText: dateText, eventId: eventId, normTime: normTime, weekday: weekday,
    headerIndex: headerIndex, missingCols: missingCols, rowToEvent: rowToEvent, rowToTalk: rowToTalk,
    eventToCells: eventToCells, talkToCells: talkToCells, parsePromotions: parsePromotions, formatPromotions: formatPromotions,
    validateEvent: validateEvent, validateTalk: validateTalk, talkIsEmpty: talkIsEmpty,
    talkDiff: talkDiff, talkNorm: talkNorm, fieldText: fieldText, linkExpiry: linkExpiry, linkAlive: linkAlive, TALK_FIELDS: TALK_FIELDS, buildRundown: buildRundown, buildToday: buildToday, RUNDOWN_HEADER: RUNDOWN_HEADER,
  };
}
