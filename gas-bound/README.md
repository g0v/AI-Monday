# gas-bound：試算表裡的側邊欄

跟 `gas/`（編輯器）是**同一份程式**，只是附著在試算表上，所以能在試算表上方加「AI Monday」選單、打開側邊欄。
側邊欄開著時，在 rundown、場次或講題表點一格，就會切到那一場、展開那個講題。

Google 不允許「點儲存格就自動打開側邊欄」，所以要從選單開一次。

## 第一次設定

1. 在試算表「擴充功能 → Apps Script」建立附著的指令碼，到「專案設定」複製**指令碼 ID**
2. 在這個資料夾建 `.clasp.json`：`{ "scriptId": "<指令碼 ID>", "rootDir": "src" }`
3. 複製 `Config.example.js` 成 `Config.js`，填上講者頁網址
4. `npm run bound:push`（會把 `gas/src` 的程式和這裡的設定組進 `src/` 再推上去）
5. 重新整理試算表，上方出現「AI Monday」選單；第一次開會要授權

`src/` 是組出來的，不進 repo；要改程式請改 `gas/src/`。
