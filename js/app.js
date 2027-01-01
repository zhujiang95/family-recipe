/* ===== 家庭菜谱 family-recipe · 页面交互 =====
 * 五个标签页：菜谱（增删改查/收藏置顶/搜索/分类筛选/照片）/ 每周安排（7 天早/午/晚餐排菜、翻周、复制上周、清空本周）/
 * 冰箱（食材增删改查/搜索筛选/出库入库扣减/临期提醒/采购清单，临期经 cal-sync.js 同步到宿主日历）/
 * 随机推荐（今天吃啥？排除最近 3 次推荐）/ 我的（同步说明与备份）。
 * FAB 随页切换：菜谱页「＋ 菜谱」、冰箱页「＋ 食材」，其余页隐藏。
 */
(function () {
  'use strict';

  var VERSION = window.FR.version;
  var S = window.FR.store;

  var state = {
    tab: 'recipes', q: '', cat: '全部', weekOffset: 0, pickQ: '', pickedId: '',
    fq: '', fPlace: '全部', fExpOnly: false, fShopOpen: false
  };
  // tab: recipes | week | fridge | random | me
  // fq=冰箱搜索词 fPlace=存放位置筛选 fExpOnly=只看临期 fShopOpen=采购清单展开态

  /* ---------- 随机推荐历史（纯本地偏好，不同步） ---------- */
  var KEY_RECENT = 'fr_recent_pick_v1';
  var recentPicks = (function () {
    try {
      var arr = JSON.parse(localStorage.getItem(KEY_RECENT));
      return Array.isArray(arr) ? arr.map(String).slice(0, 3) : [];
    } catch (e) { return []; }
  })();
  function pushRecent(id) {
    recentPicks = [id].concat(recentPicks.filter(function (x) { return x !== id; })).slice(0, 3);
    try { localStorage.setItem(KEY_RECENT, JSON.stringify(recentPicks)); } catch (e) { /* 忽略 */ }
  }

  var DAY_NAMES = { '1': '周一', '2': '周二', '3': '周三', '4': '周四', '5': '周五', '6': '周六', '7': '周日' };
  var MEAL_NAMES = { breakfast: '早餐', lunch: '午餐', dinner: '晚餐' }; // 选菜弹层里的餐次名
  var SLOT_TAGS = { breakfast: '早', lunch: '午', dinner: '晚' }; // 排菜网格槽位短标签
  var CAT_ICONS = { '蔬菜': '🥬', '水果': '🍎', '肉禽': '🍖', '水产': '🐟', '蛋奶': '🥛', '冷冻': '🧊', '调味': '🧂', '干货': '🫘', '其他': '🍽️' }; // 冰箱食材分类图标

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  var toastTimer = null;
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 1800);
  }

  /* ---------- 弹层 / 确认框 ---------- */
  function openSheet(html) {
    // 换新 sheetBody 节点：丢弃上一次弹层遗留的监听器
    var old = $('sheetBody');
    var fresh = old.cloneNode(false);
    fresh.innerHTML = html;
    old.parentNode.replaceChild(fresh, old);
    $('sheetMask').classList.add('show');
  }
  function closeSheet() {
    $('sheetMask').classList.remove('show');
    $('sheetBody').innerHTML = '';
  }
  var confirmCb = null;
  function confirmDo(title, msg, danger, cb) {
    $('modalTitle').textContent = title;
    $('modalMsg').textContent = msg;
    var ok = $('modalOk');
    ok.classList.toggle('danger', !!danger);
    confirmCb = cb;
    $('modalMask').classList.add('show');
  }
  function closeModal() {
    $('modalMask').classList.remove('show');
    confirmCb = null;
  }

  /* ---------- 渲染：菜谱页 ---------- */
  function renderCatChips() {
    var html = '<button type="button" class="cat-chip' + (state.cat === '全部' ? ' on' : '') + '" data-cat="全部">全部</button>';
    S.CATS.forEach(function (c) {
      html += '<button type="button" class="cat-chip' + (state.cat === c ? ' on' : '') + '" data-cat="' + c + '">' + c + '</button>';
    });
    $('catChips').innerHTML = html;
  }

  function renderRecipes() {
    renderCatChips();
    var wrap = $('recipesWrap');
    if (!S.recipes.length) {
      wrap.innerHTML = '<div class="empty-tip"><div class="empty-art">🥘</div>' +
        '还没有菜谱<br>点右下角「＋ 菜谱」录入第一道菜</div>';
      return;
    }
    var q = state.q.trim().toLowerCase();
    var arr = S.recipes.slice();
    if (state.cat !== '全部') arr = arr.filter(function (r) { return r.cat === state.cat; });
    if (q) arr = arr.filter(function (r) {
      return r.name.toLowerCase().indexOf(q) >= 0 || r.ingredients.toLowerCase().indexOf(q) >= 0;
    });
    if (!arr.length) {
      wrap.innerHTML = '<div class="empty-tip"><div class="empty-art">🔍</div>没有匹配「' + esc(state.q.trim()) + '」的菜谱</div>';
      return;
    }
    // 收藏置顶，其余按录入时间倒序
    arr.sort(function (a, b) {
      if (a.fav !== b.fav) return a.fav ? -1 : 1;
      return b.ts - a.ts;
    });
    var html = '';
    arr.forEach(function (r) {
      var d = r.ts ? new Date(r.ts) : null;
      var dateTxt = d ? (d.getMonth() + 1) + '月' + d.getDate() + '日录入' : '';
      // 卡头：有照片显示首图缩略图（点击放大），否则显示 emoji 图标
      var lead = (r.photos && r.photos.length)
        ? '<span class="rc-thumb">' + photoImgTag(r.photos[0], 'rc-photo', '菜谱照片', 'r|' + r.id + '|0') + '</span>'
        : '<span class="rc-emoji">' + esc(r.emoji) + '</span>';
      html += '<div class="recipe-card" data-rid="' + r.id + '">' +
        '<div class="rc-head">' +
        lead +
        '<span class="rc-name">' + hl(r.name, q) + '</span>' +
        '<span class="rc-fav' + (r.fav ? '' : ' off') + '" data-act="fav">' + (r.fav ? '★' : '☆') + '</span></div>' +
        '<div class="rc-meta"><span class="rc-cat">' + esc(r.cat) + '</span><span class="rc-time">' + dateTxt + '</span></div>' +
        '<div class="rc-ing' + (r.ingredients ? '' : ' noing') + '">' +
        (r.ingredients ? '🥕 ' + hl(r.ingredients, q) : '未填写食材') + '</div>' +
        '</div>';
    });
    wrap.innerHTML = html;
    bindPhotoViewers(wrap);
    $('dataVer').textContent = S.metaRecipes.ver || '';
  }

  /* ---------- 渲染：每周安排页 ---------- */
  function renderWeek() {
    var key = S.weekKeyFor(state.weekOffset);
    var days = S.weekDays(state.weekOffset);
    var plan = S.weekGet(key);
    $('weekKeyTxt').textContent = key + (state.weekOffset === 0 ? '（本周）' : '');
    $('weekRange').textContent = days[0].date + ' ~ ' + days[6].date;
    $('dataVer').textContent = S.metaWeek.ver || '';

    var todayDay = state.weekOffset === 0 ? String(new Date().getDay() || 7) : '';
    var html = '';
    days.forEach(function (d) {
      var slot = plan[d.day];
      var isToday = d.day === todayDay;
      html += '<div class="week-card' + (isToday ? ' today' : '') + '">' +
        '<div class="wc-head' + (isToday ? ' today' : '') + '"><b>' + DAY_NAMES[d.day] + '</b>' +
        '<span class="wc-date">' + d.date + '</span>' +
        (isToday ? '<span class="today-badge">今天</span>' : '') + '</div>' +
        '<div class="wc-slots">' + slotHtml(d.day, 'breakfast', slot.breakfast) + slotHtml(d.day, 'lunch', slot.lunch) + slotHtml(d.day, 'dinner', slot.dinner) + '</div>' +
        '</div>';
    });
    $('weekWrap').innerHTML = html;
  }
  function slotHtml(day, meal, rid) {
    var r = rid ? S.recipe(rid) : null;
    var filled = !!(rid && r);
    return '<button type="button" class="slot' + (meal === 'breakfast' ? ' m-breakfast' : '') + (filled ? ' filled' : '') + '" data-day="' + day + '" data-meal="' + meal + '">' +
      '<span class="slot-meal">' + SLOT_TAGS[meal] + '</span>' +
      (filled
        ? '<span class="slot-name">' + esc(r.emoji) + ' ' + esc(r.name) + '</span><span class="slot-clear" data-act="clearSlot">✕</span>'
        : '<span class="slot-add">＋ 选择菜谱</span>') +
      '</button>';
  }

  /* ---------- 渲染：冰箱页 ---------- */
  function renderFridgeChips() {
    var html = '<button type="button" class="cat-chip' + (state.fPlace === '全部' ? ' on' : '') + '" data-fplace="全部">全部</button>';
    S.PLACES.forEach(function (p) {
      html += '<button type="button" class="cat-chip' + (state.fPlace === p ? ' on' : '') + '" data-fplace="' + p + '">' + p + '</button>';
    });
    html += '<button type="button" class="cat-chip' + (state.fExpOnly ? ' on' : '') + '" data-fexp="1">⏰ 临期</button>';
    $('fridgeChips').innerHTML = html;
  }
  // 到期展示：cls ''|'warn'（<=3 天橙）|'over'（已过期红）；未填到期日 txt 为空
  function expireInfo(it) {
    if (!it.expireDate) return { cls: '', txt: '' };
    var left = S.diffDays(S.todayStr(), it.expireDate);
    if (left < 0) return { cls: 'over', txt: '已过期 ' + (-left) + ' 天' };
    if (left === 0) return { cls: 'warn', txt: '今天到期' };
    if (left <= 3) return { cls: 'warn', txt: '剩 ' + left + ' 天' };
    return { cls: '', txt: '剩 ' + left + ' 天' };
  }
  function stockBadge(it) {
    if (it.stock === 'out') return '<span class="f-badge out">已出完</span>';
    if (it.stock === 'low') return '<span class="f-badge low">库存不足</span>';
    return '';
  }
  function renderFridgeBanner() {
    var exp = S.expiring(3);
    if (!exp.length) { $('fridgeBanner').innerHTML = ''; return; }
    var names = exp.slice(0, 4).map(function (it) { return esc(it.name); }).join('、');
    if (exp.length > 4) names += ' 等';
    $('fridgeBanner').innerHTML =
      '<div class="fr-banner" data-act="fExpFilter">' +
      '<span class="fb-icon">⏰</span>' +
      '<span class="fb-main"><b>' + exp.length + ' 样食材临期</b>' +
      '<span class="fb-sub">' + names + '，尽快吃掉 · 点这里只看临期</span></span></div>';
  }
  function renderFridgeList() {
    var wrap = $('fridgeWrap');
    if (!S.fridgeList().length) {
      wrap.innerHTML = '<div class="empty-tip"><div class="empty-art">🧊</div>' +
        '冰箱还是空的<br>点右下角「＋ 食材」录入第一样食材</div>';
      $('dataVer').textContent = S.metaFridge.ver || '';
      return;
    }
    var q = state.fq.trim().toLowerCase();
    var arr = S.fridgeList({ q: state.fq, place: state.fPlace, expOnly: state.fExpOnly });
    if (!arr.length) {
      wrap.innerHTML = '<div class="empty-tip"><div class="empty-art">🔍</div>没有匹配的食材</div>';
      return;
    }
    var html = '';
    arr.forEach(function (it) {
      var e = expireInfo(it);
      var lead = it.photo
        ? '<span class="frc-thumb">' + photoImgTag(it.photo, 'frc-photo', '食材照片', 'f|' + it.id) + '</span>'
        : '<span class="rc-emoji">' + (CAT_ICONS[it.cat] || '🥬') + '</span>';
      var qtyTxt = it.qty === null ? '' :
        '<span class="frc-qty">库存 ' + it.qty + (it.unit ? ' ' + esc(it.unit) : '') + '</span>';
      var expTxt = it.expireDate
        ? '<span class="frc-exp ' + e.cls + '">⏳ ' + it.expireDate + '（' + e.txt + '）</span>'
        : '';
      html += '<div class="fridge-card' + (it.stock === 'out' ? ' out' : '') + '" data-fid="' + it.id + '">' +
        '<div class="frc-head">' + lead +
        '<span class="frc-main">' +
        '<span class="frc-name">' + hl(it.name, q) + '</span>' +
        '<span class="frc-meta"><span class="rc-cat">' + esc(it.cat) + '</span>' +
        '<span class="frc-place">📍 ' + esc(it.place) + '</span>' + qtyTxt + stockBadge(it) + '</span>' +
        (it.note ? '<span class="frc-note">📝 ' + hl(it.note, q) + '</span>' : '') +
        expTxt +
        '</span></div>' +
        '<div class="frc-acts">' +
        (it.qty !== null
          ? '<button type="button" class="btn" data-act="fUse">－ 出库</button>' +
            '<button type="button" class="btn" data-act="fAdd">＋ 入库</button>'
          : '') +
        '<button type="button" class="btn" data-act="fEdit">✏️ 编辑</button>' +
        '</div></div>';
    });
    wrap.innerHTML = html;
    bindPhotoViewers(wrap);
    $('dataVer').textContent = S.metaFridge.ver || '';
  }
  // 采购清单（纯派生视图，不持久化）：出完 / 库存不足 / 临期 的食材
  function purchaseArr() {
    var exp = {};
    S.expiring(3).forEach(function (it) { exp[it.id] = 1; });
    function rank(x) { return x.stock === 'out' ? 0 : x.stock === 'low' ? 1 : 2; }
    return S.fridgeList().filter(function (it) {
      return it.stock === 'out' || it.stock === 'low' || exp[it.id];
    }).sort(function (a, b) { return rank(a) - rank(b) || a.name.localeCompare(b.name); });
  }
  function purchaseTag(it, expMap) {
    if (it.stock === 'out') return '已出完';
    if (it.stock === 'low') return '库存不足';
    if (expMap[it.id]) return '临期';
    return '';
  }
  function renderShopList() {
    var wrap = $('shopWrap');
    if (!S.fridgeList().length) { wrap.innerHTML = ''; return; }
    var arr = purchaseArr();
    var exp = {};
    S.expiring(3).forEach(function (it) { exp[it.id] = 1; });
    var html = '<div class="shop-card"><button type="button" class="shop-head" data-act="fShopToggle">🧾 采购清单' +
      (arr.length ? '<span class="shop-count">' + arr.length + '</span>' : '') +
      '<span class="shop-arrow">' + (state.fShopOpen ? '▴' : '▾') + '</span></button>';
    if (state.fShopOpen) {
      if (!arr.length) {
        html += '<div class="shop-empty">暂无待采购食材，冰箱状态良好～</div>';
      } else {
        html += '<div class="shop-list">';
        arr.forEach(function (it) {
          html += '<div class="shop-line"><span class="sl-name">' + esc(it.name) +
            (it.qty !== null ? ' ' + it.qty + esc(it.unit) : '') + '</span>' +
            '<span class="sl-tag">' + purchaseTag(it, exp) + '</span></div>';
        });
        html += '</div><button type="button" class="btn block shop-copy" data-act="fShopCopy">📋 一键复制清单</button>';
      }
    }
    wrap.innerHTML = html + '</div>';
  }
  function copyShopList() {
    var arr = purchaseArr();
    if (!arr.length) { toast('暂无待采购食材'); return; }
    var exp = {};
    S.expiring(3).forEach(function (it) { exp[it.id] = 1; });
    var lines = arr.map(function (it) {
      var qty = it.qty !== null ? (' ' + it.qty + (it.unit || '')) : '';
      return '· ' + it.name + qty + '（' + purchaseTag(it, exp) + '）';
    });
    var text = '🧾 采购清单 ' + S.todayStr() + '\n' + lines.join('\n');
    if (!navigator.clipboard || !navigator.clipboard.writeText) {
      toast('复制失败，当前浏览器不支持剪贴板');
      return;
    }
    navigator.clipboard.writeText(text).then(function () {
      toast('已复制采购清单');
    }, function () {
      toast('复制失败，请手动复制');
    });
  }
  function renderFridge() {
    renderFridgeChips();
    renderFridgeBanner();
    renderFridgeList();
    renderShopList();
  }

  /* ---------- 渲染：随机推荐页 ---------- */
  function renderRandom() {
    var wrap = $('randomWrap');
    if (!S.recipes.length) {
      wrap.innerHTML = '<div class="random-hero"><div class="rh-art">🎲</div>' +
        '<div class="rh-title">菜谱库还是空的</div>' +
        '<div class="rh-sub">先到「菜谱」页录入几道拿手菜，<br>再来抽今天吃什么</div></div>';
      return;
    }
    if (!state.pickedId) {
      wrap.innerHTML = '<div class="random-hero"><div class="rh-art">🍲</div>' +
        '<div class="rh-title">今天吃啥？</div>' +
        '<div class="rh-sub">从 ' + S.recipes.length + ' 道菜里随机抽一道<br>自动避开最近 3 次推荐</div>' +
        '<button type="button" class="pick-btn" id="btnPick">🎲 今天吃啥？</button></div>';
      $('btnPick').addEventListener('click', pickRandom);
      return;
    }
    var r = S.recipe(state.pickedId);
    if (!r) { state.pickedId = ''; renderRandom(); return; }
    // 详情照片：1 张全宽、2 张并排各半宽，点击全屏看图（bindPhotoViewers 统一绑定）
    var photos = r.photos || [];
    var photoHtml = '';
    if (photos.length === 1) {
      photoHtml = '<div class="dish-photos">' + photoImgTag(photos[0], 'dish-photo', '菜谱照片', 'r|' + r.id + '|0') + '</div>';
    } else if (photos.length === 2) {
      photoHtml = '<div class="dish-photos">' + photoImgTag(photos[0], 'dish-photo', '菜谱照片一', 'r|' + r.id + '|0') +
        photoImgTag(photos[1], 'dish-photo', '菜谱照片二', 'r|' + r.id + '|1') + '</div>';
    }
    wrap.innerHTML = '<div class="dish-card">' +
      '<div class="dh-head"><span class="dh-emoji">' + esc(r.emoji) + '</span>' +
      '<span class="dh-main"><span class="dh-name">' + esc(r.name) + '</span>' +
      '<span class="dh-cat">' + esc(r.cat) + '</span></span></div>' +
      photoHtml +
      '<div class="dh-sec"><div class="dh-label">🥕 食材</div>' +
      '<div class="dh-body' + (r.ingredients ? '' : ' empty') + '">' + (r.ingredients ? esc(r.ingredients) : '未填写') + '</div></div>' +
      '<div class="dh-sec"><div class="dh-label">👨‍🍳 做法</div>' +
      '<div class="dh-body' + (r.steps ? '' : ' empty') + '">' + (r.steps ? esc(r.steps) : '未填写') + '</div></div>' +
      '<button type="button" class="btn block dh-again" id="btnPickAgain">🎲 不想吃这个，再抽一次</button></div>';
    $('btnPickAgain').addEventListener('click', pickRandom);
    bindPhotoViewers(wrap);
  }
  function pickRandom() {
    var pool = S.recipes.filter(function (r) { return recentPicks.indexOf(r.id) < 0; });
    if (!pool.length) pool = S.recipes.slice(); // 排除后为空则放宽限制
    if (!pool.length) { toast('菜谱库是空的，先去录入几道菜'); return; }
    var r = pool[Math.floor(Math.random() * pool.length)];
    state.pickedId = r.id;
    pushRecent(r.id);
    renderRandom();
  }

  /* ---------- 渲染：我的页 ---------- */
  function renderMe() {
    var server = window.XJ ? window.XJ.getServer() : '';
    var syncOn = window.XJSync && window.XJSync.state.on;
    $('meServer').textContent = server || '（本机模式）';
    $('meSyncState').textContent = syncOn ? '已连接，自动同步中' : '本地模式（未连接数据中心）';
    $('meVer').textContent = VERSION;
  }

  function render() {
    document.querySelectorAll('.tabbar button').forEach(function (b) {
      b.classList.toggle('on', b.dataset.tab === state.tab);
    });
    document.querySelectorAll('.view').forEach(function (v) {
      v.classList.toggle('active', v.id === 'view-' + state.tab);
    });
    var fab = $('fab');
    if (state.tab === 'recipes') { fab.style.display = ''; fab.textContent = '＋ 菜谱'; }
    else if (state.tab === 'fridge') { fab.style.display = ''; fab.textContent = '＋ 食材'; }
    else fab.style.display = 'none';
    if (state.tab === 'recipes') renderRecipes();
    else if (state.tab === 'week') renderWeek();
    else if (state.tab === 'fridge') renderFridge();
    else if (state.tab === 'random') renderRandom();
    else renderMe();
  }

  /* ---------- 搜索高亮 ---------- */
  function hl(text, q) {
    if (!q) return esc(text);
    var lt = String(text).toLowerCase(), lq = q.toLowerCase(), out = '', i = 0, idx;
    while ((idx = lt.indexOf(lq, i)) >= 0) {
      out += esc(String(text).slice(i, idx)) + '<mark>' + esc(String(text).slice(idx, idx + q.length)) + '</mark>';
      i = idx + q.length;
    }
    return out + esc(String(text).slice(i));
  }

  /* ---------- 菜谱表单弹层（新建 / 编辑） ---------- */
  function emojiChips(sel) {
    var html = '<div class="emoji-chips">';
    S.EMOJIS.forEach(function (e) {
      html += '<button type="button" data-emoji="' + e + '"' + (e === sel ? ' class="on"' : '') + '>' + e + '</button>';
    });
    return html + '</div>';
  }
  function catChips(sel) {
    var html = '<div class="cat-chips">';
    S.CATS.forEach(function (c) {
      html += '<button type="button" data-cat="' + c + '"' + (c === sel ? ' class="on"' : '') + '>' + c + '</button>';
    });
    return html + '</div>';
  }

  /* ---------- 照片读取（规范 3.5：原图直存，不压缩不转码，2026-12-30 起） ---------- */
  var PHOTO_MAX_BYTES = 8 * 1024 * 1024; // 大小上限 8MB，超出拒绝（防异常大文件拖垮同步/存储）
  // 原图直读为 dataURL（仅做预览；落盘时经 dataUrlToBlob 还原原始字节与 mime），失败回调空串
  function readPhoto(file, cb) {
    var reader = new FileReader();
    reader.onload = function () { cb(String(reader.result || '')); };
    reader.onerror = function () { cb(''); };
    reader.readAsDataURL(file);
  }

  /* ---------- 统一文件服务（规范 3.5）：JSON 只存元数据，原图落 NAS pic/recipe/ + IndexedDB 兜底 ---------- */
  // 元数据判断（store.js 内的同名函数是私有的，这里用本地实现，勿引用 FR.isPhotoMeta）
  var isPhotoMeta = function (p) { return !!(p && typeof p === 'object' && p.id && p.relPath); };
  function dataUrlToBlob(dataURL) {
    var parts = String(dataURL).split(',');
    if (parts.length !== 2) return null;
    var mime = (parts[0].match(/:(.*?);/) || ['', 'image/jpeg'])[1];
    try {
      var bin = atob(parts[1]);
      var arr = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      return new Blob([arr], { type: mime });
    } catch (e) { return null; }
  }
  var _metaIdx = {}; // 本次会话渲染过的照片元数据登记：id → meta
  function regMeta(p) { if (isPhotoMeta(p)) _metaIdx[p.id] = p; }
  // 照片位统一输出：旧 dataURL 直接内联；新元数据给占位 img[data-pid]，渲染后 attachAll 挂图
  // tracking 形如 'r|<菜谱id>|<序号>' / 'f|<食材id>'，点击放大用
  function photoImgTag(p, cls, alt, tracking) {
    var t = tracking ? ' data-ph="' + tracking + '"' : '';
    if (typeof p === 'string' && p) return '<img class="' + cls + '" src="' + esc(p) + '" alt="' + alt + '"' + t + '>';
    if (isPhotoMeta(p)) {
      regMeta(p);
      return '<img class="' + cls + '" data-pid="' + esc(p.id) + '" alt="' + alt + '"' + t + '>';
    }
    return '';
  }
  // photos[]（dataURL / 元数据混合）→ 统一预览组件 items；idx 为起始下标，cat 为分类标签（菜谱名/食材名）
  function openPhotosViewer(list, idx, cat) {
    var items = [];
    (list || []).forEach(function (p) {
      if (!p) return;
      if (isPhotoMeta(p)) items.push({ meta: p, name: p.name, ts: p.ts, size: p.size, category: cat || '' });
      else if (typeof p === 'string' && p) items.push({ dataUrl: p, category: cat || '' });
    });
    if (items.length && window.XJImgViewer) XJImgViewer.open(items, idx);
  }
  // 渲染后调用：容器内占位图统一挂载 + 点击放大
  function bindPhotoViewers(root) {
    if (window.XJFiles) {
      var imgs = root.querySelectorAll('img[data-pid]');
      for (var i = 0; i < imgs.length; i++) {
        var m = _metaIdx[imgs[i].getAttribute('data-pid')];
        if (m) XJFiles.attach(imgs[i], m);
      }
    }
    var vimgs = root.querySelectorAll('img[data-ph]');
    for (var j = 0; j < vimgs.length; j++) {
      vimgs[j].addEventListener('click', function () {
        var key = this.getAttribute('data-ph').split('|');
        if (key[0] === 'r') {
          var r = S.recipe(key[1]);
          if (r) openPhotosViewer(r.photos, +key[2] || 0, r.name);
        } else {
          var it = S.fridgeItem(key[1]);
          if (it && it.photo) openPhotosViewer([it.photo], 0, it.name);
        }
      });
    }
  }
  // dataURL → 文件服务元数据；已是元数据/无文件服务/转换失败时原样返回
  function persistPhoto(p, baseName) {
    if (!window.XJFiles || !p || typeof p !== 'string') return Promise.resolve(p || '');
    var blob = dataUrlToBlob(p);
    if (!blob) return Promise.resolve(p);
    return XJFiles.save('pic/recipe', blob, baseName + '-' + Date.now().toString(36) + '.' + mimeExt(blob.type))
      .catch(function () { return p; }); // 保存失败回退旧格式，不阻断保存
  }
  // 扩展名按 blob mime 映射（原图保留原格式，不再统一转 JPEG；未知类型兜底 jpg）
  function mimeExt(mime) {
    var m = String(mime || '').toLowerCase();
    if (m.indexOf('png') >= 0) return 'png';
    if (m.indexOf('webp') >= 0) return 'webp';
    if (m.indexOf('gif') >= 0) return 'gif';
    if (m.indexOf('heic') >= 0 || m.indexOf('heif') >= 0) return 'heic';
    if (m.indexOf('bmp') >= 0) return 'bmp';
    return 'jpg';
  }
  // 历史数据迁移：把 JSON 里的 dataURL 照片搬到文件服务（幂等，元数据自动跳过）
  function migratePhotos() {
    if (!window.XJFiles) return;
    var jobs = [];
    S.recipes.forEach(function (r) {
      (r.photos || []).forEach(function (p, i) {
        if (typeof p !== 'string' || !p) return;
        jobs.push(persistPhoto(p, 'recipe-' + r.id).then(function (meta) {
          if (meta === p) return 0;
          var arr = r.photos.slice();
          arr[i] = meta;
          S.recipeUpdate(r.id, { photos: arr });
          return 1;
        }));
      });
    });
    S.fridgeList().forEach(function (it) {
      var p = it.photo;
      if (!p || typeof p !== 'string') return;
      jobs.push(persistPhoto(p, 'fridge-' + it.id).then(function (meta) {
        if (meta === p) return 0;
        S.fridgeUpdate(it.id, { photo: meta });
        return 1;
      }));
    });
    if (!jobs.length) return;
    Promise.all(jobs).then(function (rs) {
      var n = 0;
      rs.forEach(function (x) { n += x; });
      if (n) toast('已迁移 ' + n + ' 张历史照片到文件服务');
    });
  }

  function sheetRecipeForm(rid) {
    var editing = !!rid;
    var r = editing ? S.recipe(rid) : null;
    if (editing && !r) return;
    var curCat = editing ? r.cat : '其他';
    var curEmoji = editing ? r.emoji : '🍳';
    // 照片暂存：编辑时带出已有照片（dataURL 旧格式 / 元数据新格式），保存时统一转元数据写回
    var pickedPhotos = (editing && r.photos) ? r.photos.slice() : [];
    pickedPhotos.forEach(regMeta);
    openSheet(
      '<div class="f-title">' + (editing ? '编辑菜谱' : '新建菜谱') + '</div>' +
      '<div class="f-sub">' + (editing ? esc(r.name) : '记一道拿手菜：菜名、食材、做法') + '</div>' +
      '<div class="f-field"><label>菜名（≤30 字）</label><input id="fName" class="f-input" maxlength="30" placeholder="如：红烧肉"' + (editing ? ' value="' + esc(r.name) + '"' : '') + '></div>' +
      '<div class="f-field"><label>照片（最多 2 张，原图保存）</label>' +
      '<div class="photo-slots" id="photoSlots"></div>' +
      '<input type="file" id="photoInput" accept="image/*" style="display:none"></div>' +
      '<div class="f-field"><label>图标</label>' + emojiChips(curEmoji) + '</div>' +
      '<div class="f-field"><label>分类</label>' + catChips(curCat) + '</div>' +
      '<div class="f-field"><label>食材（≤200 字）</label><textarea id="fIng" class="f-textarea" maxlength="200" placeholder="如：五花肉 500g、冰糖 20g、生抽 2 勺…">' + (editing ? esc(r.ingredients) : '') + '</textarea></div>' +
      '<div class="f-field"><label>做法步骤（≤500 字，一行一步）</label><textarea id="fSteps" class="f-textarea tall" maxlength="500" placeholder="1. 冷水下锅焯水…&#10;2. 炒糖色…">' + (editing ? esc(r.steps) : '') + '</textarea></div>' +
      (editing ? '<div class="f-acts2"><button id="fDel" class="btn danger">删除菜谱</button></div>' : '') +
      '<button id="fSave" class="btn primary block f-submit">' + (editing ? '保存' : '添加') + '</button>'
    );
    // 分类标签：优先取当前输入的菜名，取不到退回已有菜谱名
    function editorCat() {
      var el = $('fName');
      return (el && el.value.trim()) || (editing && r.name) || '';
    }
    // 渲染照片槽位：有图显示缩略图 + 右上角 × 删除；空槽显示「＋ 添加照片」
    function renderPhotoSlots() {
      var box = $('photoSlots');
      if (!box) return;
      var html = '';
      for (var i = 0; i < 2; i++) {
        if (pickedPhotos[i]) {
          html += '<div class="photo-slot filled">' + photoImgTag(pickedPhotos[i], '', '菜谱照片', 'p|' + i) +
            '<span class="photo-del" data-act="delPhoto" data-idx="' + i + '" title="删除照片">✕</span></div>';
        } else {
          html += '<button type="button" class="photo-slot empty" data-act="addPhoto"><span class="photo-add">＋ 添加照片</span></button>';
        }
      }
      box.innerHTML = html;
      if (window.XJFiles) {
        var imgs = box.querySelectorAll('img[data-pid]');
        for (var k = 0; k < imgs.length; k++) {
          var m = _metaIdx[imgs[k].getAttribute('data-pid')];
          if (m) XJFiles.attach(imgs[k], m);
        }
      }
      // 点缩略图 → 统一预览（从被点那张开始）
      var pv = box.querySelectorAll('img[data-ph]');
      for (var q = 0; q < pv.length; q++) {
        pv[q].addEventListener('click', function () {
          openPhotosViewer(pickedPhotos, +this.getAttribute('data-ph').split('|')[1] || 0, editorCat());
        });
      }
    }
    renderPhotoSlots();
    // 选照片：每次 1 张，超 8MB 拒绝，原图直读为 dataURL（规范 3.5 不压缩）
    $('photoInput').addEventListener('change', function () {
      var file = this.files && this.files[0];
      this.value = ''; // 允许重复选择同一文件
      if (!file) return;
      if (pickedPhotos.length >= 2) { toast('最多上传 2 张照片'); return; }
      if (file.size > PHOTO_MAX_BYTES) { toast('照片超过 8MB，请换一张小一些的'); return; }
      readPhoto(file, function (dataURL) {
        if (!dataURL) { toast('照片读取失败，请重试'); return; }
        pickedPhotos.push(dataURL);
        renderPhotoSlots();
      });
    });
    var pickedCat = curCat;
    var pickedEmoji = curEmoji;
    $('sheetBody').addEventListener('click', function (e) {
      // 照片槽位：添加 / 删除
      var addBtn = e.target.closest('[data-act="addPhoto"]');
      if (addBtn) {
        if (pickedPhotos.length >= 2) { toast('最多上传 2 张照片'); return; }
        $('photoInput').click();
        return;
      }
      var delBtn = e.target.closest('[data-act="delPhoto"]');
      if (delBtn) {
        pickedPhotos.splice(+delBtn.dataset.idx, 1);
        renderPhotoSlots();
        return;
      }
      var b1 = e.target.closest('[data-emoji]');
      if (b1) {
        pickedEmoji = b1.dataset.emoji;
        $('sheetBody').querySelectorAll('[data-emoji]').forEach(function (x) { x.classList.toggle('on', x === b1); });
        return;
      }
      var b2 = e.target.closest('.cat-chips [data-cat]');
      if (b2) {
        pickedCat = b2.dataset.cat;
        $('sheetBody').querySelectorAll('.cat-chips [data-cat]').forEach(function (x) { x.classList.toggle('on', x === b2); });
        return;
      }
      if (e.target.closest('#fDel')) {
        confirmDo('删除菜谱', '将删除「' + r.name + '」并同步到其他设备，每周排菜中引用它的槽位会一并清空，确定？', true, function () {
          S.recipeRemove(rid);
          closeSheet();
          toast('已删除');
        });
      }
    });
    function save() {
      var name = $('fName').value.trim();
      if (!name) { toast('请输入菜名'); return; }
      var ing = $('fIng').value.trim();
      var steps = $('fSteps').value.trim();
      // 保存前把暂存的 dataURL 统一转文件服务元数据（无文件服务/失败时保留原样）
      $('fSave').disabled = true;
      $('fSave').textContent = '保存中…';
      Promise.all(pickedPhotos.map(function (p, i) {
        return persistPhoto(p, 'recipe-' + (editing ? rid : 'new') + '-' + i);
      })).then(function (photos) {
        if (editing) {
          S.recipeUpdate(rid, { name: name, cat: pickedCat, emoji: pickedEmoji, ingredients: ing, steps: steps, photos: photos });
          toast('已保存');
        } else {
          S.recipeAdd({ name: name, cat: pickedCat, emoji: pickedEmoji, ingredients: ing, steps: steps, photos: photos });
          toast('已添加「' + name + '」');
        }
        closeSheet();
      });
    }
    $('fSave').addEventListener('click', save);
    $('fName').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('fIng').focus(); });
    if (!editing) $('fName').focus();
  }

  /* ---------- 冰箱食材表单弹层（新建 / 编辑） ---------- */
  var fridgePhotoCb = null; // 当前食材表单的照片回调（#fridgePhotoInput 页面级共用，一次性）
  function chipsPick(containerId, attr, val) {
    $(containerId).querySelectorAll('[' + attr + ']').forEach(function (x) {
      x.classList.toggle('on', x.getAttribute(attr) === val);
    });
  }
  function openFridgeForm(fid) {
    var editing = !!fid;
    var it = editing ? S.fridgeItem(fid) : null;
    if (editing && !it) return;
    var curCat = editing ? it.cat : '蔬菜';
    var curPlace = editing ? it.place : '冷藏';
    var curStock = editing ? it.stock : 'ok';
    var pickedPhoto = (editing && it.photo) ? it.photo : '';
    regMeta(pickedPhoto);
    openSheet(
      '<div class="f-title">' + (editing ? '编辑食材' : '记一样食材') + '</div>' +
      '<div class="f-sub">' + (editing ? esc(it.name) : '进冰箱先登记：名称、位置、到期日') + '</div>' +
      '<div class="f-field"><label>名称（≤30 字）</label><input id="fName" class="f-input" maxlength="30" placeholder="如：鸡蛋、西红柿"' + (editing ? ' value="' + esc(it.name) + '"' : '') + '></div>' +
      '<div class="f-field"><label>照片（1 张，原图保存）</label>' +
      '<div class="photo-slots" id="fPhotoSlots"></div></div>' +
      '<div class="f-field"><label>分类</label><div class="cat-chips" id="fCatChips">' +
      S.FCATS.map(function (c) { return '<button type="button" data-fcat="' + c + '"' + (c === curCat ? ' class="on"' : '') + '>' + c + '</button>'; }).join('') +
      '</div></div>' +
      '<div class="f-field"><label>存放位置</label><div class="cat-chips" id="fPlaceChips">' +
      S.PLACES.map(function (p) { return '<button type="button" data-fplace="' + p + '"' + (p === curPlace ? ' class="on"' : '') + '>' + p + '</button>'; }).join('') +
      '</div></div>' +
      '<div class="f-field f-row"><div class="f-col"><label>数量（留空不记数量）</label><input id="fQty" class="f-input" type="number" inputmode="decimal" min="0" step="any" placeholder="如：5"' + (editing && it.qty !== null ? ' value="' + it.qty + '"' : '') + '></div>' +
      '<div class="f-col"><label>单位（≤6 字）</label><input id="fUnit" class="f-input" maxlength="6" placeholder="如：个、盒、斤"' + (editing ? ' value="' + esc(it.unit) + '"' : '') + '></div></div>' +
      '<div class="f-field f-row"><div class="f-col"><label>购入日期</label><input id="fBuy" class="f-input" type="date" value="' + (editing ? it.buyDate : S.todayStr()) + '"></div>' +
      '<div class="f-col"><label>保质期至</label><input id="fExp" class="f-input" type="date" value="' + (editing ? it.expireDate : '') + '"></div></div>' +
      '<div class="f-field"><label>库存状态</label><div class="cat-chips" id="fStockChips">' +
      [['ok', '存量正常'], ['low', '库存不足'], ['out', '已出完']].map(function (p) {
        return '<button type="button" data-fstock="' + p[0] + '"' + (p[0] === curStock ? ' class="on"' : '') + '>' + p[1] + '</button>';
      }).join('') +
      '</div></div>' +
      '<div class="f-field"><label>备注（≤60 字）</label><input id="fNote" class="f-input" maxlength="60" placeholder="如：妈妈牌土鸡蛋"' + (editing ? ' value="' + esc(it.note) + '"' : '') + '></div>' +
      (editing ? '<div class="f-acts2"><button id="fDel" class="btn danger">删除食材</button></div>' : '') +
      '<button id="fSave" class="btn primary block f-submit">' + (editing ? '保存' : '添加') + '</button>'
    );
    var pickedCat = curCat;
    var pickedPlace = curPlace;
    var pickedStock = curStock;
    // 分类标签：优先取当前输入的食材名，取不到退回已有食材名
    function editorCat() {
      var el = $('fName');
      return (el && el.value.trim()) || (editing && it.name) || '';
    }
    function renderPhotoSlot() {
      var box = $('fPhotoSlots');
      if (!box) return;
      box.innerHTML = pickedPhoto
        ? '<div class="photo-slot filled">' + photoImgTag(pickedPhoto, '', '食材照片', 'p|0') +
          '<span class="photo-del" data-act="fDelPhoto" title="删除照片">✕</span></div>'
        : '<button type="button" class="photo-slot empty" data-act="fAddPhoto"><span class="photo-add">＋ 添加照片</span></button>';
      if (window.XJFiles) {
        var im = box.querySelector('img[data-pid]');
        var m = im && _metaIdx[im.getAttribute('data-pid')];
        if (m) XJFiles.attach(im, m);
      }
      var pv = box.querySelector('img[data-ph]');
      if (pv) pv.addEventListener('click', function () {
        openPhotosViewer([pickedPhoto], 0, editorCat());
      });
    }
    renderPhotoSlot();
    $('sheetBody').addEventListener('click', function (e) {
      if (e.target.closest('[data-act="fAddPhoto"]')) {
        fridgePhotoCb = function (file) {
          readPhoto(file, function (dataURL) {
            if (!dataURL) { toast('照片读取失败，请重试'); return; }
            pickedPhoto = dataURL;
            renderPhotoSlot();
          });
        };
        $('fridgePhotoInput').click();
        return;
      }
      if (e.target.closest('[data-act="fDelPhoto"]')) {
        pickedPhoto = '';
        renderPhotoSlot();
        return;
      }
      var b1 = e.target.closest('#fCatChips [data-fcat]');
      if (b1) { pickedCat = b1.dataset.fcat; chipsPick('fCatChips', 'data-fcat', pickedCat); return; }
      var b2 = e.target.closest('#fPlaceChips [data-fplace]');
      if (b2) { pickedPlace = b2.dataset.fplace; chipsPick('fPlaceChips', 'data-fplace', pickedPlace); return; }
      var b3 = e.target.closest('#fStockChips [data-fstock]');
      if (b3) { pickedStock = b3.dataset.fstock; chipsPick('fStockChips', 'data-fstock', pickedStock); return; }
      if (e.target.closest('#fDel')) {
        confirmDo('删除食材', '将删除「' + it.name + '」并同步到其他设备（删除优先合并），已生成的日历临期事项会一并撤销，确定？', true, function () {
          S.fridgeRemove(fid);
          closeSheet();
          toast('已删除');
        });
      }
    });
    function save() {
      var name = $('fName').value.trim();
      if (!name) { toast('请输入食材名称'); return; }
      // 日期先后校验：保质期不能早于购入日期
      var buyDate = $('fBuy').value || '';
      var expireDate = $('fExp').value || '';
      if (buyDate && expireDate && expireDate < buyDate) { toast('保质期不能早于购入日期'); return; }
      var qtyRaw = $('fQty').value.trim();
      var patch = {
        name: name,
        cat: pickedCat,
        qty: qtyRaw === '' ? null : Math.max(0, Math.round((+qtyRaw || 0) * 100) / 100),
        unit: $('fUnit').value.trim(),
        place: pickedPlace,
        buyDate: buyDate,
        expireDate: expireDate,
        stock: pickedStock,
        photo: '',
        note: $('fNote').value.trim()
      };
      $('fSave').disabled = true;
      $('fSave').textContent = '保存中…';
      persistPhoto(pickedPhoto, 'fridge-' + (editing ? fid : 'new')).then(function (photo) {
        patch.photo = photo;
        if (editing) {
          S.fridgeUpdate(fid, patch);
          toast('已保存');
        } else {
          S.fridgeAdd(patch);
          toast('已添加「' + name + '」');
        }
        closeSheet();
      });
    }
    $('fSave').addEventListener('click', save);
    if (!editing) $('fName').focus();
  }

  /* ---------- 每周安排：槽位菜谱选择器 ---------- */
  function renderPickList() {
    var q = state.pickQ.trim().toLowerCase();
    var arr = S.recipes.slice();
    if (q) arr = arr.filter(function (r) {
      return r.name.toLowerCase().indexOf(q) >= 0 || r.ingredients.toLowerCase().indexOf(q) >= 0;
    });
    arr.sort(function (a, b) { return b.ts - a.ts; });
    var list = $('pickList');
    if (!list) return;
    if (!arr.length) {
      list.innerHTML = '<div class="pick-empty">' + (S.recipes.length ? '没有匹配的菜谱' : '菜谱库是空的，先去录入几道菜') + '</div>';
      return;
    }
    var html = '';
    arr.forEach(function (r) {
      html += '<button type="button" class="pick-item" data-rid="' + r.id + '">' +
        '<span class="rc-emoji">' + esc(r.emoji) + '</span>' +
        '<span class="pi-main"><b>' + hl(r.name, q) + '</b><i>' + esc(r.cat) + (r.ingredients ? ' · ' + esc(r.ingredients.slice(0, 18)) : '') + '</i></span></button>';
    });
    list.innerHTML = html;
  }
  function sheetPickRecipe(day, meal) {
    var label = DAY_NAMES[day] + ' · ' + MEAL_NAMES[meal];
    openSheet(
      '<div class="f-title">选择菜谱</div>' +
      '<div class="f-sub">' + label + '，点菜谱即排入</div>' +
      '<div class="search-bar in-sheet"><span class="s-icon">🔍</span><input id="fPickQ" type="search" placeholder="搜索菜名 / 食材…" autocomplete="off"><button class="s-clear" id="fPickClear" style="display:none">✕</button></div>' +
      '<div class="pick-list" id="pickList"></div>'
    );
    state.pickQ = '';
    renderPickList();
    $('fPickQ').addEventListener('input', function () {
      state.pickQ = this.value;
      $('fPickClear').style.display = this.value ? '' : 'none';
      renderPickList();
    });
    $('fPickClear').addEventListener('click', function () {
      state.pickQ = '';
      $('fPickQ').value = '';
      $('fPickClear').style.display = 'none';
      renderPickList();
    });
    $('sheetBody').addEventListener('click', function (e) {
      var item = e.target.closest('.pick-item');
      if (!item) return;
      S.weekSetSlot(S.weekKeyFor(state.weekOffset), day, meal, item.dataset.rid);
      closeSheet();
      toast('已排入' + label);
    });
    $('fPickQ').focus();
  }

  /* ---------- 备份 ---------- */
  function exportBackup() {
    var name = 'family-recipe_' + S.todayStr().replace(/-/g, '') + '_v' + VERSION + '.json';
    var json = JSON.stringify(S.exportJSON(), null, 2);
    if (window.AndroidBridge && window.AndroidBridge.saveBackup) {
      try {
        window.AndroidBridge.saveBackup(json, name);
        toast('已保存到 bak 目录：' + name);
        return;
      } catch (e) { /* 回退浏览器下载 */ }
    }
    var blob = new Blob([json], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 3000);
    toast('已下载备份文件');
  }

  function bindImport() {
    $('importInput').addEventListener('change', function () {
      var file = this.files[0];
      this.value = '';
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        var obj = null;
        try { obj = JSON.parse(reader.result); } catch (e) { /* 忽略 */ }
        if (!obj || (!Array.isArray(obj.recipes) && !Array.isArray(obj.weeks) && !Array.isArray(obj.fridge))) {
          toast('备份文件格式不对');
          return;
        }
        confirmDo('导入备份', '将按 id / 周标识并集合并到现有数据（不覆盖已有内容，食材删除优先），确定？', false, function () {
          S.importJSON(obj);
          toast('导入完成');
        });
      };
      reader.readAsText(file, 'utf-8');
    });
  }

  /* ---------- 事件绑定 ---------- */
  function bind() {
    document.querySelectorAll('.tabbar button').forEach(function (b) {
      b.addEventListener('click', function () {
        state.tab = b.dataset.tab;
        render();
      });
    });

    $('fab').addEventListener('click', function () {
      if (state.tab === 'recipes') sheetRecipeForm(null);
      else if (state.tab === 'fridge') openFridgeForm(null);
    });

    $('btnHome').addEventListener('click', function () {
      if (window.XJ) location.href = '../../index.html';
    });

    // 菜谱页事件委托：收藏 / 点卡片编辑
    $('recipesWrap').addEventListener('click', function (e) {
      var card = e.target.closest('.recipe-card');
      if (!card) return;
      var rid = card.dataset.rid;
      if (e.target.closest('[data-act="fav"]')) {
        S.toggleFav(rid);
        return;
      }
      sheetRecipeForm(rid);
    });

    // 分类 chips
    $('catChips').addEventListener('click', function (e) {
      var b = e.target.closest('[data-cat]');
      if (!b) return;
      state.cat = b.dataset.cat;
      renderRecipes();
    });

    // 搜索框
    $('qRecipes').addEventListener('input', function () {
      state.q = this.value;
      $('qRecipesClear').style.display = this.value ? '' : 'none';
      renderRecipes();
    });
    $('qRecipesClear').addEventListener('click', function () {
      state.q = '';
      $('qRecipes').value = '';
      $('qRecipesClear').style.display = 'none';
      renderRecipes();
    });

    // 冰箱页：搜索 / 筛选 chips / 临期横幅 / 卡片出入库与编辑 / 采购清单
    $('qFridge').addEventListener('input', function () {
      state.fq = this.value;
      $('qFridgeClear').style.display = this.value ? '' : 'none';
      renderFridgeList();
    });
    $('qFridgeClear').addEventListener('click', function () {
      state.fq = '';
      $('qFridge').value = '';
      $('qFridgeClear').style.display = 'none';
      renderFridgeList();
    });
    $('fridgeChips').addEventListener('click', function (e) {
      var bp = e.target.closest('[data-fplace]');
      if (bp) { state.fPlace = bp.dataset.fplace; renderFridge(); return; }
      if (e.target.closest('[data-fexp]')) { state.fExpOnly = !state.fExpOnly; renderFridge(); }
    });
    $('fridgeBanner').addEventListener('click', function (e) {
      if (e.target.closest('[data-act="fExpFilter"]')) {
        state.fExpOnly = true;
        renderFridge();
      }
    });
    $('fridgeWrap').addEventListener('click', function (e) {
      var card = e.target.closest('.fridge-card');
      if (!card) return;
      var fid = card.dataset.fid;
      if (e.target.closest('[data-act="fUse"]')) {
        var left = S.fridgeUse(fid, 1);
        if (left === null) toast('未记数量，请编辑补充');
        else if (left === 0) toast('已出库，库存清零');
        else toast('已出库，剩 ' + left);
        return;
      }
      if (e.target.closest('[data-act="fAdd"]')) {
        var v = S.fridgeRestock(fid, 1);
        if (v === null) toast('未记数量，请编辑补充');
        else toast('已入库，库存 ' + v);
        return;
      }
      openFridgeForm(fid);
    });
    $('shopWrap').addEventListener('click', function (e) {
      if (e.target.closest('[data-act="fShopToggle"]')) { state.fShopOpen = !state.fShopOpen; renderShopList(); return; }
      if (e.target.closest('[data-act="fShopCopy"]')) copyShopList();
    });
    // 食材照片输入（页面级隐藏 input，表单通过 fridgePhotoCb 回调取图）
    $('fridgePhotoInput').addEventListener('change', function () {
      var file = this.files && this.files[0];
      this.value = ''; // 允许重复选择同一文件
      if (!file || !fridgePhotoCb) return;
      var cb = fridgePhotoCb;
      fridgePhotoCb = null;
      if (file.size > PHOTO_MAX_BYTES) { toast('照片超过 8MB，请换一张小一些的'); return; }
      cb(file);
    });

    // 每周安排页：翻周 / 复制上周 / 清空本周 / 槽位
    $('weekPrev').addEventListener('click', function () { state.weekOffset--; renderWeek(); });
    $('weekNext').addEventListener('click', function () { state.weekOffset++; renderWeek(); });
    $('btnCopyPrev').addEventListener('click', function () {
      var curKey = S.weekKeyFor(state.weekOffset);
      var prevKey = S.weekKeyFor(state.weekOffset - 1);
      var src = S.weekRec(prevKey);
      if (!src) { toast('上周还没有排菜'); return; }
      confirmDo('复制上周', '将把 ' + prevKey + ' 的全部排菜覆盖复制到 ' + curKey + '，确定？', false, function () {
        if (S.weekCopyFrom(curKey, prevKey)) toast('已复制上周排菜');
        else toast('复制失败');
      });
    });
    $('btnClearWeek').addEventListener('click', function () {
      var curKey = S.weekKeyFor(state.weekOffset);
      var src = S.weekRec(curKey);
      if (!src) { toast('本周还没有排菜'); return; }
      confirmDo('清空本周', '将清空 ' + curKey + ' 全部早/午/晚餐安排并同步到其他设备，确定？', true, function () {
        S.weekClear(curKey);
        toast('已清空本周');
      });
    });
    $('weekWrap').addEventListener('click', function (e) {
      var slot = e.target.closest('.slot');
      if (!slot) return;
      var day = slot.dataset.day;
      var meal = slot.dataset.meal;
      if (e.target.closest('[data-act="clearSlot"]')) {
        S.weekSetSlot(S.weekKeyFor(state.weekOffset), day, meal, '');
        toast('已清除');
        return;
      }
      sheetPickRecipe(day, meal);
    });

    // 我的页
    $('opHome').addEventListener('click', function () {
      if (window.XJ) location.href = '../../index.html';
    });
    $('opExport').addEventListener('click', exportBackup);
    $('opImport').addEventListener('click', function () { $('importInput').click(); });
    $('opClear').addEventListener('click', function () {
      confirmDo('清空数据', '将删除全部菜谱、每周排菜与冰箱食材并同步到其他设备，确定？', true, function () {
        S.clearAll();
        toast('已清空');
      });
    });

    bindImport();

    // 弹层关闭
    $('sheetMask').addEventListener('click', function (e) {
      if (e.target === this) closeSheet();
    });
    $('modalCancel').addEventListener('click', closeModal);
    $('modalOk').addEventListener('click', function () {
      var cb = confirmCb;
      closeModal();
      if (cb) cb();
    });
  }

  /* ---------- 刷新（含冰箱→日历临期对账） ---------- */
  // 冰箱数据变更（增删改/出库入库/远端落地）后都会经 onChange 走到这里，
  // cal-sync.js 按签名幂等对账：临期写入日历，过期/出完/删除撤销
  function refresh() {
    if (window.FRC && window.FRC.syncFridge) window.FRC.syncFridge();
    render();
  }

  function init() {
    bind();
    // 上传状态回调（fileservice 单回调）：上传成功回写 JSON 的 up=1（v1.5.3 多端展示修复）
    if (window.XJFiles && XJFiles.onState) {
      XJFiles.onState(function (fid, st) {
        if (st && st.st === 'up') S.photoMarkUp(fid);
      });
    }
    // 主页「今日菜谱」跳转：?recipe=<id> → 定位菜谱页并打开该菜谱详情
    var jumpId = '';
    try { jumpId = new URLSearchParams(location.search).get('recipe') || ''; } catch (e) { /* 忽略 */ }
    var jumpHit = !!(jumpId && S.recipe(jumpId));
    if (jumpHit) {
      state.tab = 'recipes';
      pushRecent(jumpId);
    }
    refresh();
    migratePhotos(); // 历史照片 dataURL → 文件服务（异步幂等，迁完 toast）
    if (jumpHit) sheetRecipeForm(jumpId);
    S.onChange = refresh;
    if (window.XJSync) {
      window.XJSync.onChange = refresh;
      window.XJSync.init();
    }
    window.addEventListener('focus', render);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) render();
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
