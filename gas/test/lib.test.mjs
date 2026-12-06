// node --test gas/test/
// 想拿真實資料驗「讀進來再寫回去不會改壞」：AIMONDAY_SHEET=<試算表 ID> node --test gas/test/
// （真實資料裡有 email，所以不存成 fixture、不進 repo，每次現抓）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// lib.js 是給 GAS 的一般腳本（全域函式），repo 又是 "type": "module"，所以用 vm 載入
const L = (() => {
  const ctx = { module: { exports: {} } };
  vm.runInNewContext(fs.readFileSync(new URL('../src/lib.js', import.meta.url), 'utf8'), ctx);
  // vm 裡產生的物件跟這邊的 Object 不是同一個，deepStrictEqual 會判不相等：回傳值一律轉一手
  const out = {};
  for (const [k, v] of Object.entries(ctx.module.exports)) {
    out[k] = typeof v === 'function' ? (...a) => { const r = v(...a); return r === undefined ? r : JSON.parse(JSON.stringify(r)); } : JSON.parse(JSON.stringify(v));
  }
  return out;
})();

const talkHeader = Object.values(L.TALK_COLS);
const eventHeader = Object.values(L.EVENT_COLS);
const tIdx = L.headerIndex(talkHeader, L.TALK_COLS);
const eIdx = L.headerIndex(eventHeader, L.EVENT_COLS);
const asRow = (cells, cols) => Object.keys(cols).map((k) => (cells[k] == null ? '' : String(cells[k])));

test('代號與日期的寫法跟試算表一致', () => {
  assert.equal(L.eventKey('2026-02-08', 'g0v 國會松'), '260208 (日) ｜g0v 國會松');
  assert.equal(L.dateText('2026-02-08'), '2026-02-08 (週日)');
  assert.equal(L.isoDate('2026-02-08 (週日)'), '2026-02-08');
  assert.equal(L.normTime('9:05'), '09:05');
  assert.equal(L.normTime('25:00'), null);
});

test('多位講者：缺的那格寫「-」，讀回來還是對齊', () => {
  const t = { speakers: [{ name: 'A', affiliation: '甲', url: '' }, { name: 'B', affiliation: '', url: 'https://b.tw' }], title: 'x', keywords: [] };
  const cells = L.talkToCells(t, 'k');
  assert.equal(cells.affiliations, '甲\n-');
  assert.equal(cells.speaker_urls, '-\nhttps://b.tw');
  const back = L.rowToTalk(asRow(cells, L.TALK_COLS), tIdx);
  assert.deepEqual(back.speakers, [{ name: 'A', affiliation: '甲', url: '' }, { name: 'B', affiliation: '', url: 'https://b.tw' }]);
});

test('單位只有一行時套用到所有講者（同步程式的讀法）', () => {
  const row = asRow({ event_key: 'k', speakers: 'Ann\nJC', affiliations: '藥品仿單白話文運動', title: 't' }, L.TALK_COLS);
  const t = L.rowToTalk(row, tIdx);
  assert.deepEqual(t.speakers.map((s) => s.affiliation), ['藥品仿單白話文運動', '藥品仿單白話文運動']);
});

test('授權與「沒有錄影」的各種寫法', () => {
  const r = (video, license) => L.rowToTalk(asRow({ event_key: 'k', title: 't', video, license }, L.TALK_COLS), tIdx);
  assert.equal(r('', 'cc-by').license, 'CC-BY');
  assert.equal(r('', 'CC BY').license, 'CC-BY');
  assert.equal(r('', 'CC-BY-ND').license, 'CC-BY-ND');
  assert.equal(r('', 'cc by nd').license, 'CC-BY-ND');
  assert.deepEqual([r('X', '').video, r('X', '').license], ['', '無錄影']);
  assert.equal(r('', '待確認').license, '待詢問');
  // 選了無錄影，影片欄寫回去是空的
  assert.equal(L.talkToCells({ speakers: [], title: 't', video: 'https://youtu.be/abcdefghijk', license: '無錄影', keywords: [] }, 'k').video, '');
});

test('宣傳：一則多行也能來回', () => {
  const items = ['01/09 黑客松\n．高雄場', '訂閱電子報 https://x.tw'];
  const s = L.formatPromotions(items);
  assert.equal(s, '- 01/09 黑客松\n．高雄場\n- 訂閱電子報 https://x.tw');
  assert.deepEqual(L.parsePromotions(s), items);
});

