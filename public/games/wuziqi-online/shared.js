/* 联机五子棋大厅 / 房间页共用的小工具（无依赖，全局挂到 window.WZQ） */
(function () {
  'use strict';

  var WZQ = {};

  /* ---------------- 坐标 / 角色 / 时间 ---------------- */

  // 与后端 coordLabel 一致：列 A~O，行 1~15（最上面一行是 1），例如 H8
  WZQ.coordLabel = function (r, c) {
    return String.fromCharCode(65 + Number(c)) + (Number(r) + 1);
  };

  WZQ.roleLabel = function (role) {
    if (role === 'black') return '黑方';
    if (role === 'white') return '白方';
    return '观战';
  };

  WZQ.roleShort = function (role) {
    if (role === 'black') return '黑';
    if (role === 'white') return '白';
    return '观';
  };

  WZQ.pad2 = function (n) {
    return n < 10 ? '0' + n : '' + n;
  };

  // HH:MM（本地时间）
  WZQ.formatTime = function (ts) {
    var d = new Date(Number(ts) || Date.now());
    return WZQ.pad2(d.getHours()) + ':' + WZQ.pad2(d.getMinutes());
  };

  // 秒数 → "SS 秒" / "M:SS"
  WZQ.formatRemain = function (ms) {
    var s = Math.max(0, Math.ceil(ms / 1000));
    if (s >= 60) return Math.floor(s / 60) + ' 分 ' + (s % 60) + ' 秒';
    return s + ' 秒';
  };

  WZQ.copyText = function (text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(function () { return true; }, function () {
        return fallbackCopy(text);
      });
    }
    return Promise.resolve(fallbackCopy(text));
  };

  function fallbackCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e) {
      return false;
    }
  }

  /* ---------------- 头像（懒加载大图并缓存） ---------------- */

  var avatarCache = new Map();   // userId -> dataUrl | null
  var avatarPending = new Map(); // userId -> Promise

  function isImageAvatar(v) {
    return typeof v === 'string' && v.indexOf('data:image/') === 0;
  }

  function fetchAvatar(userId) {
    var id = Number(userId);
    if (!id) return Promise.resolve(null);
    if (avatarCache.has(id)) return Promise.resolve(avatarCache.get(id));
    if (avatarPending.has(id)) return avatarPending.get(id);
    var p = fetch('/api/user/' + encodeURIComponent(id), { cache: 'no-store', credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        var av = data && data.ok && data.user ? data.user.avatar : '';
        var url = isImageAvatar(av) ? av : null;
        avatarCache.set(id, url);
        avatarPending.delete(id);
        return url;
      })
      .catch(function () {
        avatarPending.delete(id);
        return null;
      });
    avatarPending.set(id, p);
    return p;
  }

  function setAvatarImage(el, url, alt) {
    var img = document.createElement('img');
    img.src = url;
    img.alt = alt || '';
    img.draggable = false;
    el.textContent = '';
    el.appendChild(img);
  }

  // 把玩家头像画进 el：emoji / 默认 👤 直接显示；图片头像按需加载 /api/user/:id
  // p: { id, avatar, hasImg }
  WZQ.renderAvatar = function (el, p) {
    if (!el) return;
    p = p || {};
    var token = (p.id || '') + ':' + (p.hasImg ? '1' : '0') + ':' + (p.avatar || '');
    el.dataset.avatarToken = token;
    if (isImageAvatar(p.avatar)) {
      setAvatarImage(el, p.avatar, p.nickname || '');
      return;
    }
    el.textContent = p.avatar || '👤';
    if (p.hasImg && p.id) {
      fetchAvatar(p.id).then(function (url) {
        if (!url) return;
        if (el.dataset.avatarToken !== token) return;
        setAvatarImage(el, url, p.nickname || '');
      });
    }
  };

  /* ---------------- DOM 小工具 ---------------- */

  WZQ.el = function (tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  };

  WZQ.clamp = function (v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  };

  window.WZQ = WZQ;
})();
