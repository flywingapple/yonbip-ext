// 模具管理扩展脚本 v1：台账页注入「审核入库并回写」按钮 + afterAudit 钩子
// 加载机制：页面模板 extscripturls -> cb.requireInner (RequireJS) -> doAction("init", viewmodel)
define([], function () {
  function log(msg) { try { console.log("[mold-ext] " + msg); } catch (e) {} }

  async function doSync(row) {
    var moldId = row.id;
    log("开始同步: 台账 " + moldId);
    // 1. 查该台账的入库单（source_id = 台账id）
    var lr = await fetch("/iuap-yonbuilder-runtime/bill/list?terminalType=1&serviceCode=mm_inList&locale=zh_CN", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ billnum: "mm_in", serviceCode: "mm_inList", pageIndex: 1, pageSize: 10, search_plan: { filters: [{ field: "source_id", compare: "eq", value: moldId }] } })
    });
    var lj = await lr.json();
    var recs = (((lj.data || {}).recordList) || []);
    if (!recs.length) { alert("未找到该台账的入库单，无法审核回写"); return; }
    var bill = recs[0];
    // 2. 审核（未审核才审）
    if (bill.verifystate !== 2) {
      var d = await (await fetch("/iuap-yonbuilder-runtime/bill/detail?locale=zh_CN&serviceCode=mm_inList&billnum=mm_in&id=" + bill.id + "&terminalType=1")).json();
      var billData = d.data;
      if (!billData.inDate) {
        billData.inDate = new Date().toISOString().slice(0, 10);
        billData._status = "Update";
        await fetch("/iuap-yonbuilder-runtime/bill/save?terminalType=1&locale=zh_CN&serviceCode=mm_inList&busiObj=mm_in&authId=save&oper=update", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ billnum: "mm_in", busiObj: "mm_in", serviceCode: "mm_inList", locale: "zh_CN", data: billData })
        });
        await new Promise(function (r) { setTimeout(r, 1200); });
        billData = (await (await fetch("/iuap-yonbuilder-runtime/bill/detail?locale=zh_CN&serviceCode=mm_inList&billnum=mm_in&id=" + bill.id + "&terminalType=1")).json()).data;
      }
      var au = await (await fetch("/iuap-yonbuilder-runtime/bill/batchaudit?disableBillInfoCache=true&cmdname=cmdAudit&terminalType=1&locale=zh_CN", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ billnum: "mm_inList", data: JSON.stringify([billData]) })
      })).json();
      log("审核结果: " + JSON.stringify({ code: au.code, success: au.data && au.data.successCount }));
      if (au.code !== 200) { alert("审核失败：" + JSON.stringify(au.message || au)); return; }
      await new Promise(function (r) { setTimeout(r, 3500); });
    }
    // 3. 回写台账
    var m = (await (await fetch("/iuap-yonbuilder-runtime/bill/detail?locale=zh_CN&serviceCode=mm_moldList&billnum=mm_mold&id=" + moldId + "&terminalType=1")).json()).data || {};
    var fresh = (await (await fetch("/iuap-yonbuilder-runtime/bill/detail?locale=zh_CN&serviceCode=mm_inList&billnum=mm_in&id=" + bill.id + "&terminalType=1")).json()).data || {};
    m.stockBillNo = bill.id;
    m.stockDate = fresh.inDate || new Date().toISOString().slice(0, 10);
    m.moldStatus = "IN_STOCK";
    m._status = "Update";
    var ms = await (await fetch("/iuap-yonbuilder-runtime/bill/save?terminalType=1&locale=zh_CN&serviceCode=mm_moldList&busiObj=mm_mold&authId=save&oper=update", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ billnum: "mm_mold", busiObj: "mm_mold", serviceCode: "mm_moldList", locale: "zh_CN", data: m })
    })).json();
    log("回写结果: " + ms.code);
    if (ms.code === 200) { alert("审核并回写完成：台账已更新入库单号/入库日期/模具状态"); }
    else { alert("回写失败：" + JSON.stringify(ms.message || ms).slice(0, 200)); }
  }

  // 工具栏按钮注入（DOM 注入，React 树外）
  function injectButton() {
    if (window.__MOLD_EXT_BTN) return;
    var bar = null;
    var groups = document.querySelectorAll("[class*=Toolbar], [class*=toolbar]");
    for (var i = 0; i < groups.length; i++) {
      var g = groups[i];
      var r = g.getBoundingClientRect();
      if (r.width > 300 && r.y < 300 && g.querySelector("button")) { bar = g; break; }
    }
    if (!bar) return;
    var btn = document.createElement("button");
    btn.textContent = "审核入库并回写";
    btn.style.cssText = "margin-left:8px;padding:0 12px;height:28px;background:#e33c2e;color:#fff;border:none;border-radius:2px;cursor:pointer;font-size:12px;";
    btn.onclick = function () {
      var sel = window.__MOLD_EXT_GETSEL ? window.__MOLD_EXT_GETSEL() : null;
      if (!sel || !sel.id) { alert("请先勾选一条台账记录"); return; }
      btn.disabled = true; btn.textContent = "处理中...";
      doSync(sel).then(function () { btn.disabled = false; btn.textContent = "审核入库并回写"; })
        .catch(function (e) { alert("异常：" + (e.message || e)); btn.disabled = false; btn.textContent = "审核入库并回写"; });
    };
    bar.appendChild(btn);
    window.__MOLD_EXT_BTN = btn;
    log("按钮已注入");
  }

  return {
    doAction: function (action, vm) {
      if (action !== "init") return;
      log("init, vm=" + !!vm);
      window.__MOLD_EXT_READY = true;
      try {
        window.__MOLD_EXT_GETSEL = function () {
          try {
            var gm = vm.getGridModel ? vm.getGridModel() : null;
            if (gm) {
              var sel = gm.getSelectedRows ? gm.getSelectedRows() : [];
              if (sel && sel.length) return sel[0];
            }
          } catch (e) { log("getSel err " + e.message); }
          return null;
        };
        try { vm.on && vm.on("afterAudit", function (d) { log("afterAudit fired"); }); } catch (e) {}
      } catch (e) { log("init err " + e.message); }
      var tries = 0;
      var timer = setInterval(function () {
        injectButton();
        if (window.__MOLD_EXT_BTN || ++tries > 20) clearInterval(timer);
      }, 1500);
    }
  };
});
