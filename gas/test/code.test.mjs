// Code.js 裡不碰 Google 服務的小函式（陣列公式偵測、壞掉的代號）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const ctx = {};
vm.runInNewContext(fs.readFileSync(new URL('../src/lib.js', import.meta.url), 'utf8') + '\n' + fs.readFileSync(new URL('../src/Code.js', import.meta.url), 'utf8'), ctx);

test('找得出陣列公式算的欄位，普通公式不算', () => {
  const formulas = [
    ['', '', ''],
    ['=ARRAYFORMULA(IF(B2:B="",,TEXT(B2:B,"yymmdd")&" ｜"&C2:C))', '', '=B2+1'],
    ['', '', '=B3+1'],
  ];
  assert.deepEqual(Object.keys(ctx.computedCols_(formulas)), ['0']);
  assert.deepEqual(Object.keys(ctx.computedCols_([['=map(A2:A, LAMBDA(x, x))']])), ['0']);
  assert.deepEqual(Object.keys(ctx.computedCols_([['=SUM(A1:A3)']])), []);
});

test('代號是空的或 #REF! 的列要被點名', () => {
  const ev = { idx: ctx.headerIndex(Object.values(ctx.EVENT_COLS), ctx.EVENT_COLS), rows: [] };
  const row = (key, date) => { const r = Object.values(ctx.EVENT_COLS).map(() => ''); r[ev.idx.key] = key; r[ev.idx.date] = date; return r; };
  ev.rows = [row('#REF!', '2026-02-08 (週日)'), row('', '2026-06-22 (週一)'), row('261209 (三) ｜AI Monday', '2026-12-09 (週三)'), row('', '')];
  assert.deepEqual([...ctx.brokenKeys_(ev)], [2, 3]);
});

test('刪掉放著陣列公式的那一列時，只清空資料、不刪整列', () => {
  const log = [];
  const formulasOf = { 2: ['=ARRAYFORMULA(B2:B&C2:C)', '', ''], 3: ['', '', ''] };
  const sheet = {
    getRange: (r, c, h, w) => ({
      getFormulas: () => [formulasOf[r]],
      clearContent: () => log.push(`clear ${r},${c}`),
    }),
    deleteRow: (r) => log.push(`delete ${r}`),
  };
  const t = { sheet, width: 3, computed: { 0: true } };
  assert.equal(ctx.deleteRowSafe_(t, 3), 'deleted');
  assert.equal(ctx.deleteRowSafe_(t, 2), 'cleared');
  assert.deepEqual(log, ['delete 3', 'clear 2,2', 'clear 2,3']);
});

test('審核：講者的值經過 talkNorm 後才寫（關鍵字字串、講者陣列都對）', () => {
  const talk = { title: 't', description: '', speakers: [{ name: 'A', affiliation: '', url: '' }], duration_min: '10', slides_url: '', video: '', license: '', keywords: [] };
  const norm = (field, value) => ctx.talkNorm(Object.assign({}, talk, { [field]: value }))[field];
  assert.deepEqual(JSON.parse(JSON.stringify(norm('keywords', '地端模型、醫療'))), ['地端模型', '醫療']);
  assert.deepEqual(JSON.parse(JSON.stringify(norm('speakers', [{ name: 'A', affiliation: '甲', url: '' }, { name: '', affiliation: '', url: '' }]))), [{ name: 'A', affiliation: '甲', url: '' }]);
  assert.equal(norm('duration_min', 15), '15');
});

// ---------- 身分把關（連結版專案是匿名可開的，每個對外函式都要先驗身分） ----------
function authCtx({ email = '', editors = [] } = {}) {
  const rows = [['名字', '連結碼', '管理者', '狀態', '建立時間', '最後使用'], ...editors];
  const sheet = { getLastRow: () => rows.length, getRange: (r, c, h = 1, w = 1) => ({ getDisplayValues: () => rows.slice(r - 1, r - 1 + h).map((x) => x.slice(c - 1, c - 1 + w)), setValue: () => {} }) };
  const c = {
    Session: { getActiveUser: () => ({ getEmail: () => email }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put: () => {} }) },
    Utilities: { formatDate: () => 'now' },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => null }) },
    SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: (n) => (n === '編輯者' ? sheet : null) }) },
  };
  vm.runInNewContext(fs.readFileSync(new URL('../src/lib.js', import.meta.url), 'utf8') + '\n' + fs.readFileSync(new URL('../src/Code.js', import.meta.url), 'utf8'), c);
  return c;
}
const K_ADMIN = 'a'.repeat(32), K_EDITOR = 'b'.repeat(32), K_OFF = 'c'.repeat(32);
const EDITORS = [['管理員', K_ADMIN, '是', '啟用', '', ''], ['小明', K_EDITOR, '否', '啟用', '', ''], ['離職', K_OFF, '是', '停用', '', '']];

test('沒登入、沒帶連結碼：直接呼叫存檔會被拒絕', () => {
  const c = authCtx({ editors: EDITORS });
  assert.throws(() => c.api_saveEventAll({}), /AUTH:/);
  assert.throws(() => c.api_deleteEvent({}), /AUTH:/);
  assert.throws(() => c.api_editors(), /AUTH:/);
  assert.throws(() => c.rebuildRundown(), /AUTH:/);
});

test('連結碼：錯的、停用的都擋；對的放行並記下是誰', () => {
  const c = authCtx({ editors: EDITORS });
  assert.throws(() => c.api_call('x'.repeat(32), 'api_editors', []), /AUTH:/);
  assert.throws(() => c.api_call(K_OFF, 'api_editors', []), /AUTH:/);
  assert.throws(() => c.api_call(K_ADMIN, 'api_nope', []), /不認得/);
  const r = c.api_call(K_ADMIN, 'api_editors', []);
  assert.equal(r.me, '管理員');
  assert.equal(r.editors.length, 3);
});

test('不是管理者：可以編輯，但不能管理編輯者', () => {
  const c = authCtx({ editors: EDITORS });
  assert.throws(() => c.api_call(K_EDITOR, 'api_editors', []), /只有管理者/);
});

test('用 Google 帳號登入（網頁版、側邊欄）：當作管理者', () => {
  const c = authCtx({ email: 'someone@example.org', editors: EDITORS });
  assert.equal(c.api_editors().me, 'someone@example.org');
});

test('Index.html 用到的樣板變數，每個產生頁面的地方都有設定', () => {
  const html = fs.readFileSync(new URL('../src/Index.html', import.meta.url), 'utf8');
  const code = fs.readFileSync(new URL('../src/Code.js', import.meta.url), 'utf8');
  const vars = [...new Set([...html.matchAll(/<\?!?=\s*(\w+)\s*\?>/g)].map((m) => m[1]))];
  // 產生頁面的函式：用 createTemplateFromFile('Index') 的那些
  const makers = [...code.matchAll(/function (\w+)\([^)]*\) \{\n(?:(?!\nfunction )[\s\S])*?createTemplateFromFile\('Index'\)(?:(?!\nfunction )[\s\S])*?\n\}/g)];
  assert.ok(makers.length >= 2, '找得到產生頁面的函式');
  for (const m of makers) {
    for (const v of vars) assert.match(m[0], new RegExp('t\\.' + v + '\\s*='), `${m[1]} 沒有設定 ${v}`);
  }
});
