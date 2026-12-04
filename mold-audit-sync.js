// 模具管理扩展脚本 v3：cb.defineInner 注册模块（满足 requirejs doAction 契约）+ alert 拦截 + 按钮注入
(function () {
  if (window.__MOLD_EXT_V3) return;
  window.__MOLD_EXT_V3 = true;
  function log(msg) { try { console.log("[mold-ext] " + msg); } catch (e) {} }

  // 0. alert 拦截（防框架 alert 分支阻塞）
  if (!window.__ORIG_ALERT) {
    window.__ORIG_ALERT = window.alert;
    window.alert = function (msg) { try { console.log("[ext-alert] " + msg); } catch (e) {} };
  }

  // 1. 注册模块给 requirejs（名字 = 当前脚本 URL），使框架回调拿到 doAction → 页面初始化链正常走完
  var VM = null;
  function doAction(act, vm) {
    log("doAction " + act + " vm=" + !!vm);
    if (act === "init" && vm) VM = vm;
    if (act === "init") {
      window.__MOLD_EXT_READY = true;
      startInject();
    }
  }
  try {
    var src = (document.currentScript && document.currentScript.src) || null;
    if (window.cb && window.cb.defineInner) {
      if (src) window.cb.defineInner(src, [], function () { return { doAction: doAction }; });
      // 名字规范化兜底（去 .js）
      if (src && /\.js$/.test(src)) {
        try { window.cb.defineInner(src.replace(/\.js$/, ""), [], function () { return { doAction: doAction }; }); } catch (e) {}
      }
      log("defineInner 注册完成 src=" + (src || "无").slice(0, 60));
    }
  } catch (e) { log("reg err " + e.message); }

  // 2. 挖 vm（优先 doAction 传入，fiber 兜底）
  function getVm() {
    if (VM && typeof VM.getGridModel === "function") return VM;
    try {
      var btn = null, cands = document.querySelectorAll("button");
      for (var i = 0; i < cands.length; i++) {
        var t = (cands[i].textContent || "").trim();
        if (/刷新|新增|下推|删除/.test(t) && cands[i].getBoundingClientRect().width > 0) { btn = cands[i]; break; }
      }
      if (btn) {
        var fk = null;
        for (var k in btn) { if (k.indexOf("__reactFiber$") === 0) { fk = k; break; } }
        if (fk) {
          var f = btn[fk], hops = 0;
          while (f && hops < 40) {
            var mp = f.memoizedProps;
            if (mp) {
              var cs = [mp, mp.viewmodel, mp.vm, mp.viewModel, f.stateNode];
              for (var j = 0; j < cs.length; j++) {
                var o = cs[j];
                if (o && typeof o.getGridModel === "function") return o;
                if (o && o.viewmodel && typeof o.viewmodel.getGridModel === "function") return o.viewmodel;
              }
            }
            f = f.return; hops++;
          }
        }
      }
    } catch (e) { log("digVm err " + e.message); }
    return null;
  }

  // 3. 审核并回写
  async function doSync(moldId) {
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
    }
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
      try { VM && VM.execute && VM.execute("refresh"); } catch (e) {}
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
      var vm = getVm(), moldId = null;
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
      doSync(moldId).then(function () { btn.disabled = false; btn.textContent = "审核入库并回写"; })
        .catch(function (e) { window.__ORIG_ALERT("异常：" + (e.message || e)); btn.disabled = false; btn.textContent = "审核入库并回写"; });
    };
    bar.appendChild(btn);
    window.__MOLD_EXT_BTN = btn;
    log("按钮已注入");
    return true;
  }
  function startInject() {
    var tries = 0;
    var timer = setInterval(function () {
      var ok = injectButton();
      if (ok || ++tries > 40) clearInterval(timer);
    }, 1500);
  }
})();
