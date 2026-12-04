// 模具管理扩展脚本 v4：①alert 改页面 toast；②「审核入库并回写」保留；③新增「推送维修并验收回写」（限在库 IN_STOCK）
(function () {
  if (window.__MOLD_EXT_V4) return;
  window.__MOLD_EXT_V4 = true;
  function log(msg) { try { console.log("[mold-ext] " + msg); } catch (e) {} }

  // 0. alert 拦截（防框架 alert 分支阻塞）
  if (!window.__ORIG_ALERT) {
    window.__ORIG_ALERT = window.alert;
    window.alert = function (msg) { try { console.log("[ext-alert] " + msg); } catch (e) {} };
  }

  // 1. 页面 toast（替代原生 alert）
  function toast(msg, ok) {
    var el = document.createElement("div");
    el.textContent = msg;
    el.style.cssText = "position:fixed;top:60px;right:16px;z-index:99999;padding:10px 16px;font-size:13px;color:#fff;border-radius:4px;box-shadow:0 2px 8px rgba(0,0,0,.25);max-width:420px;word-break:break-all;";
    el.style.background = ok === false ? "#d93026" : "#1d7d3a";
    document.body.appendChild(el);
    setTimeout(function () { el.style.opacity = "0"; el.style.transition = "opacity .5s"; }, 3800);
    setTimeout(function () { el.remove(); }, 4600);
  }

  // 2. 注册模块给 requirejs（名字 = 当前脚本 URL）
  var VM = null;
  function doAction(act, vm) {
    log("doAction " + act + " vm=" + !!vm);
    if (act === "init" && vm) VM = vm;
    if (act === "init") { window.__MOLD_EXT_READY = true; startInject(); }
  }
  try {
    var src = (document.currentScript && document.currentScript.src) || null;
    if (window.cb && window.cb.defineInner) {
      if (src) window.cb.defineInner(src, [], function () { return { doAction: doAction }; });
      if (src && /\.js$/.test(src)) {
        try { window.cb.defineInner(src.replace(/\.js$/, ""), [], function () { return { doAction: doAction }; }); } catch (e) {}
      }
      log("defineInner 注册完成 src=" + (src || "无").slice(0, 60));
    }
  } catch (e) { log("reg err " + e.message); }

  // 3. 挖 vm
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
  function selMoldId() {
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
    return moldId;
  }

  function J(u, o) { return fetch("/iuap-yonbuilder-runtime/" + u, o).then(function (r) { return r.json(); }); }
  function post(u, body) {
    return J(u, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  }
  function saveBill(bn, sc, data, oper) {
    return post("bill/save?terminalType=1&locale=zh_CN&serviceCode=" + sc + "&busiObj=" + bn + "&authId=save&oper=" + oper,
      { billnum: bn, busiObj: bn, serviceCode: sc, locale: "zh_CN", data: data });
  }
  function detail(bn, sc, id) { return J("bill/detail?locale=zh_CN&serviceCode=" + sc + "&billnum=" + bn + "&id=" + id + "&terminalType=1").then(function (x) { return (x.data || {}); }); }
  function audit(bn, sc, data) {
    return post("bill/batchaudit?disableBillInfoCache=true&cmdname=cmdAudit&terminalType=1&locale=zh_CN",
      { billnum: sc, data: JSON.stringify([data]) });
  }
  function findLatest(bn, sc, moldId) {
    return post("bill/list?terminalType=1&serviceCode=" + sc + "&locale=zh_CN",
      { billnum: bn, serviceCode: sc, pageIndex: 1, pageSize: 10, search_plan: {} })
      .then(function (lj) {
        var recs = (((lj.data || {}).recordList) || []).filter(function (r) { return r.source_id === moldId; })
          .sort(function (a, b) { return (b.createTime || "").localeCompare(a.createTime || ""); });
        return recs[0] || null;
      });
  }
  function today() { return new Date().toISOString().slice(0, 10); }

  // 4. 审核入库并回写（v3 原有逻辑保留）
  async function doSync(moldId) {
    log("开始同步: 台账 " + moldId);
    var bill = await findLatest("mm_in", "mm_inList", moldId);
    if (!bill) { toast("未找到该台账的入库单，无法审核回写", false); return; }
    if (bill.verifystate !== 2) {
      var billData = await detail("mm_in", "mm_inList", bill.id);
      if (!billData.inDate) {
        billData.inDate = today(); billData._status = "Update";
        await saveBill("mm_in", "mm_inList", billData, "update");
        await new Promise(function (r) { setTimeout(r, 1200); });
        billData = await detail("mm_in", "mm_inList", bill.id);
      }
      var au = await audit("mm_in", "mm_inList", billData);
      log("审核: code=" + au.code);
      if (au.code !== 200) { toast("审核失败：" + JSON.stringify(au.message || au).slice(0, 120), false); return; }
      await new Promise(function (r) { setTimeout(r, 3500); });
    }
    var m = await detail("mm_mold", "mm_moldList", moldId);
    var fresh = await detail("mm_in", "mm_inList", bill.id);
    m.stockBillNo = bill.id;
    m.stockDate = fresh.inDate || today();
    m.moldStatus = "IN_STOCK";
    m._status = "Update";
    var ms = await saveBill("mm_mold", "mm_moldList", m, "update");
    if (ms.code === 200) {
      toast("审核并回写完成：入库单已审核，台账已更新入库标识/入库日期/模具状态");
    } else { toast("回写失败：" + JSON.stringify(ms.message || ms).slice(0, 120), false); }
    try { VM && VM.execute && VM.execute("refresh"); } catch (e) {}
  }

  // 5. 推送维修并验收回写（限在库）
  async function doRepair(moldId) {
    log("开始推送维修: 台账 " + moldId);
    var m = await detail("mm_mold", "mm_moldList", moldId);
    if (m.moldStatus !== "IN_STOCK") {
      toast("仅「在库」模具可推送维修（当前状态：" + m.moldStatus + "）", false);
      return;
    }
    var REP = "INNER", trade = "INNER_REPAIR"; // 厂内维修→厂内维修验收
    var repData = { _entityName: "AT254224503F10002E.mm_repair.mm_repair", _status: "Insert",
      source_id: moldId, repairDate: today(), tradeType: REP, moldName: m.moldName || "",
      faultDesc: (m.moldName || "模具") + " 送修", needPrepare: false, orgName: m.orgName || "" };
    var rs = await saveBill("mm_repair", "mm_repairList", repData, "insert");
    var repId = rs.data && (rs.data.id || (typeof rs.data === "string" ? rs.data : null));
    if (!repId) { toast("维修单创建失败：" + String(rs.message).slice(0, 100), false); return; }
    await new Promise(function (r) { setTimeout(r, 1200); });
    var repD = await detail("mm_repair", "mm_repairList", repId);
    var ra = await audit("mm_repair", "mm_repairList", repD);
    if (ra.code !== 200) { toast("维修单审核失败：" + String(ra.message).slice(0, 100), false); return; }
    // 回写台账：维修中
    m = await detail("mm_mold", "mm_moldList", moldId);
    m._status = "Update";
    m.moldStatus = "IN_REPAIR";
    m.acceptStatus = "REPAIR_PENDING";
    var wb = await saveBill("mm_mold", "mm_moldList", m, "update");
    if (wb.code !== 200) { toast("维修单已建并审核，但台账回写失败：" + String(wb.message).slice(0, 100), false); return; }
    // 验收单：建（PASS）→审→回写
    var RESULT = "PASS";
    var accData = { _entityName: "AT254224503F10002E.mm_check.mm_check", _status: "Insert",
      source_id: repId, checkDate: today(), checkTitle: "维修验收-" + (m.moldName || ""),
      tradeType: trade, orgName: m.orgName || "",
      mm_check_detail: [{ _status: "Insert", lineNo: 1, moldName: m.moldName || "", checkItemName: "外观/尺寸/功能", checkResult: RESULT, checkRemark: "维修后验收" }] };
    var as = await saveBill("mm_check", "mm_checkList", accData, "insert");
    var accId = as.data && (as.data.id || (typeof as.data === "string" ? as.data : null));
    if (!accId) { toast("验收单创建失败：" + String(as.message).slice(0, 100), false); return; }
    await new Promise(function (r) { setTimeout(r, 1200); });
    var accD = await detail("mm_check", "mm_checkList", accId);
    var aa = await audit("mm_check", "mm_checkList", accD);
    if (aa.code !== 200) { toast("验收单审核失败：" + String(aa.message).slice(0, 100), false); return; }
    m = await detail("mm_mold", "mm_moldList", moldId);
    m._status = "Update";
    m.acceptStatus = "REPAIR_DONE";
    m.acceptResult = RESULT;
    m.acceptDate = today();
    m.moldStatus = (RESULT === "PASS" || RESULT === "CONCESSION") ? "IN_STOCK" : "IN_REPAIR";
    var wb2 = await saveBill("mm_mold", "mm_moldList", m, "update");
    if (wb2.code !== 200) { toast("验收已审核，台账回写失败：" + String(wb2.message).slice(0, 100), false); return; }
    toast("全链完成：维修单已审核→验收单已审核→台账回写" + RESULT + "，状态" + m.moldStatus);
    try { VM && VM.execute && VM.execute("refresh"); } catch (e) {}
  }

  // 6. 按钮注入
  function injectButton() {
    if (window.__MOLD_EXT_BTN && document.body.contains(window.__MOLD_EXT_BTN)) return true;
    var bar = null;
    var groups = document.querySelectorAll("[class*=Toolbar], [class*=toolbar]");
    for (var i = 0; i < groups.length; i++) {
      var g = groups[i], r = g.getBoundingClientRect();
      if (r.width > 300 && r.y < 300 && r.y > 30 && g.querySelector("button")) { bar = g; break; }
    }
    if (!bar) return false;
    function mkBtn(text, bg, fn) {
      var b = document.createElement("button");
      b.textContent = text;
      b.style.cssText = "margin-left:8px;padding:0 12px;height:28px;background:" + bg + ";color:#fff;border:none;border-radius:2px;cursor:pointer;font-size:12px;";
      b.onclick = function () {
        var moldId = selMoldId();
        if (!moldId) { toast("请先勾选一条台账记录", false); return; }
        b.disabled = true; var old = b.textContent; b.textContent = "处理中...";
        Promise.resolve(fn(moldId)).then(function () {
          b.disabled = false; b.textContent = old;
        }).catch(function (e) {
          toast("异常：" + (e.message || e), false);
          b.disabled = false; b.textContent = old;
        });
      };
      bar.appendChild(b);
      return b;
    }
    var b1 = mkBtn("审核入库并回写", "#e33c2e", doSync);
    mkBtn("推送维修并验收回写", "#d97706", doRepair);
    window.__MOLD_EXT_BTN = b1;
    log("按钮已注入 v4（入库回写+维修验收回写）");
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