test('場次檢查：跟同步程式擋的一樣', () => {
  const ok = { date: '2026-12-07', series: 'AI Monday', status: '已排定', start_time: '20:00', end_time: '21:30', format: '線上', promotions: [] };
  assert.deepEqual(L.validateEvent(ok, []), []);
  assert.match(L.validateEvent({ ...ok, end_time: '' }, []).join(), /開始和結束時間都要填/);
  assert.match(L.validateEvent({ ...ok, end_time: '19:00' }, []).join(), /晚於/);
  assert.match(L.validateEvent({ ...ok, date: '2026-02-30' }, []).join(), /日期/);
  assert.match(L.validateEvent(ok, [{ date: '2026-12-07', series: 'AI Monday' }]).join(), /同一天/);
  assert.deepEqual(L.validateEvent({ ...ok, status: '邀約中', start_time: '', end_time: '' }, []), []);
  assert.match(L.validateEvent({ ...ok, promotions: ['報名請寫信 a@b.tw'] }, []).join(), /email/);
  // 線上會議網址不公開，不掃個資
  assert.deepEqual(L.validateEvent({ ...ok, meeting_url: 'https://meet.example/a@b' }, []), []);
});

test('講題檢查', () => {
  const ok = { title: 't', speakers: [{ name: 'A', affiliation: '', url: '' }], keywords: [] };
  assert.deepEqual(L.validateTalk(ok), []);
  assert.deepEqual(L.validateTalk({ ...ok, video: 'https://youtu.be/0oMPoMS1nN4?si=x&t=3725' }), []);
  assert.deepEqual(L.validateTalk({ ...ok, video: 'https://www.youtube.com/watch?v=0oMPoMS1nN4&t=1772s' }), []);
  assert.match(L.validateTalk({ ...ok, video: 'https://vimeo.com/1' }).join(), /YouTube/);
  assert.match(L.validateTalk({ ...ok, duration_min: '1.5' }).join(), /正整數/);
  assert.match(L.validateTalk({ ...ok, speakers: [{ name: '', affiliation: '甲' }] }).join(), /沒有名字/);
  assert.match(L.validateTalk({ title: '', speakers: [], keywords: [] }).join(), /至少/);
  assert.match(L.validateTalk({ ...ok, description: '聯絡 0912-345-678' }).join(), /電話/);
});

test('rundown：依長度推算時間、講題格帶簡介、宣傳事項一塊', () => {
  const e = { key: 'k', date: '2026-12-07', series: 'AI Monday', theme: '座談', status: '已排定', start_time: '20:00', end_time: '21:30', format: '線上', venue: '', promotions: ['黑客松', '電子報'], sponsor: '某基金會' };
  const sp = (n) => [{ name: n, affiliation: '', url: '' }];
  const talks = [
    { speakers: sp('A'), title: 'a', description: '簡介 a', duration_min: '10', keywords: [], license: '' },
    { speakers: sp('B'), title: 'b', duration_min: '', keywords: [], license: '' },
    { speakers: sp('C'), title: 'c', duration_min: '10', keywords: [], license: '' },
  ];
  const { values, blocks, meta } = L.buildRundown([e], { k: talks });
  assert.equal(values[0][0], '2026\n12/7（一）\nAI Monday');
  assert.deepEqual(values.slice(1, 4).map((r) => r[1]), ['20:00', '20:10', '']);
  assert.equal(values[1][3], 'a\n簡介 a');
  assert.deepEqual(meta[1], { kind: 'talk', key: 'k', i: 0, bold: 1 });
  assert.deepEqual(values.slice(4).map((r) => [r[2], r[3]]), [['[宣傳事項]', '黑客松'], ['', '電子報'], ['', '💡感謝 某基金會 贊助']]);
  assert.deepEqual(blocks, [{ top: 0, height: 7, headerRow: 0, promo: { top: 4, height: 3 } }]);
});

test('單場講座區塊：日期時間、會議室、今日講題、交流頻道', () => {
  const e = { key: 'k', date: '2026-12-07', series: 'AI Monday', theme: 'AI 培力課程推廣經驗座談', start_time: '20:00', end_time: '21:30', meeting_url: 'https://meet.example/x' };
  const rows = L.buildToday(e, [
    { speakers: [{ name: '林靜' }], title: '課程設計' },
    { speakers: [], title: 'QA' },
  ]);
  assert.equal(rows[0].text, '12/7 週一 20:00-21:30');
  assert.equal(rows[1].text, '線上會議室 → https://meet.example/x');
  assert.equal(rows[2].text, 'AI 培力課程推廣經驗座談\n講者：林靜，講題：課程設計');
  assert.equal(rows[3].label, '交流頻道');
  assert.deepEqual(L.buildToday(null, []), []);
});

// ---------- 真實資料 ----------

