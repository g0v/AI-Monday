// 把 src/lib.js 包成 src/LibClient.html，讓前端也能用同一份檢查規則（填錯當下就知道，不用等伺服器）。
// GAS 的 HtmlService 只能引入 .html，讀不到 .js 的原始碼，所以要這一步。產出檔不進 repo。
// 用法：node gas/build.mjs（npm run gas:push 會先跑它）
import fs from 'node:fs';
const lib = fs.readFileSync(new URL('./src/lib.js', import.meta.url), 'utf8');
fs.writeFileSync(new URL('./src/LibClient.html', import.meta.url),
  `<!-- 由 gas/build.mjs 從 lib.js 產生，不要直接改 -->\n<script>\n${lib.replace(/<\/script/gi, '<\\/script')}\n</script>\n`);
console.log('✓ gas/src/LibClient.html');
