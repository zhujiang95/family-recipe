/* 家庭菜谱 → 日历 临期食材事项桥接（v1.0）
 * 原理：菜谱与日历同处宿主小家庭，共享 localStorage；
 *   1) 把「未过期且距到期 <=3 天」的冰箱食材对账写入 calendar-notes-v1，
 *      事项 id 固定为 frc-<食材id>，refId 固定为 fr:<食材id> —— 更新覆盖、删除撤销、幂等可重跑；
 *   2) 改写后把 calendar-meta-v1 标 dirty 并 XJSync.markDirty('cal.notes')，由宿主同步引擎推送；
 *   3) 独立运行（无宿主）时仅本地生效。
 * 同步策略：到期当日（剩余 0 天）事项仍保留，当天继续提醒；过期 1 天后（剩余 <0 天）
 *   从日历移除；无到期日、已出库（stock='out'）、逻辑删除的食材一律不入日历，
 *   已写入的事项随对账自动撤销。
 * 注意：事项文本以食材名称/数量为准（改名/改量/改期后强制覆盖或挪窝）；
 *   在日历里勾选完成不会反向修改冰箱食材。
 */
window.FRC = window.FRC || {};

(function () {
  'use strict';

  var NOTES_KEY = 'calendar-notes-v1';
  var META_KEY = 'calendar-meta-v1';
  var REF_PREFIX = 'fr:';   // 冰箱食材生成事项的 refId 前缀
  var ID_PREFIX = 'frc-';   // 冰箱食材生成事项的固定 id 前缀
  var WINDOW_DAYS = 3;      // 临期窗口：未过期且距到期 <=3 天

  // 严格日期校验（与 store.js 一致：格式 + 真实日历日期）
  function isDate(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return false;
    var p = String(s).split('-');
    var d = new Date(+p[0], +p[1] - 1, +p[2]);
    return d.getFullYear() === +p[0] && d.getMonth() === +p[1] - 1 && d.getDate() === +p[2];
  }
  function pad2(x) { x = String(x); return x.length < 2 ? '0' + x : x; }
  function genVer() {
    var n = new Date();
    return 'v' + n.getFullYear() + pad2(n.getMonth() + 1) + pad2(n.getDate()) +
      pad2(n.getHours()) + pad2(n.getMinutes()) + pad2(n.getSeconds()) +
      Math.random().toString(36).slice(2, 6);
  }
  function diffDays(fromStr, toStr) {
    var a = String(fromStr || '').split('-'), b = String(toStr || '').split('-');
    if (a.length !== 3 || b.length !== 3) return NaN;
    var da = new Date(+a[0], +a[1] - 1, +a[2]);
    var db = new Date(+b[0], +b[1] - 1, +b[2]);
    return Math.round((db - da) / 86400000);
  }

  function readNotes() {
    try {
      var o = JSON.parse(localStorage.getItem(NOTES_KEY));
      return (o && typeof o === 'object' && !Array.isArray(o)) ? o : {};
    } catch (e) { return {}; }
  }
  function writeNotes(data) {
    try { localStorage.setItem(NOTES_KEY, JSON.stringify(data)); } catch (e) { /* 配额满：忽略 */ }
  }
  function markCalDirty() {
    try {
      localStorage.setItem(META_KEY, JSON.stringify({ ver: genVer(), ts: Date.now(), dirty: true }));
    } catch (e) { /* 忽略 */ }
    if (window.XJSync) window.XJSync.markDirty('cal.notes');
  }

  // 上次对账签名：食材相关字段没变就跳过重活（避免每次渲染都全量解析日历数据）
  var lastSig = null;
  function signature(items) {
    return items.map(function (it) {
      return it.id + '|' + it.expireDate + '|' + (it.del ? 1 : 0) + '|' + it.stock + '|' +
        it.name + '|' + (it.qty === null || it.qty == null ? '' : it.qty) + '|' + (it.unit || '');
    }).join('\n');
  }

  // 事项文本：🥬 名称（数量 单位）临期
  function entryText(it) {
    var qty = (it.qty === null || it.qty == null) ? '' : (' ' + it.qty + (it.unit || ''));
    return '🥬 ' + it.name + qty + ' 临期';
  }

  /* 全量对账：把临期食材条目映射为日历事项（幂等） */
  function sync(force) {
    var store = window.FR && window.FR.store;
    if (!store) return;
    var today = store.todayStr();
    var items = (store.fridge || []).filter(function (it) {
      if (it.del || it.stock === 'out' || !isDate(it.expireDate)) return false;
      var left = diffDays(today, it.expireDate);
      // 到期当日（left=0）保留提醒；过期次日（left<0）移除
      return left >= 0 && left <= WINDOW_DAYS;
    });
    var sig = signature(items);
    if (!force && sig === lastSig) return;
    lastSig = sig;

    // 期望集合：date -> {refId -> entry}
    var want = {};
    items.forEach(function (it) {
      var ref = REF_PREFIX + it.id;
      if (!want[it.expireDate]) want[it.expireDate] = {};
      want[it.expireDate][ref] = { id: ID_PREFIX + it.id, text: entryText(it), refId: ref };
    });

    var notes = readNotes();
    var changed = false;
    var have = {}; // ref -> date（清理/挪窝后仍存在的食材事项）

    // 1) 清理失效与挪窝事项；在期望位置的事项强制刷新文本（改名/改量同步）
    Object.keys(notes).forEach(function (ds) {
      var list = notes[ds];
      if (!Array.isArray(list)) return;
      var kept = list.filter(function (e) {
        if (!(e && typeof e.refId === 'string' && e.refId.indexOf(REF_PREFIX) === 0)) return true;
        var w = want[ds] && want[ds][e.refId];
        if (!w) return false; // 已删除/出完/过期/改期：旧位置移除
        if (e.text !== w.text) { e.text = w.text; changed = true; } // 改名/改量：覆盖
        have[e.refId] = ds;
        return true;
      });
      if (kept.length !== list.length) { changed = true; }
      if (kept.length) notes[ds] = kept; else delete notes[ds];
    });

    // 2) 补缺失事项
    Object.keys(want).forEach(function (ds) {
      Object.keys(want[ds]).forEach(function (ref) {
        if (have[ref] === ds) return;
        if (!notes[ds]) notes[ds] = [];
        notes[ds].push(want[ds][ref]);
        changed = true;
      });
    });

    if (changed) {
      writeNotes(notes);
      markCalDirty();
    }
  }

  window.FRC.syncFridge = function () { sync(false); };
  window.FRC.syncFridgeForce = function () { sync(true); };
})();
