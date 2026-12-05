// 模具管理扩展脚本 v9：按钮按业务单据拆分 + 材料从主子孙表读取
// mm_inList=审核入库并回写 | mm_repairList=维修审核并验收(合格/不合格)+材料领料出库
// mm_checkList=审核并回写台账 | mm_moldList=报废
(function () {
  if (window.__MOLD_EXT_V9) return;
  window.__MOLD_EXT_V9 = true;
  function log(m) { try { console.log("[mold-ext-v9] " + m); } catch (e) {} }
  if (!window.__ORIG_ALERT) { window.__ORIG_ALERT = window.alert; window.alert = function (m) { try { console.log("[ext-alert] " + m); } catch (e) {} }; }
  function toast(msg, ok) {
    var el = document.createElement("div");
    el.textContent = msg;
    el.style.cssText = "position:fixed;top:60px;right:16px;z-index:99999;padding:10px 16px;font-size:13px;color:#fff;border-radius:4px;box-shadow:0 2px 8px rgba(0,0,0,.25);max-width:460px;word-break:break-all;background:" + (ok === false ? "#d93026" : "#1d7d3a");
    document.body.appendChild(el);
    setTimeout(function () { el.style.opacity = "0"; el.style.transition = "opacity .5s"; }, 4200);
    setTimeout(function () { el.remove(); }, 5000);
  }
  var VM = null;
  function doAction(act, vm) {
    if (act === "init" && vm) VM = vm;
    if (act === "init") { window.__MOLD_EXT_READY = true; startInject(); }
  }
  try {
    var src = (document.currentScript && document.currentScript.src) || null;
    if (window.cb && window.cb.defineInner) {
      if (src) window.cb.defineInner(src, [], function () { return { doAction: doAction }; });
      if (src && /\.js$/.test(src)) { try { window.cb.defineInner(src.replace(/\.js$/, ""), [], function () { return { doAction: doAction }; }); } catch (e) {} }
      log("defineInner " + (src || "").slice(0, 70));
    }
  } catch (e) { log("reg err " + e.message); }

  function getVm() {
    if (VM && typeof VM.getGridModel === "function") return VM;
    try {
      var btn = null, cs = document.querySelectorAll("button");
      for (var i = 0; i < cs.length; i++) {
        var t = (cs[i].textContent || "").trim();
        if (/刷新|新增|下推|删除/.test(t) && cs[i].getBoundingClientRect().width > 0) { btn = cs[i]; break; }
      }
      if (btn) {
        var fk = null;
        for (var k in btn) { if (k.indexOf("__reactFiber$") === 0) { fk = k; break; } }
        if (fk) {
          var f = btn[fk], hops = 0;
          while (f && hops < 40) {
            var mp = f.memoizedProps;
            if (mp) {
              var arr = [mp, mp.viewmodel, mp.vm, mp.viewModel, f.stateNode];
              for (var j = 0; j < arr.length; j++) {
                var o = arr[j];
                if (o && typeof o.getGridModel === "function") return o;
                if (o && o.viewmodel && typeof o.viewmodel.getGridModel === "function") return o.viewmodel;
              }
            }
            f = f.return; hops++;
          }
        }
      }
    } catch (e) { log("digVm " + e.message); }
    return null;
  }
  function selId() {
    var vm = getVm(), id = null;
    try {
      var gm = vm && vm.getGridModel();
      var sel = gm && gm.getSelectedRows && gm.getSelectedRows();
      if (sel && sel.length) id = sel[0].id;
      if (!id && gm && gm.getSelectedRowIndexes) {
        var idx = gm.getSelectedRowIndexes();
        if (idx && idx.length && gm.getRow) id = (gm.getRow(idx[0]) || {}).id;
      }
    } catch (e) { log("sel " + e.message); }
    return id;
  }
  function J(u, o) { return fetch("/iuap-yonbuilder-runtime/" + u, o).then(function (r) { return r.json(); }); }
  function post(u, b) { return J(u, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) }); }
  function saveBill(bn, sc, data, oper) {
    return post("bill/save?terminalType=1&locale=zh_CN&serviceCode=" + sc + "&busiObj=" + bn + "&authId=save&oper=" + oper,
      { billnum: bn, busiObj: bn, serviceCode: sc, locale: "zh_CN", data: data });
  }
  function detail(bn, sc, id) {
    var extra = (bn === "mm_repair") ? "&tplid=2685535299107291194&pageDetail=true" : "";
    return J("bill/detail?locale=zh_CN&serviceCode=" + sc + "&billnum=" + bn + "&id=" + id + "&terminalType=1" + extra).then(function (x) { return x.data || {}; });
  }
  function audit(bn, sc, data) {
    return post("bill/batchaudit?disableBillInfoCache=true&cmdname=cmdAudit&terminalType=1&locale=zh_CN",
      { billnum: sc, data: JSON.stringify([data]) });
  }
  function findLatest(bn, sc, srcId) {
    return post("bill/list?terminalType=1&serviceCode=" + sc + "&locale=zh_CN",
      { billnum: bn, serviceCode: sc, pageIndex: 1, pageSize: 20, search_plan: {} })
      .then(function (lj) {
        var rs = (((lj.data || {}).recordList) || []).filter(function (r) { return r.source_id === srcId; })
          .sort(function (a, b) { return (b.createTime || "").localeCompare(a.createTime || ""); });
        return rs[0] || null;
      });
  }
  function today() { return new Date().toISOString().slice(0, 10); }
  function refresh() { try { VM && VM.execute && VM.execute("refresh"); } catch (e) {} }

  // ---- 入库单列表：审核入库并回写 ----
  async function doSyncIn(inId) {
    var b = await detail("mm_in", "mm_inList", inId);
    var moldId = b.source_id;
    if (!moldId) { toast("入库单无来源台账，无法回写", false); return; }
    if (b.verifystate !== 2) {
      if (!b.inDate) { b.inDate = today(); b._status = "Update"; await saveBill("mm_in", "mm_inList", b, "update"); await new Promise(function (r) { setTimeout(r, 1200); }); b = await detail("mm_in", "mm_inList", inId); }
      var au = await audit("mm_in", "mm_inList", b);
      if (au.code !== 200) { toast("审核失败：" + String(au.message || au).slice(0, 120), false); return; }
      await new Promise(function (r) { setTimeout(r, 3500); });
    }
    var m = await detail("mm_mold", "mm_moldList", moldId);
    var fresh = await detail("mm_in", "mm_inList", inId);
    m._status = "Update"; m.stockBillNo = inId; m.stockDate = fresh.inDate || today(); m.moldStatus = "IN_STOCK";
    var s = await saveBill("mm_mold", "mm_moldList", m, "update");
    toast(s.code === 200 ? "入库单已审核，台账已回写 IN_STOCK" : "回写失败：" + String(s.message).slice(0, 120), s.code === 200);
    refresh();
  }

  // ---- 维修单列表：审核维修 + 推送验收 + 审核 + 回写台账 ----
  async function doRepair(repId, RESULT) {
    var rep = await detail("mm_repair", "mm_repairList", repId);
    var moldId = rep.source_id;
    if (!moldId) { toast("维修单无来源台账，无法回写", false); return; }
    if (rep.verifystate !== 2) {
      var ra = await audit("mm_repair", "mm_repairList", rep);
      if (ra.code !== 200) { toast("维修单审核失败：" + String(ra.message).slice(0, 120), false); return; }
      await new Promise(function (r) { setTimeout(r, 1500); });
    }
    var m = await detail("mm_mold", "mm_moldList", moldId);
    m._status = "Update"; m.moldStatus = "IN_REPAIR"; m.acceptStatus = "REPAIR_PENDING";
    var wb = await saveBill("mm_mold", "mm_moldList", m, "update");
    if (wb.code !== 200) { toast("台账回写维修中失败：" + String(wb.message).slice(0, 120), false); return; }
    var trade = rep.tradeType === "OUTER" ? "OUTER_REPAIR" : "INNER_REPAIR";
    var acc = await findLatest("mm_check", "mm_checkList", repId);
    var accId;
    if (acc) { accId = acc.id; }
    else {
      var ad = { _entityName: "AT254224503F10002E.mm_check.mm_check", _status: "Insert",
        source_id: repId, checkDate: today(), checkTitle: "维修验收-" + (m.moldName || ""),
        tradeType: trade, orgName: m.orgName || "",
        mm_check_detail: [{ _status: "Insert", lineNo: 1, moldName: m.moldName || "", checkItemName: "外观/尺寸/功能", checkResult: RESULT, checkRemark: "维修后验收" }] };
      var as = await saveBill("mm_check", "mm_checkList", ad, "insert");
      accId = as.data && (as.data.id || (typeof as.data === "string" ? as.data : null));
      if (!accId) { toast("验收单创建失败：" + String(as.message).slice(0, 120), false); return; }
      await new Promise(function (r) { setTimeout(r, 1200); });
    }
    var accD = await detail("mm_check", "mm_checkList", accId);
    if (accD.verifystate !== 2) {
      var aa = await audit("mm_check", "mm_checkList", accD);
      if (aa.code !== 200) { toast("验收单审核失败：" + String(aa.message).slice(0, 120), false); return; }
      await new Promise(function (r) { setTimeout(r, 2000); });
    }
    m = await detail("mm_mold", "mm_moldList", moldId);
    m._status = "Update"; m.acceptStatus = "REPAIR_DONE"; m.acceptResult = RESULT; m.acceptDate = today();
    m.moldStatus = (RESULT === "PASS" || RESULT === "CONCESSION") ? "IN_STOCK" : "IN_REPAIR";
    var s2 = await saveBill("mm_mold", "mm_moldList", m, "update");
    toast(s2.code === 200 ? "全链完成：维修已审核→验收已审核→台账" + RESULT + "/" + m.moldStatus : "回写失败：" + String(s2.message).slice(0, 120), s2.code === 200);
    refresh();
  }

  // ---- 验收单列表：审核并回写台账 ----
  async function doCheck(checkId) {
    var c = await detail("mm_check", "mm_checkList", checkId);
    var repId = c.source_id;
    if (!repId) { toast("验收单无来源维修单，无法回写", false); return; }
    if (c.verifystate !== 2) {
      var a = await audit("mm_check", "mm_checkList", c);
      if (a.code !== 200) { toast("审核失败：" + String(a.message).slice(0, 120), false); return; }
      await new Promise(function (r) { setTimeout(r, 2000); });
    }
    var rep = await detail("mm_repair", "mm_repairList", repId);
    var moldId = rep.source_id;
    if (!moldId) { toast("维修单无来源台账，无法回写", false); return; }
    var rows = c.mm_check_detail || c.mm_check_detailList || [];
    var result = (rows[0] || {}).checkResult || "PASS";
    var m = await detail("mm_mold", "mm_moldList", moldId);
    m._status = "Update"; m.acceptStatus = "REPAIR_DONE"; m.acceptResult = result; m.acceptDate = today();
    m.moldStatus = (result === "PASS" || result === "CONCESSION") ? "IN_STOCK" : "IN_REPAIR";
    var s = await saveBill("mm_mold", "mm_moldList", m, "update");
    toast(s.code === 200 ? "验收单已审核，台账回写 " + result + "/" + m.moldStatus : "回写失败：" + String(s.message).slice(0, 120), s.code === 200);
    refresh();
  }

  // ---- 台账列表：报废 ----
  async function doScrap(moldId) {
    var m = await detail("mm_mold", "mm_moldList", moldId);
    var ok = ["IN_STOCK", "PENDING", "REPAIR_DONE", "PURCHASE_DONE", "IN_REPAIR", "OUT_REPAIR", "IN_MT", "OUT_MT"];
    if (ok.indexOf(m.moldStatus) < 0) { toast("该状态不允许报废（当前：" + m.moldStatus + "）", false); return; }
    m._status = "Update"; m.moldStatus = "SCRAPPED"; m.acceptDate = today(); m.acceptStatus = "REPAIR_DONE";
    var s = await saveBill("mm_mold", "mm_moldList", m, "update");
    toast(s.code === 200 ? "已报废：" + (m.moldName || "") : "报废失败：" + String(s.message).slice(0, 120), s.code === 200);
    if (s.code === 200) refresh();
  }

  // ---- 维修单列表：材料领料出库 ----
  var TT_ID = "2690657107722108932", TT_CODE = "MOLD_REPAIR_ISSUE";
  var OUT_ORG = "2677340604597272578", OUT_WH = "2690316070141034497";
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
  async function doIssue(repId) {
    var rd = await detail("mm_repair", "mm_repairList", repId);
    var rows = [];
    var molds = rd.mm_repair_moldList || [];
    for (var mi = 0; mi < molds.length; mi++) {
      var mats = molds[mi].mm_repair_materialList || [];
      for (var ri = 0; ri < mats.length; ri++) rows.push(mats[ri]);
    }
    if (!rows.length) rows = rd.mm_repair_detailList || [];
    rows = rows.filter(function (r) { return r._status !== "Delete" && (r.materialName || r.materialn || r.materialCode); });
    if (!rows.length) { toast("该维修单无材料明细，无需领料出库", false); return; }
    var lines = [];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i], key = String(r.materialName || r.materialn || "").trim();
      var hit = await findMaterial(key);
      if (!hit) { toast("材料[" + key + "]未匹配到物料档案", false); return; }
      var qty = Number(r.requireQty || r.qty || 0) || 1;
      lines.push({ _status: "Insert", productn: hit.id, subQty: qty, qty: qty,
        batchno: r.batchno || "MOLD" + today().replace(/-/g, ""),
        stockUnitId: hit.unit || "", unit: hit.unit || "", memo: key });
    }
    var dt = today(); if (dt < "2027-02-01") dt = "2027-02-01";
    var body = { _status: "Insert", _entityName: "st.othoutrecord.OthOutRecord", vouchdate: dt,
      memo: "模具维修领料-" + String(repId).slice(-6), warehouse: OUT_WH, org: OUT_ORG, accountOrg: OUT_ORG,
      bustype: TT_ID, bustype_name: TT_CODE, othOutRecords: lines };
    var r2 = await fetch("/yonbip-scm-stock/bill/save?terminalType=1&locale=zh_CN&serviceCode=st_othoutrecordlist&busiObj=st_othoutrecord&authId=save&oper=insert",
      { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ billnum: "st_othoutrecord", busiObj: "st_othoutrecord", locale: "zh_CN", data: body }) })
      .then(function (x) { return x.json(); });
    toast(r2.code === 200 ? "领料出库单已生成：" + (r2.data && r2.data.id || "") : "领料出库失败：" + String(r2.message).slice(0, 160), r2.code === 200);
  }

  // ---- 按钮路由 ----
  var SVC = "";
  try { var mm = (location.hash || "").match(/service\/([A-Za-z0-9_]+)/); SVC = mm ? mm[1] : ""; } catch (e) {}
  var CFG = {
    mm_inList: [{ t: "审核入库并回写", c: "#e33c2e", f: doSyncIn }],
    mm_repairList: [
      { t: "维修审核并验收(合格)", c: "#d97706", f: function (id) { return doRepair(id, "PASS"); } },
      { t: "维修审核并验收(不合格)", c: "#b45309", f: function (id) { return doRepair(id, "FAIL"); } },
      { t: "材料领料出库", c: "#2563eb", f: doIssue }
    ],
    mm_checkList: [{ t: "审核并回写台账", c: "#0e7490", f: doCheck }],
    mm_moldList: [{ t: "报废", c: "#6b7280", f: null }]
  };
  var BTNS = CFG[SVC];
  var pending = { id: null, t: 0 };
  function inject() {
    if (window.__MOLD_V9_BTN && document.body.contains(window.__MOLD_V9_BTN)) return true;
    if (!BTNS || !BTNS.length) return true;
    var bar = null, gs = document.querySelectorAll("[class*=Toolbar], [class*=toolbar]");
    for (var i = 0; i < gs.length; i++) {
      var g = gs[i], r = g.getBoundingClientRect();
      if (r.width > 300 && r.y < 300 && r.y > 30 && g.querySelector("button")) { bar = g; break; }
    }
    if (!bar) return false;
    BTNS.forEach(function (cfg, ix) {
      var b = document.createElement("button");
      b.textContent = cfg.t;
      b.style.cssText = "margin-left:8px;padding:0 12px;height:28px;background:" + cfg.c + ";color:#fff;border:none;border-radius:2px;cursor:pointer;font-size:12px;";
      var fn = cfg.f;
      if (SVC === "mm_moldList") {
        fn = function (id) {
          if (pending.id === id && Date.now() - pending.t < 5000) { pending = { id: null, t: 0 }; return doScrap(id); }
          pending = { id: id, t: Date.now() }; b.textContent = "再次点击确认报废";
          setTimeout(function () { b.textContent = "报废"; pending = { id: null, t: 0 }; }, 5000);
          toast("5 秒内再次点击「报废」确认");
        };
      }
      b.onclick = function () {
        var id = selId();
        if (!id) { toast("请先勾选一条" + SVC + "记录", false); return; }
        b.disabled = true; var old = cfg.t; b.textContent = "处理中...";
        Promise.resolve(fn(id)).then(function () { b.disabled = false; b.textContent = old; })
          .catch(function (e) { toast("异常：" + (e.message || e), false); b.disabled = false; b.textContent = old; });
      };
      bar.appendChild(b);
      if (ix === 0) window.__MOLD_V9_BTN = b;
    });
    log("注入v9 " + SVC + " 按钮 " + BTNS.map(function (x) { return x.t; }).join("/"));
    return true;
  }
  function startInject() {
    var n = 0, tm = setInterval(function () { if (inject() || ++n > 40) clearInterval(tm); }, 1500);
  }
})();
