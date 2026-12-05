// 模具管理扩展脚本 v5：入库回写 + 再次送修(合格/不合格) + 报废 + 材料领料出库
(function () {
  if (window.__MOLD_EXT_V5) return;
  window.__MOLD_EXT_V5 = true;
  function log(msg) { try { console.log("[mold-ext] " + msg); } catch (e) {} }

  if (!window.__ORIG_ALERT) {
    window.__ORIG_ALERT = window.alert;
    window.alert = function (msg) { try { console.log("[ext-alert] " + msg); } catch (e) {} };
  }

  function toast(msg, ok) {
    var el = document.createElement("div");
    el.textContent = msg;
    el.style.cssText = "position:fixed;top:60px;right:16px;z-index:99999;padding:10px 16px;font-size:13px;color:#fff;border-radius:4px;box-shadow:0 2px 8px rgba(0,0,0,.25);max-width:460px;word-break:break-all;";
    el.style.background = ok === false ? "#d93026" : "#1d7d3a";
    document.body.appendChild(el);
    setTimeout(function () { el.style.opacity = "0"; el.style.transition = "opacity .5s"; }, 4200);
    setTimeout(function () { el.remove(); }, 5000);
  }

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
      { billnum: bn, serviceCode: sc, pageIndex: 1, pageSize: 20, search_plan: {} })
      .then(function (lj) {
        var recs = (((lj.data || {}).recordList) || []).filter(function (r) { return r.source_id === moldId; })
          .sort(function (a, b) { return (b.createTime || "").localeCompare(a.createTime || ""); });
        return recs[0] || null;
      });
  }
  function today() { return new Date().toISOString().slice(0, 10); }

  // 允许再次送修的状态（排除保养类、报废、盘亏盘盈）
  var ALLOW_REPAIR = ["IN_STOCK", "PENDING", "REPAIR_DONE", "PURCHASE_DONE", "IN_REPAIR"];
  var ALLOW_SCRAP = ["IN_STOCK", "PENDING", "REPAIR_DONE", "PURCHASE_DONE", "IN_REPAIR", "OUT_REPAIR", "IN_MT", "OUT_MT"];

  // 1. 审核入库并回写（v3 原有）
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

  // 2. 再次送修 + 验收回写（RESULT 可选 PASS/FAIL/CONCESSION）
  async function doRepair(moldId, RESULT) {
    log("开始送修: 台账 " + moldId + " 结果=" + RESULT);
    var m = await detail("mm_mold", "mm_moldList", moldId);
    if (ALLOW_REPAIR.indexOf(m.moldStatus) < 0) {
      toast("该状态不允许送修（当前：" + m.moldStatus + "）。仅允许在库/待验收/维修已验收/购入已验收/维修中", false);
      return;
    }
    var REP = "INNER", trade = "INNER_REPAIR";
    var repData = { _entityName: "AT254224503F10002E.mm_repair.mm_repair", _status: "Insert",
      source_id: moldId, repairDate: today(), tradeType: REP, moldName: m.moldName || "",
      faultDesc: (m.moldName || "模具") + " 再次送修", needPrepare: false, orgName: m.orgName || "" };
    var rs = await saveBill("mm_repair", "mm_repairList", repData, "insert");
    var repId = rs.data && (rs.data.id || (typeof rs.data === "string" ? rs.data : null));
    if (!repId) { toast("维修单创建失败：" + String(rs.message).slice(0, 100), false); return; }
    await new Promise(function (r) { setTimeout(r, 1200); });
    var repD = await detail("mm_repair", "mm_repairList", repId);
    var ra = await audit("mm_repair", "mm_repairList", repD);
    if (ra.code !== 200) { toast("维修单审核失败：" + String(ra.message).slice(0, 100), false); return; }
    m = await detail("mm_mold", "mm_moldList", moldId);
    m._status = "Update";
    m.moldStatus = "IN_REPAIR";
    m.acceptStatus = "REPAIR_PENDING";
    var wb = await saveBill("mm_mold", "mm_moldList", m, "update");
    if (wb.code !== 200) { toast("维修单已建并审核，但台账回写失败：" + String(wb.message).slice(0, 100), false); return; }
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

  // 3. 报废（台账无 scrapDate 字段，用 acceptDate 记录报废日期）
  async function doScrap(moldId) {
    var m = await detail("mm_mold", "mm_moldList", moldId);
    if (ALLOW_SCRAP.indexOf(m.moldStatus) < 0) {
      toast("该状态不允许报废（当前：" + m.moldStatus + "）", false);
      return;
    }
    m._status = "Update";
    m.moldStatus = "SCRAPPED";
    m.acceptDate = today();
    m.acceptStatus = "REPAIR_DONE";
    var s = await saveBill("mm_mold", "mm_moldList", m, "update");
    if (s.code === 200) {
      toast("已报废：" + (m.moldName || "") + "，报废日期写入验收日期字段 " + m.acceptDate);
      try { VM && VM.execute && VM.execute("refresh"); } catch (e) {}
    } else { toast("报废回写失败：" + String(s.message).slice(0, 120), false); }
  }

  // 4. 材料领料出库：维修单孙表(mm_repair_detailList) → 其他出库单（交易类型 MOLD_REPAIR_ISSUE）
  var TRADE_TYPE_ID = "2690657107722108932";
  var TRADE_TYPE_CODE = "MOLD_REPAIR_ISSUE";
  var OUT_ORG = "2677340604597272578";
  var OUT_WH = "2690316070141034497";
  async function findMaterial(key) {
    for (var p = 1; p <= 10; p++) {
      var ref = await post("bill/ref/getRefData?refCode=productcenter.productref&pageIndex=" + p + "&pageSize=20&terminalType=1&locale=zh_CN",
        { refCode: "productcenter.productref", pageIndex: p, pageSize: 20 });
      var recs = (((ref.data || {}).gridData || {}).recordList) || [];
      if (!recs.length) break;
      var hit = recs.filter(function (x) { return (x.name || "") === key; })[0]
        || recs.filter(function (x) { return (x.code || "") === key; })[0]
        || recs.filter(function (x) { return (x["detail!shortName"] || "") === key; })[0]
        || recs.filter(function (x) { return ((x.name || "") + (x.code || "")).indexOf(key) >= 0; })[0];
      if (hit) return hit;
    }
    return null;
  }
  async function doMaterialIssue(moldId) {
    var rep = await findLatest("mm_repair", "mm_repairList", moldId);
    if (!rep) { toast("未找到该台账的维修单，无法领料", false); return; }
    var rd = await detail("mm_repair", "mm_repairList", rep.id);
    var rows = rd.mm_repair_detailList || [];
    rows = rows.filter(function (r) { return r._status !== "Delete" && (r.materialName || r.materialn); });
    if (!rows.length) { toast("该维修单孙表无材料明细（请先在维修单「维修明细」增行），无需领料出库", false); return; }
    var lines = [];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      var key = String(r.materialName || r.materialn || "").trim();
      var hit = await findMaterial(key);
      if (!hit) { toast("材料[" + key + "]未匹配到物料档案，请把维修明细的材料名称改为物料档案中的名称或编码", false); return; }
      var qty = Number(r.requireQty || r.qty || 0) || 1;
      var unitId = hit.unit || "";
      lines.push({ _status: "Insert", productn: hit.id, subQty: qty, qty: qty,
        batchno: r.batchno || "MOLD" + today().replace(/-/g, ""),
        stockUnitId: unitId, unit: unitId, memo: key });
    }
    var dt = today();
    if (dt < "2027-02-01") dt = "2027-02-01"; // 测试租户库存期间首日，早于此日期不允许保存
    var body = { _status: "Insert", _entityName: "st.othoutrecord.OthOutRecord",
      vouchdate: dt, memo: "模具维修领料-" + String(moldId).slice(-6),
      warehouse: OUT_WH, org: OUT_ORG, accountOrg: OUT_ORG,
      bustype: TRADE_TYPE_ID, bustype_name: TRADE_TYPE_CODE,
      othOutRecords: lines };
    var r2 = await fetch("/yonbip-scm-stock/bill/save?terminalType=1&locale=zh_CN&serviceCode=st_othoutrecordlist&busiObj=st_othoutrecord&authId=save&oper=insert",
      { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ billnum: "st_othoutrecord", busiObj: "st_othoutrecord", locale: "zh_CN", data: body }) })
      .then(function (x) { return x.json(); });
    if (r2.code === 200) {
      toast("材料领料出库单已生成：" + (r2.data && r2.data.id || "") + "（交易类型=" + TRADE_TYPE_CODE + "）");
      try { VM && VM.execute && VM.execute("refresh"); } catch (e) {}
    } else { toast("领料出库失败：" + String(r2.message).slice(0, 160), false); }
  }

  // 5. 按钮注入（二次点击确认报废，避免误触）
  var pendingScrap = { id: null, t: 0 };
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
    mkBtn("送修并验收(合格)", "#d97706", function (id) { return doRepair(id, "PASS"); });
    mkBtn("送修并验收(不合格)", "#b45309", function (id) { return doRepair(id, "FAIL"); });
    var sb = mkBtn("报废", "#6b7280", function (id) {
      if (pendingScrap.id === id && Date.now() - pendingScrap.t < 5000) {
        pendingScrap = { id: null, t: 0 };
        return doScrap(id);
      }
      pendingScrap = { id: id, t: Date.now() };
      sb.textContent = "再次点击确认报废";
      setTimeout(function () { sb.textContent = "报废"; pendingScrap = { id: null, t: 0 }; }, 5000);
      toast("5 秒内再次点击「报废」确认");
    });
    mkBtn("材料领料出库", "#2563eb", doMaterialIssue);
    window.__MOLD_EXT_BTN = b1;
    log("按钮已注入 v5（入库回写/送修合格/送修不合格/报废/材料领料出库）");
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
