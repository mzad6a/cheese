/* 联机五子棋房间页逻辑（同源 WebSocket → Pages Function → 房间 Durable Object） */
(function () {
  'use strict';

  var WZQ = window.WZQ;
  if (!WZQ) return;

  var SIZE = 15;
  var LOBBY_URL = '/games/';
  var CHAT_MAX = 100;
  var CHAT_KEEP = 50;
  var PING_INTERVAL = 12000;

  function $(id) { return document.getElementById(id); }

  /* ---------------- 地址参数 ---------------- */
  var params = new URLSearchParams(window.location.search);
  var roomId = String(params.get('id') || '').trim();
  var wantCreate = params.get('create') === '1';
  var wantSpectate = params.get('spectate') === '1';
  var inviteBase = window.location.origin + '/games/room/?id=' + encodeURIComponent(roomId);

  /* ---------------- 全局状态 ---------------- */
  var S = {
    me: null,
    ws: null,
    wsOpen: false,
    hasState: false,
    room: null,
    role: 'spectator',
    guest: false,            // 未登录访客：可查看房间、观战，不能聊天/入座/落子
    serverOffset: 0,
    reconnectAttempt: 0,
    reconnectTimer: null,
    pingTimer: null,
    authChecking: false,
    leaving: false,          // 已确认离开，等待服务端 left / 关闭
    leaveFallbackTimer: null,
    pageLeaving: false,      // 即将跳转（大厅 / 登录），不再重连
    ended: false,            // 收到 fatal / closed 后终止
    gateState: null,
    cells: [],
    winSet: Object.create(null),
    remindCellEl: null,
    remindMarkerKey: '',
    remindBarKey: '',
    chatMap: new Map(),
    chatScrolledOnce: false,
    pendingChat: null,
    chatErrorTimer: null,
    toastTimer: null,
    moveLockAt: 0,
    remindPending: false,
    remindCooldownUntil: 0,
    rematchPending: false,
    resultOpen: false,
    resultKeyShown: '',
    resultDismissedKey: '',
    confirmOpen: false,
    connState: 'connecting'
  };

  /* ---------------- DOM 引用 ---------------- */
  var gateEl = $('gate'), gateIconEl = $('gateIcon'), gateTitleEl = $('gateTitle'), gateDescEl = $('gateDesc'), gateActionsEl = $('gateActions');
  var roomMainEl = $('roomMain');
  var backLinkEl = $('backLink'), leaveBtnEl = $('leaveBtn'), pageTitleEl = $('pageTitle');
  var pCards = { black: $('pBlackCard'), white: $('pWhiteCard') };
  var pAvatars = { black: $('pBlackAvatar'), white: $('pWhiteAvatar') };
  var pNames = { black: $('pBlackName'), white: $('pWhiteName') };
  var pTitles = { black: $('pBlackTitle'), white: $('pWhiteTitle') };
  var pYous = { black: $('pBlackYou'), white: $('pWhiteYou') };
  var pSubs = { black: $('pBlackSub'), white: $('pWhiteSub') };
  var roundTagEl = $('roundTag');
  var statusTextEl = $('statusText'), statusSubEl = $('statusSub');
  var connStatusEl = $('connStatus'), connTextEl = $('connText');
  var resultStripEl = $('resultStrip'), resultStripTextEl = $('resultStripText'), resultStripBtnEl = $('resultStripBtn');
  var boardWrapEl = $('boardWrap'), boardEl = $('board');
  var reconnectOverlayEl = $('reconnectOverlay'), reconnectTextEl = $('reconnectText'), reconnectSubEl = $('reconnectSub');
  var remindBarEl = $('remindBar');
  var waitBoxEl = $('waitBox'), waitCodeEl = $('waitCode'), waitCopyBtnEl = $('waitCopyBtn');
  var roomIdTextEl = $('roomIdText'), copyInviteBtnEl = $('copyInviteBtn');
  var chipRoleEl = $('chipRole'), chipRoundEl = $('chipRound'), chipSpecEl = $('chipSpec');
  var chatListEl = $('chatList'), chatErrorEl = $('chatError'), chatFormEl = $('chatForm'), chatInputEl = $('chatInput'), chatSendEl = $('chatSend'), chatCountEl = $('chatCount'), chatHintEl = $('chatHint');
  var chatLoginEl = $('chatLogin'), chatLoginBtnEl = $('chatLoginBtn');
  var resultOverlayEl = $('resultOverlay'), resultEmojiEl = $('resultEmoji'), resultTitleEl = $('resultTitle'), resultDescEl = $('resultDesc'), resultRematchEl = $('resultRematch'), rematchBtnEl = $('rematchBtn'), resultCloseBtnEl = $('resultCloseBtn'), resultLeaveBtnEl = $('resultLeaveBtn');
  var confirmOverlayEl = $('confirmOverlay'), confirmTitleEl = $('confirmTitle'), confirmDescEl = $('confirmDesc'), confirmCancelEl = $('confirmCancel'), confirmOkEl = $('confirmOk');
  var toastEl = $('toast');

  /* ---------------- 小工具 ---------------- */
  function setText(el, text) {
    if (el && el.__txt !== text) { el.__txt = text; el.textContent = text; }
  }
  function setClassName(el, cls) {
    if (el && el.__cls !== cls) { el.__cls = cls; el.className = cls; }
  }
  function showToast(text) {
    if (!toastEl) return;
    toastEl.textContent = text;
    toastEl.classList.add('show');
    clearTimeout(S.toastTimer);
    S.toastTimer = setTimeout(function () { toastEl.classList.remove('show'); }, 2400);
  }
  function colorOf(role) { return role === 'black' ? 1 : role === 'white' ? 2 : 0; }
  function myColor() { return colorOf(S.role); }
  function roleName(role) { return role === 'black' ? '黑方' : role === 'white' ? '白方' : '观战'; }
  function toLocal(ts) { return Number(ts) - S.serverOffset; }
  function reasonText(reason) {
    if (reason === 'five') return '五连获胜';
    if (reason === 'draw') return '平局';
    if (reason === 'resign') return '认输';
    if (reason === 'timeout') return '掉线超时';
    return '对局结束';
  }
  function remainSec(deadline, now) {
    if (!deadline) return 0;
    return Math.max(0, Math.ceil((toLocal(deadline) - now) / 1000));
  }
  function cleanUrl() { return window.location.pathname + '?id=' + encodeURIComponent(roomId); }
  function inviteUrl() { return inviteBase; }

  /* ---------------- 棋盘尺寸 / DOM ---------------- */
  function isStar(r, c) {
    return (r === 3 || r === 7 || r === 11) && (c === 3 || c === 7 || c === 11);
  }

  function computeCellSize() {
    if (!boardWrapEl) return 20;
    var cs = window.getComputedStyle(boardWrapEl);
    var inner = boardWrapEl.clientWidth - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0);
    var size = Math.floor(inner / (SIZE + 1));
    return Math.max(15, Math.min(size, 34));
  }

  function applyBoardSize() {
    if (!boardEl) return;
    if (!S.hasState) return;
    boardEl.style.setProperty('--cell', computeCellSize() + 'px');
  }

  function buildBoardDom() {
    boardEl.innerHTML = '';
    var frag = document.createDocumentFragment();
    S.cells = [];
    for (var r = 0; r < SIZE; r++) {
      for (var c = 0; c < SIZE; c++) {
        var el = document.createElement('div');
        el.className = 'cell' + (isStar(r, c) ? ' star' : '');
        el.dataset.r = r;
        el.dataset.c = c;
        el.setAttribute('role', 'gridcell');
        frag.appendChild(el);
        S.cells.push(el);
      }
    }
    boardEl.appendChild(frag);
  }

  /* 幂等渲染：已有同色棋子只更新 class，避免动画重播；保留提醒标记节点 */
  function renderBoard() {
    var room = S.room;
    if (!room) return;
    var board = room.board || [];
    var last = room.lastMove;
    var winSet = S.winSet;
    for (var i = 0; i < SIZE * SIZE; i++) {
      var el = S.cells[i];
      if (!el) continue;
      var r = (i / SIZE) | 0;
      var c = i % SIZE;
      var v = board[i] | 0;
      var existing = el.querySelector('.stone');
      var isLast = !!(last && last.r === r && last.c === c);
      var isWin = !!winSet[i];
      if (existing) {
        var sameColor = v !== 0 && existing.classList.contains(v === 1 ? 'black' : 'white');
        if (sameColor) {
          existing.classList.toggle('last', isLast);
          existing.classList.toggle('win', isWin);
          continue;
        }
        existing.remove();
        existing = null;
      }
      el.classList.toggle('occupied', v !== 0);
      if (v !== 0) {
        var stone = document.createElement('div');
        stone.className = 'stone ' + (v === 1 ? 'black' : 'white') + (isLast ? ' last' : '') + (isWin ? ' win' : '');
        el.appendChild(stone);
      }
    }
  }

  /* ---------------- 双方信息栏 ---------------- */
  function setPlayerStatic(side, p) {
    var av = pAvatars[side], nameEl = pNames[side], titleEl = pTitles[side], youEl = pYous[side];
    if (p) {
      av.classList.remove('vacant');
      WZQ.renderAvatar(av, p);
      setText(nameEl, p.nickname || p.username || '玩家');
      nameEl.classList.remove('muted');
      if (p.title) {
        setText(titleEl, p.title);
        titleEl.title = '头衔：' + p.title;
        titleEl.classList.remove('hidden');
      } else {
        titleEl.classList.add('hidden');
        setText(titleEl, '');
      }
      youEl.classList.toggle('hidden', S.role !== side);
    } else {
      av.classList.add('vacant');
      av.textContent = '＋';
      delete av.dataset.avatarToken;
      setText(nameEl, '等待玩家加入…');
      nameEl.classList.add('muted');
      titleEl.classList.add('hidden');
      setText(titleEl, '');
      youEl.classList.add('hidden');
    }
  }

  function renderPlayersStatic() {
    var room = S.room;
    if (!room) return;
    setPlayerStatic('black', room.players.black || null);
    setPlayerStatic('white', room.players.white || null);
    [['black', room.players.black], ['white', room.players.white]].forEach(function (pair) {
      var side = pair[0], p = pair[1];
      var card = pCards[side];
      card.classList.toggle('offline', !!p && (p.leftAfterFinish || (room.status !== 'finished' && p.connected === false)));
      card.classList.toggle('active', !!p && room.status === 'playing' && room.turn === (side === 'black' ? 1 : 2));
    });
  }

  function sideSub(side, p, now) {
    var room = S.room;
    if (!p) return { text: side === 'black' ? '黑方 · 先手' : '白方 · 后手', cls: '' };
    var base = S.role === side ? ('你 · ' + (side === 'black' ? '执黑先手' : '执白后手')) : (side === 'black' ? '黑方 · 先手' : '白方 · 后手');
    if (room.status === 'finished') {
      return { text: base + (p.leftAfterFinish ? ' · 已退出' : ''), cls: p.leftAfterFinish ? 'warn' : '' };
    }
    if (p.connected === false) {
      var sec = remainSec(p.deadline, now);
      var tail = room.status === 'waiting' ? ' 秒后房间解散' : ' 秒后判负';
      return { text: base + ' · 掉线，' + (sec > 0 ? sec + tail : '即将判定…'), cls: 'warn' };
    }
    if (room.status === 'playing' && room.turn === (side === 'black' ? 1 : 2)) {
      return { text: base + ' · 行棋中', cls: 'turn' };
    }
    return { text: base, cls: '' };
  }

  function updatePlayersDynamic(now) {
    var room = S.room;
    if (!room) return;
    ['black', 'white'].forEach(function (side) {
      var p = room.players[side] || null;
      var info = sideSub(side, p, now);
      setText(pSubs[side], info.text);
      setClassName(pSubs[side], 'psub' + (info.cls ? ' ' + info.cls : ''));
      var card = pCards[side];
      card.classList.toggle('offline', !!p && (p.leftAfterFinish || (room.status !== 'finished' && p.connected === false)));
      card.classList.toggle('active', !!p && room.status === 'playing' && room.turn === (side === 'black' ? 1 : 2));
    });
  }

  function renderInfo() {
    var room = S.room;
    if (!room) return;
    setText(pageTitleEl, '联机五子棋 · ' + room.id);
    document.title = '房间 ' + room.id + ' · 联机五子棋';
    setText(roomIdTextEl, room.id);
    setText(waitCodeEl, room.id);
    setText(roundTagEl, '第 ' + room.round + ' 局');
    setText(chipRoundEl, '第 ' + room.round + ' 局');
    setText(chipSpecEl, '👁 观战 ' + (Number(room.spectatorCount) || 0) + ' 人');
    var roleCls = 'chip role-' + S.role;
    var roleTxt = S.role === 'black' ? '你执黑方' : S.role === 'white' ? '你执白方' : (S.guest ? '游客观战' : '观战中');
    setText(chipRoleEl, roleTxt);
    setClassName(chipRoleEl, roleCls);
    setText(waitCopyBtnEl, '📋 复制邀请链接');
  }

  /* ---------------- 状态栏 ---------------- */
  function computeStatus(now, my) {
    var room = S.room;
    var disc = null;
    if (room.status !== 'finished') {
      ['black', 'white'].forEach(function (side) {
        var p = room.players[side];
        if (p && p.connected === false) {
          if (!disc || (p.deadline || Infinity) < (disc.p.deadline || Infinity)) disc = { side: side, p: p };
        }
      });
    }
    if (room.status === 'waiting') {
      // 房主随机执黑或执白，等待的是空着的那一方
      var vacantSide = room.players.black ? 'white' : 'black';
      var vacantLabel = vacantSide === 'white' ? '白方' : '黑方';
      var seatedLabel = vacantSide === 'white' ? '黑方' : '白方';
      var subW, subWCls = '';
      if (disc) {
        var s1 = remainSec(disc.p.deadline, now);
        subW = s1 > 0 ? ('⚠ 房主掉线，' + s1 + ' 秒内未重连房间将解散') : '⚠ 房主掉线，正在判定…';
        subWCls = 'warn';
      } else {
        subW = my ? '把房间号或邀请链接发给好友吧' : (seatedLabel + '已就位，等待' + vacantLabel + '加入');
      }
      return { text: '⏳ 等待' + vacantLabel + '加入…', cls: 'waiting', sub: subW, subCls: subWCls };
    }
    if (room.status === 'playing') {
      var turn = room.turn;
      var text, cls;
      if (my) {
        if (turn === my) { text = (my === 1 ? '⚫' : '⚪') + ' 轮到你落子'; cls = 'mine'; }
        else { text = (turn === 1 ? '⚫' : '⚪') + ' 等待对手落子…'; cls = 'waiting-turn'; }
      } else {
        text = (turn === 1 ? '⚫' : '⚪') + ' 对局进行中 · 轮到' + (turn === 1 ? '黑方' : '白方');
        cls = 'spectating';
      }
      var sub = '第 ' + room.round + ' 局 · 已下 ' + (Number(room.moveCount) || 0) + ' 手';
      var subCls = '';
      if (disc) {
        var s2 = remainSec(disc.p.deadline, now);
        sub = s2 > 0 ? ('⚠ ' + (disc.side === 'black' ? '黑方' : '白方') + '掉线，' + s2 + ' 秒内未重连将判负') : ('⚠ ' + (disc.side === 'black' ? '黑方' : '白方') + '掉线，正在判定…');
        subCls = 'warn';
      }
      return { text: text, cls: cls, sub: sub, subCls: subCls };
    }
    // finished
    var res = room.result || {};
    var win = Number(res.winnerColor) || 0;
    var t, c;
    if (win === 0) { t = '🤝 本局平局'; c = 'draw'; }
    else if (my) {
      if (win === my) { t = '🎉 你赢了！'; c = 'win'; }
      else { t = '😢 你输了'; c = 'lose'; }
    } else {
      t = win === 1 ? '⚫ 黑方获胜' : '⚪ 白方获胜';
      c = 'spectating';
    }
    return { text: t, cls: c, sub: '第 ' + room.round + ' 局结束 · ' + reasonText(res.reason), subCls: '' };
  }

  /* ---------------- 提醒 ---------------- */
  function activeReminder(now) {
    var room = S.room;
    if (!room || room.status !== 'playing' || !room.reminder) return null;
    var left = toLocal(room.reminder.expiresAt) - now;
    if (!(left > 0)) return null;
    return { rem: room.reminder, left: left };
  }

  function clearRemindMarker() {
    if (S.remindCellEl) {
      S.remindCellEl.classList.remove('remind-mine', 'remind-theirs');
      var mark = S.remindCellEl.querySelector('.remind-mark');
      if (mark) mark.remove();
    }
    S.remindCellEl = null;
    S.remindMarkerKey = '';
  }

  function setRemindMarker(r, c, kind) {
    var key = r + ',' + c + ',' + kind;
    if (S.remindMarkerKey === key) return;
    clearRemindMarker();
    var el = S.cells[r * SIZE + c];
    if (!el) return;
    el.classList.add(kind === 'mine' ? 'remind-mine' : 'remind-theirs');
    var mark = document.createElement('span');
    mark.className = 'remind-mark';
    mark.setAttribute('aria-hidden', 'true');
    el.appendChild(mark);
    S.remindCellEl = el;
    S.remindMarkerKey = key;
  }

  function updateReminderUI(now, my) {
    var active = activeReminder(now);
    if (!active) {
      if (S.remindBarKey !== '') {
        S.remindBarKey = '';
        remindBarEl.className = 'remind-bar hidden';
        remindBarEl.textContent = '';
      }
      if (S.remindMarkerKey !== '') clearRemindMarker();
      return;
    }
    var rem = active.rem, coord = WZQ.coordLabel(rem.r, rem.c);
    var sec = Math.max(1, Math.ceil(active.left / 1000));
    var kind, text;
    if (my && rem.fromColor === my) {
      kind = 'mine';
      text = '已提醒对手：' + coord + '（' + sec + ' 秒后消失）';
    } else if (my) {
      kind = 'theirs';
      text = '对手建议你下在 ' + coord + '（' + sec + ' 秒后消失）';
    } else {
      kind = 'spectate';
      text = (rem.fromColor === 1 ? '黑方' : '白方') + ' 提醒对手：建议下在 ' + coord + '（' + sec + ' 秒后消失）';
    }
    if (S.remindBarKey !== kind + '|' + text) {
      S.remindBarKey = kind + '|' + text;
      remindBarEl.className = 'remind-bar ' + kind;
      remindBarEl.textContent = text;
    }
    setRemindMarker(rem.r, rem.c, my && rem.fromColor === my ? 'mine' : 'theirs');
  }

  /* ---------------- 动态刷新（每个 state 与 250ms tick 调用） ---------------- */
  function updateDynamic() {
    var room = S.room;
    if (!room) return;
    var now = Date.now();
    var my = myColor();

    updatePlayersDynamic(now);

    var st = computeStatus(now, my);
    setText(statusTextEl, st.text);
    setClassName(statusTextEl, 'status-text ' + st.cls);
    setText(statusSubEl, st.sub || '');
    setClassName(statusSubEl, 'status-sub' + (st.subCls ? ' ' + st.subCls : ''));

    var canMove = false, canRemind = false;
    if (room.status === 'playing' && my && S.wsOpen) {
      if (room.turn === my) canMove = true;
      else canRemind = true;
    }
    boardEl.classList.toggle('can-move', canMove);
    boardEl.classList.toggle('can-remind', canRemind);

    updateReminderUI(now, my);

    waitBoxEl.classList.toggle('hidden', !(room.status === 'waiting' && my));

    // 结果条
    if (room.status === 'finished') {
      var res = room.result || {};
      setText(resultStripTextEl, st.text + ' · ' + reasonText(res.reason));
    }
  }

  /* ---------------- 聊天 ---------------- */
  function chatSeq(id) {
    var m = /^m(\d+)$/.exec(String(id || ''));
    return m ? parseInt(m[1], 10) : 0;
  }

  function sortedChat() {
    return Array.from(S.chatMap.values()).sort(function (a, b) {
      var sa = chatSeq(a.id), sb = chatSeq(b.id);
      if (sa !== sb) return sa - sb;
      return (Number(a.ts) || 0) - (Number(b.ts) || 0);
    });
  }

  // 把 state 里的历史和 chat 广播按 id 合并去重，并只保留最近 50 条
  function mergeChatMessages(list) {
    if (!Array.isArray(list)) return false;
    var changed = false;
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (!m || typeof m !== 'object' || !m.id) continue;
      if (!S.chatMap.has(m.id)) { S.chatMap.set(m.id, m); changed = true; }
    }
    if (S.chatMap.size > CHAT_KEEP) {
      var arr = sortedChat();
      S.chatMap = new Map();
      for (var j = arr.length - CHAT_KEEP; j < arr.length; j++) S.chatMap.set(arr[j].id, arr[j]);
      changed = true;
    }
    return changed;
  }

  function buildChatNode(m) {
    if (m.kind === 'system' || m.role === 'system') {
      var sys = WZQ.el('div', 'msg system');
      sys.appendChild(WZQ.el('span', 'sys-tag', '系统'));
      sys.appendChild(WZQ.el('span', 'msg-text', String(m.text || '')));
      sys.appendChild(WZQ.el('span', 'msg-time', WZQ.formatTime(m.ts)));
      return sys;
    }
    var role = m.role === 'black' || m.role === 'white' ? m.role : 'spectator';
    var mine = !!(S.me && Number(m.userId) === Number(S.me.id));
    var node = WZQ.el('div', 'msg user role-' + role + (mine ? ' mine' : ''));
    var head = WZQ.el('div', 'msg-head');
    head.appendChild(WZQ.el('span', 'role-tag ' + role, roleName(role)));
    head.appendChild(WZQ.el('span', 'msg-nick', String(m.nickname || '玩家')));
    if (m.title) {
      var tb = WZQ.el('span', 'title-badge', String(m.title));
      tb.title = '头衔：' + m.title;
      head.appendChild(tb);
    }
    head.appendChild(WZQ.el('span', 'msg-time', WZQ.formatTime(m.ts)));
    node.appendChild(head);
    node.appendChild(WZQ.el('div', 'msg-text', String(m.text || '')));
    return node;
  }

  function renderChat(forceBottom) {
    var arr = sortedChat();
    var nearBottom = chatListEl.scrollHeight - chatListEl.scrollTop - chatListEl.clientHeight < 80;
    chatListEl.innerHTML = '';
    if (!arr.length) {
      chatListEl.appendChild(WZQ.el('div', 'chat-empty', '还没有消息，和大家打个招呼吧～'));
      S.chatScrolledOnce = true;
      return;
    }
    var frag = document.createDocumentFragment();
    for (var i = 0; i < arr.length; i++) frag.appendChild(buildChatNode(arr[i]));
    chatListEl.appendChild(frag);
    if (forceBottom || nearBottom || !S.chatScrolledOnce) {
      S.chatScrolledOnce = true;
      chatListEl.scrollTop = chatListEl.scrollHeight;
    }
  }

  function showChatError(text) {
    if (!chatErrorEl) return;
    chatErrorEl.textContent = text;
    chatErrorEl.classList.remove('hidden');
    clearTimeout(S.chatErrorTimer);
    S.chatErrorTimer = setTimeout(function () { chatErrorEl.classList.add('hidden'); }, 2800);
  }

  function syncChatCount() {
    var cps = Array.from(chatInputEl.value);
    if (cps.length > CHAT_MAX) {
      // 按码点截断（与服务端一致：100 个 emoji 也算 100 字）
      chatInputEl.value = cps.slice(0, CHAT_MAX).join('');
      cps = Array.from(chatInputEl.value);
    }
    var n = cps.length;
    setText(chatCountEl, n + '/' + CHAT_MAX);
    setClassName(chatCountEl, 'chat-count' + (n >= CHAT_MAX ? ' full' : n >= 90 ? ' near' : ''));
  }

  // 游客隐藏输入框、显示登录提示；登录用户显示输入框
  function updateChatAccess() {
    var guest = !!S.guest;
    if (chatLoginEl) chatLoginEl.classList.toggle('hidden', !guest);
    if (chatFormEl) chatFormEl.classList.toggle('hidden', guest);
    chatInputEl.disabled = guest;
    chatSendEl.disabled = guest || S.connState !== 'online';
    if (chatLoginBtnEl) chatLoginBtnEl.href = '/login?=' + encodeURIComponent(window.location.pathname + window.location.search);
    setText(chatHintEl, guest ? '登录后可聊天' : '单条最多 ' + CHAT_MAX + ' 字');
    if (guest && S.pendingChat) {
      chatInputEl.value = S.pendingChat.text;
      syncChatCount();
      S.pendingChat = null;
    }
  }

  function submitChat() {
    if (S.guest) { showChatError('登录后才能聊天'); return; }
    var raw = chatInputEl.value;
    var text = raw.replace(/[\t\n\r]+/g, ' ').trim();
    if (!text) { showChatError('消息不能为空'); return; }
    if (Array.from(text).length > CHAT_MAX) { showChatError('单条消息最多 ' + CHAT_MAX + ' 个字'); return; }
    if (!S.wsOpen || !S.ws || S.ws.readyState !== 1) { showChatError('连接已断开，正在重连，请稍后再发'); return; }
    if (S.pendingChat && Date.now() - S.pendingChat.at < 700) return; // 防连点重复发送
    S.pendingChat = { text: text, at: Date.now() };
    chatInputEl.value = '';
    syncChatCount();
    try {
      S.ws.send(JSON.stringify({ type: 'chat', text: text }));
    } catch (e) {
      S.pendingChat = null;
      chatInputEl.value = text;
      syncChatCount();
      showChatError('发送失败，请检查网络后重试');
    }
  }

  function onChatBroadcast(m) {
    if (!m || typeof m !== 'object' || !m.id) return;
    var mine = m.kind !== 'system' && typeof m.userId !== 'undefined' && S.me && Number(m.userId) === Number(S.me.id);
    if (S.pendingChat && mine && m.text === S.pendingChat.text) S.pendingChat = null;
    if (mergeChatMessages([m])) renderChat(!!mine);
  }

  /* ---------------- 结算弹窗 / 再来一局 ---------------- */
  function resultKeyOf(room) { return room.round + ':' + (room.finishedAt || 0); }

  function renderResultContent() {
    var room = S.room;
    if (!room || room.status !== 'finished') return;
    var res = room.result || {};
    var win = Number(res.winnerColor) || 0;
    var reason = res.reason || 'five';
    var my = myColor();
    var winSide = win === 1 ? 'black' : 'white';
    var loseSide = win === 1 ? 'white' : 'black';
    var winP = win ? room.players[winSide] : null;
    var loseP = win ? room.players[loseSide] : null;
    var winNick = winP ? (winP.nickname || winP.username || '玩家') : '玩家';
    var loseNick = loseP ? (loseP.nickname || loseP.username || '玩家') : '玩家';

    var title, cls = '', emoji;
    if (win === 0) { title = '平局'; cls = 'draw'; emoji = '🤝'; }
    else if (my) {
      if (win === my) { title = '你赢了！'; cls = 'win'; emoji = '🏆'; }
      else { title = '你输了'; cls = 'lose'; emoji = '💔'; }
    } else {
      title = winSide === 'black' ? '黑方获胜' : '白方获胜';
      emoji = '🏆';
    }
    var desc;
    if (win === 0) desc = '棋盘已下满，势均力敌，本局平局。';
    else if (reason === 'five') desc = roleName(winSide) + ' ' + winNick + ' 连成五子，拿下本局！';
    else if (reason === 'resign') desc = roleName(loseSide) + ' ' + loseNick + ' 认输，' + roleName(winSide) + ' ' + winNick + ' 获胜。';
    else if (reason === 'timeout') desc = roleName(loseSide) + ' ' + loseNick + ' 掉线超时，' + roleName(winSide) + ' ' + winNick + ' 获胜。';
    else desc = '本局结束。';

    setText(resultEmojiEl, emoji);
    setText(resultTitleEl, title);
    setClassName(resultTitleEl, cls);
    setText(resultDescEl, '第 ' + room.round + ' 局 · ' + desc);

    var rem = room.rematch || {};
    if (!my) {
      rematchBtnEl.classList.add('hidden');
      rematchBtnEl.disabled = true;
      rematchBtnEl.classList.remove('pulse');
      setText(resultRematchEl, '观战者不能发起再来一局，等待双方决定。');
      return;
    }
    var iAgreed = !!rem[S.role];
    var otherAgreed = !!rem[S.role === 'black' ? 'white' : 'black'];
    if (iAgreed && otherAgreed) setText(resultRematchEl, '双方已同意，正在开始新一局…');
    else if (iAgreed) setText(resultRematchEl, '你已同意再来一局，等待对手确认…');
    else if (otherAgreed) setText(resultRematchEl, '对手已同意再来一局，交换黑白后马上开始！');
    else setText(resultRematchEl, '双方都同意后，将交换黑白再来一局。');
    rematchBtnEl.classList.remove('hidden');
    rematchBtnEl.disabled = iAgreed || S.rematchPending;
    rematchBtnEl.classList.toggle('pulse', !iAgreed && otherAgreed && !S.rematchPending);
    setText(rematchBtnEl, iAgreed ? '已同意，等待对手…' : (otherAgreed ? '同意再来一局（交换黑白）' : '再来一局（交换黑白）'));
  }

  function openResultOverlay() {
    if (!S.room || S.room.status !== 'finished') return;
    S.resultOpen = true;
    renderResultContent();
    resultOverlayEl.classList.remove('hidden');
  }

  function closeResultOverlay() {
    if (!S.resultOpen) return;
    S.resultOpen = false;
    resultOverlayEl.classList.add('hidden');
    if (S.room && S.room.status === 'finished') S.resultDismissedKey = resultKeyOf(S.room);
  }

  function syncResultUI() {
    var room = S.room;
    if (!room) return;
    if (room.status === 'finished') {
      var key = resultKeyOf(room);
      resultStripEl.classList.remove('hidden');
      renderResultContent();
      if (S.resultKeyShown !== key && S.resultDismissedKey !== key) {
        // 每局结束自动弹一次结算
        S.resultKeyShown = key;
        S.resultOpen = true;
        resultOverlayEl.classList.remove('hidden');
      } else if (S.resultOpen) {
        resultOverlayEl.classList.remove('hidden');
      }
    } else {
      S.resultOpen = false;
      resultOverlayEl.classList.add('hidden');
      resultStripEl.classList.add('hidden');
    }
  }

  function clickRematch() {
    var room = S.room;
    if (!room || room.status !== 'finished' || !myColor() || S.rematchPending || S.pageLeaving) return;
    if (room.rematch && room.rematch[S.role]) return;
    if (!S.wsOpen || !S.ws || S.ws.readyState !== 1) { showToast('连接已断开，正在重连，请稍候再试'); return; }
    S.rematchPending = true;
    try {
      S.ws.send(JSON.stringify({ type: 'rematch' }));
    } catch (e) {
      S.rematchPending = false;
      showToast('发送失败，请检查网络后重试');
      return;
    }
    renderResultContent();
    setTimeout(function () {
      if (S.rematchPending) { S.rematchPending = false; if (S.room && S.room.status === 'finished') renderResultContent(); }
    }, 3000);
  }

  /* ---------------- 离开 / 确认 / 提示页 ---------------- */
  function openConfirm(title, desc, okLabel) {
    setText(confirmTitleEl, title);
    setText(confirmDescEl, desc);
    setText(confirmOkEl, okLabel);
    S.confirmOpen = true;
    confirmOverlayEl.classList.remove('hidden');
  }

  function closeConfirm() {
    S.confirmOpen = false;
    confirmOverlayEl.classList.add('hidden');
  }

  function requestLeave() {
    if (S.pageLeaving) return;
    var room = S.room;
    if (!room || S.ended) { goLobby(); return; }
    if (room.status === 'playing' && myColor()) {
      openConfirm('退出对局？', '对局正在进行，现在退出会被判负，对手直接获胜。', '认输并退出');
      return;
    }
    if (room.status === 'waiting' && myColor()) {
      openConfirm('解散房间？', '你是房主，离开后房间会立即解散，等待中的好友会被请出。', '解散并退出');
      return;
    }
    doLeave();
  }

  function doLeave() {
    closeConfirm();
    if (S.pageLeaving) return;
    if (S.ended || !S.room) { goLobby(); return; }
    S.leaving = true;
    if (S.ws && S.ws.readyState === 1) {
      try { S.ws.send(JSON.stringify({ type: 'leave' })); }
      catch (e) { goLobby(); return; }
      clearTimeout(S.leaveFallbackTimer);
      S.leaveFallbackTimer = setTimeout(function () { goLobby(); }, 2500);
    } else {
      goLobby();
    }
  }

  function goLobby() {
    if (S.pageLeaving) return;
    S.pageLeaving = true;
    clearTimeout(S.leaveFallbackTimer);
    closeSocket();
    window.location.replace(LOBBY_URL);
  }

  function showGate(o) {
    // 注意：这里不清理重连定时器——首次连接失败时提示页与后台自动重连同时进行，连上后会自动进入房间
    S.gateState = o;
    roomMainEl.classList.add('hidden');
    leaveBtnEl.classList.add('hidden');
    resultOverlayEl.classList.add('hidden');
    confirmOverlayEl.classList.add('hidden');
    S.resultOpen = false;
    S.confirmOpen = false;
    gateEl.classList.remove('hidden');
    gateIconEl.textContent = o.icon || '⏳';
    gateIconEl.className = 'gate-icon' + (o.spin ? ' spin' : '');
    gateTitleEl.textContent = o.title || '';
    gateDescEl.textContent = o.desc || '';
    gateActionsEl.innerHTML = '';
    (o.actions || []).forEach(function (a) {
      var node;
      if (a.href) {
        node = WZQ.el('a', 'btn ' + (a.kind || 'primary'), a.label);
        node.href = a.href;
      } else {
        node = WZQ.el('button', 'btn ' + (a.kind || 'primary'), a.label);
        node.type = 'button';
        node.addEventListener('click', a.onClick || function () {});
      }
      gateActionsEl.appendChild(node);
    });
  }

  function showGateLoading() {
    showGate({ icon: '⏳', title: '正在进入房间…', desc: '正在连接服务器，请稍候', actions: [], spin: true });
  }

  function showGateError() {
    showGate({
      icon: '📡', title: '连接服务器失败', desc: '网络似乎不太稳定，请检查网络后重试。',
      actions: [{ label: '重试', kind: 'primary', onClick: manualRetry }, { label: '返回大厅', kind: 'ghost', href: LOBBY_URL }]
    });
  }

  function manualRetry() {
    if (S.ended || S.pageLeaving) return;
    clearTimeout(S.reconnectTimer);
    S.reconnectTimer = null;
    S.reconnectAttempt = 0;
    showGateLoading();
    connect();
  }

  /* ---------------- 连接状态 / 覆盖层 ---------------- */
  function setConn(state) {
    S.connState = state;
    setClassName(connStatusEl, 'conn ' + state);
    setText(connTextEl, state === 'online' ? '在线' : state === 'connecting' ? '连接中' : '重连中…');
    chatSendEl.disabled = !!S.guest || state !== 'online';
    var showOverlay = !!S.hasState && state !== 'online' && !S.ended && !S.pageLeaving && !S.leaving;
    reconnectOverlayEl.classList.toggle('hidden', !showOverlay);
    if (state === 'connecting' && S.hasState && S.reconnectAttempt > 1) {
      setText(reconnectTextEl, '正在重新连接（第 ' + S.reconnectAttempt + ' 次）…');
    } else {
      setText(reconnectTextEl, '连接已断开，正在重连…');
    }
    if (S.room) updateDynamic();
  }

  function stopPing() {
    if (S.pingTimer) { clearInterval(S.pingTimer); S.pingTimer = null; }
  }

  function startPing() {
    stopPing();
    S.pingTimer = setInterval(function () {
      if (S.ws && S.ws.readyState === 1) {
        try { S.ws.send(JSON.stringify({ type: 'ping' })); } catch (e) { /* ignore */ }
      }
    }, PING_INTERVAL);
  }

  function closeSocket() {
    stopPing();
    clearTimeout(S.reconnectTimer);
    S.reconnectTimer = null;
    var old = S.ws;
    S.ws = null;
    S.wsOpen = false;
    if (old) {
      try { old.onopen = null; old.onmessage = null; old.onclose = null; old.onerror = null; } catch (e) { /* ignore */ }
      try { old.close(); } catch (e) { /* ignore */ }
    }
  }

  function buildWsQuery() {
    var q = '?room=' + encodeURIComponent(roomId);
    if (wantCreate) q += '&create=1';
    else if (wantSpectate) q += '&spectate=1';
    return q;
  }

  function scheduleReconnect(delay) {
    if (S.pageLeaving || S.ended || S.leaving) return;
    clearTimeout(S.reconnectTimer);
    var d = typeof delay === 'number' ? delay : Math.min(1000 * Math.pow(2, S.reconnectAttempt), 5000);
    S.reconnectAttempt++;
    S.reconnectTimer = setTimeout(function () { S.reconnectTimer = null; connect(); }, d);
  }

  function connect() {
    if (S.pageLeaving || S.ended || S.leaving) return;
    if (S.ws && (S.ws.readyState === 0 || S.ws.readyState === 1)) return;
    clearTimeout(S.reconnectTimer);
    S.reconnectTimer = null;

    var proto = window.location.protocol === 'https:' ? 'wss://' : 'ws://';
    var sock;
    try {
      sock = new WebSocket(proto + window.location.host + '/api/game/ws' + buildWsQuery());
    } catch (e) {
      setConn('offline');
      scheduleReconnect(1500);
      return;
    }
    S.ws = sock;
    var opened = false;
    setConn('connecting');

    sock.onopen = function () {
      if (S.ws !== sock) return;
      opened = true;
      S.wsOpen = true;
      S.reconnectAttempt = 0;
      setConn('online');
      startPing();
    };
    sock.onmessage = function (ev) {
      if (S.ws !== sock) return;
      var msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      handleMessage(msg);
    };
    sock.onclose = function (ev) {
      if (S.ws !== sock) return;
      S.ws = null;
      S.wsOpen = false;
      stopPing();
      if (S.pageLeaving) return;
      if (S.ended) { setConn('offline'); return; }
      if (S.leaving) { goLobby(); return; }
      if (ev.code === 1000) { goLobby(); return; }
      if (ev.code === 4000) { onClosed({ code: 'ROOM_DISSOLVED', message: '房间已解散' }); return; }
      if (ev.code === 4001) { onClosed({ code: 'ROOM_EXPIRED', message: '房间已结束并关闭' }); return; }
      if (ev.code === 4004) { onFatal({ code: 'REJECTED', message: '无法进入该房间，请返回大厅后重试' }); return; }
      setConn('offline');
      if (!opened) { checkAuthThenReconnect(); return; }
      if (!S.hasState && S.reconnectAttempt >= 3) {
        showGateError();
        scheduleReconnect();
        return;
      }
      scheduleReconnect();
    };
    sock.onerror = function () { /* 统一由 onclose 处理 */ };
  }

  function checkAuthThenReconnect() {
    if (S.authChecking || S.pageLeaving || S.ended) return;
    S.authChecking = true;
    fetch('/api/auth/me', { cache: 'no-store', credentials: 'same-origin' })
      .then(function (r) {
        return r.json().catch(function () { return null; }).then(function (data) { return { status: r.status, ok: r.ok, data: data }; });
      })
      .then(function (res) {
        S.authChecking = false;
        if (S.pageLeaving || S.ended) return;
        // 未登录不再跳转登录页：游客继续以访客观战身份重连
        var user = res.ok && res.data && res.data.ok && res.data.user ? res.data.user : null;
        if (user && !S.guest) {
          S.me = user;
          if (S.room) renderChat(false);
        }
        scheduleReconnect();
        if (!S.hasState && S.reconnectAttempt >= 3) showGateError();
      })
      .catch(function () {
        S.authChecking = false;
        if (S.pageLeaving || S.ended) return;
        scheduleReconnect();
        if (!S.hasState && S.reconnectAttempt >= 3) showGateError();
      });
  }

  function nudgeConnection() {
    if (S.pageLeaving || S.ended || S.leaving) return;
    if (S.ws && S.ws.readyState === 1) {
      try { S.ws.send(JSON.stringify({ type: 'ping' })); } catch (e) { /* ignore */ }
      return;
    }
    if (S.ws && S.ws.readyState === 0) return;
    clearTimeout(S.reconnectTimer);
    S.reconnectTimer = null;
    S.reconnectAttempt = 0;
    connect();
  }

  /* ---------------- 下行消息处理 ---------------- */
  function onState(msg) {
    if (S.ended || S.leaving || S.pageLeaving) return;
    if (!msg.room || !msg.room.id) return;

    var prev = S.room;
    var newRole = msg.you && (msg.you.role === 'black' || msg.you.role === 'white') ? msg.you.role : 'spectator';
    var otherRole = newRole === 'black' ? 'white' : newRole === 'white' ? 'black' : '';
    var newRem = msg.room.rematch || {};
    var prevRem = prev && prev.id === msg.room.id ? (prev.rematch || {}) : {};
    // 对手刚点了“再来一局”，而自己还没同意：自动把结算弹窗重新打开提醒
    var opponentJustAgreed = !!(msg.room.status === 'finished' && otherRole && newRem[otherRole] && !newRem[newRole] && !prevRem[otherRole]);

    S.serverOffset = Number(msg.serverNow || Date.now()) - Date.now();
    S.room = msg.room;
    S.role = newRole;
    // 是否游客以服务端下发为准（游客只能查看和观战，不能聊天）
    S.guest = !!(msg.you && msg.you.guest);
    if (S.guest) S.me = null;
    S.hasState = true;
    S.moveLockAt = 0;
    S.rematchPending = false;
    S.remindPending = false;

    // 入座后（以及游客查看时）把地址里的 create=1 / spectate=1 清理掉，避免复制地址给好友时对方被拒绝
    if ((S.role !== 'spectator' || S.guest) && (wantCreate || wantSpectate)) {
      wantCreate = false;
      wantSpectate = false;
      try { window.history.replaceState(null, '', cleanUrl()); } catch (e) { /* ignore */ }
    }
    // 自己发出的提醒：同步冷却截止时间
    if (msg.room.reminder && msg.room.reminder.fromColor === myColor()) {
      var cu = toLocal(msg.room.reminder.createdAt) + 2000;
      if (Date.now() < toLocal(msg.room.reminder.expiresAt) && cu > S.remindCooldownUntil) S.remindCooldownUntil = cu;
    }

    S.winSet = Object.create(null);
    var wl = msg.room.winLine || [];
    for (var i = 0; i < wl.length; i++) S.winSet[wl[i].r * SIZE + wl[i].c] = true;

    gateEl.classList.add('hidden');
    S.gateState = null;
    roomMainEl.classList.remove('hidden');
    leaveBtnEl.classList.remove('hidden');
    reconnectOverlayEl.classList.add('hidden');

    applyBoardSize();
    renderBoard();
    renderPlayersStatic();
    renderInfo();
    updateChatAccess();
    updateDynamic();
    if (mergeChatMessages(msg.room.chat)) renderChat(true);
    syncResultUI();
    if (opponentJustAgreed) openResultOverlay();
    S.chatScrolledOnce = true;
  }

  function onServerError(msg) {
    var code = String(msg.code || '');
    var text = msg.message || '操作失败，请稍后再试';
    if (code.indexOf('CHAT_') === 0) {
      if (code === 'CHAT_LOGIN_REQUIRED') {
        // 服务端判定当前连接没有登录：立即切到游客只读状态
        S.guest = true;
        S.me = null;
        updateChatAccess();
        renderInfo();
      }
      if (S.pendingChat && !chatInputEl.value) {
        chatInputEl.value = S.pendingChat.text;
        syncChatCount();
      }
      S.pendingChat = null;
      showChatError(text);
      return;
    }
    S.moveLockAt = 0;
    if (code === 'REMIND_COOLDOWN') {
      S.remindPending = false;
      var m = /(\d+)\s*秒/.exec(text);
      var sec = m ? Number(m[1]) : 2;
      S.remindCooldownUntil = Date.now() + Math.max(1, sec) * 1000;
    } else if (code === 'IT_IS_YOUR_TURN' || code === 'BAD_MOVE' || code === 'CELL_OCCUPIED' || code === 'BAD_REMIND' || code === 'REMIND_OCCUPIED') {
      S.remindPending = false;
      S.remindCooldownUntil = 0;
    }
    showToast(text);
    if (S.room) updateDynamic();
  }

  function onFatal(msg) {
    if (S.pageLeaving || S.ended) return;
    S.ended = true;
    clearTimeout(S.reconnectTimer);
    S.reconnectTimer = null;
    stopPing();
    var code = String(msg.code || '');
    var icon = '🚫', title = '无法进入房间', desc = msg.message || '房间暂时无法进入，请稍后重试。';
    var actions;
    if (code === 'ROOM_NOT_FOUND') {
      icon = '🔍';
      title = '房间不存在或已解散';
      actions = [{ label: '返回大厅', kind: 'primary', href: LOBBY_URL }];
    } else if (code === 'ROOM_EXISTS') {
      icon = '⚠️';
      title = '房间号已被占用';
      actions = [
        { label: '以普通方式进入', kind: 'primary', href: '/games/room/?id=' + encodeURIComponent(roomId) },
        { label: '返回大厅', kind: 'ghost', href: LOBBY_URL }
      ];
    } else if (code === 'HOST_OFFLINE') {
      icon = '💤';
      title = '房主暂时掉线';
      actions = [
        { label: '改为观战进入', kind: 'primary', href: '/games/room/?id=' + encodeURIComponent(roomId) + '&spectate=1' },
        { label: '返回大厅', kind: 'ghost', href: LOBBY_URL }
      ];
    } else if (code === 'LOGIN_REQUIRED') {
      icon = '🔐';
      title = '登录后才能创建房间';
      desc = msg.message || '请先登录账号，再创建或加入联机房间。';
      actions = [
        { label: '去登录', kind: 'primary', href: '/login?=' + encodeURIComponent(window.location.pathname + window.location.search) },
        { label: '返回大厅', kind: 'ghost', href: LOBBY_URL }
      ];
    } else {
      actions = [{ label: '返回大厅', kind: 'primary', href: LOBBY_URL }];
    }
    showGate({ icon: icon, title: title, desc: desc, actions: actions });
  }

  function onClosed(msg) {
    if (S.pageLeaving) return;
    if (S.leaving) { goLobby(); return; }
    if (S.ended) return;
    S.ended = true;
    clearTimeout(S.reconnectTimer);
    S.reconnectTimer = null;
    stopPing();
    var code = String((msg && msg.code) || '');
    var title = code === 'ROOM_DISSOLVED' ? '房间已解散' : code === 'ROOM_EXPIRED' ? '房间已关闭' : '房间已关闭';
    var desc = (msg && msg.message) || (code === 'ROOM_EXPIRED' ? '对局结束较长时间，房间已自动关闭。' : '房间已关闭，请返回大厅。');
    showGate({
      icon: code === 'ROOM_EXPIRED' ? '⌛' : '🚪',
      title: title,
      desc: desc,
      actions: [{ label: '返回大厅', kind: 'primary', href: LOBBY_URL }]
    });
  }

  function handleMessage(msg) {
    if (!msg || typeof msg.type !== 'string') return;
    if (msg.type === 'state') { onState(msg); return; }
    if (msg.type === 'chat') { onChatBroadcast(msg.message); return; }
    if (msg.type === 'error') { onServerError(msg); return; }
    if (msg.type === 'fatal') { onFatal(msg); return; }
    if (msg.type === 'closed') { onClosed(msg); return; }
    if (msg.type === 'left') {
      if (!S.pageLeaving) { S.leaving = true; goLobby(); }
      return;
    }
  }

  /* ---------------- 棋盘点击：落子 / 提醒 ---------------- */
  function spectatorDenyText() {
    return S.guest ? '未登录只能查看房间和观战，登录后才能加入对局和聊天' : '观战者只能观看和聊天，不能落子或提醒';
  }

  function onCellClick(r, c) {
    if (S.ended || S.leaving || S.pageLeaving || S.confirmOpen) return;
    var room = S.room;
    if (!room) return;
    var my = myColor();

    if (room.status === 'waiting') {
      if (!my) showToast(spectatorDenyText());
      else showToast('等待另一位玩家加入后就可以落子啦');
      return;
    }
    if (room.status === 'finished') {
      if (!S.resultOpen) showToast('本局已结束，点击「查看结果」可以和对手再来一局');
      return;
    }
    if (!my) { showToast(spectatorDenyText()); return; }
    if (!S.wsOpen || !S.ws || S.ws.readyState !== 1) { showToast('连接已断开，正在重连，请稍候'); return; }

    var idx = r * SIZE + c;
    if (room.board[idx] !== 0) return;

    if (room.turn === my) {
      // 轮到自己：正常落子（加一个短暂防抖锁，服务端仍是权威裁判）
      if (S.moveLockAt && Date.now() - S.moveLockAt < 1800) return;
      S.moveLockAt = Date.now();
      var lockAt = S.moveLockAt;
      try {
        S.ws.send(JSON.stringify({ type: 'move', r: r, c: c }));
      } catch (e) {
        S.moveLockAt = 0;
        showToast('发送失败，请检查网络后重试');
        return;
      }
      setTimeout(function () { if (S.moveLockAt === lockAt) S.moveLockAt = 0; }, 1900);
      return;
    }

    // 轮到对手：只发送“建议下这里”的提醒，不落子、不换回合
    if (Date.now() < S.remindCooldownUntil) {
      var sec = Math.max(1, Math.ceil((S.remindCooldownUntil - Date.now()) / 1000));
      showToast('提醒太频繁，请 ' + sec + ' 秒后再试');
      return;
    }
    if (S.remindPending) return;
    S.remindPending = true;
    S.remindCooldownUntil = Date.now() + 2000;
    try {
      S.ws.send(JSON.stringify({ type: 'remind', r: r, c: c }));
    } catch (e) {
      S.remindPending = false;
      S.remindCooldownUntil = 0;
      showToast('发送失败，请检查网络后重试');
      return;
    }
    // 服务端无响应时恢复可提醒状态
    setTimeout(function () { if (S.remindPending) S.remindPending = false; }, 2200);
    updateDynamic();
  }

  /* ---------------- 复制邀请链接 ---------------- */
  function copyInvite(btn) {
    if (!roomId) return;
    WZQ.copyText(inviteUrl()).then(function (ok) {
      if (ok) {
        var orig = btn.getAttribute('data-label') || btn.textContent;
        btn.setAttribute('data-label', orig);
        btn.textContent = '✓ 已复制';
        showToast('邀请链接已复制，发给好友即可加入');
        setTimeout(function () { if (btn.isConnected) btn.textContent = btn.getAttribute('data-label') || orig; }, 1600);
      } else {
        showToast('复制失败，请手动复制：' + inviteUrl());
      }
    });
  }

  /* ---------------- 事件绑定 ---------------- */
  function bindEvents() {
    boardEl.addEventListener('click', function (ev) {
      var cell = ev.target && ev.target.closest ? ev.target.closest('.cell') : null;
      if (!cell || !boardEl.contains(cell)) return;
      var r = Number(cell.dataset.r), c = Number(cell.dataset.c);
      if (!isFinite(r) || !isFinite(c)) return;
      onCellClick(r, c);
    });

    backLinkEl.addEventListener('click', function (ev) { ev.preventDefault(); requestLeave(); });
    leaveBtnEl.addEventListener('click', requestLeave);
    waitCopyBtnEl.addEventListener('click', function () { copyInvite(waitCopyBtnEl); });
    copyInviteBtnEl.addEventListener('click', function () { copyInvite(copyInviteBtnEl); });

    chatFormEl.addEventListener('submit', function (ev) { ev.preventDefault(); submitChat(); });
    chatInputEl.addEventListener('input', syncChatCount);
    chatInputEl.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' && !ev.shiftKey) {
        if (ev.isComposing || ev.keyCode === 229) return; // 输入法选词中不发送
        ev.preventDefault();
        submitChat();
      }
    });

    rematchBtnEl.addEventListener('click', clickRematch);
    resultCloseBtnEl.addEventListener('click', closeResultOverlay);
    resultLeaveBtnEl.addEventListener('click', requestLeave);
    resultStripBtnEl.addEventListener('click', openResultOverlay);
    resultOverlayEl.addEventListener('click', function (ev) { if (ev.target === resultOverlayEl) closeResultOverlay(); });

    confirmCancelEl.addEventListener('click', closeConfirm);
    confirmOkEl.addEventListener('click', doLeave);
    confirmOverlayEl.addEventListener('click', function (ev) { if (ev.target === confirmOverlayEl) closeConfirm(); });

    document.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Escape') return;
      if (S.confirmOpen) { closeConfirm(); return; }
      if (S.resultOpen) closeResultOverlay();
    });

    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') nudgeConnection();
    });
    window.addEventListener('online', nudgeConnection);
    window.addEventListener('resize', function () { if (S.hasState) applyBoardSize(); });
    if (window.ResizeObserver && boardWrapEl) {
      try { new ResizeObserver(function () { if (S.hasState) applyBoardSize(); }).observe(boardWrapEl); } catch (e) { /* ignore */ }
    }
  }

  /* ---------------- 启动 ---------------- */
  function init() {
    buildBoardDom();
    bindEvents();

    if (!/^\d{6}$/.test(roomId)) {
      showGate({
        icon: '🤔', title: '房间号不正确', desc: '链接里的房间号不是 6 位数字，请从联机大厅进入房间。',
        actions: [{ label: '返回大厅', kind: 'primary', href: LOBBY_URL }]
      });
      return;
    }

    // 获取当前登录用户（仅用于高亮“我的消息”和聊天权限展示）；未登录不跳转，继续以游客身份查看/观战
    fetch('/api/auth/me', { cache: 'no-store', credentials: 'same-origin' })
      .then(function (r) {
        return r.json().catch(function () { return null; }).then(function (data) { return { status: r.status, ok: r.ok, data: data }; });
      })
      .then(function (res) {
        if (S.pageLeaving) return;
        var user = res.ok && res.data && res.data.ok && res.data.user ? res.data.user : null;
        if (user && !S.guest) {
          S.me = user;
          if (S.room) {
            updateChatAccess();
            renderChat(false);
          }
        }
      })
      .catch(function () { /* 离线时忽略 */ });

    showGateLoading();
    connect();
    setInterval(tick, 250);
  }

  function tick() {
    if (!S.room || S.pageLeaving || S.ended || S.leaving) return;
    updateDynamic();
  }

  init();
})();
