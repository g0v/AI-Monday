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
