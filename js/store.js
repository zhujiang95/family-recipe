/* ===== 家庭菜谱 family-recipe · 数据存储层 =====
 * localStorage 即时写兜底；宿主模式（window.XJ 存在，../../js/sync.js 提供 XJSync）
 * 按 seq 分区协议同步三分区：recipe.recipes（菜谱库）/ recipe.week（每周排菜数组）/
 *   fridge.items（冰箱食材记录）。
 * 独立运行（直接打开模块页）为纯 localStorage，无服务器配置。
 * 数据模型：
 *   recipe   = { id, name(≤30), cat:'荤菜'|'素菜'|'汤羹'|'主食'|'甜点'|'其他',
 *                emoji, ingredients(≤200), steps(≤500), photos(≤2 个 dataURL), fav, ts }
 *   week 记录 = { id:'固定', weekKey:'2026-W52'(ISO 周标识),
 *                 week:{ '1'~'7':{ breakfast:'菜谱id或空', lunch:'菜谱id或空', dinner:'菜谱id或空' } }, ts }
 *   localStorage 存每周数据数组 [{ id, weekKey, week, ts }]；recipe.week 分区同步
 *   当前全部周数据数组。
 *   fridge 食材 = { id, name(≤30), cat(FCATS 之一), qty:Number|null, unit(≤6),
 *                place:'冷藏'|'冷冻'|'常温', buyDate, expireDate,
 *                stock:'ok'|'low'|'out', photo(dataURL|''), note(≤60),
 *                deviceId, ts, del, delTs }
 * 多端合并：菜谱按 id 并集（本地优先，XJSync.unionById）；week 记录 id 恒为 '固定'，
 *   故按唯一标识 weekKey 并集合并（本地优先），远端新周追加末尾；
 *   食材按 id 并集 + 删除态胜出（同 id 一方 del=1 且 delTs ≥ 对方 ts → 删除侧胜出，防多端复活）。
 * 备份导出：AndroidBridge.saveBackup(json, fileName)
 */
window.FR = window.FR || {};
window.FR.version = '1.5.3';

