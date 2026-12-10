/* ScholarRead Assist — 独立进度小窗脚本。
 * 渲染数据由插件单例通过 window.LitBridgeProgress.render(tasks) 推入；
 * 窗口加载时若能访问主 Zotero 对象，则先拉取一次当前任务列表。 */
(function () {
  function esc(s) { return String(s == null ? "" : s); }
  var STATUS = { waiting: "等待中", running: "进行中", done: "✓ 完成", fail: "✗ 失败" };
  var KIND = { run: "◐", done: "✓", fail: "✗", info: "·" };

  function makeEl(doc, tag, cls, text) {
    var e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function render(tasks) {
    var doc = document;
    var box = doc.getElementById("lb-progress-tasks");
    if (!box) return;
    box.textContent = "";
    tasks = tasks || [];
    if (!tasks.length) {
      box.appendChild(makeEl(doc, "div", "lb-pg-empty", "暂无进行中的任务。"));
      return;
    }
    tasks.forEach(function (task) {
      var card = makeEl(doc, "div", "lb-pg-card lb-pg-" + task.status);
      var headText = esc(task.title) + " · " + (STATUS[task.status] || task.status);
      if (task.progress && task.progress.total > 0) {
        headText += " · " + task.progress.done + "/" + task.progress.total +
          (task.progress.label ? " " + esc(task.progress.label) : "");
      }
      card.appendChild(makeEl(doc, "div", "lb-pg-head", headText));
      if (task.model) card.appendChild(makeEl(doc, "div", "lb-pg-model", "模型：" + esc(task.model)));
      (task.lines || []).forEach(function (ln) {
        var icon = KIND[ln.kind] || "·";
        card.appendChild(makeEl(doc, "div", "lb-pg-line " + ln.kind, icon + " " + esc(ln.text)));
      });
      if (task.summary) card.appendChild(makeEl(doc, "div", "lb-pg-summary", esc(task.summary)));
      if (task.status === "waiting") {
        var cancelBtn = makeEl(doc, "button", "lb-pg-cancel", "取消");
        cancelBtn.addEventListener("click", function () {
          try {
            var LB = window.Zotero && window.Zotero.LitBridge;
            if (LB && typeof LB._cancelTaskById === "function") LB._cancelTaskById(task.id);
          } catch (e) {}
        });
        card.appendChild(cancelBtn);
      }
      box.appendChild(card);
    });
  }

  function pullFromPlugin() {
    try {
      var z = window.Zotero || (window.arguments && window.arguments[0] && window.arguments[0].Zotero);
      if (z && z.LitBridge && Array.isArray(z.LitBridge._allTasks)) render(z.LitBridge._allTasks);
    } catch (e) {}
  }

  window.LitBridgeProgress = { render: render, refresh: pullFromPlugin };
  if (document.readyState === "complete" || document.readyState === "interactive") {
    pullFromPlugin();
  } else {
    window.addEventListener("load", pullFromPlugin);
  }
})();