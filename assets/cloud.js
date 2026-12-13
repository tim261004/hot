/* 高一二班热搜榜 · 全校版私有云同步层
   每个班一个独立的私有仓库：data1 ~ data25，让每个班能单独生成令牌（权限硬隔离）。
   - 读：GitHub Contents API（只读令牌 或 编辑令牌）
   - 写：GitHub Contents API 提交（编辑令牌需要 Contents 读写权限）
   - 图片：同样用 API 拉取，在本机换成临时 blob 地址显示，页面上不暴露仓库地址
   - 令牌只保存在每台设备自己的 localStorage 里，永远不会写进仓库
   - 只读令牌（看全校）与编辑令牌（改本班）可以分别填写 */
(function () {
  "use strict";

  var CFG = window.GY2_CONFIG || {};
  var TOKEN_KEY = "gy2-gh-token";            // 编辑令牌
  var READ_TOKEN_KEY = "gy2-gh-read-token";  // 只读令牌（可选）
  var WRITE_KEY = "gy2-gh-canwrite";
  var EDITOR_CLASS_KEY = "gy2-gh-editor-class";
  var API = "https://api.github.com";

  var activeClass = (CFG.classes && CFG.classes.defaultClass) || 1;
  var mediaCache = {};   // 仓库路径 -> blob: 临时地址
  var mediaPending = {}; // 仓库路径 -> 正在拉取的 Promise

  function classConfig() { return CFG.classes || {}; }

  function configured() {
    return !!(CFG.owner && CFG.dataBranch && classConfig().count);
  }

  function classCount() { return Number(classConfig().count) || 25; }

  function repoPrefix() { return String(classConfig().repoPrefix || "data"); }

  function repoFor(classId) {
    var id = Math.max(1, Math.min(classCount(), Number(classId) || 1));
    return repoPrefix() + id;
  }

  function dataPath() {
    return String(classConfig().dataPath || "hotlist.json").replace(/^\/+/, "");
  }

  function setActiveClass(id) {
    activeClass = Math.max(1, Math.min(classCount(), Number(id) || 1));
  }

  function getActiveClass() { return activeClass; }

  function encodePath(path) {
    return String(path || "").split("/").filter(function (part) { return part !== ""; })
      .map(encodeURIComponent).join("/");
  }

  function contentsUrl(classId, path) {
    return API + "/repos/" + CFG.owner + "/" + repoFor(classId) + "/contents/" + encodePath(path);
  }

  function repoApi(classId, path) {
    return API + "/repos/" + CFG.owner + "/" + repoFor(classId) + "/" + String(path || "").replace(/^\/+/, "");
  }

  function repoLabel() { return repoPrefix() + "1 ~ " + repoPrefix() + classCount(); }

  /* ---------- 令牌（只在本机） ---------- */

  function getWriteToken() {
    try { return localStorage.getItem(TOKEN_KEY) || ""; } catch (e) { return ""; }
  }

  function getReadToken() {
    var read = "";
    try { read = localStorage.getItem(READ_TOKEN_KEY) || ""; } catch (e) { /* ignore */ }
    return read || getWriteToken();
  }

  function setWriteToken(value) {
    try {
      if (value) {
        localStorage.setItem(TOKEN_KEY, value.trim());
        localStorage.removeItem(READ_TOKEN_KEY);
        localStorage.removeItem(WRITE_KEY);
      } else {
        localStorage.removeItem(TOKEN_KEY);
        localStorage.removeItem(WRITE_KEY);
      }
      return true;
    } catch (e) { return false; }
  }

  function setReadToken(value) {
    try {
      if (value) localStorage.setItem(READ_TOKEN_KEY, value.trim());
      else localStorage.removeItem(READ_TOKEN_KEY);
      return true;
    } catch (e) { return false; }
  }

  function clearTokens() {
    try {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(READ_TOKEN_KEY);
      localStorage.removeItem(WRITE_KEY);
    } catch (e) { /* ignore */ }
  }

  function hasWriteToken() { return !!getWriteToken(); }
  function hasToken() { return !!getReadToken(); }

  function canWrite() {
    try { return localStorage.getItem(WRITE_KEY) === "1"; } catch (e) { return false; }
  }

  function setCanWrite(value) {
    try { localStorage.setItem(WRITE_KEY, value ? "1" : "0"); } catch (e) { /* ignore */ }
  }

  /* 这台设备的编辑令牌负责哪个班："" = 未设置，"all" = 全部班级，数字 = 某班 */
  function getEditorClass() {
    try { return localStorage.getItem(EDITOR_CLASS_KEY) || ""; } catch (e) { return ""; }
  }

  function setEditorClass(value) {
    try {
      if (value) localStorage.setItem(EDITOR_CLASS_KEY, String(value));
      else localStorage.removeItem(EDITOR_CLASS_KEY);
    } catch (e) { /* ignore */ }
  }

  function fetchWithTimeout(url, options, ms) {
    var controller = (typeof AbortController !== "undefined") ? new AbortController() : null;
    var opts = Object.assign({}, options || {});
    var timer = setTimeout(function () { if (controller) controller.abort(); }, ms || 8000);
    if (controller) opts.signal = controller.signal;
    return fetch(url, opts).then(function (response) {
      clearTimeout(timer);
      return response;
    }, function (error) {
      clearTimeout(timer);
      throw error;
    });
  }

  function authHeaders(token, accept) {
    var headers = {
      Accept: accept || "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28"
    };
    if (token) headers.Authorization = "Bearer " + token;
    return headers;
  }

  /* ---------- base64 <-> 文本 ---------- */

  function encodeBase64(text) {
    var bytes = new TextEncoder().encode(text);
    var binary = "";
    for (var i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
  }

  function decodeBase64(b64) {
    var binary = atob(String(b64 || "").replace(/\s/g, ""));
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder("utf-8").decode(bytes);
  }

  function parseError(response) {
    return response.text().then(function (text) {
      var message = "HTTP " + response.status;
      try {
        var data = JSON.parse(text);
        if (data && data.message) message = data.message;
      } catch (e) { /* 保留默认信息 */ }
      var error = new Error(message);
      error.status = response.status;
      return error;
    });
  }

  function friendlyError(error) {
    if (error.status === 401) return "令牌无效或已过期，请重新粘贴";
    if (error.status === 403) return "令牌权限不足（可能只有只读权限）";
    if (error.status === 404) return "这个班的私有仓库还没建好，或令牌没有该班权限";
    return error.message;
  }

  /* ---------- 图片：各班私有仓库 -> 本机 blob ---------- */

  function guessType(path) {
    var ext = String(path || "").split(".").pop().toLowerCase();
    return {
      jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png",
      webp: "image/webp", gif: "image/gif", svg: "image/svg+xml"
    }[ext] || "application/octet-stream";
  }

  function uploadPrefix() {
    return String(CFG.uploadDir || "uploads").replace(/\/+$/, "") + "/";
  }

  function isRepoMedia(path) {
    return String(path || "").indexOf(uploadPrefix()) === 0;
  }

  /* 给渲染层用：命中私有图片返回 blob 地址（还没拉到时返回空串），不是私有图片返回 null */
  function mediaUrl(path) {
    if (!isRepoMedia(path)) return null;
    return mediaCache[path] || "";
  }

  function loadMedia(path, classId) {
    if (mediaCache[path]) return Promise.resolve(mediaCache[path]);
    if (mediaPending[path]) return mediaPending[path];
    var token = getReadToken();
    var promise = fetch(contentsUrl(classId, path) + "?ref=" + encodeURIComponent(CFG.dataBranch), {
      headers: authHeaders(token, "application/vnd.github.raw"),
      cache: "no-store"
    }).then(function (response) {
      if (!response.ok) throw new Error("图片读取失败 HTTP " + response.status);
      return response.arrayBuffer();
    }).then(function (buffer) {
      var url = URL.createObjectURL(new Blob([buffer], { type: guessType(path) }));
      mediaCache[path] = url;
      return url;
    }).then(function (url) {
      delete mediaPending[path];
      return url;
    }, function (error) {
      delete mediaPending[path];
      throw error;
    });
    mediaPending[path] = promise;
    return promise;
  }

  function collectMedia(state) {
    var paths = [];
    var seen = {};
    ((state && state.items) || []).forEach(function (item) {
      (item.content || []).forEach(function (block) {
        if (block && block.type === "image" && isRepoMedia(block.src) && !seen[block.src]) {
          seen[block.src] = true;
          paths.push(block.src);
        }
      });
    });
    return paths;
  }

  async function prefetchMedia(state) {
    var wanted = collectMedia(state);
    var wantedSet = {};
    wanted.forEach(function (path) { wantedSet[path] = true; });
    Object.keys(mediaCache).forEach(function (path) {
      if (!wantedSet[path]) {
        try { URL.revokeObjectURL(mediaCache[path]); } catch (e) { /* ignore */ }
        delete mediaCache[path];
      }
    });
    await Promise.all(wanted.map(function (path) {
      return loadMedia(path, activeClass).catch(function () { return ""; });
    }));
  }

  /* ---------- 读 ---------- */

  async function fetchState(classId) {
    if (!configured()) return null;
    var token = getReadToken();
    if (!token) return null; // 私有仓库没有令牌读不到
    setActiveClass(classId);

    var response = await fetch(contentsUrl(classId, dataPath()) + "?ref=" + encodeURIComponent(CFG.dataBranch), {
      headers: authHeaders(token),
      cache: "no-store"
    });
    if (response.status === 404) return null;
    if (!response.ok) throw await parseError(response);
    var meta = await response.json();
    if (!meta || !meta.sha) return null;

    var text = "";
    if (meta.content) {
      text = decodeBase64(meta.content);
    } else {
      var rawResponse = await fetch(contentsUrl(classId, dataPath()) + "?ref=" + encodeURIComponent(CFG.dataBranch), {
        headers: authHeaders(token, "application/vnd.github.raw"),
        cache: "no-store"
      });
      if (!rawResponse.ok) throw await parseError(rawResponse);
      text = await rawResponse.text();
    }

    var state = JSON.parse(text);
    await prefetchMedia(state);
    return { state: state, sha: meta.sha || "" };
  }

  /* ---------- 写 ---------- */

  async function saveState(state, message, knownSha, classId) {
    var token = getWriteToken();
    if (!token) throw new Error("还没有填编辑令牌，改动只保存在本机");
    if (!configured()) throw new Error("config.js 里的配置还没填");
    var path = dataPath();

    var sha = knownSha || "";
    if (!sha) {
      var current = await fetch(contentsUrl(classId, path) + "?ref=" + encodeURIComponent(CFG.dataBranch), {
        headers: authHeaders(token),
        cache: "no-store"
      });
      if (current.ok) {
        var info = await current.json();
        sha = info.sha || "";
      } else if (current.status !== 404) {
        throw await parseError(current);
      }
    }

    var body = {
      message: message || "更新热搜榜",
      content: encodeBase64(JSON.stringify(state)),
      branch: CFG.dataBranch
    };
    if (sha) body.sha = sha;

    var response = await fetch(contentsUrl(classId, path), {
      method: "PUT",
      headers: Object.assign(authHeaders(token), { "Content-Type": "application/json" }),
      body: JSON.stringify(body)
    });
    if (response.status === 409 || response.status === 422) {
      var retry = await fetch(contentsUrl(classId, path) + "?ref=" + encodeURIComponent(CFG.dataBranch), {
        headers: authHeaders(token),
        cache: "no-store"
      });
      if (!retry.ok) throw await parseError(retry);
      var retryInfo = await retry.json();
      body.sha = retryInfo.sha;
      response = await fetch(contentsUrl(classId, path), {
        method: "PUT",
        headers: Object.assign(authHeaders(token), { "Content-Type": "application/json" }),
        body: JSON.stringify(body)
      });
    }
    if (!response.ok) {
      if (response.status === 403) setCanWrite(false);
      var error = await parseError(response);
      error.message = friendlyError(error);
      throw error;
    }
    var result = await response.json();
    return { sha: (result.content && result.content.sha) || "" };
  }

  /* ---------- 图片上传 ---------- */

  async function uploadImage(dataUrl, name, classId) {
    var token = getWriteToken();
    if (!token) throw new Error("尚未填写编辑令牌");
    var match = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(String(dataUrl || ""));
    if (!match) throw new Error("图片格式不支持");

    var ext = { "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" }[match[1].toLowerCase()] || "jpg";
    var safeName = String(name || "image").replace(/\.[^.]*$/, "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "image";
    var cls = Math.max(1, Math.min(classCount(), Number(classId) || 1));
    var path = uploadPrefix() + "c" + (cls < 10 ? "0" : "") + cls + "-" + Date.now().toString(36) + "-" + safeName + "." + ext;

    var response = await fetch(contentsUrl(cls, path), {
      method: "PUT",
      headers: Object.assign(authHeaders(token), { "Content-Type": "application/json" }),
      body: JSON.stringify({
        message: "上传热搜图片 " + safeName,
        content: match[2],
        branch: CFG.dataBranch
      })
    });
    if (!response.ok) {
      if (response.status === 403) setCanWrite(false);
      var error = await parseError(response);
      error.message = friendlyError(error);
      throw error;
    }

    try {
      var binary = atob(match[2]);
      var bytes = new Uint8Array(binary.length);
      for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      mediaCache[path] = URL.createObjectURL(new Blob([bytes], { type: match[1].toLowerCase() }));
    } catch (e) { /* 渲染时再按需拉取 */ }

    return path;
  }

  /* ---------- 写权限探测 ---------- */

  /* GitHub 返回的 repo.permissions 是「账号」的权限，不是「令牌」的权限，
     只读令牌也会显示 push=true，所以必须实际写一次。
     用 Git Data API 建一个悬空 blob：不产生提交、不改变仓库内容，写权限不足会返回 403。 */
  async function probeWritePermission(classId, token) {
    try {
      var response = await fetchWithTimeout(repoApi(classId, "git/blobs"), {
        method: "POST",
        headers: Object.assign(authHeaders(token), { "Content-Type": "application/json" }),
        body: JSON.stringify({ content: "gy2 write permission probe", encoding: "utf-8" })
      }, 8000);
      if (response.status === 201) return true;
      if (response.status === 403 || response.status === 404 || response.status === 401) return false;
      return null;
    } catch (e) {
      return null;
    }
  }

  /* ---------- 令牌自检 ---------- */

  async function verifyToken() {
    var readToken = getReadToken();
    var writeToken = getWriteToken();
    if (!readToken && !writeToken) return { ok: false, canWrite: false, classes: [], message: "还没有粘贴令牌" };

    async function userOf(token) {
      var response = await fetchWithTimeout(API + "/user", { headers: authHeaders(token), cache: "no-store" }, 8000);
      if (!response.ok) {
        var error = await parseError(response);
        return { ok: false, message: friendlyError(error) };
      }
      var user = await response.json();
      return { ok: true, login: user.login };
    }

    var login = "";
    if (writeToken) {
      var w = await userOf(writeToken);
      if (!w.ok) return { ok: false, canWrite: false, classes: [], message: "编辑令牌无效：" + w.message };
      login = w.login;
    }
    if (readToken && readToken !== writeToken) {
      var r = await userOf(readToken);
      if (!r.ok) return { ok: false, canWrite: false, classes: [], message: "只读令牌无效：" + r.message };
      if (!login) login = r.login;
    }

    var classes = [];
    var writable = false;
    if (writeToken) {
      // 自动探测这个编辑令牌能访问哪些班的私有仓库（班级隔离的关键）
      var results = await Promise.all(Array.from({ length: classCount() }, function (_, idx) {
        var id = idx + 1;
        return fetchWithTimeout(API + "/repos/" + CFG.owner + "/" + repoFor(id), {
          headers: authHeaders(writeToken), cache: "no-store"
        }, 8000).then(function (resp) { return resp.ok ? id : 0; }).catch(function () { return 0; });
      }));
      classes = results.filter(function (id) { return id > 0; });
      if (classes.length) {
        var probe = await probeWritePermission(classes[0], writeToken);
        writable = probe === true;
        if (probe === null) writable = canWrite();
      }
    }
    setCanWrite(writable);

    var scopeText = !classes.length
      ? "没有可用的班级仓库"
      : (classes.length >= classCount() ? "全部班级" : classes.map(function (id) { return "高一" + id + "班"; }).join("、"));
    return {
      ok: true,
      login: login,
      canWrite: writable,
      canRead: !!readToken,
      classes: classes,
      message: "已连接：" + login + "（" + (writable ? "可编辑" : "只读") + scopeText + "）"
    };
  }

  window.GY2Cloud = {
    configured: configured,
    classCount: classCount,
    repoFor: repoFor,
    repoLabel: repoLabel,
    setActiveClass: setActiveClass,
    getActiveClass: getActiveClass,
    getToken: getWriteToken,
    setToken: setWriteToken,
    getWriteToken: getWriteToken,
    getReadToken: getReadToken,
    setReadToken: setReadToken,
    clearTokens: clearTokens,
    hasToken: hasToken,
    hasWriteToken: hasWriteToken,
    canWrite: canWrite,
    fetchState: fetchState,
    saveState: saveState,
    uploadImage: uploadImage,
    verifyToken: verifyToken,
    mediaUrl: mediaUrl,
    getEditorClass: getEditorClass,
    setEditorClass: setEditorClass
  };
})();
