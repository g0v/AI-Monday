// 把 gas/src/lib.js 包成 LibClient.html（編輯器與講者頁的前端都用），並複製一份 lib.js 給講者頁專案。
// GAS 的 HtmlService 只能引入 .html，讀不到 .js 的原始碼，所以要這一步。產出檔都不進 repo。
// 用法：node gas/build.mjs（npm run gas:push、speaker:push 會先跑它）
import fs from 'node:fs';
const lib = fs.readFileSync(new URL('./src/lib.js', import.meta.url), 'utf8');
const client = `<!-- 由 gas/build.mjs 從 gas/src/lib.js 產生，不要直接改 -->\n<script>\n${lib.replace(/<\/script/gi, '<\\/script')}\n</script>\n`;
fs.writeFileSync(new URL('./src/LibClient.html', import.meta.url), client);
fs.writeFileSync(new URL('../gas-speaker/src/LibClient.html', import.meta.url), client);
fs.writeFileSync(new URL('../gas-speaker/src/lib.js', import.meta.url), `// 由 gas/build.mjs 從 gas/src/lib.js 複製，不要直接改\n${lib}`);
console.log('✓ gas/src/LibClient.html、gas-speaker/src/{lib.js,LibClient.html}');
