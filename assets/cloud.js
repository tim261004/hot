/* 高一二班热搜榜 · 私有云同步层
   数据放在「私有仓库」里，GitHub 的 raw 公开链接读不到，必须带令牌走 API：
   - 读：GitHub Contents API（Authorization: Bearer 令牌）
   - 写：GitHub Contents API 提交（令牌需要 Contents 读写权限）
   - 图片：同样用 API 拉取，在本机换成临时 blob 地址显示，页面上不会暴露仓库地址
   - 令牌只保存在每台设备自己的 localStorage 里，永远不会写进仓库 */
(function () {
  "use strict";

  var CFG = window.GY2_CONFIG || {};
  var TOKEN_KEY = "gy2-gh-token";
  var WRITE_KEY = "gy2-gh-canwrite";
  var API = "https://api.github.com";

  var mediaCache = {};   // 仓库路径 -> blob: 临时地址
  var mediaPending = {}; // 仓库路径 -> 正在拉取的 Promise

  function configured() {
    return !!(CFG.owner && CFG.dataRepo && CFG.dataBranch && CFG.dataPath);
  }

  function encodePath(path) {
    return String(path || "").split("/").filter(function (part) { return part !== ""; })
      .map(encodeURIComponent).join("/");
  }

  function apiUrl(path) {
    return API + "/repos/" + CFG.owner + "/" + CFG.dataRepo + "/contents/" + encodePath(path);
  }

  function repoApi(path) {
    return API + "/repos/" + CFG.owner + "/" + CFG.dataRepo + "/" + String(path || "").replace(/^\/+/, "");
  }

  /* ---------- 令牌（只在本机） ---------- */

  function getToken() {
    try { return localStorage.getItem(TOKEN_KEY) || ""; } catch (e) { return ""; }
  }

  function setToken(value) {
    try {
      if (value) {
        localStorage.setItem(TOKEN_KEY, value.trim());
        localStorage.removeItem(WRITE_KEY); // 新令牌权限未知，等验证后写回
      } else {
        localStorage.removeItem(TOKEN_KEY);
        localStorage.removeItem(WRITE_KEY);
      }
      return true;
    } catch (e) { return false; }
  }

  function hasToken() { return !!getToken(); }

  /* 上次验证的写权限；没验证过一律按只读处理，验证通过后才放开编辑 */
  function canWrite() {
    try { return localStorage.getItem(WRITE_KEY) === "1"; } catch (e) { return false; }
  }

  function setCanWrite(value) {
    try { localStorage.setItem(WRITE_KEY, value ? "1" : "0"); } catch (e) { /* ignore */ }
  }

  function authHeaders(accept) {
    var headers = {
      Accept: accept || "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28"
    };
    var token = getToken();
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
    if (error.status === 404) return "数据仓库或文件不存在：" + ownerRepo();
    return error.message;
  }

  function ownerRepo() { return CFG.owner + "/" + CFG.dataRepo; }

  /* ---------- 图片：私有仓库 -> 本机 blob ---------- */

  function guessType(path) {
    var ext = String(path || "").split(".").pop().toLowerCase();
    return {
      jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png",
      webp: "image/webp", gif: "image/gif", svg: "image/svg+xml"
    }[ext] || "application/octet-stream";
  }

  function uploadPrefix() {
    return String(CFG.uploadDir || "data/uploads").replace(/\/+$/, "") + "/";
  }

  /* 是否是保存在私有仓库里的图片路径；不是则返回 false */
  function isRepoMedia(path) {
    return String(path || "").indexOf(uploadPrefix()) === 0;
  }

  /* 给渲染层用：命中私有图片返回 blob 地址（还没拉到时返回空串），不是私有图片返回 null */
  function mediaUrl(path) {
    if (!isRepoMedia(path)) return null;
    return mediaCache[path] || "";
  }

  function loadMedia(path) {
    if (mediaCache[path]) return Promise.resolve(mediaCache[path]);
    if (mediaPending[path]) return mediaPending[path];
    var promise = fetch(apiUrl(path) + "?ref=" + encodeURIComponent(CFG.dataBranch), {
      headers: authHeaders("application/vnd.github.raw"),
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

  /* 加载数据后先把所有私有图片拉下来，渲染时就能直接显示 */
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
      return loadMedia(path).catch(function () { return ""; });
    }));
  }

  /* ---------- 读 ---------- */

  async function fetchState() {
    if (!configured()) return null;
    // 私有仓库没有令牌是读不到的，交给上层走本机缓存
    if (!hasToken()) return null;

    var response = await fetch(apiUrl(CFG.dataPath) + "?ref=" + encodeURIComponent(CFG.dataBranch), {
      headers: authHeaders(),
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
      // 文件大于 1MB 时 Contents API 不返回内容，改用 raw 媒体类型拉取
      var rawResponse = await fetch(apiUrl(CFG.dataPath) + "?ref=" + encodeURIComponent(CFG.dataBranch), {
        headers: authHeaders("application/vnd.github.raw"),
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

  /* 需要令牌。文件被别的设备抢先更新（409）时自动重试一次 */
  async function saveState(state, message, knownSha) {
    var token = getToken();
    if (!token) throw new Error("还没有填 GitHub 令牌，改动只保存在本机");
    if (!configured()) throw new Error("config.js 里的仓库信息还没填");

    var sha = knownSha || "";
    if (!sha) {
      var current = await fetch(apiUrl(CFG.dataPath) + "?ref=" + encodeURIComponent(CFG.dataBranch), {
        headers: authHeaders(),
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

    var response = await fetch(apiUrl(CFG.dataPath), {
      method: "PUT",
      headers: Object.assign(authHeaders(), { "Content-Type": "application/json" }),
      body: JSON.stringify(body)
    });
    if (response.status === 409 || response.status === 422) {
      var retry = await fetch(apiUrl(CFG.dataPath) + "?ref=" + encodeURIComponent(CFG.dataBranch), {
        headers: authHeaders(),
        cache: "no-store"
      });
      if (!retry.ok) throw await parseError(retry);
      var retryInfo = await retry.json();
      body.sha = retryInfo.sha;
      response = await fetch(apiUrl(CFG.dataPath), {
        method: "PUT",
        headers: Object.assign(authHeaders(), { "Content-Type": "application/json" }),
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

  async function uploadImage(dataUrl, name) {
    var token = getToken();
    if (!token) throw new Error("尚未填写 GitHub 令牌");
    var match = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(String(dataUrl || ""));
    if (!match) throw new Error("图片格式不支持");

    var ext = { "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" }[match[1].toLowerCase()] || "jpg";
    var safeName = String(name || "image").replace(/\.[^.]*$/, "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "image";
    var path = uploadPrefix() + Date.now().toString(36) + "-" + safeName + "." + ext;

    var response = await fetch(apiUrl(path), {
      method: "PUT",
      headers: Object.assign(authHeaders(), { "Content-Type": "application/json" }),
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

    // 已经在本机有数据，直接缓存 blob，省一次拉取
    try {
      var binary = atob(match[2]);
      var bytes = new Uint8Array(binary.length);
      for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      mediaCache[path] = URL.createObjectURL(new Blob([bytes], { type: match[1].toLowerCase() }));
    } catch (e) { /* 渲染时再按需拉取 */ }

    return path;
  }

  /* 探测令牌是否真的有写权限。
     注意：GitHub 返回的 repo.permissions 是「这个账号」的权限，不是「这个令牌」的权限，
     只读令牌也会显示 push=true，所以必须实际写一次。
     用 Git Data API 建一个悬空 blob：不产生提交、不改变仓库内容，写权限不足会返回 403。 */
  async function probeWritePermission() {
    try {
      var response = await fetch(repoApi("git/blobs"), {
        method: "POST",
        headers: Object.assign(authHeaders(), { "Content-Type": "application/json" }),
        body: JSON.stringify({ content: "gy2 write permission probe", encoding: "utf-8" })
      });
      if (response.status === 201) return true;
      if (response.status === 403 || response.status === 404) return false;
      if (response.status === 401) return false;
      return null;
    } catch (e) {
      return null;
    }
  }

  /* ---------- 令牌自检 ---------- */

  async function verifyToken() {
    var token = getToken();
    if (!token) return { ok: false, canWrite: false, message: "还没有令牌" };
    var response = await fetch(API + "/user", { headers: authHeaders(), cache: "no-store" });
    if (!response.ok) {
      var error = await parseError(response);
      return { ok: false, canWrite: false, message: "令牌无效：" + friendlyError(error) };
    }
    var user = await response.json();
    var repoResponse = await fetch(API + "/repos/" + ownerRepo(), { headers: authHeaders(), cache: "no-store" });
    if (!repoResponse.ok) {
      var repoError = await parseError(repoResponse);
      if (repoError.status === 404) {
        return { ok: false, canWrite: false, message: "令牌有效（" + user.login + "），但没有数据仓库 " + ownerRepo() + " 的访问权限" };
      }
      return { ok: false, canWrite: false, message: "令牌有效（" + user.login + "），但读取仓库失败：" + friendlyError(repoError) };
    }
    var repo = await repoResponse.json();
    var writable = await probeWritePermission();
    if (writable === null) {
      // 探测失败（网络问题）时退回账号权限判断，避免误判成只读
      writable = !!(repo.permissions && (repo.permissions.push || repo.permissions.admin || repo.permissions.maintain));
    }
    setCanWrite(writable);
    return {
      ok: true,
      login: user.login,
      canWrite: writable,
      message: writable
        ? "已连接：" + user.login + "（可编辑并同步）"
        : "已连接：" + user.login + "（只读：能看榜单，不能修改）"
    };
  }

  window.GY2Cloud = {
    configured: configured,
    getToken: getToken,
    setToken: setToken,
    hasToken: hasToken,
    canWrite: canWrite,
    fetchState: fetchState,
    saveState: saveState,
    uploadImage: uploadImage,
    verifyToken: verifyToken,
    mediaUrl: mediaUrl,
    repoLabel: ownerRepo
  };
})();
