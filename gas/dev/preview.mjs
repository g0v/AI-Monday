// 產生本機預覽頁：Index.html ＋ lib.js ＋ mock.js ＋ 試算表的資料（現抓，不存進 repo）
// 用法：AIMONDAY_SHEET=<試算表 ID> node gas/dev/preview.mjs <輸出的 html 路徑>
import fs from 'node:fs';

const id = process.env.AIMONDAY_SHEET;
const out = process.argv[2];
if (!id || !out) { console.error('用法：AIMONDAY_SHEET=<ID> node gas/dev/preview.mjs <out.html>'); process.exit(1); }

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
const get = async (gid) => parseCsv(await (await fetch(`https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=${gid}`)).text());
const [events, talks] = await Promise.all([get('1021523876'), get('2123466296')]);

const src = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8');
// Index.html 裡的 GAS scriptlet 換成本機的東西：lib.js、試算表資料、假後端
const inject = `<script>${src('../src/lib.js')}</script>
<script>window.__SHEETS=${JSON.stringify({ events, talks }).replace(/</g, '\\u003c')};</script>
<script>window.__PENDING_SEED=${JSON.stringify(JSON.parse(process.env.AIMONDAY_PENDING || '[]'))};</script>
<script>${src('./mock.js')}</script>`;
// 正式環境的 viewport 由 Code.js 的 addMetaTag 加上，Index.html 本身沒有，預覽要自己補
const html = src('../src/Index.html')
  .replace('<meta charset="utf-8">', '<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">')
  .replace("<?!= include_('LibClient') ?>", () => inject)
  .replace('<?!= boot ?>', 'null') // 不預先帶資料：順便看得到 skeleton
  .replace('<?!= debug ?>', 'true')
  .replace('<?!= key ?>', JSON.stringify(process.env.AIMONDAY_KEY || ''))
  .replace('<?!= sidebar ?>', process.env.AIMONDAY_SIDEBAR ? JSON.stringify(process.env.AIMONDAY_SIDEBAR === 'dialog' ? 'dialog' : 'sidebar') : 'false');
if (html.includes('<?')) throw new Error('還有沒替換的 scriptlet');
fs.writeFileSync(out, html);
console.log(`✓ ${out}（${events.length - 1} 場、${talks.length - 1} 列講題）`);
