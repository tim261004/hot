/* 高一二班热搜榜 · 云端同步层
   思路：GitHub 仓库本身就是数据库。
   - 读：raw.githubusercontent.com（公开、免令牌、秒级生效）
   - 写：GitHub Contents API（需要令牌，只保存在本机浏览器里，不进仓库）
   - 图片：同样写进仓库的 data/uploads/，用 raw 链接引用 */
(function () {
  "use strict";

  var CFG = window.GY2_CONFIG || {};
  var TOKEN_KEY = "gy2-gh-token";
  var API = "https://api.github.com";
  var RAW = "https://raw.githubusercontent.com";

  function configured() {
    return !!(CFG.owner && CFG.repo && CFG.dataBranch && CFG.dataPath);
  }

  function rawUrl(path) {
    return RAW + "/" + CFG.owner + "/" + CFG.repo + "/" + CFG.dataBranch + "/" + path;
  }

  function apiUrl(path) {
    return API + "/repos/" + CFG.owner + "/" + CFG.repo + "/contents/" + path;
  }

  /* ---------- 令牌 ---------- */

  function getToken() {
    try { return localStorage.getItem(TOKEN_KEY) || ""; } catch (e) { return ""; }
  }

  function setToken(value) {
    try {
      if (value) localStorage.setItem(TOKEN_KEY, value.trim());
      else localStorage.removeItem(TOKEN_KEY);
      return true;
    } catch (e) { return false; }
  }

  function authHeaders() {
    var headers = {
      Accept: "application/vnd.github+json",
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

  /* ---------- 读 ---------- */

  /* 返回 { state, sha }；文件还不存在时返回 null */
  async function fetchState() {
    if (!configured()) return null;

    // 1) 公开 raw 通道：免令牌、不占 API 配额
    try {
      var rawResponse = await fetch(rawUrl(CFG.dataPath) + "?t=" + Date.now(), { cache: "no-store" });
      if (rawResponse.ok) {
        var rawState = await rawResponse.json();
        if (rawState && Array.isArray(rawState.items)) {
          return { state: rawState, sha: "" };
        }
      }
      if (rawResponse.status === 404) return null;
    } catch (e) { /* 落到 API 通道 */ }

    // 2) API 通道：能拿到 sha（写入时做冲突检测要用）
    var response = await fetch(apiUrl(CFG.dataPath) + "?ref=" + encodeURIComponent(CFG.dataBranch), {
      headers: authHeaders(),
      cache: "no-store"
    });
    if (response.status === 404) return null;
    if (!response.ok) throw await parseError(response);
    var data = await response.json();
    if (!data || !data.content) return null;
    var state = JSON.parse(decodeBase64(data.content));
    return { state: state, sha: data.sha || "" };
  }

  /* ---------- 写 ---------- */

  /* 需要令牌。冲突（409）时自动重试一次，以本机内容为准 */
  async function saveState(state, message, knownSha) {
    var token = getToken();
    if (!token) throw new Error("尚未填写 GitHub 令牌，无法同步到云端");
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
      // 别人抢先提交了：重新取 sha 再写一次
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
    if (!response.ok) throw await parseError(response);
    var result = await response.json();
    return { sha: (result.content && result.content.sha) || "" };
  }

  /* ---------- 图片 ---------- */

  async function uploadImage(dataUrl, name) {
    var token = getToken();
    if (!token) throw new Error("尚未填写 GitHub 令牌");
    var match = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(String(dataUrl || ""));
    if (!match) throw new Error("图片格式不支持");

    var ext = { "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" }[match[1].toLowerCase()] || "jpg";
    var safeName = String(name || "image").replace(/\.[^.]*$/, "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "image";
    var path = (CFG.uploadDir || "data/uploads") + "/" + Date.now().toString(36) + "-" + safeName + "." + ext;

    var response = await fetch(apiUrl(path), {
      method: "PUT",
      headers: Object.assign(authHeaders(), { "Content-Type": "application/json" }),
      body: JSON.stringify({
        message: "上传热搜图片 " + safeName,
        content: match[2],
        branch: CFG.dataBranch
      })
    });
    if (!response.ok) throw await parseError(response);
    return rawUrl(path);
  }

  /* ---------- 令牌自检 ---------- */

  async function verifyToken() {
    var token = getToken();
    if (!token) return { ok: false, message: "还没有令牌" };
    var response = await fetch(API + "/user", { headers: authHeaders(), cache: "no-store" });
    if (!response.ok) {
      var error = await parseError(response);
      return { ok: false, message: "令牌无效：" + error.message };
    }
    var user = await response.json();
    var repoResponse = await fetch(API + "/repos/" + CFG.owner + "/" + CFG.repo, { headers: authHeaders(), cache: "no-store" });
    if (!repoResponse.ok) {
      return { ok: false, message: "令牌有效（" + user.login + "），但访问不到仓库 " + CFG.owner + "/" + CFG.repo };
    }
    var repo = await repoResponse.json();
    var canWrite = !!(repo.permissions && (repo.permissions.push || repo.permissions.admin || repo.permissions.maintain));
    return { ok: true, login: user.login, canWrite: canWrite, message: canWrite ? "已连接：" + user.login + "（可编辑）" : "已连接：" + user.login + "，但没有写入权限" };
  }

  window.GY2Cloud = {
    configured: configured,
    getToken: getToken,
    setToken: setToken,
    hasToken: function () { return !!getToken(); },
    fetchState: fetchState,
    saveState: saveState,
    uploadImage: uploadImage,
    verifyToken: verifyToken,
    repoLabel: function () { return CFG.owner + "/" + CFG.repo; }
  };
})();