function parseCsv(text) {
  const rows = []; let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (c === '"') q = false; else field += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(field); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}
async function sheet(gid) {
  const res = await fetch(`https://docs.google.com/spreadsheets/d/${process.env.AIMONDAY_SHEET}/export?format=csv&gid=${gid}`);
  return parseCsv(await res.text());
}

test('真實資料：每一列讀進來再寫回去，意思不變', { skip: !process.env.AIMONDAY_SHEET && '沒設 AIMONDAY_SHEET' }, async () => {
  const [[eh, ...er], [th, ...tr]] = await Promise.all([sheet('1021523876'), sheet('2123466296')]);
  const ei = L.headerIndex(eh, L.EVENT_COLS), ti = L.headerIndex(th, L.TALK_COLS);
  const changed = [];
  for (const r of er) {
    if (r.every((c) => !c.trim())) continue;
    const e = L.rowToEvent(r, ei);
    const cells = L.eventToCells(e);
    // 代號要跟試算表現有的一字不差，否則講題會對不上
    assert.equal(cells.key, e.key, `代號算出來不一樣：${e.key}`);
    const back = L.rowToEvent(asRow({ ...cells, date: L.dateText(cells.date) }, L.EVENT_COLS), eIdx);
    assert.deepEqual(back, e, `場次 ${e.key}`);
    assert.deepEqual(L.validateEvent(e, []), [], `現有的場次 ${e.key} 應該通過檢查`);
  }
  for (const [n, r] of tr.entries()) {
    const t = L.rowToTalk(r, ti);
    if (!t.event_key) continue;
    const cells = L.talkToCells(t, t.event_key);
    const back = L.rowToTalk(asRow(cells, L.TALK_COLS), tIdx);
    assert.deepEqual(back, t, `講題第 ${n + 2} 列`);
    for (const k of Object.keys(L.TALK_COLS)) {
      const before = (r[ti[k]] ?? '').replace(/^[ \t　]+|\s+$/g, ''), after = String(cells[k]);
      if (before !== after) changed.push(`第 ${n + 2} 列 ${L.TALK_COLS[k]}：「${before}」→「${after}」`);
    }
  }
  // 寫回去時字面會變的地方（正規化），印出來給人看，不算失敗
  if (changed.length) console.log(`字面會被正規化的格子 ${changed.length} 個：\n  ` + changed.join('\n  '));
});

test('講者送來的修改：只列出真的有變的欄位', () => {
  const cur = { title: '舊講題', description: '舊簡介', speakers: [{ name: '林靜', affiliation: '', url: '' }], duration_min: '10', slides_url: '', video: '', license: '', keywords: ['AI'] };
  assert.deepEqual(L.talkDiff(cur, { ...cur }), []);
  // 講者那邊的關鍵字是字串、時間長度是數字，意思一樣就不算改
  assert.deepEqual(L.talkDiff(cur, { ...cur, keywords: 'AI', duration_min: 10 }), []);
  const d = L.talkDiff(cur, { ...cur, description: '新簡介', speakers: [{ name: '林靜', affiliation: '某協會', url: '' }, { name: '', affiliation: '', url: '' }] });
  assert.deepEqual(d.map((x) => x.field), ['description', 'speakers']);
  assert.equal(d[1].oldText, '林靜');
  assert.equal(d[1].newText, '林靜（某協會）');
  assert.deepEqual(d[1].value, [{ name: '林靜', affiliation: '某協會', url: '' }]);
  // 選了無錄影，影片欄當作空的
  assert.deepEqual(L.talkDiff({ ...cur, video: 'https://youtu.be/abcdefghijk' }, { ...cur, video: 'https://youtu.be/abcdefghijk', license: '無錄影' }).map((x) => x.field), ['video', 'license']);
});

test('講者連結：講座後 30 天失效', () => {
  assert.equal(L.linkExpiry('2026-12-07'), '2027-01-06');
  assert.equal(L.linkAlive('2026-12-07', '2027-01-06'), true);
  assert.equal(L.linkAlive('2026-12-07', '2027-01-07'), false);
  assert.equal(L.linkAlive('2027-02-01', '2026-12-05'), true); // 還沒辦的場次當然可以改
  assert.equal(L.linkAlive('', '2026-12-05'), false);
});

test('講者連結碼跟著講題走（拖拉換位子時一起搬）', () => {
  const cells = L.talkToCells({ speakers: [{ name: 'A' }], title: 't', keywords: [], link_code: 'abc' }, 'k');
  assert.equal(cells.link_code, 'abc');
  assert.equal(L.rowToTalk(asRow(cells, L.TALK_COLS), tIdx).link_code, 'abc');
});
