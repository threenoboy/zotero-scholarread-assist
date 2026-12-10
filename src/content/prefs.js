/* ScholarRead Assist — 首选项页接线脚本。
 *
 * 由 PreferencePanes.register 的 scripts 数组加载（在首选项窗口沙箱内执行）。
 * 框架只把 src 片段解析后插入文档，片段内联 <script> 不会执行、vbox 的 onload
 * 也不会在插入后触发，因此这里延迟到片段落盘后，再回调 bootstrap 暴露的钩子。
 */
(function () {
  function wire() {
    try {
      if (typeof Zotero !== "undefined" && Zotero.LitBridge &&
        typeof Zotero.LitBridge.onPrefsLoad === "function") {
        Zotero.LitBridge.onPrefsLoad(window);
      }
    } catch (e) {
      try { Zotero.debug("[LitBridge] prefs wire failed: " + e); } catch (e2) {}
    }
  }

  function schedule() {
    // 等片段插入文档后再抓取控件接线
    setTimeout(wire, 80);
  }

  if (typeof document !== "undefined" && document.readyState === "complete") {
    schedule();
  } else if (typeof window !== "undefined") {
    window.addEventListener("load", schedule);
  } else {
    schedule();
  }
})();
