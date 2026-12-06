// 把 gas/src/lib.js 包成 LibClient.html（編輯器與講者頁的前端都用），並複製一份 lib.js 給講者頁專案。
// GAS 的 HtmlService 只能引入 .html，讀不到 .js 的原始碼，所以要這一步。產出檔都不進 repo。
// 用法：node gas/build.mjs（npm run gas:push、speaker:push 會先跑它）
import fs from 'node:fs';
const lib = fs.readFileSync(new URL('./src/lib.js', import.meta.url), 'utf8');
const client = `<!-- 由 gas/build.mjs 從 gas/src/lib.js 產生，不要直接改 -->\n<script>\n${lib.replace(/<\/script/gi, '<\\/script')}\n</script>\n`;
fs.writeFileSync(new URL('./src/LibClient.html', import.meta.url), client);
fs.writeFileSync(new URL('../gas-speaker/src/LibClient.html', import.meta.url), client);
fs.writeFileSync(new URL('../gas-speaker/src/lib.js', import.meta.url), `// 由 gas/build.mjs 從 gas/src/lib.js 複製，不要直接改\n${lib}`);
// 連結版編輯器：跟登入版同一份程式（doGet 在 Speaker.js，負責分流講者頁與編輯器）
for (const f of ['Code.js', 'Index.html']) fs.copyFileSync(new URL('./src/' + f, import.meta.url), new URL('../gas-speaker/src/' + f, import.meta.url));
// 試算表側邊欄（gas-bound）：跟編輯器同一份程式，只換設定檔與 appsscript.json
const bound = new URL('../gas-bound/', import.meta.url);
if (fs.existsSync(bound)) {
  fs.mkdirSync(new URL('src/', bound), { recursive: true });
  for (const f of ['Code.js', 'Index.html', 'lib.js', 'LibClient.html']) fs.copyFileSync(new URL('./src/' + f, import.meta.url), new URL('src/' + f, bound));
  fs.copyFileSync(new URL('appsscript.json', bound), new URL('src/appsscript.json', bound));
  if (fs.existsSync(new URL('Config.js', bound))) fs.copyFileSync(new URL('Config.js', bound), new URL('src/Config.js', bound));
}
console.log('✓ gas/src/LibClient.html、gas-speaker/src/{lib.js,LibClient.html,Code.js,Index.html}、gas-bound/src/');
