/* ===== 家庭菜谱 family-recipe · 页面交互 =====
 * 四个标签页：菜谱（增删改查/收藏置顶/搜索/分类筛选/照片）/ 每周安排（7 天早/午/晚餐排菜、翻周、复制上周、清空本周）/
 * 随机推荐（今天吃啥？排除最近 3 次推荐）/ 我的（同步说明与备份）。
 * FAB 仅菜谱页显示（新建菜谱）。
 */
(function () {
  'use strict';

  var VERSION = window.FR.version;
  var S = window.FR.store;

  var state = { tab: 'recipes', q: '', cat: '全部', weekOffset: 0, pickQ: '', pickedId: '' };
  // tab: recipes | week | random | me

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

  /* ---------- 全屏看图 ---------- */
  function openImageViewer(src) {
    $('imgViewerImg').src = src;
    $('imgViewer').classList.add('show');
  }
  function closeImageViewer() {
    $('imgViewer').classList.remove('show');
    $('imgViewerImg').removeAttribute('src');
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
      // 卡头：有照片显示首图缩略图，否则显示 emoji 图标
      var lead = (r.photos && r.photos.length)
        ? '<span class="rc-thumb"><img src="' + r.photos[0] + '" alt="菜谱照片"></span>'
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
    // 详情照片：1 张全宽、2 张并排各半宽，点击进入全屏看图
    var photos = r.photos || [];
    var photoHtml = '';
    if (photos.length === 1) {
      photoHtml = '<div class="dish-photos"><img class="dish-photo" src="' + photos[0] + '" alt="菜谱照片"></div>';
    } else if (photos.length === 2) {
      photoHtml = '<div class="dish-photos"><img class="dish-photo" src="' + photos[0] + '" alt="菜谱照片一"><img class="dish-photo" src="' + photos[1] + '" alt="菜谱照片二"></div>';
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
    // 详情照片点击 → 全屏看图遮罩
    var pimgs = wrap.querySelectorAll('.dish-photo');
    for (var pi = 0; pi < pimgs.length; pi++) {
      pimgs[pi].addEventListener('click', function () {
        openImageViewer(this.getAttribute('src'));
      });
    }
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
    else fab.style.display = 'none';
    if (state.tab === 'recipes') renderRecipes();
    else if (state.tab === 'week') renderWeek();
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

  /* ---------- 照片压缩 ---------- */
  var PHOTO_MAX_BYTES = 8 * 1024 * 1024; // 原图大小上限 8MB，超出拒绝
  // 读取图片文件压缩为 dataURL：最长边压到 640px（不足则保持原尺寸），JPEG 质量 0.72；失败回调空串
  function compressPhoto(file, cb) {
    var reader = new FileReader();
    reader.onload = function () {
      var img = new Image();
      img.onload = function () {
        var w = img.naturalWidth || img.width || 1;
        var h = img.naturalHeight || img.height || 1;
        var scale = Math.min(1, 640 / Math.max(w, h));
        var cw = Math.max(1, Math.round(w * scale));
        var ch = Math.max(1, Math.round(h * scale));
        var canvas = document.createElement('canvas');
        canvas.width = cw;
        canvas.height = ch;
        canvas.getContext('2d').drawImage(img, 0, 0, cw, ch);
        var url = '';
        try { url = canvas.toDataURL('image/jpeg', 0.72); } catch (e) { url = ''; }
        cb(url);
      };
      img.onerror = function () { cb(''); };
      img.src = String(reader.result || '');
    };
    reader.onerror = function () { cb(''); };
    reader.readAsDataURL(file);
  }

  function sheetRecipeForm(rid) {
    var editing = !!rid;
    var r = editing ? S.recipe(rid) : null;
    if (editing && !r) return;
    var curCat = editing ? r.cat : '其他';
    var curEmoji = editing ? r.emoji : '🍳';
    // 照片暂存：编辑时带出已有照片，保存时随表单一并写回
    var pickedPhotos = (editing && r.photos) ? r.photos.slice() : [];
    openSheet(
      '<div class="f-title">' + (editing ? '编辑菜谱' : '新建菜谱') + '</div>' +
      '<div class="f-sub">' + (editing ? esc(r.name) : '记一道拿手菜：菜名、食材、做法') + '</div>' +
      '<div class="f-field"><label>菜名（≤30 字）</label><input id="fName" class="f-input" maxlength="30" placeholder="如：红烧肉"' + (editing ? ' value="' + esc(r.name) + '"' : '') + '></div>' +
      '<div class="f-field"><label>照片（最多 2 张，自动压缩保存）</label>' +
      '<div class="photo-slots" id="photoSlots"></div>' +
      '<input type="file" id="photoInput" accept="image/*" style="display:none"></div>' +
      '<div class="f-field"><label>图标</label>' + emojiChips(curEmoji) + '</div>' +
      '<div class="f-field"><label>分类</label>' + catChips(curCat) + '</div>' +
      '<div class="f-field"><label>食材（≤200 字）</label><textarea id="fIng" class="f-textarea" maxlength="200" placeholder="如：五花肉 500g、冰糖 20g、生抽 2 勺…">' + (editing ? esc(r.ingredients) : '') + '</textarea></div>' +
      '<div class="f-field"><label>做法步骤（≤500 字，一行一步）</label><textarea id="fSteps" class="f-textarea tall" maxlength="500" placeholder="1. 冷水下锅焯水…&#10;2. 炒糖色…">' + (editing ? esc(r.steps) : '') + '</textarea></div>' +
      (editing ? '<div class="f-acts2"><button id="fDel" class="btn danger">删除菜谱</button></div>' : '') +
      '<button id="fSave" class="btn primary block f-submit">' + (editing ? '保存' : '添加') + '</button>'
    );
    // 渲染照片槽位：有图显示缩略图 + 右上角 × 删除；空槽显示「＋ 添加照片」
    function renderPhotoSlots() {
      var box = $('photoSlots');
      if (!box) return;
      var html = '';
      for (var i = 0; i < 2; i++) {
        if (pickedPhotos[i]) {
          html += '<div class="photo-slot filled"><img src="' + pickedPhotos[i] + '" alt="菜谱照片">' +
            '<span class="photo-del" data-act="delPhoto" data-idx="' + i + '" title="删除照片">✕</span></div>';
        } else {
          html += '<button type="button" class="photo-slot empty" data-act="addPhoto"><span class="photo-add">＋ 添加照片</span></button>';
        }
      }
      box.innerHTML = html;
    }
    renderPhotoSlots();
    // 选照片：每次 1 张，超 8MB 拒绝，读入后压缩为 dataURL
    $('photoInput').addEventListener('change', function () {
      var file = this.files && this.files[0];
      this.value = ''; // 允许重复选择同一文件
      if (!file) return;
      if (pickedPhotos.length >= 2) { toast('最多上传 2 张照片'); return; }
      if (file.size > PHOTO_MAX_BYTES) { toast('照片超过 8MB，请换一张小一些的'); return; }
      compressPhoto(file, function (dataURL) {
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
      if (editing) {
        S.recipeUpdate(rid, { name: name, cat: pickedCat, emoji: pickedEmoji, ingredients: ing, steps: steps, photos: pickedPhotos });
        toast('已保存');
      } else {
        S.recipeAdd({ name: name, cat: pickedCat, emoji: pickedEmoji, ingredients: ing, steps: steps, photos: pickedPhotos });
        toast('已添加「' + name + '」');
      }
      closeSheet();
    }
    $('fSave').addEventListener('click', save);
    $('fName').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('fIng').focus(); });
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
        if (!obj || (!Array.isArray(obj.recipes) && !Array.isArray(obj.weeks))) {
          toast('备份文件格式不对');
          return;
        }
        confirmDo('导入备份', '将按 id / 周标识并集合并到现有数据（不覆盖已有内容），确定？', false, function () {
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
      confirmDo('清空数据', '将删除全部菜谱与每周排菜并同步到其他设备，确定？', true, function () {
        S.clearAll();
        toast('已清空');
      });
    });

    bindImport();

    // 弹层关闭
    $('sheetMask').addEventListener('click', function (e) {
      if (e.target === this) closeSheet();
    });
    // 全屏看图遮罩：点击任意处关闭
    $('imgViewer').addEventListener('click', closeImageViewer);
    $('modalCancel').addEventListener('click', closeModal);
    $('modalOk').addEventListener('click', function () {
      var cb = confirmCb;
      closeModal();
      if (cb) cb();
    });
  }

  function init() {
    bind();
    // 主页「今日菜谱」跳转：?recipe=<id> → 定位菜谱页并打开该菜谱详情
    var jumpId = '';
    try { jumpId = new URLSearchParams(location.search).get('recipe') || ''; } catch (e) { /* 忽略 */ }
    var jumpHit = !!(jumpId && S.recipe(jumpId));
    if (jumpHit) {
      state.tab = 'recipes';
      pushRecent(jumpId);
    }
    render();
    if (jumpHit) sheetRecipeForm(jumpId);
    S.onChange = render;
    if (window.XJSync) {
      window.XJSync.onChange = render;
      window.XJSync.init();
    }
    window.addEventListener('focus', render);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) render();
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