(function () {
  'use strict';

  var SEC_RECIPES = 'recipe.recipes';
  var SEC_WEEK = 'recipe.week';
  var SEC_FRIDGE = 'fridge.items';
  var KEY_RECIPES = 'fr_recipes_v1';
  var KEY_META_RECIPES = 'fr_meta_recipes_v1';
  var KEY_WEEK = 'fr_week_v1';
  var KEY_META_WEEK = 'fr_meta_week_v1';
  var KEY_FRIDGE = 'fr_fridge_v1';
  var KEY_META_FRIDGE = 'fr_meta_fridge_v1';
  var KEY_DEV = 'xj_device';

  var CATS = ['荤菜', '素菜', '汤羹', '主食', '甜点', '其他'];
  var EMOJIS = ['🍳', '🥘', '🍲', '🍜', '🥟', '🍚', '🍖', '🐟', '🥬', '🥗', '🍤', '🍰', '🧁', '🥞', '🍗', '🥩'];
  var FCATS = ['蔬菜', '水果', '肉禽', '水产', '蛋奶', '冷冻', '调味', '干货', '其他'];
  var PLACES = ['冷藏', '冷冻', '常温'];

  function emptyMeta() { return { ver: '', ts: 0, dirty: false }; }

  function loadJSON(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (raw != null) return JSON.parse(raw);
    } catch (e) { /* 忽略损坏数据 */ }
    return fallback;
  }
  function saveJSON(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); }
    catch (e) { if (store.onQuota) store.onQuota(); }
  }
  function genVer() {
    var n = new Date();
    function p(x) { x = String(x); return x.length < 2 ? '0' + x : x; }
    return 'v' + n.getFullYear() + p(n.getMonth() + 1) + p(n.getDate()) +
      p(n.getHours()) + p(n.getMinutes()) + p(n.getSeconds()) +
      Math.random().toString(36).slice(2, 6);
  }
  function newId(p) {
    return (p || 'r') + Date.now().toString(36) + Math.floor(Math.random() * 1e12).toString(36);
  }
  function deviceId() {
    try {
      var v = localStorage.getItem(KEY_DEV);
      if (!v) { v = 'dev-' + Math.random().toString(36).slice(2, 8); localStorage.setItem(KEY_DEV, v); }
      return v;
    } catch (e) { return 'dev-unknown'; }
  }
  function pad2(x) { x = String(x); return x.length < 2 ? '0' + x : x; }
  function todayStr() {
    var n = new Date();
    return n.getFullYear() + '-' + pad2(n.getMonth() + 1) + '-' + pad2(n.getDate());
  }
  // 严格日期校验：YYYY-MM-DD 格式 + 真实存在的日历日期（防 2026-13-40 之类串改乱 expiring/日历）
  function isDate(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return false;
    var p = String(s).split('-');
    var d = new Date(+p[0], +p[1] - 1, +p[2]);
    return d.getFullYear() === +p[0] && d.getMonth() === +p[1] - 1 && d.getDate() === +p[2];
  }
  // 相差天数：toStr - fromStr（同日为 0，未来为正）
  function diffDays(fromStr, toStr) {
    var a = String(fromStr || '').split('-'), b = String(toStr || '').split('-');
    if (a.length !== 3 || b.length !== 3) return NaN;
    var da = new Date(+a[0], +a[1] - 1, +a[2]);
    var db = new Date(+b[0], +b[1] - 1, +b[2]);
    return Math.round((db - da) / 86400000);
  }

  /* ---------- 规范化 ---------- */
  // 照片数组规范化：兼容 dataURL 字符串（旧数据）/ 元数据对象（文件服务，含 id+relPath），最多 2 张
  function normPhotos(v) {
    if (!Array.isArray(v)) return [];
    var out = [];
    for (var i = 0; i < v.length && out.length < 2; i++) {
      var p = v[i];
      // 字符串照片必须是 dataURL（防任意串入库后被拼进 img src 造成存储型 XSS）；NAS 照片走下方元数据对象分支
      if (typeof p === 'string' && p.indexOf('data:image/') === 0) out.push(p);
      else if (p && typeof p === 'object' && p.id && p.relPath) out.push({ id: String(p.id), relPath: String(p.relPath), name: String(p.name || ''), size: +p.size || 0, mime: String(p.mime || ''), ts: +p.ts || 0, up: p.up ? 1 : 0 });
    }
    return out;
  }
  function isPhotoMeta(p) { return p && typeof p === 'object' && p.id && p.relPath; }
  function normRecipe(r) {
    r = r || {};
    return {
      id: String(r.id || ''),
      name: String(r.name || '').trim().slice(0, 30),
      cat: CATS.indexOf(r.cat) >= 0 ? r.cat : '其他',
      emoji: EMOJIS.indexOf(r.emoji) >= 0 ? r.emoji : '🍳',
      ingredients: String(r.ingredients || '').trim().slice(0, 200),
      steps: String(r.steps || '').trim().slice(0, 500),
      photos: normPhotos(r.photos),
      fav: !!r.fav,
      ts: +r.ts || 0
    };
  }
  // 冰箱食材规范化：qty 数字或 null（null=未记数量，隐藏出入库）；photo 1 张 dataURL；del 逻辑删除
  function normFridge(it) {
    it = it || {};
    return {
      id: String(it.id || ''),
      name: String(it.name || '').trim().slice(0, 30),
      cat: FCATS.indexOf(it.cat) >= 0 ? it.cat : '其他',
      qty: (it.qty === '' || it.qty == null) ? null : Math.max(0, Math.round((+it.qty || 0) * 100) / 100),
      unit: String(it.unit || '').trim().slice(0, 6),
      place: PLACES.indexOf(it.place) >= 0 ? it.place : '冷藏',
      buyDate: isDate(it.buyDate) ? it.buyDate : '',
      expireDate: isDate(it.expireDate) ? it.expireDate : '',
      stock: ['ok', 'low', 'out'].indexOf(it.stock) >= 0 ? it.stock : 'ok',
      photo: (typeof it.photo === 'string' && it.photo) || isPhotoMeta(it.photo) ? it.photo : '',
      note: String(it.note || '').trim().slice(0, 60),
      deviceId: String(it.deviceId || ''),
      ts: +it.ts || 0,
      del: it.del ? 1 : 0,
      delTs: +it.delTs || 0
    };
  }
  function normWeekObj(w) {
    w = (w && typeof w === 'object' && !Array.isArray(w)) ? w : {};
    var out = {};
    for (var i = 1; i <= 7; i++) {
      var d = w[String(i)] || {};
      out[String(i)] = {
        breakfast: String(d.breakfast || ''),
        lunch: String(d.lunch || ''),
        dinner: String(d.dinner || '')
      };
    }
    return out;
  }
  function normWeekRec(rec) {
    rec = rec || {};
    return {
      id: '固定',
      weekKey: String(rec.weekKey || ''),
      week: normWeekObj(rec.week),
      ts: +rec.ts || 0
    };
  }

  /* ---------- ISO 周工具 ---------- */
  // ISO-8601 周编号：周四所在年份为周年，周一为一周起点
  function isoWeekKey(d) {
    var t = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    var day = t.getDay() || 7; // 周一=1 … 周日=7
    t.setDate(t.getDate() + 4 - day); // 移到本周周四
    var yearStart = new Date(t.getFullYear(), 0, 1);
    var weekNo = Math.ceil((((t - yearStart) / 86400000) + 1) / 7);
    return t.getFullYear() + '-W' + pad2(weekNo);
  }
  function mondayOf(d) {
    var day = d.getDay();
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + (day === 0 ? -6 : 1 - day));
  }
  function mondayAdd(base, n) {
    return new Date(base.getFullYear(), base.getMonth(), base.getDate() + n * 7);
  }

  /* ---------- 主体 ---------- */
  var store = {
    recipes: [],
    weeks: [], // [{ id:'固定', weekKey, week, ts }]
    fridge: [], // 冰箱食材记录数组（含逻辑删除项，del=1）
    metaRecipes: emptyMeta(),
    metaWeek: emptyMeta(),
    metaFridge: emptyMeta(),
    onChange: null,
    onQuota: null,
    CATS: CATS,
    EMOJIS: EMOJIS,
    FCATS: FCATS,
    PLACES: PLACES,
    todayStr: todayStr,
    isDate: isDate,
    diffDays: diffDays,
    genVer: genVer,
    newId: newId,
    deviceId: deviceId
  };
  window.FR.store = store;

  function persistRecipes() {
    saveJSON(KEY_RECIPES, store.recipes);
    saveJSON(KEY_META_RECIPES, store.metaRecipes);
  }
  function persistWeek() {
    saveJSON(KEY_WEEK, store.weeks);
    saveJSON(KEY_META_WEEK, store.metaWeek);
  }
  function persistFridge() {
    saveJSON(KEY_FRIDGE, store.fridge);
    saveJSON(KEY_META_FRIDGE, store.metaFridge);
  }

  // 远端数据落地（seq 分区协议 write）
  store.adoptRecipes = function (data, ts, ver) {
    store.recipes = (Array.isArray(data) ? data : []).map(normRecipe).filter(function (r) { return r.id; });
    store.metaRecipes = { ver: ver || genVer(), ts: ts || 0, dirty: false };
    persistRecipes();
    if (store.onChange) store.onChange();
  };
  store.adoptWeek = function (data, ts, ver) {
    store.weeks = (Array.isArray(data) ? data : []).map(normWeekRec).filter(function (w) { return w.weekKey; });
    store.metaWeek = { ver: ver || genVer(), ts: ts || 0, dirty: false };
    persistWeek();
    if (store.onChange) store.onChange();
  };
  // 远端食材数据落地（seq 分区协议 write）
  store.adoptFridge = function (data, ts, ver) {
    store.fridge = (Array.isArray(data) ? data : []).map(normFridge).filter(function (it) { return it.id; });
    store.metaFridge = { ver: ver || genVer(), ts: ts || 0, dirty: false };
    persistFridge();
    if (store.onChange) store.onChange();
  };

  store.load = function () {
    var rawR = loadJSON(KEY_RECIPES, []);
    store.recipes = (Array.isArray(rawR) ? rawR : []).map(normRecipe).filter(function (r) { return r.id && r.name; });
    var mR = loadJSON(KEY_META_RECIPES, null);
    store.metaRecipes = (mR && typeof mR.ts === 'number') ? mR : emptyMeta();
    if (store.metaRecipes.dirty === undefined) store.metaRecipes.dirty = false;
    var rawW = loadJSON(KEY_WEEK, []);
    store.weeks = (Array.isArray(rawW) ? rawW : []).map(normWeekRec).filter(function (w) { return w.weekKey; });
    var mW = loadJSON(KEY_META_WEEK, null);
    store.metaWeek = (mW && typeof mW.ts === 'number') ? mW : emptyMeta();
    if (store.metaWeek.dirty === undefined) store.metaWeek.dirty = false;
    var rawF = loadJSON(KEY_FRIDGE, []);
    store.fridge = (Array.isArray(rawF) ? rawF : []).map(normFridge).filter(function (it) { return it.id && it.name; });
    var mF = loadJSON(KEY_META_FRIDGE, null);
    store.metaFridge = (mF && typeof mF.ts === 'number') ? mF : emptyMeta();
    if (store.metaFridge.dirty === undefined) store.metaFridge.dirty = false;
    // 存量数据补版本号：只生成本地版本号；有存量时标脏等待上传
    if (!store.metaRecipes.ver) {
      store.metaRecipes = { ver: genVer(), ts: Date.now(), dirty: store.recipes.length > 0 };
      saveJSON(KEY_META_RECIPES, store.metaRecipes);
    }
    if (!store.metaWeek.ver) {
      store.metaWeek = { ver: genVer(), ts: Date.now(), dirty: store.weeks.length > 0 };
      saveJSON(KEY_META_WEEK, store.metaWeek);
    }
    if (!store.metaFridge.ver) {
      store.metaFridge = { ver: genVer(), ts: Date.now(), dirty: store.fridge.length > 0 };
      saveJSON(KEY_META_FRIDGE, store.metaFridge);
    }
  };

  // 数据版本刷新 + 标脏（所有写操作都经此持久化并触发防抖推送）
  function bump(which) {
    var meta = { ver: genVer(), ts: Date.now(), dirty: true };
    if (which === 'recipes') { store.metaRecipes = meta; persistRecipes(); }
    else if (which === 'week') { store.metaWeek = meta; persistWeek(); }
    else { store.metaFridge = meta; persistFridge(); }
    if (window.XJSync) {
      window.XJSync.markDirty(which === 'recipes' ? SEC_RECIPES : which === 'week' ? SEC_WEEK : SEC_FRIDGE);
    }
    if (store.onChange) store.onChange(); // 本地写操作即时刷新 UI
  }

  /* ---------- 冲突合并 ---------- */
  // 菜谱分区：按 id 并集（本地同 id 菜谱整体优先，远端新菜谱追加末尾）
  function mergeRecipes(remote) {
    var R = (Array.isArray(remote) ? remote : []).map(normRecipe).filter(function (r) { return r.id; });
    if (window.XJSync) return window.XJSync.unionById(store.recipes, R);
    var seen = {}, out = store.recipes.slice();
    store.recipes.forEach(function (r) { seen[r.id] = 1; });
    R.forEach(function (r) { if (!seen[r.id]) { out.push(r); seen[r.id] = 1; } });
    return out;
  }
  // week 分区：记录 id 恒为 '固定'（不能按 id 合并，否则远端新周会被丢弃），
  // 按 weekKey（周唯一标识）并集合并：同周本地优先，远端新周追加末尾
  function mergeWeeks(remote) {
    var R = (Array.isArray(remote) ? remote : []).map(normWeekRec).filter(function (w) { return w.weekKey; });
    var out = store.weeks.map(normWeekRec);
    var seen = {};
    out.forEach(function (w) { seen[w.weekKey] = 1; });
    R.forEach(function (w) {
      if (!seen[w.weekKey]) { out.push(w); seen[w.weekKey] = 1; }
    });
    return out;
  }
  // fridge 分区：按 id 并集 + 删除态胜出（参照 belonging-mgr unionDelWin）：
  // 同 id 一方 del=1 且其 delTs 不早于存活侧 ts → 删除侧胜出（防多端复活 / 旧删除吞掉新编辑）；
  // 其余冲突维持 unionById 语义（本地优先），远端新食材追加末尾
  function unionDelWin(localArr, remoteArr, norm) {
    var L = (Array.isArray(localArr) ? localArr : []).map(norm);
    var R = (Array.isArray(remoteArr) ? remoteArr : []).map(norm);
    var idx = {};
    L.forEach(function (x, i) { if (x.id) idx[x.id] = i; });
    var out = L.slice();
    R.forEach(function (r) {
      if (!r.id) return;
      var i = idx[r.id];
      if (i === undefined) { idx[r.id] = out.length; out.push(r); return; }
      var l = out[i];
      if ((l.del ? 1 : 0) !== (r.del ? 1 : 0)) {
        var d = l.del ? l : r, live = l.del ? r : l;
        out[i] = d.delTs >= (live.ts || 0) ? d : live;
        return;
      }
      out[i] = l; // 本地优先
    });
    return out;
  }
  function mergeFridge(remote) { return unionDelWin(store.fridge, remote, normFridge); }

  /* ---------- 菜谱 CRUD ---------- */
  store.recipe = function (id) {
    for (var i = 0; i < store.recipes.length; i++) if (store.recipes[i].id === id) return store.recipes[i];
    return null;
  };
  store.recipeAdd = function (data) {
    var r = normRecipe({
      id: newId(), name: data.name, cat: data.cat, emoji: data.emoji,
      ingredients: data.ingredients, steps: data.steps, photos: data.photos, fav: false, ts: Date.now()
    });
    if (!r.name) return null;
    store.recipes.push(r);
    bump('recipes');
    return r.id;
  };
  store.recipeUpdate = function (id, patch) {
    var cur = store.recipe(id);
    if (!cur) return;
    var n = normRecipe({
      id: cur.id,
      name: patch.name !== undefined ? patch.name : cur.name,
      cat: patch.cat !== undefined ? patch.cat : cur.cat,
      emoji: patch.emoji !== undefined ? patch.emoji : cur.emoji,
      ingredients: patch.ingredients !== undefined ? patch.ingredients : cur.ingredients,
      steps: patch.steps !== undefined ? patch.steps : cur.steps,
      photos: patch.photos !== undefined ? patch.photos : cur.photos,
      fav: patch.fav !== undefined ? patch.fav : cur.fav,
      ts: cur.ts
    });
    for (var i = 0; i < store.recipes.length; i++) {
      if (store.recipes[i].id === id) { store.recipes[i] = n; break; }
    }
    bump('recipes');
  };
  store.recipeRemove = function (id) {
    store.recipes = store.recipes.filter(function (r) { return r.id !== id; });
    // 同步清空每周排菜里对该菜谱的引用
    var touched = false;
    store.weeks.forEach(function (w) {
      for (var d = 1; d <= 7; d++) {
        var day = w.week[String(d)];
        if (day.breakfast === id) { day.breakfast = ''; touched = true; }
        if (day.lunch === id) { day.lunch = ''; touched = true; }
        if (day.dinner === id) { day.dinner = ''; touched = true; }
      }
    });
    bump('recipes');
    if (touched) bump('week');
  };
  /* 图片上传成功后回写 up=1（v1.5.3 多端图片展示修复，对齐 belonging-mgr fileMarkUp）：
   * save 时 meta.up=0 直接随 JSON 同步出去，历史上传完成后无回写 → 其他端 JSON 的 up
   * 永远停在 0，旧版展示逻辑把 NAS 直链门控在 up=1 上，导致飞牛端/其他手机端不显示。
   * 只改标记不动排序字段，bump 后新 ver 随同步分发；历史陈旧 up=0 数据由
   * fileservice v1.1.2「relPath 存在即 NAS 直链优先」读取兜底，无需数据迁移 */
  store.photoMarkUp = function (fid) {
    if (!fid) return;
    var hit = false;
    store.recipes.forEach(function (r) {
      (r.photos || []).forEach(function (p) {
        if (p && typeof p === 'object' && p.id === fid && !p.up) { p.up = 1; hit = true; }
      });
    });
    store.fridge.forEach(function (it) {
      var p = it.photo;
      if (p && typeof p === 'object' && p.id === fid && !p.up) { p.up = 1; hit = true; }
    });
    if (!hit) return;
    bump('recipes');
    bump('fridge');
  };
  store.toggleFav = function (id) {
    var r = store.recipe(id);
    if (!r) return;
    r.fav = !r.fav;
    bump('recipes');
  };

  /* ---------- 每周排菜 ---------- */
  // 当前周周一（offset 周偏移，0=本周，-1=上周）
  store.curMonday = function (offset) {
    return mondayAdd(mondayOf(new Date()), offset || 0);
  };
  store.weekKeyFor = function (offset) {
    return isoWeekKey(store.curMonday(offset));
  };
  // 某周 7 天展示数据 [{ day:'1'~'7', date:'M/D' }]
  store.weekDays = function (offset) {
    var m = store.curMonday(offset);
    var out = [];
    for (var i = 0; i < 7; i++) {
      var d = new Date(m.getFullYear(), m.getMonth(), m.getDate() + i);
      out.push({ day: String(i + 1), date: (d.getMonth() + 1) + '/' + d.getDate() });
    }
    return out;
  };
  store.weekRec = function (key) {
    for (var i = 0; i < store.weeks.length; i++) if (store.weeks[i].weekKey === key) return store.weeks[i];
    return null;
  };
  // 某周的 7 天槽位对象（无记录时返回空 7 天对象，不落库）
  store.weekGet = function (key) {
    var w = store.weekRec(key);
    return w ? w.week : normWeekObj({});
  };
  // 写单个槽位：day '1'~'7'，meal 'breakfast'|'lunch'|'dinner'，rid 菜谱 id（空串清除）
  store.weekSetSlot = function (key, day, meal, rid) {
    if (['1', '2', '3', '4', '5', '6', '7'].indexOf(day) < 0) return;
    if (meal !== 'breakfast' && meal !== 'lunch' && meal !== 'dinner') return;
    var w = store.weekRec(key);
    if (!w) { w = normWeekRec({ weekKey: key, week: {}, ts: Date.now() }); store.weeks.push(w); }
    w.week[day][meal] = String(rid || '');
    w.ts = Date.now();
    bump('week');
  };
  // 整周深拷贝覆盖（复制上周）；返回是否成功
  store.weekCopyFrom = function (dstKey, srcKey) {
    if (!dstKey || !srcKey || dstKey === srcKey) return false;
    var src = store.weekRec(srcKey);
    if (!src) return false;
    var dst = store.weekRec(dstKey);
    if (!dst) { dst = normWeekRec({ weekKey: dstKey, week: {}, ts: Date.now() }); store.weeks.push(dst); }
    dst.week = normWeekObj(JSON.parse(JSON.stringify(src.week)));
    dst.ts = Date.now();
    bump('week');
    return true;
  };
  // 清空某周（删除该周记录）
  store.weekClear = function (key) {
    var before = store.weeks.length;
    store.weeks = store.weeks.filter(function (w) { return w.weekKey !== key; });
    if (store.weeks.length === before) return false;
    bump('week');
    return true;
  };

  /* ---------- 冰箱食材 ---------- */
  store.fridgeItem = function (id) {
    for (var i = 0; i < store.fridge.length; i++) if (store.fridge[i].id === id) return store.fridge[i];
    return null;
  };
  // 未删除食材列表；filter 可选 { q(名称/备注/单位模糊), cat, place, expOnly(仅临期) }
  // 排序：出完垫底 → 已过期/临期在前（到期日升序，未填到期日排后）→ 录入时间倒序
  store.fridgeList = function (filter) {
    var f = filter || {};
    var arr = store.fridge.filter(function (it) { return !it.del; });
    if (f.cat && f.cat !== '全部') arr = arr.filter(function (it) { return it.cat === f.cat; });
    if (f.place && f.place !== '全部') arr = arr.filter(function (it) { return it.place === f.place; });
    if (f.q) {
      var q = String(f.q).trim().toLowerCase();
      if (q) arr = arr.filter(function (it) {
        return (it.name + ' ' + it.note + ' ' + it.unit).toLowerCase().indexOf(q) >= 0;
      });
    }
    if (f.expOnly) {
      var expIds = {};
      store.expiring(3).forEach(function (it) { expIds[it.id] = 1; });
      arr = arr.filter(function (it) { return expIds[it.id]; });
    }
    var today = todayStr();
    arr.sort(function (a, b) {
      var sa = a.stock === 'out' ? 1 : 0, sb = b.stock === 'out' ? 1 : 0;
      if (sa !== sb) return sa - sb;
      var da = a.expireDate ? diffDays(today, a.expireDate) : 9e9;
      var db = b.expireDate ? diffDays(today, b.expireDate) : 9e9;
      return da - db || b.ts - a.ts;
    });
    return arr;
  };
  store.fridgeAdd = function (data) {
    var it = normFridge({
      id: newId('f'), name: data.name, cat: data.cat, qty: data.qty, unit: data.unit,
      place: data.place, buyDate: data.buyDate, expireDate: data.expireDate,
      stock: data.stock, photo: data.photo, note: data.note,
      deviceId: deviceId(), ts: Date.now()
    });
    if (!it.name) return null;
    store.fridge.push(it);
    bump('fridge');
    return it.id;
  };
  store.fridgeUpdate = function (id, patch) {
    var cur = store.fridgeItem(id);
    if (!cur) return;
    var p = patch || {};
    var n = normFridge({
      id: cur.id,
      name: p.name !== undefined ? p.name : cur.name,
      cat: p.cat !== undefined ? p.cat : cur.cat,
      qty: p.qty !== undefined ? p.qty : cur.qty,
      unit: p.unit !== undefined ? p.unit : cur.unit,
      place: p.place !== undefined ? p.place : cur.place,
      buyDate: p.buyDate !== undefined ? p.buyDate : cur.buyDate,
      expireDate: p.expireDate !== undefined ? p.expireDate : cur.expireDate,
      stock: p.stock !== undefined ? p.stock : cur.stock,
      photo: p.photo !== undefined ? p.photo : cur.photo,
      note: p.note !== undefined ? p.note : cur.note,
      deviceId: cur.deviceId,
      ts: Date.now(), // 更新即刷新时间戳（删除胜出合并以 ts/delTs 为准）
      del: cur.del,
      delTs: cur.delTs
    });
    for (var i = 0; i < store.fridge.length; i++) {
      if (store.fridge[i].id === id) { store.fridge[i] = n; break; }
    }
    bump('fridge');
  };
  // 逻辑删除（del=1 + delTs），合并时删除态胜出
  store.fridgeRemove = function (id) {
    var it = store.fridgeItem(id);
    if (!it) return;
    it.del = 1;
    it.delTs = Date.now();
    bump('fridge');
  };
  // 出库扣减：仅已记数量（qty 为数字）可扣；n 缺省扣 1；减到 <=0 自动 stock='out'
  // 返回剩余数量；不可扣（未记数量/不存在/已删）返回 null
  store.fridgeUse = function (id, n) {
    var it = store.fridgeItem(id);
    if (!it || it.del || it.qty === null) return null;
    var step = Math.max(1, Math.round(+n || 1));
    var left = Math.max(0, Math.round((it.qty - step) * 100) / 100);
    it.qty = left;
    if (left <= 0) it.stock = 'out';
    it.ts = Date.now();
    bump('fridge');
    return left;
  };
  // 入库补货：仅已记数量可加；n 缺省加 1；加到 >0 自动恢复 stock='ok'
  store.fridgeRestock = function (id, n) {
    var it = store.fridgeItem(id);
    if (!it || it.del || it.qty === null) return null;
    var step = Math.max(1, Math.round(+n || 1));
    var v = Math.round((it.qty + step) * 100) / 100;
    it.qty = v;
    if (v > 0 && it.stock === 'out') it.stock = 'ok';
    it.ts = Date.now();
    bump('fridge');
    return v;
  };
  // 临期食材：已填到期日、未过期且距今 <= days 天（默认 3）、未出库（stock!=='out'）；到期日升序
  store.expiring = function (days) {
    var d = (days == null ? 3 : Math.max(0, Math.round(+days || 0)));
    var today = todayStr();
    var arr = store.fridge.filter(function (it) {
      if (it.del || it.stock === 'out' || !it.expireDate) return false;
      var left = diffDays(today, it.expireDate);
      return left >= 0 && left <= d;
    });
    arr.sort(function (a, b) { return a.expireDate < b.expireDate ? -1 : a.expireDate > b.expireDate ? 1 : 0; });
    return arr;
  };

  /* ---------- 统计 ---------- */
  store.stats = function () {
    var fav = 0;
    store.recipes.forEach(function (r) { if (r.fav) fav++; });
    var cur = store.weekGet(store.weekKeyFor(0));
    var n = 0;
    for (var d = 1; d <= 7; d++) {
      if (cur[String(d)].breakfast) n++;
      if (cur[String(d)].lunch) n++;
      if (cur[String(d)].dinner) n++;
    }
    return { total: store.recipes.length, fav: fav, week: n };
  };

  /* ---------- 备份 ---------- */
  store.exportJSON = function () {
    return {
      app: 'mini-family',
      module: 'family-recipe',
      version: window.FR.version,
      exportedAt: new Date().toISOString(),
      recipes: store.recipes,
      weeks: store.weeks,
      fridge: store.fridge
    };
  };
  // 导入按 id / weekKey 并集合并（同 id 本地优先；食材删除态胜出），不覆盖现有数据
  store.importJSON = function (obj) {
    if (!obj || typeof obj !== 'object') return false;
    var any = false;
    if (Array.isArray(obj.recipes)) {
      store.recipes = mergeRecipes(obj.recipes);
      bump('recipes');
      any = true;
    }
    if (Array.isArray(obj.weeks)) {
      store.weeks = mergeWeeks(obj.weeks);
      bump('week');
      any = true;
    }
    if (Array.isArray(obj.fridge)) {
      store.fridge = mergeFridge(obj.fridge);
      bump('fridge');
      any = true;
    }
    return any;
  };
  store.clearAll = function () {
    store.recipes = [];
    store.weeks = [];
    store.fridge = [];
    bump('recipes');
    bump('week');
    bump('fridge');
  };

  /* ---------- 同步接入 ---------- */
  if (window.XJSync) {
    window.XJSync.register(SEC_RECIPES, {
      read: function () { return { ver: store.metaRecipes.ver, ts: store.metaRecipes.ts, data: store.recipes }; },
      write: function (data, ts, ver) { store.adoptRecipes(data, ts, ver); },
      isDirty: function () { return store.metaRecipes.dirty === true; },
      setDirty: function (v) {
        store.metaRecipes.dirty = !!v;
        saveJSON(KEY_META_RECIPES, store.metaRecipes);
      },
      isEmpty: function (d) { return !Array.isArray(d) || d.length === 0; },
      merge: function (remote) { return mergeRecipes(remote); }
    });
    window.XJSync.register(SEC_WEEK, {
      read: function () { return { ver: store.metaWeek.ver, ts: store.metaWeek.ts, data: store.weeks }; },
      write: function (data, ts, ver) { store.adoptWeek(data, ts, ver); },
      isDirty: function () { return store.metaWeek.dirty === true; },
      setDirty: function (v) {
        store.metaWeek.dirty = !!v;
        saveJSON(KEY_META_WEEK, store.metaWeek);
      },
      isEmpty: function (d) { return !Array.isArray(d) || d.length === 0; },
      merge: function (remote) { return mergeWeeks(remote); }
    });
    window.XJSync.register(SEC_FRIDGE, {
      read: function () { return { ver: store.metaFridge.ver, ts: store.metaFridge.ts, data: store.fridge }; },
      write: function (data, ts, ver) { store.adoptFridge(data, ts, ver); },
      isDirty: function () { return store.metaFridge.dirty === true; },
      setDirty: function (v) {
        store.metaFridge.dirty = !!v;
        saveJSON(KEY_META_FRIDGE, store.metaFridge);
      },
      isEmpty: function (d) { return !Array.isArray(d) || d.length === 0; },
      merge: function (remote) { return mergeFridge(remote); }
    });
  }

  store.load();
})();
