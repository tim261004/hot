/* 高一二班热搜榜 · 应用逻辑
   默认保存在浏览器；通过 server.js 访问时会自动同步到班级共享数据。 */
(function () {
  "use strict";

  var CLASS_COUNT = (window.GY2_CONFIG && window.GY2_CONFIG.classes && window.GY2_CONFIG.classes.count) || 25;
  var DEFAULT_CLASS = (window.GY2_CONFIG && window.GY2_CONFIG.classes && window.GY2_CONFIG.classes.defaultClass) || 2;
  var CLASS_VIEW_KEY = "gy2-current-class";
  var currentClass = DEFAULT_CLASS;

  function classLabel(id) { return "高一" + id + "班"; }
  function storageKey(id) { return "gy2-hotlist-v1-class-" + id; }
  var CLOUD = window.GY2Cloud;
  var state = null;
  var remoteSha = "";
  var lastRemoteAt = "";
  var remoteSyncTimer = null;
  var remoteSyncing = false;
  var lastSyncError = "";
  var activeFilter = "全部";
  var classManuallySelected = false;
  var bootRemoteDone = false;
  var editingId = null;
  var sheetMode = "edit";
  var currentDetailId = null;
  var detailEditing = false;
  var directDetail = false;
  var imageTarget = null;
  var toastTimer = null;
  var listScrollBeforeDetail = 0;

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  /* ---------------- 工具 ---------------- */

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeUrl(value, allowData) {
    var url = String(value || "").trim();
    if (!url) return "";
    // 私有仓库里的图片：换成带令牌拉取后生成的本机 blob 地址（拉不到就暂时不显示）
    if (CLOUD && CLOUD.mediaUrl) {
      var media = CLOUD.mediaUrl(url);
      if (media !== null) return media;
    }
    if (allowData && /^data:image\//i.test(url)) return url;
    if (/^https?:\/\//i.test(url)) return url;
    if (/^assets\//i.test(url)) return url;
    if (/^\.?\//.test(url)) return url;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) return url;
    return "";
  }

  function uid() {
    return "hot-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
  }

  function clone(value) { return JSON.parse(JSON.stringify(value)); }

  function normalizeState(raw) {
    var src = raw && typeof raw === "object" ? raw : {};
    var sourceItems = Array.isArray(src.items) ? src.items : [];
    var seen = {};
    var items = [];
    sourceItems.forEach(function (item) {
      if (!item || typeof item !== "object") return;
      var id = String(item.id || uid());
      if (seen[id]) id = uid();
      seen[id] = true;
      var content = Array.isArray(item.content) ? item.content.filter(function (block) {
        return block && typeof block === "object" && ["text", "image", "video", "quote"].indexOf(block.type) >= 0;
      }).map(function (block) {
        if (block.type === "text" || block.type === "quote") {
          return { type: block.type, text: String(block.text || "") };
        }
        if (block.type === "image") {
          return { type: "image", src: String(block.src || ""), caption: String(block.caption || "") };
        }
        return { type: "video", src: String(block.src || ""), caption: String(block.caption || "") };
      }) : [];
      items.push({
        id: id,
        title: String(item.title || "未命名热搜").slice(0, 120),
        heat: Math.max(0, Number(item.heat) || 0),
        tag: ["爆", "沸", "热", "新"].indexOf(item.tag) >= 0 ? item.tag : "",
        category: ["学习", "生活", "活动", "趣事"].indexOf(item.category) >= 0 ? item.category : "趣事",
        summary: String(item.summary || "").slice(0, 300),
        content: content,
        createdAt: item.createdAt || new Date().toISOString(),
        updatedAt: item.updatedAt || new Date().toISOString()
      });
    });
    return {
      version: 1,
      updatedAt: src.updatedAt || new Date().toISOString(),
      items: items,
      history: Array.isArray(src.history) ? src.history.filter(function (snap) {
        return snap && Array.isArray(snap.items) && snap.at;
      }).slice(0, 80).map(function (snap) {
        var snapItems = snap.items.filter(function (item) { return item && item.title; }).map(function (item) {
          return {
            id: String(item.id || ""),
            title: String(item.title || ""),
            heat: Math.max(0, Number(item.heat) || 0),
            tag: ["爆", "沸", "热", "新"].indexOf(item.tag) >= 0 ? item.tag : "",
            category: String(item.category || ""),
            summary: String(item.summary || "")
          };
        });
        return { id: String(snap.id || uid()), at: String(snap.at), reason: String(snap.reason || "自动记录"), items: snapItems };
      }) : []
    };
  }

  function formatHeat(n) {
    n = Number(n) || 0;
    if (n >= 100000000) return (n / 100000000).toFixed(1).replace(/\.0$/, "") + "亿";
    if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, "") + "万";
    return String(n);
  }

  function relativeTime(iso) {
    var time = new Date(iso).getTime();
    if (!time || isNaN(time)) return "刚刚";
    var diff = Math.max(0, Date.now() - time);
    var min = Math.floor(diff / 60000);
    if (min < 1) return "刚刚";
    if (min < 60) return min + "分钟前";
    var hour = Math.floor(min / 60);
    if (hour < 24) return hour + "小时前";
    var day = Math.floor(hour / 24);
    if (day < 7) return day + "天前";
    var d = new Date(time);
    return (d.getMonth() + 1) + "月" + d.getDate() + "日";
  }

  function dateLine() {
    var d = new Date();
    var week = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][d.getDay()];
    return (d.getMonth() + 1) + "月" + String(d.getDate()).padStart(2, "0") + "日 " + week;
  }

  function toast(message) {
    var node = $("#toast");
    node.textContent = message;
    node.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { node.classList.remove("show"); }, 2200);
  }

  function debounce(fn, delay) {
    var timer = null;
    return function () {
      var args = arguments;
      var context = this;
      clearTimeout(timer);
      timer = setTimeout(function () { fn.apply(context, args); }, delay);
    };
  }

  function findItem(id) {
    for (var i = 0; i < state.items.length; i++) if (state.items[i].id === id) return state.items[i];
    return null;
  }

  function itemRank(id) {
    for (var i = 0; i < state.items.length; i++) if (state.items[i].id === id) return i + 1;
    return 0;
  }

  function sortByHeat() {
    state.items.sort(function (a, b) {
      if (b.heat !== a.heat) return b.heat - a.heat;
      return String(b.updatedAt).localeCompare(String(a.updatedAt));
    });
  }

  /* ---------------- 历史快照 ---------------- */

  function snapshotItems(items) {
    return (items || state.items).map(function (item) {
      return {
        id: item.id,
        title: item.title,
        heat: item.heat,
        tag: item.tag,
        category: item.category,
        summary: item.summary || ""
      };
    });
  }

  function minuteKey(date) {
    return date.getFullYear() + "-" + (date.getMonth() + 1) + "-" + date.getDate() + "-" + date.getHours() + "-" + date.getMinutes();
  }

  function recordHistory(reason) {
    if (!state) return;
    var now = new Date();
    var entry = {
      id: "hist-" + now.getTime().toString(36) + "-" + Math.random().toString(36).slice(2, 5),
      at: now.toISOString(),
      reason: reason || "自动记录",
      items: snapshotItems()
    };
    var first = state.history[0];
    if (first && minuteKey(new Date(first.at)) === minuteKey(now)) {
      state.history[0] = entry;
    } else {
      state.history.unshift(entry);
    }
    if (state.history.length > 80) state.history.length = 80;
    try { localStorage.setItem(storageKey(currentClass), JSON.stringify(state)); } catch (error) { /* ignore */ }
  }

  function seedHistory() {
    /* 不再生成示例历史：历史只记录真实操作，避免把假数据同步到云端 */
  }

  function formatDateTime(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    return (d.getMonth() + 1) + "月" + String(d.getDate()).padStart(2, "0") + "日 " +
      String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  }

  function formatDay(date) {
    var week = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][date.getDay()];
    return { label: (date.getMonth() + 1) + "月" + String(date.getDate()).padStart(2, "0") + "日", week: week };
  }

  function groupHistory() {
    var days = [];
    var dayMap = {};
    state.history.forEach(function (entry, index) {
      var date = new Date(entry.at);
      if (isNaN(date.getTime())) return;
      var dayKey = date.getFullYear() + "-" + (date.getMonth() + 1) + "-" + date.getDate();
      if (!dayMap[dayKey]) {
        dayMap[dayKey] = { key: dayKey, date: date, hours: [], hourMap: {}, count: 0 };
        days.push(dayMap[dayKey]);
      }
      var day = dayMap[dayKey];
      day.count++;
      var hourKey = dayKey + "-" + date.getHours();
      if (!day.hourMap[hourKey]) {
        day.hourMap[hourKey] = { hour: date.getHours(), entries: [] };
        day.hours.push(day.hourMap[hourKey]);
      }
      day.hourMap[hourKey].entries.push({ entry: entry, index: index, date: date });
    });
    return days;
  }

  function renderHistory() {
    var list = $("#historyList");
    if (!state.history.length) {
      list.innerHTML = "";
      $("#historyEmpty").hidden = false;
      return;
    }
    $("#historyEmpty").hidden = true;
    var days = groupHistory();
    list.innerHTML = days.map(function (day) {
      var label = formatDay(day.date);
      var hours = day.hours.map(function (hourGroup) {
        var entries = hourGroup.entries.map(function (row) {
          var top = row.entry.items.slice(0, 3).map(function (item) { return item.title; }).join(" · ");
          return '<button type="button" class="history-entry" data-history-index="' + row.index + '">' +
            '<span class="history-time">' + String(row.date.getHours()).padStart(2, "0") + ":" + String(row.date.getMinutes()).padStart(2, "0") + "</span>" +
            '<span class="history-entry-main"><strong>' + row.entry.items.length + " 条热搜</strong><small>" + esc(top) + "</small></span>" +
            '<span class="history-entry-arrow">›</span></button>';
        }).join("");
        return '<div class="history-hour"><div class="history-hour-label">' + String(hourGroup.hour).padStart(2, "0") + " 时</div>" + entries + "</div>";
      }).join("");
      return '<section class="history-day"><header class="history-day-head"><span class="history-day-date">' + label.label + "</span>" +
        '<span class="history-day-week">' + label.week + "</span><span class=\"history-day-count\">" + day.count + " 次记录</span></header>" + hours + "</section>";
    }).join("");
  }

  function openHistory() {
    $("#historyPage").classList.add("open");
    $("#historyPage").setAttribute("aria-hidden", "false");
    document.body.classList.add("no-scroll");
    $("#historyMain").hidden = false;
    $("#historySnapshot").hidden = true;
    $("#historyTopTitle").textContent = "热搜历史";
    $("#historyClearBtn").hidden = false;
    renderHistory();
    $("#historyScroll").scrollTop = 0;
  }

  function closeHistory() {
    $("#historyPage").classList.remove("open");
    $("#historyPage").setAttribute("aria-hidden", "true");
    if (!detailPageOpen() && $("#sheetMask").hidden) document.body.classList.remove("no-scroll");
  }

  function showSnapshot(index) {
    var entry = state.history[index];
    if (!entry) return;
    $("#historyMain").hidden = true;
    $("#historySnapshot").hidden = false;
    $("#historyTopTitle").textContent = "历史榜单";
    $("#historyClearBtn").hidden = true;
    $("#snapshotTime").textContent = formatDateTime(entry.at);
    $("#snapshotSub").textContent = entry.reason + " · 共 " + entry.items.length + " 条";
    $("#snapshotList").innerHTML = entry.items.map(function (item, i) {
      var tag = item.tag ? '<span class="hot-tag tag-' + esc(item.tag) + '">' + esc(item.tag) + "</span>" : "";
      return '<div class="snapshot-row"><span class="snapshot-rank ' + (i < 3 ? "top" : "") + '">' + String(i + 1).padStart(2, "0") + "</span>" +
        '<div class="snapshot-main"><div class="snapshot-title">' + esc(item.title) + tag + "</div>" +
        '<div class="snapshot-meta">🔥 ' + formatHeat(item.heat) + " · " + esc(item.category) + "</div></div></div>";
    }).join("");
    $("#historyScroll").scrollTop = 0;
  }

  function historyBack() {
    if (!$("#historySnapshot").hidden) {
      $("#historySnapshot").hidden = true;
      $("#historyMain").hidden = false;
      $("#historyTopTitle").textContent = "热搜历史";
      $("#historyClearBtn").hidden = false;
      $("#historyScroll").scrollTop = 0;
      return;
    }
    closeHistory();
  }

  function clearHistory() {
    if (!ensureWritable()) return;
    if (!state.history.length) return;
    if (!window.confirm("确定清空所有历史记录吗？")) return;
    state.history = [];
    persist();
    renderHistory();
    toast("历史记录已清空");
  }

  /* ---------------- 存储 ---------------- */

  function remoteShaKey(classId) { return "gy2-remote-sha-class-" + classId; }

  function dirtyKey(classId) { return "gy2-dirty-class-" + classId; }

  function isDirty() {
    try { return localStorage.getItem(dirtyKey(currentClass)) === "1"; } catch (e) { return false; }
  }

  function setDirty(value) {
    try {
      if (value) localStorage.setItem(dirtyKey(currentClass), "1");
      else localStorage.removeItem(dirtyKey(currentClass));
    } catch (e) { /* ignore */ }
  }

  function readRemoteSha(classId) {
    try { return localStorage.getItem(remoteShaKey(classId)) || ""; } catch (e) { return ""; }
  }

  function writeRemoteSha(sha) {
    try {
      if (sha) localStorage.setItem(remoteShaKey(currentClass), sha);
      else localStorage.removeItem(remoteShaKey(currentClass));
    } catch (e) { /* ignore */ }
  }

  function readLocal() {
    try {
      var raw = localStorage.getItem(storageKey(currentClass));
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return parsed && Array.isArray(parsed.items) ? parsed : null;
    } catch (error) { return null; }
  }

  function writeLocal() {
    try {
      localStorage.setItem(storageKey(currentClass), JSON.stringify(state));
      return true;
    } catch (error) {
      toast("本机存储空间不足，请删减图片");
      return false;
    }
  }

  function cloudReady() {
    return !!(CLOUD && CLOUD.configured());
  }

  function canWriteCloud() {
    return cloudReady() && CLOUD.hasWriteToken && CLOUD.hasWriteToken() &&
      CLOUD.canWrite() && canEditCurrentClass();
  }

  function setBadge(text, mode, title) {
    var badge = $("#syncBadge");
    if (!badge) return;
    badge.textContent = text;
    badge.classList.toggle("cloud", mode === "cloud");
    badge.classList.toggle("error", mode === "error");
    badge.title = title || "";
  }

  function updateSyncBadge() {
    if (!cloudReady()) {
      setBadge("本机保存", "local", "还没有配置云端仓库，内容只保存在这台设备");
      return;
    }
    if (lastSyncError) {
      setBadge("同步失败", "error", lastSyncError + "（点此查看同步设置）");
      return;
    }
    if (remoteSyncing) {
      setBadge("同步中…", "cloud", "正在把改动写入 GitHub");
      return;
    }
    if (!CLOUD.hasToken()) {
      setBadge("需要令牌", "local", "全校榜单存在各班私有仓库里，粘贴令牌后才能看到最新内容。点这里粘贴");
      return;
    }
    var hasEditor = CLOUD.hasWriteToken && CLOUD.hasWriteToken() && CLOUD.canWrite();
    if (hasEditor && canEditCurrentClass()) {
      setBadge("云端已同步", "cloud", "内容保存在各班私有仓库（" + CLOUD.repoLabel() + "），多端自动同步");
      return;
    }
    if (hasEditor) {
      setBadge("只读模式", "local", "你的编辑令牌只能编辑本班，看其他班时不能修改。点这里查看同步设置");
      return;
    }
    setBadge("只读模式", "local", "只读令牌：能看到 1~25 班榜单，但不能修改。点这里更换令牌");
  }

  /* 拉取云端数据；返回 { state, sha } 或 null */
  async function loadRemote() {
    if (!cloudReady()) return null;
    try {
      var result = await CLOUD.fetchState(currentClass);
      if (!result || !result.state || !Array.isArray(result.state.items)) return null;
      return result;
    } catch (error) {
      lastSyncError = "读取云端失败：" + error.message;
      return null;
    }
  }

  /* 合并本机与云端：按 id 取并集，同 id 取较新；历史按 id 去重后按时间倒序 */
  function mergeStates(localState, remoteState) {
    var remote = normalizeState(remoteState);
    var local = normalizeState(localState);
    var byId = {};
    var order = [];
    remote.items.forEach(function (item) { byId[item.id] = item; order.push(item.id); });
    local.items.forEach(function (item) {
      if (!byId[item.id]) {
        byId[item.id] = item;
        order.push(item.id);
        return;
      }
      var localTime = new Date(item.updatedAt || 0).getTime();
      var remoteTime = new Date(byId[item.id].updatedAt || 0).getTime();
      if (localTime > remoteTime) byId[item.id] = item;
    });
    var historyById = {};
    var historyOrder = [];
    [remote.history, local.history].forEach(function (list) {
      (list || []).forEach(function (entry) {
        if (!entry || !entry.id) return;
        if (!historyById[entry.id]) {
          historyById[entry.id] = entry;
          historyOrder.push(entry.id);
        }
      });
    });
    var history = historyOrder.map(function (id) { return historyById[id]; })
      .sort(function (a, b) { return new Date(b.at) - new Date(a.at); })
      .slice(0, 80);
    return { version: 1, updatedAt: new Date().toISOString(), items: order.map(function (id) { return byId[id]; }), history: history };
  }

  /* 本机有未上传改动、云端也变了：合并两边再推上去，避免任何一边被覆盖 */
  function mergeWithRemote(remote) {
    state = normalizeState(mergeStates(state, remote.state));
    remoteSha = remote.sha || "";
    writeRemoteSha(remoteSha);
    writeLocal();
    setDirty(true);
    render();
    updateSyncBadge();
    scheduleRemoteSave("合并云端与本机改动");
  }

  /* 用云端数据覆盖本机（云端更新时） */
  function applyRemote(remote) {
    state = normalizeState(remote.state);
    lastRemoteAt = state.updatedAt;
    remoteSha = remote.sha || "";
    writeRemoteSha(remoteSha);
    writeLocal();
    setDirty(false);
    lastSyncError = "";
  }

  function scheduleRemoteSave(reason) {
    if (!canWriteCloud()) return;
    clearTimeout(remoteSyncTimer);
    remoteSyncTimer = setTimeout(function () { pushRemote(reason); }, 900);
  }

  async function pushRemote(reason) {
    if (!canWriteCloud() || remoteSyncing) return;
    remoteSyncing = true;
    updateSyncBadge();
    try {
      var result = await CLOUD.saveState(state, reason || "更新热搜榜", remoteSha, currentClass);
      remoteSha = result.sha || "";
      writeRemoteSha(remoteSha);
      setDirty(false);
      lastRemoteAt = state.updatedAt;
      lastSyncError = "";
    } catch (error) {
      lastSyncError = "写入云端失败：" + error.message;
      toast("云端同步失败，改动已先保存在本机");
    } finally {
      remoteSyncing = false;
      updateSyncBadge();
    }
  }

  /* 轮询：发现云端比本机新就拉下来 */
  async function pollRemote(options) {
    options = options || {};
    if (!cloudReady()) return;
    if (remoteSyncing || remoteSyncTimer) return;
    if (!options.force && document.hidden) return;
    var cls = currentClass;
    var remote = await loadRemote();
    if (cls !== currentClass) return;
    if (!remote) { updateSyncBadge(); return; }
    var remoteTime = new Date(remote.state.updatedAt || 0).getTime();
    var localTime = new Date(state.updatedAt || 0).getTime();
    var changed = remote.sha ? (remote.sha !== remoteSha) : (remoteTime > localTime);
    if (!options.force && isDirty() && canWriteCloud()) {
      if (changed) mergeWithRemote(remote);
      else scheduleRemoteSave("同步本机未上传的改动");
      return;
    }
    if (!options.force && !changed) {
      lastSyncError = "";
      updateSyncBadge();
      return;
    }
    applyRemote(remote);
    render();
    if (currentDetailId && detailPageOpen()) {
      if (findItem(currentDetailId)) renderDetail(currentDetailId, { keepEditing: detailEditing });
      else closeDetail();
    }
    if (options.manual) toast("已从云端拉取最新榜单");
    else toast("榜单已更新（其他设备刚改过）");
  }

  function persist(options) {
    options = options || {};
    state.updatedAt = new Date().toISOString();
    state.items.forEach(function (item) {
      if (item.id === currentDetailId) item.updatedAt = state.updatedAt;
    });
    writeLocal();
    setDirty(true);
    updateHeroStats();
    if (!options.silent) updateSyncBadge();
    // 首次云端数据还没加载完时先不推送，防止用旧缓存覆盖云端
    if (!bootRemoteDone) return;
    scheduleRemoteSave(options.reason);
  }

  /* ---------------- 首页渲染 ---------------- */

  function updateHeroStats() {
    if (!state) return;
    $("#statCount").textContent = String(state.items.length);
    var total = state.items.reduce(function (sum, item) { return sum + (Number(item.heat) || 0); }, 0);
    $("#statHeat").textContent = formatHeat(total);
    $("#statUpdate").textContent = relativeTime(state.updatedAt);
  }

  function renderList() {
    var list = $("#hotList");
    var items = activeFilter === "全部" ? state.items : state.items.filter(function (item) {
      return item.category === activeFilter;
    });
    if (!items.length) {
      list.innerHTML = "";
      list.hidden = true;
      $("#emptyState").hidden = false;
      return;
    }
    list.hidden = false;
    $("#emptyState").hidden = true;
    list.innerHTML = items.map(function (item, index) {
      var rank = state.items.indexOf(item) + 1;
      var rankClass = rank <= 3 ? "top r" + rank : "";
      var tag = item.tag ? '<span class="hot-tag tag-' + esc(item.tag) + '">' + esc(item.tag) + "</span>" : "";
      var active = currentDetailId === item.id ? " active" : "";
      return '<article class="hot-row' + (rank <= 3 ? " is-top" : "") + active + '" data-id="' + esc(item.id) + '" style="--i:' + Math.min(index, 14) + '" role="button" tabindex="0" aria-label="' + esc(item.title) + '">' +
        '<span class="rank ' + rankClass + '">' + String(rank).padStart(2, "0") + "</span>" +
        '<div class="hot-main">' +
          '<div class="hot-title-row"><h3 class="hot-title">' + esc(item.title) + "</h3>" + tag + "</div>" +
          '<div class="hot-meta">' +
            '<span class="hot-heat"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13.1 2.3c.4 3.4-1.5 4.7-2.8 6.4-1.2 1.6-2 3.1-2 4.8 0 1.7 1.1 3.1 2.9 3.5-.5-2 .3-3.4 1.9-4.7-.2 2.1.7 3.5 2.1 4.8 1.2 1.1 1.7 2.3 1.4 3.8 2.1-1.2 3.4-3.3 3.4-5.8 0-2.4-1.2-4.4-3-5.7-.4 1.4-1.1 2.3-2.2 2.9.6-3.3-.6-6.6-3.7-10z"/></svg>' + formatHeat(item.heat) + "</span>" +
            '<span class="hot-cat">' + esc(item.category) + "</span>" +
          "</div>" +
        "</div>" +
        '<button type="button" class="row-edit-btn" data-edit="' + esc(item.id) + '" aria-label="编辑这条热搜"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg></button>' +
        '<span class="hot-arrow" aria-hidden="true"></span>' +
      "</article>";
    }).join("");
  }

  function render(options) {
    options = options || {};
    $("#heroDate").textContent = dateLine();
    updateHeroStats();
    renderList();
    updateSyncBadge();
    if (!options.keepEdit) syncEditUI();
  }

  function syncEditUI() {
    var editing = document.body.classList.contains("editing");
    $("#addHotBtn").hidden = !editing;
    $("#editBtn").setAttribute("aria-pressed", String(editing));
    $("#editBtn").setAttribute("aria-label", editing ? "退出编辑模式" : "进入编辑模式");
  }

  /* ---------------- 热搜编辑面板 ---------------- */

  function openHotSheet(id) {
    var item = id ? findItem(id) : null;
    sheetMode = item ? "edit" : "new";
    editingId = item ? item.id : null;
    $("#sheetTitle").textContent = item ? "编辑热搜" : "添加热搜";
    $("#fieldTitle").value = item ? item.title : "";
    $("#fieldHeat").value = item ? item.heat : "";
    $("#fieldTag").value = item ? item.tag : "";
    $("#fieldCategory").value = item ? item.category : "趣事";
    $("#fieldSummary").value = item ? item.summary : "";
    $("#deleteHotBtn").hidden = !item;
    $("#sheetMask").hidden = false;
    document.body.classList.add("no-scroll");
    setTimeout(function () { $("#fieldTitle").focus(); }, 120);
  }

  function closeHotSheet() {
    $("#sheetMask").hidden = true;
    editingId = null;
    if (!detailPageOpen()) document.body.classList.remove("no-scroll");
  }

  function submitHotForm(event) {
    event.preventDefault();
    var title = $("#fieldTitle").value.trim();
    if (!title) {
      toast("先给热搜起个标题吧");
      $("#fieldTitle").focus();
      return;
    }
    var heat = Math.max(0, Number($("#fieldHeat").value) || 0);
    var tag = $("#fieldTag").value;
    var category = $("#fieldCategory").value;
    var summary = $("#fieldSummary").value.trim();
    if (sheetMode === "edit") {
      var item = findItem(editingId);
      if (!item) { closeHotSheet(); return; }
      item.title = title.slice(0, 60);
      item.heat = heat;
      item.tag = tag;
      item.category = category;
      item.summary = summary.slice(0, 120);
      item.updatedAt = new Date().toISOString();
      toast("热搜已更新");
      recordHistory("更新热搜");
      persist();
      render();
      closeHotSheet();
      if (currentDetailId) renderDetail(currentDetailId, { keepEditing: detailEditing });
      return;
    }
    var now = new Date().toISOString();
    state.items.unshift({
      id: uid(),
      title: title.slice(0, 60),
      heat: heat,
      tag: tag,
      category: category,
      summary: summary.slice(0, 120),
      content: [],
      createdAt: now,
      updatedAt: now
    });
    recordHistory("新增热搜");
    persist();
    render();
    closeHotSheet();
    toast("新热搜已上榜");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function deleteCurrentHot() {
    if (!editingId) return;
    var item = findItem(editingId);
    if (!item) return;
    if (!window.confirm("确定删除「" + item.title + "」吗？")) return;
    var deletedId = item.id;
    state.items = state.items.filter(function (i) { return i.id !== deletedId; });
    recordHistory("删除热搜");
    persist();
    render();
    closeHotSheet();
    if (currentDetailId === deletedId) closeDetail();
    toast("已删除");
  }

  /* ---------------- 刷新 ---------------- */

  async function refreshList() {
    var button = $("#refreshBtn");
    if (button.classList.contains("spinning")) return;
    button.classList.add("spinning");
    try {
      if (!canWriteCloud()) {
        await pollRemote({ force: true, manual: true });
        return;
      }
      var started = Date.now();
      await new Promise(function (resolve) {
        setTimeout(resolve, Math.max(0, 600 - (Date.now() - started)));
      });
      sortByHeat();
      recordHistory("刷新榜单");
      persist();
      render();
      if (currentDetailId && detailPageOpen()) renderDetail(currentDetailId, { keepEditing: detailEditing });
      toast("榜单已刷新，已记录到历史");
    } catch (error) {
      toast("刷新失败，请稍后再试");
    } finally {
      button.classList.remove("spinning");
    }
  }

  /* ---------------- 详情 ---------------- */

  function detailPageOpen() {
    return $("#detailPage").classList.contains("open");
  }

  function openDetail(id) {
    var item = findItem(id);
    if (!item) { closeDetail(); return; }
    if (!detailPageOpen()) listScrollBeforeDetail = window.scrollY || 0;
    currentDetailId = id;
    detailEditing = false;
    document.body.classList.remove("detail-editing");
    document.body.classList.add("split-open");
    $("#detailPage").classList.add("open");
    $("#detailPage").setAttribute("aria-hidden", "false");
    document.body.classList.add("no-scroll");
    renderDetail(id);
    $("#detailScroll").scrollTop = 0;
    $$(".hot-row").forEach(function (row) {
      row.classList.toggle("active", row.getAttribute("data-id") === id);
    });
  }

  function closeDetail() {
    if (!detailPageOpen()) return;
    document.body.classList.remove("split-open");
    $("#detailPage").classList.remove("open");
    $("#detailPage").setAttribute("aria-hidden", "true");
    currentDetailId = null;
    detailEditing = false;
    document.body.classList.remove("detail-editing");
    document.body.classList.remove("no-scroll");
    if ($("#sheetMask").hidden === false) document.body.classList.add("no-scroll");
    $$(".hot-row.active").forEach(function (row) { row.classList.remove("active"); });
    setTimeout(function () { window.scrollTo(0, listScrollBeforeDetail); }, 0);
    if (location.hash.indexOf("#/hot/") === 0) {
      if (directDetail) {
        directDetail = false;
        history.replaceState({}, "", location.pathname + location.search + "#/");
      } else {
        history.back();
      }
    }
  }

  function videoEmbed(src) {
    var url = safeUrl(src);
    if (!url) return "";
    var bilibili = url.match(/bilibili\.com\/video\/(BV[0-9A-Za-z]+)/i);
    if (bilibili) {
      return '<div class="video-frame"><iframe src="https://player.bilibili.com/player.html?bvid=' + encodeURIComponent(bilibili[1]) + '&page=1&high_quality=1&danmaku=0" allowfullscreen loading="lazy" title="Bilibili 视频"></iframe></div>';
    }
    var shortBilibili = url.match(/b23\.tv\/([0-9A-Za-z]+)/i);
    if (shortBilibili) {
      return '<div class="video-frame"><iframe src="https://player.bilibili.com/player.html?bvid=' + encodeURIComponent(shortBilibili[1]) + '&page=1&high_quality=1&danmaku=0" allowfullscreen loading="lazy" title="Bilibili 视频"></iframe></div>';
    }
    var youtube = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/)([0-9A-Za-z_-]{6,})/i);
    if (youtube) {
      return '<div class="video-frame"><iframe src="https://www.youtube-nocookie.com/embed/' + encodeURIComponent(youtube[1]) + '" allowfullscreen loading="lazy" title="YouTube 视频"></iframe></div>';
    }
    if (/\.(mp4|webm|ogg)(\?|#|$)/i.test(url)) {
      return '<div class="video-frame"><video controls preload="metadata" src="' + esc(url) + '"></video></div>';
    }
    return '<div class="video-frame"><div class="video-fallback"><strong>视频链接</strong><span>暂不支持直接播放这个地址</span><a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">在新窗口打开 ↗</a></div></div>';
  }

  function renderBodyHtml(item) {
    if (!item.content.length) {
      return '<div class="content-block"><p class="content-text" style="color:#b3b4bf">这条热搜还没有详情，点「编辑详情」补充文字、图片或视频吧。</p></div>';
    }
    return item.content.map(function (block) {
      if (block.type === "text") {
        return '<div class="content-block"><p class="content-text">' + esc(block.text) + "</p></div>";
      }
      if (block.type === "quote") {
        return '<div class="content-block"><blockquote class="content-quote">' + esc(block.text) + "</blockquote></div>";
      }
      if (block.type === "image") {
        var src = safeUrl(block.src, true);
        if (!src) return "";
        return '<figure class="content-block content-image"><img src="' + esc(src) + '" alt="' + esc(block.caption || "详情图片") + '" loading="lazy">' +
          (block.caption ? '<figcaption class="content-caption">' + esc(block.caption) + "</figcaption>" : "") + "</figure>";
      }
      if (block.type === "video") {
        var videoSrc = safeUrl(block.src);
        return '<figure class="content-block content-video">' + videoEmbed(block.src) +
          (block.caption ? '<figcaption class="content-caption">' + esc(block.caption) + "</figcaption>" : "") +
          (videoSrc ? '<div class="video-source"><a href="' + esc(videoSrc) + '" target="_blank" rel="noopener noreferrer">打开原视频 ↗</a></div>' : "") +
          "</figure>";
      }
      return "";
    }).join("");
  }

  function renderDetail(id, options) {
    options = options || {};
    var item = findItem(id);
    if (!item) return;
    currentDetailId = id;
    $("#detailRank").textContent = String(itemRank(id)).padStart(2, "0");
    var tag = $("#detailTag");
    if (item.tag) {
      tag.hidden = false;
      tag.textContent = item.tag;
      tag.className = "detail-tag tag-" + item.tag;
    } else {
      tag.hidden = true;
    }
    $("#detailCategory").textContent = item.category;
    $("#detailTitle").textContent = item.title;
    $("#detailSummary").textContent = item.summary || "";
    $("#detailHeat").innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13.1 2.3c.4 3.4-1.5 4.7-2.8 6.4-1.2 1.6-2 3.1-2 4.8 0 1.7 1.1 3.1 2.9 3.5-.5-2 .3-3.4 1.9-4.7-.2 2.1.7 3.5 2.1 4.8 1.2 1.1 1.7 2.3 1.4 3.8 2.1-1.2 3.4-3.3 3.4-5.8 0-2.4-1.2-4.4-3-5.7-.4 1.4-1.1 2.3-2.2 2.9.6-3.3-.6-6.6-3.7-10z"/></svg>' + formatHeat(item.heat) + " 热度";
    $("#detailUpdated").textContent = relativeTime(item.updatedAt) + "更新";
    $("#detailBody").innerHTML = renderBodyHtml(item);
    if (!options.keepEditing) detailEditing = false;
    renderDetailEditor(item);
    syncDetailEditUI();
  }

  function syncDetailEditUI() {
    $("#detailBody").hidden = detailEditing;
    $("#detailEditor").hidden = !detailEditing;
    document.body.classList.toggle("detail-editing", detailEditing);
    $("#detailEditLabel").textContent = detailEditing ? "完成编辑" : "编辑详情";
    $("#detailEditBtn").setAttribute("aria-pressed", String(detailEditing));
  }

  function toggleDetailEditing() {
    detailEditing = !detailEditing;
    renderDetail(currentDetailId, { keepEditing: true });
    if (detailEditing) {
      toast("编辑模式：文字可直接修改，改动会自动保存");
      setTimeout(function () {
        $("#detailEditor").scrollIntoView({ behavior: "smooth", block: "start" });
      }, 120);
    } else {
      recordHistory("更新详情");
      persist();
      toast("详情已保存，已记录到历史");
    }
  }

  function blockTypeLabel(type) {
    return { text: "文字", quote: "引用", image: "图片", video: "视频" }[type] || "内容";
  }

  function renderDetailEditor(item) {
    var list = $("#blockList");
    if (!detailEditing) {
      $("#detailEditor").hidden = true;
      return;
    }
    $("#detailEditor").hidden = false;
    if (!item.content.length) {
      list.innerHTML = "";
      $("#addBlockEmptyBtn").hidden = false;
      return;
    }
    $("#addBlockEmptyBtn").hidden = true;
    list.innerHTML = item.content.map(function (block, index) {
      var head = '<div class="edit-block-head"><span class="edit-block-type">' + blockTypeLabel(block.type) + " " + (index + 1) + "</span>" +
        '<div class="edit-block-actions">' +
          '<button type="button" class="mini-btn" data-block-up="' + index + '" aria-label="上移"' + (index === 0 ? " disabled" : "") + '><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 19V5M6 11l6-6 6 6"/></svg></button>' +
          '<button type="button" class="mini-btn" data-block-down="' + index + '" aria-label="下移"' + (index === item.content.length - 1 ? " disabled" : "") + '><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M6 13l6 6 6-6"/></svg></button>' +
          '<button type="button" class="mini-btn" data-block-del="' + index + '" aria-label="删除"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M9 7V5h6v2M7 7l1 13h8l1-13"/></svg></button>' +
        "</div></div>";
      if (block.type === "text" || block.type === "quote") {
        return '<div class="edit-block" data-index="' + index + '">' + head +
          '<textarea rows="4" data-block-text="' + index + '" placeholder="' + (block.type === "quote" ? "写一句值得记住的话…" : "输入正文…") + '">' + esc(block.text) + "</textarea></div>";
      }
      if (block.type === "image") {
        var src = safeUrl(block.src, true);
        return '<div class="edit-block" data-index="' + index + '">' + head +
          (src ? '<img src="' + esc(src) + '" alt="">' : '<div class="video-url-hint">还没有图片</div>') +
          '<input class="caption-field" type="text" data-block-caption="' + index + '" placeholder="图片说明（可选）" value="' + esc(block.caption || "") + '">' +
          '<div class="field-row"><button type="button" class="btn" data-block-replace-image="' + index + '">更换图片</button>' +
          '<input type="url" data-block-image-url="' + index + '" placeholder="或粘贴图片链接" value="' + esc(/^data:/i.test(block.src) ? "" : block.src) + '"></div></div>';
      }
      return '<div class="edit-block" data-index="' + index + '">' + head +
        '<input type="url" data-block-video-src="' + index + '" placeholder="粘贴视频链接：MP4 / B 站 / YouTube" value="' + esc(block.src || "") + '">' +
        '<div class="video-url-hint">支持 B 站、YouTube、MP4/WebM 直链</div>' +
        '<input class="caption-field" type="text" data-block-caption="' + index + '" placeholder="视频说明（可选）" value="' + esc(block.caption || "") + '">' +
        (block.src && safeUrl(block.src) ? '<div class="video-preview">' + videoEmbed(block.src) + "</div>" : "") +
        "</div>";
    }).join("");
  }

  function addBlock(type) {
    var item = findItem(currentDetailId);
    if (!item) return;
    if (type === "image") {
      imageTarget = { mode: "add" };
      $("#imagePicker").value = "";
      $("#imagePicker").click();
      return;
    }
    if (type === "video") item.content.push({ type: "video", src: "", caption: "" });
    else if (type === "quote") item.content.push({ type: "quote", text: "" });
    else item.content.push({ type: "text", text: "" });
    item.updatedAt = new Date().toISOString();
    persist({ silent: true });
    renderDetail(currentDetailId, { keepEditing: true });
    setTimeout(function () {
      var nodes = $$("#blockList [data-block-text], #blockList [data-block-video-src]");
      if (nodes.length) nodes[nodes.length - 1].focus();
    }, 80);
  }

  function deleteBlock(index) {
    var item = findItem(currentDetailId);
    if (!item) return;
    item.content.splice(index, 1);
    persist({ silent: true });
    renderDetail(currentDetailId, { keepEditing: true });
  }

  function moveBlock(index, direction) {
    var item = findItem(currentDetailId);
    if (!item) return;
    var target = index + direction;
    if (target < 0 || target >= item.content.length) return;
    var temp = item.content[index];
    item.content[index] = item.content[target];
    item.content[target] = temp;
    persist({ silent: true });
    renderDetail(currentDetailId, { keepEditing: true });
  }

  function updateBlock(index, patch) {
    var item = findItem(currentDetailId);
    if (!item || !item.content[index]) return;
    Object.keys(patch).forEach(function (key) { item.content[index][key] = patch[key]; });
    persist({ silent: true });
  }

  function handleBlockInput(event) {
    var target = event.target;
    if (!(target instanceof HTMLElement)) return;
    var index;
    if (target.hasAttribute("data-block-text")) {
      index = Number(target.getAttribute("data-block-text"));
      updateBlock(index, { text: target.value });
    } else if (target.hasAttribute("data-block-caption")) {
      index = Number(target.getAttribute("data-block-caption"));
      updateBlock(index, { caption: target.value });
    } else if (target.hasAttribute("data-block-video-src")) {
      index = Number(target.getAttribute("data-block-video-src"));
      updateBlock(index, { src: target.value.trim() });
    }
  }

  function handleBlockChange(event) {
    var target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (!target.hasAttribute("data-block-image-url")) return;
    var index = Number(target.getAttribute("data-block-image-url"));
    var raw = target.value.trim();
    var url = safeUrl(raw, true);
    if (!url) return;
    // 私有仓库里的图片路径要原样保存，不能存成本机的临时 blob 地址
    var stored = CLOUD && CLOUD.mediaUrl && CLOUD.mediaUrl(raw) !== null ? raw : url;
    updateBlock(index, { src: stored });
    renderDetail(currentDetailId, { keepEditing: true });
    toast("图片链接已更新");
  }

  /* ---------------- 图片 ---------------- */

  function compressImage(file) {
    return new Promise(function (resolve, reject) {
      if (!file || !/^image\//.test(file.type)) { reject(new Error("not image")); return; }
      var reader = new FileReader();
      reader.onload = function () {
        var image = new Image();
        image.onload = function () {
          var width = image.naturalWidth || image.width;
          var height = image.naturalHeight || image.height;
          var ratio = Math.min(1, 1400 / width, 1400 / height);
          var canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(width * ratio));
          canvas.height = Math.max(1, Math.round(height * ratio));
          var context = canvas.getContext("2d");
          context.fillStyle = "#ffffff";
          context.fillRect(0, 0, canvas.width, canvas.height);
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
          try { resolve(canvas.toDataURL("image/jpeg", 0.78)); }
          catch (error) { reject(error); }
        };
        image.onerror = function () { reject(new Error("image load failed")); };
        image.src = reader.result;
      };
      reader.onerror = function () { reject(new Error("read failed")); };
      reader.readAsDataURL(file);
    });
  }

  async function uploadDataUrl(dataUrl, name) {
    if (!canWriteCloud()) return dataUrl;
    try {
      return await CLOUD.uploadImage(dataUrl, name, currentClass);
    } catch (error) {
      toast(error.message || "图片上传云端失败，先保存在本机");
      return dataUrl;
    }
  }

  async function handleImagePicked(file) {
    if (!file) return;
    toast("正在处理图片…");
    try {
      var dataUrl = await compressImage(file);
      var src = await uploadDataUrl(dataUrl, file.name);
      var item = findItem(currentDetailId);
      if (!item) return;
      if (imageTarget && imageTarget.mode === "replace") {
        item.content[imageTarget.index].src = src;
      } else {
        item.content.push({ type: "image", src: src, caption: "" });
      }
      imageTarget = null;
      persist({ silent: true });
      renderDetail(currentDetailId, { keepEditing: true });
      toast("图片已添加");
    } catch (error) {
      toast("图片处理失败，换一张试试");
    }
  }

  /* ---------------- 分享 ---------------- */

  async function shareDetail() {
    if (!currentDetailId) return;
    var item = findItem(currentDetailId);
    if (!item) return;
    var url = location.origin + location.pathname + "?class=" + currentClass + "#/hot/" + encodeURIComponent(currentDetailId);
    var shareData = { title: "高一二班热搜榜 · " + item.title, text: item.summary || item.title, url: url };
    try {
      if (navigator.share) {
        await navigator.share(shareData);
        return;
      }
    } catch (error) {
      if (error && error.name === "AbortError") return;
    }
    try {
      await navigator.clipboard.writeText(url);
      toast("链接已复制，去分享给同学吧");
    } catch (error) {
      window.prompt("复制下面的链接分享给同学：", url);
    }
  }

  /* ---------------- 班级切换 ---------------- */

  function updateBrand() {
    var text = $("#brandClassText");
    if (text) text.textContent = "今日热点 —— " + classLabel(currentClass);
    var sub = $(".hero-sub");
    if (sub) sub.textContent = classLabel(currentClass) + "专属热搜 · 点开每一条，右边看详情";
    document.title = classLabel(currentClass) + "热点榜";
  }

  function placeholderState() {
    var now = new Date().toISOString();
    return {
      version: 1,
      updatedAt: now,
      items: [{
        id: "placeholder-" + currentClass,
        title: "待添加",
        heat: 0,
        tag: "",
        category: "趣事",
        summary: "本班热搜还在收集中，" + classLabel(currentClass) + "管理员登录后即可添加第一条。",
        content: [],
        createdAt: now,
        updatedAt: now
      }],
      history: []
    };
  }

  function loadClassState(classId, options) {
    options = options || {};
    currentClass = Math.max(1, Math.min(CLASS_COUNT, Number(classId) || DEFAULT_CLASS));
    try { localStorage.setItem(CLASS_VIEW_KEY, String(currentClass)); } catch (error) { /* ignore */ }
    if (CLOUD.setActiveClass) CLOUD.setActiveClass(currentClass);
    // 切班时退出编辑态，避免把上个班的编辑状态带过来
    document.body.classList.remove("editing");
    detailEditing = false;
    if (typeof syncDetailEditUI === "function") syncDetailEditUI();
    activeFilter = "全部";
    $$(".filter-chip").forEach(function (chip) {
      var on = chip.getAttribute("data-filter") === "全部";
      chip.classList.toggle("active", on);
      chip.setAttribute("aria-selected", String(on));
    });
    state = normalizeState(readLocal() || clone(window.SEED_STATE));
    remoteSha = readRemoteSha(currentClass);
    lastRemoteAt = state.updatedAt;
    seedHistory();
    writeLocal();
    render();
    updateBrand();
    if (!options.silent) updateSyncBadge();
  }

  async function switchClass(classId) {
    classId = Number(classId);
    closeClassPicker();
    if (!classId || classId < 1 || classId > CLASS_COUNT) return;
    if (classId === currentClass) return;
    classManuallySelected = true;
    if (detailPageOpen()) closeDetail();
    if (location.hash.indexOf("#/hot/") === 0) {
      history.replaceState({}, "", location.pathname + location.search + "#/");
    }
    loadClassState(classId, { silent: true });
    updateSyncBadge();
    toast("已切换到" + classLabel(classId));
    var remote = await loadRemote();
    if (remote && Number(classId) === Number(currentClass)) {
      var remoteTime = new Date(remote.state.updatedAt || 0).getTime();
      var localTime = new Date(state.updatedAt || 0).getTime();
      var changed = remote.sha ? (remote.sha !== remoteSha) : (remoteTime > localTime);
      if (isDirty() && canWriteCloud()) {
        if (changed) mergeWithRemote(remote);
        else scheduleRemoteSave("同步本机未上传的改动");
      } else if (changed) {
        applyRemote(remote);
        render();
      }
    }
    updateSyncBadge();
  }

  function openClassPicker() {
    var grid = $("#classGrid");
    if (grid) {
      var html = "";
      for (var i = 1; i <= CLASS_COUNT; i++) {
        html += '<button type="button" class="class-chip' + (i === currentClass ? " active" : "") + '" data-class="' + i + '">' + i + "班</button>";
      }
      grid.innerHTML = html;
    }
    $("#classMask").hidden = false;
    document.body.classList.add("no-scroll");
  }

  function closeClassPicker() {
    $("#classMask").hidden = true;
    releaseScrollLock();
  }

  function changelogHome() {
    var main = $("#changelogMain");
    if (main) main.hidden = false;
    var detail = $("#changelogDetail");
    if (detail) detail.hidden = true;
    $$("#changelogDetail .changelog-panel").forEach(function (panel) { panel.hidden = true; });
    var title = $("#changelogTitle");
    if (title) title.textContent = "更新日志";
  }

  function openChangelogPanel(key) {
    var main = $("#changelogMain");
    var detail = $("#changelogDetail");
    if (!main || !detail) return;
    main.hidden = true;
    detail.hidden = false;
    $$("#changelogDetail .changelog-panel").forEach(function (panel) { panel.hidden = true; });
    var panel = $("#panel-" + key);
    if (panel) panel.hidden = false;
    var title = $("#changelogTitle");
    if (title) title.textContent = key === "storage" ? "数据存储原理" : "更新日志";
  }

  function openChangelog() {
    changelogHome();
    $("#changelogMask").hidden = false;
    document.body.classList.add("no-scroll");
  }

  function closeChangelog() {
    $("#changelogMask").hidden = true;
    releaseScrollLock();
  }

  function releaseScrollLock() {
    if (detailPageOpen() || !$("#sheetMask").hidden || !$("#syncMask").hidden ||
        !$("#classMask").hidden || !$("#changelogMask").hidden) return;
    document.body.classList.remove("no-scroll");
  }

  /* ---------------- 路由 ---------------- */

  function handleRoute() {
    var match = location.hash.match(/^#\/hot\/([^/?#]+)/);
    if (match) {
      var id = decodeURIComponent(match[1]);
      if (findItem(id)) {
        if (!detailPageOpen() || currentDetailId !== id) openDetail(id);
        return;
      }
    }
    closeDetail();
  }

  /* ---------------- 事件 ---------------- */

  function bindEvents() {
    $("#brandBtn").addEventListener("click", openClassPicker);
    $("#classCloseBtn").addEventListener("click", closeClassPicker);
    $("#classMask").addEventListener("click", function (event) {
      if (event.target === $("#classMask")) closeClassPicker();
    });
    $("#classGrid").addEventListener("click", function (event) {
      var chip = event.target.closest("[data-class]");
      if (chip) switchClass(Number(chip.getAttribute("data-class")));
    });
    $("#changelogBtn").addEventListener("click", openChangelog);
    $("#changelogMain").addEventListener("click", function (event) {
      var entry = event.target.closest("[data-panel]");
      if (entry) openChangelogPanel(entry.getAttribute("data-panel"));
    });
    $("#changelogBackBtn").addEventListener("click", changelogHome);
    $("#changelogCloseBtn").addEventListener("click", closeChangelog);
    $("#changelogMask").addEventListener("click", function (event) {
      if (event.target === $("#changelogMask")) closeChangelog();
    });
    $("#refreshBtn").addEventListener("click", refreshList);
    $("#historyBtn").addEventListener("click", openHistory);
    $("#historyBackBtn").addEventListener("click", historyBack);
    $("#historyClearBtn").addEventListener("click", clearHistory);
    $("#historyList").addEventListener("click", function (event) {
      var entry = event.target.closest("[data-history-index]");
      if (entry) showSnapshot(Number(entry.getAttribute("data-history-index")));
    });

    $("#editBtn").addEventListener("click", function () {
      if (!ensureWritable()) return;
      var editing = document.body.classList.toggle("editing");
      syncEditUI();
      renderList();
      toast(editing ? "编辑模式已开启，点击热搜即可修改" : "已退出编辑模式");
    });

    $("#hotList").addEventListener("click", function (event) {
      var editButton = event.target.closest("[data-edit]");
      if (editButton) {
        event.stopPropagation();
        openHotSheet(editButton.getAttribute("data-edit"));
        return;
      }
      var row = event.target.closest(".hot-row");
      if (!row) return;
      var id = row.getAttribute("data-id");
      if (document.body.classList.contains("editing")) {
        openHotSheet(id);
      } else if (detailPageOpen()) {
        /* 分屏状态下切换详情：替换当前历史记录，返回键直接回到总榜 */
        history.replaceState({}, "", "#/hot/" + id);
        openDetail(id);
      } else if (location.hash === "#/hot/" + id) {
        openDetail(id);
      } else {
        location.hash = "#/hot/" + id;
      }
    });

    $("#hotList").addEventListener("keydown", function (event) {
      if (event.key !== "Enter" && event.key !== " ") return;
      var row = event.target.closest(".hot-row");
      if (!row) return;
      event.preventDefault();
      row.click();
    });

    $("#filterRow").addEventListener("click", function (event) {
      var chip = event.target.closest(".filter-chip");
      if (!chip) return;
      activeFilter = chip.getAttribute("data-filter");
      $$(".filter-chip").forEach(function (item) {
        var active = item === chip;
        item.classList.toggle("active", active);
        item.setAttribute("aria-selected", String(active));
      });
      renderList();
    });

    $("#addHotBtn").addEventListener("click", function () { if (ensureWritable()) openHotSheet(null); });
    $("#emptyAddBtn").addEventListener("click", function () { if (ensureWritable()) openHotSheet(null); });
    $("#sheetCloseBtn").addEventListener("click", closeHotSheet);
    $("#cancelHotBtn").addEventListener("click", closeHotSheet);
    $("#hotForm").addEventListener("submit", submitHotForm);
    $("#deleteHotBtn").addEventListener("click", deleteCurrentHot);
    $("#sheetMask").addEventListener("click", function (event) {
      if (event.target === $("#sheetMask")) closeHotSheet();
    });

    $("#detailBackBtn").addEventListener("click", closeDetail);
    $("#detailMoreBtn").addEventListener("click", function () {
      if (currentDetailId && ensureWritable()) openHotSheet(currentDetailId);
    });
    $("#detailShareBtn").addEventListener("click", shareDetail);
    $("#detailShareMainBtn").addEventListener("click", shareDetail);
    $("#detailEditBtn").addEventListener("click", function () { if (ensureWritable()) toggleDetailEditing(); });

    $("#detailEditor").addEventListener("click", function (event) {
      var add = event.target.closest("[data-add-block]");
      if (add) { addBlock(add.getAttribute("data-add-block")); return; }
      var up = event.target.closest("[data-block-up]");
      if (up) { moveBlock(Number(up.getAttribute("data-block-up")), -1); return; }
      var down = event.target.closest("[data-block-down]");
      if (down) { moveBlock(Number(down.getAttribute("data-block-down")), 1); return; }
      var remove = event.target.closest("[data-block-del]");
      if (remove) {
        if (window.confirm("删除这一段内容？")) deleteBlock(Number(remove.getAttribute("data-block-del")));
        return;
      }
      var replace = event.target.closest("[data-block-replace-image]");
      if (replace) {
        imageTarget = { mode: "replace", index: Number(replace.getAttribute("data-block-replace-image")) };
        $("#imagePicker").value = "";
        $("#imagePicker").click();
      }
    });

    $("#detailEditor").addEventListener("input", debounce(handleBlockInput, 350));
    $("#detailEditor").addEventListener("change", handleBlockChange);
    $("#addBlockEmptyBtn").addEventListener("click", function () { addBlock("text"); });

    $("#imagePicker").addEventListener("change", function (event) {
      var file = event.target.files && event.target.files[0];
      handleImagePicked(file);
    });

    window.addEventListener("hashchange", function () {
      if (location.hash.indexOf("#/hot/") === 0) directDetail = false;
      handleRoute();
    });

    document.addEventListener("keydown", function (event) {
      if (event.key !== "Escape") return;
      if (!$("#syncMask").hidden) { closeSyncSheet(); return; }
      if (!$("#sheetMask").hidden) { closeHotSheet(); return; }
      if ($("#historyPage").classList.contains("open")) { historyBack(); return; }
      if (detailPageOpen()) closeDetail();
    });

    setInterval(function () {
      updateHeroStats();
      if (currentDetailId && !detailEditing) {
        var item = findItem(currentDetailId);
        if (item) $("#detailUpdated").textContent = relativeTime(item.updatedAt) + "更新";
      }
    }, 60000);

    // 多端同步：定时轮询 + 切回页面时立刻拉一次
    var pollMs = (window.GY2_CONFIG && window.GY2_CONFIG.pollInterval) || 20000;
    setInterval(function () { pollRemote(); }, pollMs);
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) pollRemote();
    });

    // 同步设置面板
    $("#syncBadge").addEventListener("click", openSyncSheet);
    $("#syncCloseBtn").addEventListener("click", closeSyncSheet);
    $("#syncMask").addEventListener("click", function (event) {
      if (event.target === $("#syncMask")) closeSyncSheet();
    });
    $("#syncSaveBtn").addEventListener("click", saveSyncToken);
    $("#syncClearBtn").addEventListener("click", clearSyncToken);
    $("#syncPullBtn").addEventListener("click", async function () {
      closeSyncSheet();
      await pollRemote({ force: true, manual: true });
    });
  }

  /* ---------------- 同步设置 ---------------- */

  /* 当前设备能否编辑「当前正在看的这个班」 */
  function canEditCurrentClass() {
    if (!cloudReady()) return false;
    if (!CLOUD.hasWriteToken || !CLOUD.hasWriteToken()) return false;
    if (!CLOUD.canWrite()) return false;
    var bound = CLOUD.getEditorClass ? CLOUD.getEditorClass() : "";
    if (!bound) return false;
    if (bound === "all") return true;
    return bound.split(",").indexOf(String(currentClass)) >= 0;
  }

  /* 编辑前检查：没令牌 / 只读令牌 / 不是本班就拦住，避免改动同步不到其他设备 */
  function ensureWritable() {
    if (!cloudReady()) return true;
    if (!CLOUD.hasToken()) {
      openSyncSheet();
      toast("先粘贴令牌，否则看不到最新榜单，改了也同步不出去");
      return false;
    }
    if (!CLOUD.hasWriteToken || !CLOUD.hasWriteToken()) {
      openSyncSheet();
      toast("这台设备只有只读令牌：能看不能改。要编辑请粘贴编辑令牌");
      return false;
    }
    if (!CLOUD.canWrite()) {
      toast("编辑令牌没有写入权限，点同步设置检查");
      return false;
    }
    if (!canEditCurrentClass()) {
      var bound = CLOUD.getEditorClass ? CLOUD.getEditorClass() : "";
      if (!bound) {
        openSyncSheet();
        toast("编辑令牌还没识别出班级，点同步设置重新粘贴验证");
      } else {
        toast("这个令牌只能编辑" + classLabel(Number(bound)) + "，点左上角切换过去再编辑");
      }
      return false;
    }
    return true;
  }

  function updateEditorInfo() {
    var boundNode = $("#editorClassInfo");
    if (!boundNode) return;
    var bound = CLOUD.getEditorClass ? CLOUD.getEditorClass() : "";
    if (!bound) boundNode.textContent = "本机令牌：未识别（粘贴后自动判断权限）";
    else if (bound === "all") boundNode.textContent = "本机令牌：可编辑全部班级（自动识别）";
    else boundNode.textContent = "本机令牌：可编辑" + bound.split(",").map(function (id) { return classLabel(id); }).join("、") + "（自动识别）";
  }

  function openSyncSheet() {
    var status = $("#syncStatus");
    if (!cloudReady()) {
      status.textContent = "config.js 里还没填配置，当前为纯本机模式。";
      status.className = "sync-status error";
    } else if (CLOUD.hasToken()) {
      var hasEditor = CLOUD.hasWriteToken && CLOUD.hasWriteToken() && CLOUD.canWrite();
      status.textContent = (hasEditor ? "已填写编辑令牌" : "已填写只读令牌") + "。各班私有仓库：" + CLOUD.repoLabel();
      status.className = "sync-status ok";
    } else {
      status.textContent = "还没有粘贴令牌：现在看到的是这台设备缓存的内容，不是最新榜单。";
      status.className = "sync-status";
    }
    if ($("#syncToken")) $("#syncToken").value = "";
    updateEditorInfo();
    $("#syncRepo").textContent = cloudReady() ? CLOUD.repoLabel() : "未配置";
    $("#syncMask").hidden = false;
    document.body.classList.add("no-scroll");
  }

  function closeSyncSheet() {
    $("#syncMask").hidden = true;
    releaseScrollLock();
  }

  async function saveSyncToken() {
    var value = $("#syncToken") ? $("#syncToken").value.trim() : "";
    var status = $("#syncStatus");
    if (!value) {
      status.textContent = "请粘贴令牌";
      status.className = "sync-status error";
      return;
    }
    status.textContent = "正在验证令牌并自动识别权限…";
    status.className = "sync-status";
    CLOUD.setToken(value);
    var result = await CLOUD.verifyToken();
    if (!result.ok) {
      if (CLOUD.clearTokens) CLOUD.clearTokens(); else CLOUD.setToken("");
      status.textContent = result.message;
      status.className = "sync-status error";
      updateSyncBadge();
      return;
    }
    status.textContent = result.message;
    status.className = "sync-status ok";
    lastSyncError = "";
    var classes = result.classes || [];
    var isAll = classes.length >= CLASS_COUNT;
    if (result.canWrite && classes.length) {
      if (CLOUD.setEditorClass) CLOUD.setEditorClass(isAll ? "all" : classes.join(","));
      if (!isAll && classes.length === 1) loadClassState(classes[0], { silent: true });
      toast(isAll ? "令牌已保存：超级管理员，可编辑全部 25 个班" : "令牌已保存：只能编辑" + classes.map(function (id) { return classLabel(id); }).join("、"));
    } else {
      if (CLOUD.setEditorClass) CLOUD.setEditorClass("");
      toast("令牌已保存：只读模式，能看全校 25 个班");
    }
    updateEditorInfo();
    updateSyncBadge();
    closeSyncSheet();
    var remote = await loadRemote();
    if (remote) {
      var remoteTime = new Date(remote.state.updatedAt || 0).getTime();
      var localTime = new Date(state.updatedAt || 0).getTime();
      var changed = remote.sha ? (remote.sha !== remoteSha) : (remoteTime > localTime);
      if (isDirty() && canWriteCloud()) {
        if (changed) mergeWithRemote(remote);
        else scheduleRemoteSave("同步本机未上传的改动");
      } else if (changed) {
        applyRemote(remote);
        render();
        if (currentDetailId && detailPageOpen() && findItem(currentDetailId)) renderDetail(currentDetailId);
      }
    }
  }

  function clearSyncToken() {
    if (CLOUD.clearTokens) CLOUD.clearTokens();
    if ($("#syncToken")) $("#syncToken").value = "";
    if (CLOUD.setEditorClass) CLOUD.setEditorClass("");
    var status = $("#syncStatus");
    status.textContent = "令牌已清除，这台设备回到本机模式。";
    status.className = "sync-status";
    updateSyncBadge();
    toast("令牌已清除");
  }

  /* ---------------- 启动 ---------------- */

  async function init() {
    $("#heroDate").textContent = dateLine();
    bindEvents();
    var urlClass = Number(new URLSearchParams(location.search).get("class") || 0);
    if (urlClass >= 1 && urlClass <= CLASS_COUNT) currentClass = urlClass;
    var savedClass = Number(localStorage.getItem(CLASS_VIEW_KEY) || 0);
    if (urlClass < 1 && savedClass >= 1 && savedClass <= CLASS_COUNT) currentClass = savedClass;
    var boundClass = (CLOUD && CLOUD.getEditorClass) ? CLOUD.getEditorClass() : "";
    if (urlClass < 1 && boundClass && boundClass !== "all" && /^[0-9]+$/.test(boundClass)) {
      currentClass = Number(boundClass);
    }
    loadClassState(currentClass);
    if (location.hash.indexOf("#/hot/") === 0) {
      directDetail = true;
      handleRoute();
    }

    // 云端：云端有数据就以云端为准；云端还没有数据且有令牌，就把本机内容推上去初始化
    var bootClass = currentClass;
    var remote = await loadRemote();
    if (bootClass !== currentClass) {
      // 加载期间用户已经切到别的班，丢弃这次结果
      updateSyncBadge();
    } else if (remote) {
      var remoteTime = new Date(remote.state.updatedAt || 0).getTime();
      var localTime = new Date(state.updatedAt || 0).getTime();
      var changed = remote.sha ? (remote.sha !== remoteSha) : (remoteTime >= localTime);
      if (isDirty() && canWriteCloud()) {
        if (changed) mergeWithRemote(remote);
        else scheduleRemoteSave("同步本机未上传的改动");
      } else if (changed) {
        applyRemote(remote);
        render();
        if (currentDetailId && detailPageOpen()) {
          if (findItem(currentDetailId)) renderDetail(currentDetailId);
          else closeDetail();
        }
        if (directDetail && location.hash.indexOf("#/hot/") === 0) handleRoute();
      }
    } else if (canWriteCloud()) {
      scheduleRemoteSave("初始化云端榜单");
    }
    bootRemoteDone = true;
    // 令牌权限自检：自动识别编辑令牌属于哪个班，并自动切到该班
    if (cloudReady() && CLOUD.hasToken()) {
      CLOUD.verifyToken().then(function (result) {
        if (!result.ok) {
          lastSyncError = result.message;
          updateSyncBadge();
          return;
        }
        var classes = result.classes || [];
        var isAll = classes.length >= CLASS_COUNT;
        if (result.canWrite && classes.length && CLOUD.setEditorClass) {
          CLOUD.setEditorClass(isAll ? "all" : classes.join(","));
        } else if (CLOUD.setEditorClass) {
          CLOUD.setEditorClass("");
        }
        if (result.canWrite && !isAll && classes.length === 1 && !urlClass && !classManuallySelected && Number(classes[0]) !== Number(currentClass)) {
          loadClassState(classes[0], { silent: true });
          loadRemote().then(function (remote) {
            if (remote) { applyRemote(remote); render(); }
            if (directDetail && location.hash.indexOf("#/hot/") === 0) handleRoute();
            updateSyncBadge();
          }).catch(function () { updateSyncBadge(); });
        } else {
          updateSyncBadge();
        }
      }).catch(function () { /* 网络问题时保持现状 */ });
    }
    updateSyncBadge();

    if (!state.items.length) toast("还没有热搜，点右上角编辑按钮添加第一条吧");
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
