// 模具管理扩展脚本 v2（无 define 环境）：alert 拦截 + 全局挂载 + fiber 挖 vm + 按钮注入
(function () {
  if (window.__MOLD_EXT_V2) return;
  window.__MOLD_EXT_V2 = true;
  function log(msg) { try { console.log("[mold-ext] " + msg); } catch (e) {} }

  // 1. 拦截 alert（框架对无 define 模块会 alert 阻塞主线程）
  if (!window.__ORIG_ALERT) {
    window.__ORIG_ALERT = window.alert;
    window.alert = function (msg) { try { console.log("[ext-alert] " + msg); } catch (e) {} };
  }

  // 2. 从工具栏按钮 React fiber 链挖 viewmodel（有 getGridModel 的对象）
  function digVm() {
    try {
      var btn = null;
      var cands = document.querySelectorAll("button");
      for (var i = 0; i < cands.length; i++) {
        var t = (cands[i].textContent || "").trim();
        if (/刷新|新增|下推|删除/.test(t) && cands[i].getBoundingClientRect().width > 0) { btn = cands[i]; break; }
      }
      if (!btn) return null;
      var fk = null;
      for (var k in btn) { if (k.indexOf("__reactFiber$") === 0) { fk = k; break; } }
      if (!fk) return null;
      var f = btn[fk], hops = 0;
      while (f && hops < 40) {
        var mp = f.memoizedProps;
        if (mp) {
          var cands2 = [mp, mp.viewmodel, mp.vm, mp.viewModel, f.stateNode];
          for (var j = 0; j < cands2.length; j++) {
            var o = cands2[j];
            if (o && typeof o.getGridModel === "function") return o;
            if (o && o.viewmodel && typeof o.viewmodel.getGridModel === "function") return o.viewmodel;
          }
        }
        f = f.return; hops++;
      }
    } catch (e) { log("digVm err " + e.message); }
    return null;
  }

  // 3. 审核并回写（纯 API）
  async function doSync(moldId, vm) {
    log("开始同步: 台账 " + moldId);
    var lr = await fetch("/iuap-yonbuilder-runtime/bill/list?terminalType=1&serviceCode=mm_inList&locale=zh_CN", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ billnum: "mm_in", serviceCode: "mm_inList", pageIndex: 1, pageSize: 10, search_plan: {} })
    });
    var lj = await lr.json();
    var recs = (((lj.data || {}).recordList) || []).filter(function (r) { return r.source_id === moldId; })
      .sort(function (a, b) { return (b.createTime || "").localeCompare(a.createTime || ""); });
    if (!recs.length) { window.__ORIG_ALERT("未找到该台账的入库单，无法审核回写"); return; }
    var bill = recs[0];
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
      log("审核: code=" + au.code + " success=" + (au.data && au.data.successCount));
      if (au.code !== 200) { window.__ORIG_ALERT("审核失败：" + JSON.stringify(au.message || au).slice(0, 150)); return; }
      await new Promise(function (r) { setTimeout(r, 3500); });
    } else { log("入库单已审核过，直接回写"); }
    // 回写台账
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
    log("回写: " + ms.code);
    if (ms.code === 200) {
      window.__ORIG_ALERT("审核并回写完成：入库单已审核，台账已更新入库标识/入库日期/模具状态");
      try { vm && vm.execute && vm.execute("refresh"); } catch (e) { try { vm && vm.refresh && vm.refresh(); } catch (e2) {} }
    } else { window.__ORIG_ALERT("回写失败：" + JSON.stringify(ms.message || ms).slice(0, 150)); }
  }

  // 4. 按钮注入
  function injectButton() {
    if (window.__MOLD_EXT_BTN && document.body.contains(window.__MOLD_EXT_BTN)) return true;
    var bar = null;
    var groups = document.querySelectorAll("[class*=Toolbar], [class*=toolbar]");
    for (var i = 0; i < groups.length; i++) {
      var g = groups[i], r = g.getBoundingClientRect();
      if (r.width > 300 && r.y < 300 && r.y > 30 && g.querySelector("button")) { bar = g; break; }
    }
    if (!bar) return false;
    var btn = document.createElement("button");
    btn.textContent = "审核入库并回写";
    btn.style.cssText = "margin-left:8px;padding:0 12px;height:28px;background:#e33c2e;color:#fff;border:none;border-radius:2px;cursor:pointer;font-size:12px;";
    btn.onclick = function () {
      var vm = digVm();
      var moldId = null;
      try {
        var gm = vm && vm.getGridModel();
        var sel = gm && gm.getSelectedRows && gm.getSelectedRows();
        if (sel && sel.length) moldId = sel[0].id;
        if (!moldId && gm && gm.getSelectedRowIndexes) {
          var idxs = gm.getSelectedRowIndexes();
          if (idxs && idxs.length && gm.getRow) moldId = (gm.getRow(idxs[0]) || {}).id;
        }
      } catch (e) { log("sel err " + e.message); }
      if (!moldId) { window.__ORIG_ALERT("请先勾选一条台账记录"); return; }
      btn.disabled = true; btn.textContent = "处理中...";
      doSync(moldId, vm).then(function () { btn.disabled = false; btn.textContent = "审核入库并回写"; })
        .catch(function (e) { window.__ORIG_ALERT("异常：" + (e.message || e)); btn.disabled = false; btn.textContent = "审核入库并回写"; });
    };
    bar.appendChild(btn);
    window.__MOLD_EXT_BTN = btn;
    log("按钮已注入");
    return true;
  }

  // 5. 启动：等页面渲染后注入
  var tries = 0;
  var timer = setInterval(function () {
    var ok = injectButton();
    if (ok || ++tries > 40) { clearInterval(timer); if (!ok) log("按钮注入失败（工具栏未找到）"); }
  }, 1500);
  log("v2 loaded");
})();
