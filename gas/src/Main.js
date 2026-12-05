// Google 帳號登入版編輯器的入口（只在 gas/ 這個專案）。
// 以「存取者」身分執行：寫試算表用的是登入者自己的權限
function doGet(e) {
  return editorPage_({ debug: !!(e && e.parameter && e.parameter.debug) });
}
