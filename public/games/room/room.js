/* 联机棋类房间页逻辑（同源 WebSocket → Pages Function → 房间 Durable Object）
 * 同一个房间页同时支持「联机五子棋」（wuziqi-online，默认）和「联机国际象棋」（chess-online）。 */
(function () {
  'use strict';

  var WZQ = window.WZQ;
  if (!WZQ) return;

  var SIZE = 15;
  var LOBBY_URL = '/games/';
  var CHAT_MAX = 100;
  var CHAT_KEEP = 50;
  var PING_INTERVAL = 12000;
  var DEFAULT_GAME = 'wuziqi-online';
  var CHESS_GAME = 'chess-online';
  var CHESS_FILES = 'abcdefgh';
  // 五子棋：对手刚落完子、轮到自己后的短暂落子锁，避免“想点提醒时对手刚好下完”导致误落子
  var TURN_LOCK_MS = 500;
  // 与 /games/chess/engine.js 里的 GLYPHS 保持一致（选子/走子时才依赖 window.ChessEngine）
  var CHESS_GLYPHS = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };

  function $(id) { return document.getElementById(id); }

  /* ---------------- 地址参数 ---------------- */
  var params = new URLSearchParams(window.location.search);
  var roomId = String(params.get('id') || '').trim();
  var wantCreate = params.get('create') === '1';
  var wantSpectate = params.get('spectate') === '1';
  // 创建房间时传入的游戏标识；进入房间后以服务端下发的 room.game 为准
  var gameParam = String(params.get('game') || '').trim();
  var inviteBase = '';

  function roomUrl(id, extra) {
    var u = '/games/room/?id=' + encodeURIComponent(id);
    if (gameParam && gameParam !== DEFAULT_GAME) u += '&game=' + encodeURIComponent(gameParam);
    if (extra) u += extra;
    return u;
  }

  function updateInviteBase() {
    inviteBase = window.location.origin + roomUrl(roomId);
  }
  updateInviteBase();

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
    game: '',                // 以服务端下发的 room.game 为准：wuziqi-online / chess-online
    boardBuilt: '',          // 当前棋盘 DOM 对应的游戏
    cells: [],
    winSet: Object.create(null),
    remindCellEl: null,
    remindCellEls: [],
    remindMarkerKey: '',
    remindBarKey: '',
    // 国际象棋本地交互状态
    selected: -1,            // 当前选中的格子下标（0..63，r*8+c）
    legal: [],               // 已选中棋子的合法走法
    selKey: '',              // 选择时的局面键；局面变化后自动清除选择
    chessBoardKey: '',       // 当前局面的键（回合/步数/局数/状态）
    chessRendered: false,    // 是否已经渲染过一帧国际象棋局面（首帧不播走子动画）
    chessMoveCount: 0,       // 上一次渲染时的 moveCount
    chessRound: 0,           // 上一次渲染时的 round
    chessAnim: null,         // 正在播放的走子动画部件
    turnLockUntil: 0,        // 五子棋：对手刚下完后，本地禁止落子的截止时间戳
    turnLockToastAt: 0,      // 本次落子锁是否已经提示过一次
    pendingPromo: null,      // 等待选择升变棋子的走法 { from, to, mode: 'move' | 'remind', kind }
    promoOpen: false,
    chatMap: new Map(),
    chatScrolledOnce: false,
    pendingChat: null,
    chatErrorTimer: null,
    toastTimer: null,
    toastCleanupTimer: null,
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
  var waitBoxEl = $('waitBox'), waitCodeEl = $('waitCode'), waitCopyBtnEl = $('waitCopyBtn'), waitTipEl = $('waitTip');
  var roomIdTextEl = $('roomIdText'), copyInviteBtnEl = $('copyInviteBtn');
  var chipRoleEl = $('chipRole'), chipRoundEl = $('chipRound'), chipSpecEl = $('chipSpec');
  var chatListEl = $('chatList'), chatErrorEl = $('chatError'), chatFormEl = $('chatForm'), chatInputEl = $('chatInput'), chatSendEl = $('chatSend'), chatCountEl = $('chatCount'), chatHintEl = $('chatHint');
  var chatLoginEl = $('chatLogin'), chatLoginBtnEl = $('chatLoginBtn');
  var resultOverlayEl = $('resultOverlay'), resultEmojiEl = $('resultEmoji'), resultTitleEl = $('resultTitle'), resultDescEl = $('resultDesc'), resultRematchEl = $('resultRematch'), rematchBtnEl = $('rematchBtn'), resultCloseBtnEl = $('resultCloseBtn'), resultLeaveBtnEl = $('resultLeaveBtn');
  var confirmOverlayEl = $('confirmOverlay'), confirmTitleEl = $('confirmTitle'), confirmDescEl = $('confirmDesc'), confirmCancelEl = $('confirmCancel'), confirmOkEl = $('confirmOk');
  var promoOverlayEl = $('promoOverlay'), promoChoicesEl = $('promoChoices'), promoCancelEl = $('promoCancel');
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
    if (window.PromptUI) window.PromptUI.fill(toastEl, text, hideToast);
    else toastEl.textContent = text;
    clearTimeout(S.toastCleanupTimer);
    S.toastCleanupTimer = null;
    toastEl.classList.add('show');
    clearTimeout(S.toastTimer);
    S.toastTimer = setTimeout(hideToast, 2400);
  }
  function hideToast() {
    if (!toastEl) return;
    clearTimeout(S.toastTimer);
    S.toastTimer = null;
    toastEl.classList.remove('show');
    clearTimeout(S.toastCleanupTimer);
    S.toastCleanupTimer = setTimeout(function () {
      S.toastCleanupTimer = null;
      if (!toastEl.classList.contains('show')) toastEl.textContent = '';
    }, 220);
  }
  function colorOf(role) { return role === 'black' ? 1 : role === 'white' ? 2 : 0; }
  function myColor() { return colorOf(S.role); }
  function roleName(role) { return role === 'black' ? '黑方' : role === 'white' ? '白方' : '观战'; }
  function toLocal(ts) { return Number(ts) - S.serverOffset; }
  function isChess() { return S.game === CHESS_GAME; }
  function gameTitle() { return isChess() ? '联机国际象棋' : '联机五子棋'; }
  function reasonText(reason) {
    if (reason === 'five') return '五连获胜';
    if (reason === 'checkmate') return '将死';
    if (reason === 'stalemate') return '逼和';
    if (reason === 'fifty') return '50 回合和棋';
    if (reason === 'material') return '子力不足和棋';
    if (reason === 'repetition') return '三次重复和棋';
    if (reason === 'draw') return '平局';
    if (reason === 'resign') return '认输';
    if (reason === 'timeout') return '掉线超时';
    return '对局结束';
  }
  function remainSec(deadline, now) {
    if (!deadline) return 0;
    return Math.max(0, Math.ceil((toLocal(deadline) - now) / 1000));
  }
  function cleanUrl() { return roomUrl(roomId); }
  function inviteUrl() { return inviteBase; }
  function turnColorOf(turn) { return turn === 2 ? 'w' : 'b'; }
  function chessSqLabel(idx) {
    var i = Number(idx);
    if (!isFinite(i) || i < 0 || i > 63) return '';
    return CHESS_FILES.charAt(i & 7) + String(8 - (i >> 3));
  }
  // 把房间状态还原成国际象棋引擎使用的局面对象
  function chessStateOf(room) {
    var c = (room && room.chess) || {};
    var castling = c.castling || {};
    return {
      board: Array.isArray(room && room.board) ? room.board.slice() : [],
      turn: turnColorOf(room && room.turn),
      castling: { wk: !!castling.wk, wq: !!castling.wq, bk: !!castling.bk, bq: !!castling.bq },
      ep: typeof c.ep === 'number' ? c.ep : -1,
      halfmove: c.halfmove || 0,
      fullmove: c.fullmove || 1
    };
  }

  /* ---------------- 棋盘尺寸 / DOM ---------------- */
  function isStar(r, c) {
    return (r === 3 || r === 7 || r === 11) && (c === 3 || c === 7 || c === 11);
  }

  function computeCellSize() {
    if (!boardWrapEl) return 20;
    var cs = window.getComputedStyle(boardWrapEl);
    var inner = boardWrapEl.clientWidth - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0);
    if (isChess()) {
      // 国际象棋棋盘固定 6px 内边距，8 列
      var csize = Math.floor((inner - 12) / 8);
      return Math.max(24, Math.min(csize, 72));
    }
    var size = Math.floor(inner / (SIZE + 1));
    return Math.max(15, Math.min(size, 34));
  }

  function applyBoardSize() {
    if (!boardEl) return;
    if (!S.hasState) return;
    boardEl.style.setProperty('--cell', computeCellSize() + 'px');
  }

  function buildBoardDom() {
    cancelChessMoveAnim();
    S.chessRendered = false;
    S.chessMoveCount = 0;
    S.chessRound = 0;
    boardEl.innerHTML = '';
    var frag = document.createDocumentFragment();
    S.cells = [];
    var chess = isChess();
    var n = chess ? 8 : SIZE;
    boardEl.classList.toggle('chess', chess);
    boardEl.setAttribute('aria-label', chess ? '国际象棋棋盘' : '五子棋棋盘');
    S.boardBuilt = chess ? CHESS_GAME : DEFAULT_GAME;
    for (var r = 0; r < n; r++) {
      for (var c = 0; c < n; c++) {
        var el = document.createElement('div');
        el.dataset.r = r;
        el.dataset.c = c;
        el.setAttribute('role', 'gridcell');
        if (chess) {
          el.className = 'cell ' + ((r + c) % 2 === 0 ? 'light' : 'dark');
          el.setAttribute('aria-label', CHESS_FILES.charAt(c) + String(8 - r));
          if (r === 7) {
            var cf = document.createElement('span');
            cf.className = 'coord coord-file';
            cf.textContent = CHESS_FILES.charAt(c);
            cf.setAttribute('aria-hidden', 'true');
            el.appendChild(cf);
          }
          if (c === 0) {
            var cr = document.createElement('span');
            cr.className = 'coord coord-rank';
            cr.textContent = String(8 - r);
            cr.setAttribute('aria-hidden', 'true');
            el.appendChild(cr);
          }
        } else {
          el.className = 'cell' + (isStar(r, c) ? ' star' : '');
        }
        frag.appendChild(el);
        S.cells.push(el);
      }
    }
    boardEl.appendChild(frag);
  }

  // 保证棋盘 DOM 与当前房间的游戏一致（初始化时默认按五子棋建，首个 state 到达后若是象棋则重建）
  function ensureBoardDom() {
    var want = isChess() ? CHESS_GAME : DEFAULT_GAME;
    var wantLen = isChess() ? 64 : SIZE * SIZE;
    if (S.boardBuilt === want && S.cells.length === wantLen) return;
    clearRemindMarker();
    buildBoardDom();
  }

  function clearChessSelection() {
    S.selected = -1;
    S.legal = [];
    S.selKey = '';
  }

  /* ---------------- 国际象棋走子动画（飞行棋子 + 被吃棋子淡出） ---------------- */

  function prefersReducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function cancelChessMoveAnim() {
    var parts = S.chessAnim;
    S.chessAnim = null;
    if (!parts) return;
    for (var i = 0; i < parts.length; i++) {
      try { if (parts[i].anim) parts[i].anim.cancel(); } catch (e) { /* ignore */ }
      parts[i].finish();
    }
  }

  function createChessFlyNode(cellIdx, glyph, colorCls) {
    var cell = S.cells[cellIdx];
    if (!cell || !boardEl || !glyph) return null;
    var br = boardEl.getBoundingClientRect();
    var cr = cell.getBoundingClientRect();
    if (!cr.width) return null;
    var fly = document.createElement('span');
    fly.className = 'piece-fly ' + colorCls;
    fly.textContent = glyph;
    fly.setAttribute('aria-hidden', 'true');
    fly.style.left = (cr.left - br.left) + 'px';
    fly.style.top = (cr.top - br.top) + 'px';
    fly.style.width = cr.width + 'px';
    fly.style.height = cr.height + 'px';
    boardEl.appendChild(fly);
    return fly;
  }

  function animateChessMove(move) {
    if (!move || !boardEl || typeof move.from !== 'number' || typeof move.to !== 'number' || move.from === move.to) return;
    if (prefersReducedMotion()) return;
    cancelChessMoveAnim();
    var parts = [];
    var movingCls = String(move.piece || '').toUpperCase() === String(move.piece || '') ? 'white' : 'black';
    var dist = Math.max(Math.abs((move.to & 7) - (move.from & 7)), Math.abs((move.to >> 3) - (move.from >> 3)));
    var duration = Math.min(260, 170 + dist * 14);

    function addSlide(fromIdx, toIdx, glyph, cls) {
      if (fromIdx === toIdx || !glyph) return;
      var fromEl = S.cells[fromIdx], toEl = S.cells[toIdx];
      if (!fromEl || !toEl) return;
      var target = toEl.querySelector('.piece');
      var fly = createChessFlyNode(fromIdx, glyph, cls);
      if (!fly) return;
      if (target) target.classList.add('piece-arriving');
      var fr = fromEl.getBoundingClientRect(), tr = toEl.getBoundingClientRect();
      var dx = tr.left - fr.left, dy = tr.top - fr.top;
      var anim = null;
      if (fly.animate) {
        anim = fly.animate([
          { transform: 'translate(0px, -2%) scale(1)' },
          { transform: 'translate(' + (dx * 0.5) + 'px, ' + (dy * 0.5) + 'px) translateY(-2%) scale(1.08)', offset: 0.55 },
          { transform: 'translate(' + dx + 'px, ' + dy + 'px) translateY(-2%) scale(1)' }
        ], { duration: duration, easing: 'cubic-bezier(0.25, 0.7, 0.3, 1)' });
      }
      var done = false;
      var part = {
        anim: anim,
        finish: function () {
          if (done) return;
          done = true;
          if (target) target.classList.remove('piece-arriving');
          if (fly.parentNode) fly.parentNode.removeChild(fly);
        }
      };
      if (anim) anim.onfinish = part.finish; else part.finish();
      parts.push(part);
    }

    // 主棋子：升变时用升变后的棋子字形
    var toPiece = S.cells[move.to] ? S.cells[move.to].querySelector('.piece') : null;
    var mainGlyph = (move.promotion && toPiece) ? toPiece.textContent : (CHESS_GLYPHS[String(move.piece || '').toLowerCase()] || '');
    addSlide(move.from, move.to, mainGlyph, movingCls);

    // 王车易位：车与王同步滑动
    if (move.castle === 'K' || move.castle === 'Q') {
      var rookFrom = move.castle === 'K' ? (movingCls === 'white' ? 63 : 7) : (movingCls === 'white' ? 56 : 0);
      var rookTo = move.castle === 'K' ? move.to - 1 : move.to + 1;
      addSlide(rookFrom, rookTo, CHESS_GLYPHS.r, movingCls);
    }

    // 被吃掉的棋子：原地缩小旋转淡出（吃过路兵时在被吃兵原来的格子上）
    if (move.captured) {
      var capSq = move.ep ? move.to + (movingCls === 'white' ? 8 : -8) : move.to;
      var capGlyph = CHESS_GLYPHS[String(move.captured).toLowerCase()] || '';
      var ghost = createChessFlyNode(capSq, capGlyph, movingCls === 'white' ? 'black' : 'white');
      if (ghost) {
        var capAnim = null;
        if (ghost.animate) {
          capAnim = ghost.animate([
            { transform: 'translate(0px, -2%) scale(1) rotate(0deg)', opacity: 1, offset: 0 },
            { transform: 'translate(0px, -2%) scale(1.06) rotate(0deg)', opacity: 1, offset: 0.45 },
            { transform: 'translate(0px, -2%) scale(0.5) rotate(14deg)', opacity: 0 }
          ], { duration: Math.round(duration * 0.85), easing: 'ease-in' });
        }
        (function (g, a) {
          var cDone = false;
          var cPart = {
            anim: a,
            finish: function () {
              if (cDone) return;
              cDone = true;
              if (g.parentNode) g.parentNode.removeChild(g);
            }
          };
          if (a) a.onfinish = cPart.finish; else cPart.finish();
          parts.push(cPart);
        })(ghost, capAnim);
      }
    }
    S.chessAnim = parts;
  }

  /* 国际象棋幂等渲染：棋子、选中高亮、合法落点、最近一步、将军红框 */
  function renderChessBoard() {
    var room = S.room;
    if (!room) return;
    var board = Array.isArray(room.board) ? room.board : [];
    var last = room.lastMove;
    var roundNow = Number(room.round) || 1;
    var moveNow = Number(room.moveCount) || 0;
    // 仅当已渲染过同一局、步数恰好 +1 时才播放走子动画；首帧/换局/悔棋/选择变化都不重播
    var animMove = null;
    if (S.chessRendered && last && typeof last.from === 'number' && typeof last.to === 'number' && last.from !== last.to &&
        roundNow === S.chessRound && moveNow === S.chessMoveCount + 1) {
      animMove = last;
    }
    var legalMap = Object.create(null);
    var capMap = Object.create(null);
    var castleMap = Object.create(null);
    if (S.selected >= 0) {
      for (var k = 0; k < S.legal.length; k++) {
        var m = S.legal[k];
        legalMap[m.to] = true;
        if (m.captured || (m.flags && m.flags.ep)) capMap[m.to] = true;
        if (m.flags && m.flags.castle) castleMap[m.to] = true;
      }
    }
    var checkSq = -1;
    var CE = window.ChessEngine;
    if (room.check && CE && CE.findKing) {
      checkSq = CE.findKing(board, turnColorOf(room.turn));
    }
    for (var i = 0; i < 64; i++) {
      var el = S.cells[i];
      if (!el) continue;
      var p = board[i] || '';
      var existing = el.querySelector('.piece');
      if (!p) {
        if (existing) existing.remove();
      } else {
        var cls = 'piece ' + (p === p.toUpperCase() ? 'white' : 'black');
        var glyph = CHESS_GLYPHS[p.toLowerCase()] || '';
        if (existing) {
          if (existing.__piece !== p) {
            existing.__piece = p;
            existing.className = cls;
            existing.textContent = glyph;
          }
        } else {
          var node = document.createElement('span');
          node.className = cls;
          node.__piece = p;
          node.textContent = glyph;
          node.setAttribute('aria-hidden', 'true');
          el.appendChild(node);
        }
      }
      el.classList.toggle('occupied', !!p);
      el.classList.toggle('selected', S.selected === i);
      el.classList.toggle('legal', !!legalMap[i] && !capMap[i]);
      el.classList.toggle('legal-capture', !!legalMap[i] && !!capMap[i]);
      el.classList.toggle('legal-castle', !!castleMap[i]);
      el.classList.toggle('last-from', !!(last && last.from === i));
      el.classList.toggle('last-to', !!(last && last.to === i));
      el.classList.toggle('check', checkSq === i);
    }
    S.chessRendered = true;
    S.chessRound = roundNow;
    S.chessMoveCount = moveNow;
    if (animMove) animateChessMove(animMove);
    else if (!last) cancelChessMoveAnim();
  }

  /* 幂等渲染：已有同色棋子只更新 class，避免动画重播；保留提醒标记节点 */
  function renderBoard() {
    if (isChess()) { renderChessBoard(); return; }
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

  function sideRoleLabel(side) {
    // 国际象棋白方先行、黑方后手；五子棋黑方先手、白方后手
    if (isChess()) return side === 'white' ? '白方 · 先手' : '黑方 · 后手';
    return side === 'black' ? '黑方 · 先手' : '白方 · 后手';
  }

  function sideSub(side, p, now) {
    var room = S.room;
    if (!p) return { text: sideRoleLabel(side), cls: '' };
    var selfLabel = isChess() ? (side === 'white' ? '执白先行' : '执黑后手') : (side === 'black' ? '执黑先手' : '执白后手');
    var base = S.role === side ? ('你 · ' + selfLabel) : sideRoleLabel(side);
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
    var title = gameTitle();
    setText(pageTitleEl, title + ' · ' + room.id);
    document.title = '房间 ' + room.id + ' · ' + title;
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
    if (waitTipEl) {
      setText(waitTipEl, isChess()
        ? '白方先行 · 房主随机执黑或执白 · 好友加入后执另一方 · 其他朋友可随时进来观战和聊天'
        : '房主随机执黑或执白 · 好友加入后执另一方 · 其他朋友可随时进来观战和聊天');
    }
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
      var checked = !!room.check;
      if (isChess()) {
        if (my) {
          if (turn === my) { text = checked ? '⚠️ 将军！请应将' : '♟ 轮到你走棋'; cls = 'mine'; }
          else { text = checked ? '⚠️ 对手被将军了！' : '⏳ 等待对手走棋…'; cls = 'waiting-turn'; }
        } else {
          text = '♟ 对局进行中 · 轮到' + (turn === 1 ? '黑方' : '白方') + (checked ? '（将军！）' : '');
          cls = 'spectating';
        }
      } else if (my) {
        if (turn === my) { text = (my === 1 ? '⚫' : '⚪') + ' 轮到你落子'; cls = 'mine'; }
        else { text = (turn === 1 ? '⚫' : '⚪') + ' 等待对手落子…'; cls = 'waiting-turn'; }
      } else {
        text = (turn === 1 ? '⚫' : '⚪') + ' 对局进行中 · 轮到' + (turn === 1 ? '黑方' : '白方');
        cls = 'spectating';
      }
      var sub = isChess()
        ? ('第 ' + room.round + ' 局 · 已走 ' + (Number(room.moveCount) || 0) + ' 步' + (room.lastMove && room.lastMove.notation ? ' · 最近 ' + room.lastMove.notation : ''))
        : ('第 ' + room.round + ' 局 · 已下 ' + (Number(room.moveCount) || 0) + ' 手');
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
      if (isChess()) t = win === 1 ? '♚ 黑方获胜' : '♔ 白方获胜';
      else t = win === 1 ? '⚫ 黑方获胜' : '⚪ 白方获胜';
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
    var list = S.remindCellEls || [];
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      el.classList.remove('remind-mine', 'remind-theirs');
      var mark = el.querySelector('.remind-mark');
      if (mark) mark.remove();
    }
    S.remindCellEls = [];
    S.remindCellEl = null;
    S.remindMarkerKey = '';
  }

  function addRemindMark(el, kind) {
    if (!el) return;
    el.classList.add(kind === 'mine' ? 'remind-mine' : 'remind-theirs');
    var mark = document.createElement('span');
    mark.className = 'remind-mark';
    mark.setAttribute('aria-hidden', 'true');
    el.appendChild(mark);
    S.remindCellEls.push(el);
  }

  function setRemindMarker(r, c, kind) {
    var key = r + ',' + c + ',' + kind;
    if (S.remindMarkerKey === key) return;
    clearRemindMarker();
    var el = S.cells[r * SIZE + c];
    if (!el) return;
    addRemindMark(el, kind);
    S.remindCellEl = el;
    S.remindMarkerKey = key;
  }

  function setChessRemindMarker(rem, kind) {
    var key = 'chess:' + rem.from + ',' + rem.to + ',' + kind;
    if (S.remindMarkerKey === key) return;
    clearRemindMarker();
    addRemindMark(S.cells[Number(rem.from)], kind);
    addRemindMark(S.cells[Number(rem.to)], kind);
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
    var rem = active.rem;
    var sec = Math.max(1, Math.ceil(active.left / 1000));
    var kind, text;
    if (isChess()) {
      var mv = chessSqLabel(rem.from) + ' → ' + chessSqLabel(rem.to);
      if (my && rem.fromColor === my) {
        kind = 'mine';
        text = '已提醒对手：建议走 ' + mv + '（' + sec + ' 秒后消失）';
      } else if (my) {
        kind = 'theirs';
        text = '对手建议你走 ' + mv + '（' + sec + ' 秒后消失）';
      } else {
        kind = 'spectate';
        text = (rem.fromColor === 1 ? '黑方' : '白方') + ' 提醒对手：建议走 ' + mv + '（' + sec + ' 秒后消失）';
      }
    } else {
      var coord = WZQ.coordLabel(rem.r, rem.c);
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
    }
    if (S.remindBarKey !== kind + '|' + text) {
      S.remindBarKey = kind + '|' + text;
      remindBarEl.className = 'remind-bar ' + kind;
      remindBarEl.textContent = text;
    }
    if (isChess()) setChessRemindMarker(rem, my && rem.fromColor === my ? 'mine' : 'theirs');
    else setRemindMarker(rem.r, rem.c, my && rem.fromColor === my ? 'mine' : 'theirs');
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
    clearTimeout(S.chatErrorTimer);
    if (window.PromptUI) window.PromptUI.show(chatErrorEl, text, {
      onClose: function () {
        clearTimeout(S.chatErrorTimer);
        S.chatErrorTimer = null;
        window.PromptUI.hide(chatErrorEl);
      }
    });
    else { chatErrorEl.textContent = text; chatErrorEl.classList.remove('hidden'); }
    S.chatErrorTimer = setTimeout(function () {
      S.chatErrorTimer = null;
      if (window.PromptUI) window.PromptUI.hide(chatErrorEl);
      else chatErrorEl.classList.add('hidden');
    }, 2800);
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
    var reason = res.reason || (isChess() ? 'draw' : 'five');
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
    if (isChess()) {
      if (win === 0) {
        if (reason === 'stalemate') desc = '逼和！轮到走棋的一方无子可动，本局平局。';
        else if (reason === 'fifty') desc = '50 回合内双方都没有吃子或移动兵，本局平局。';
        else if (reason === 'material') desc = '双方剩余子力不足以将杀，本局平局。';
        else if (reason === 'repetition') desc = '同一局面出现三次，本局平局。';
        else desc = '双方握手言和，本局平局。';
      } else if (reason === 'checkmate') desc = roleName(winSide) + ' ' + winNick + ' 将死对手，拿下本局！';
      else if (reason === 'resign') desc = roleName(loseSide) + ' ' + loseNick + ' 认输，' + roleName(winSide) + ' ' + winNick + ' 获胜。';
      else if (reason === 'timeout') desc = roleName(loseSide) + ' ' + loseNick + ' 掉线超时，' + roleName(winSide) + ' ' + winNick + ' 获胜。';
      else desc = '本局结束。';
    } else if (win === 0) desc = '棋盘已下满，势均力敌，本局平局。';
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

  /* ---------------- 遮罩层打开 / 关闭动画 ---------------- */
  var OVERLAY_CLOSE_MS = 190;
  var overlayCloseTimers = {};

  function prefersReducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function overlayOpen(el, key) {
    if (!el) return;
    var t = overlayCloseTimers[key];
    if (t) { clearTimeout(t); overlayCloseTimers[key] = null; }
    el.classList.remove('closing');
    el.classList.remove('hidden');
  }

  function overlayHideImmediate(el, key) {
    if (!el) return;
    var t = overlayCloseTimers[key];
    if (t) { clearTimeout(t); overlayCloseTimers[key] = null; }
    el.classList.remove('closing');
    el.classList.add('hidden');
  }

  function overlayClose(el, key) {
    if (!el || el.classList.contains('hidden')) return;
    if (el.classList.contains('closing')) return;
    if (prefersReducedMotion()) { overlayHideImmediate(el, key); return; }
    el.classList.add('closing');
    var t = overlayCloseTimers[key];
    if (t) clearTimeout(t);
    overlayCloseTimers[key] = setTimeout(function () {
      overlayCloseTimers[key] = null;
      el.classList.remove('closing');
      el.classList.add('hidden');
    }, OVERLAY_CLOSE_MS);
  }

  function openResultOverlay() {
    if (!S.room || S.room.status !== 'finished') return;
    S.resultOpen = true;
    renderResultContent();
    overlayOpen(resultOverlayEl, 'result');
  }

  function closeResultOverlay() {
    if (!S.resultOpen) return;
    S.resultOpen = false;
    overlayClose(resultOverlayEl, 'result');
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
        overlayOpen(resultOverlayEl, 'result');
      } else if (S.resultOpen) {
        overlayOpen(resultOverlayEl, 'result');
      }
    } else {
      S.resultOpen = false;
      overlayClose(resultOverlayEl, 'result');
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
    overlayOpen(confirmOverlayEl, 'confirm');
  }

  function closeConfirm() {
    S.confirmOpen = false;
    overlayClose(confirmOverlayEl, 'confirm');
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
    overlayHideImmediate(resultOverlayEl, 'result');
    overlayHideImmediate(confirmOverlayEl, 'confirm');
    overlayHideImmediate(promoOverlayEl, 'promo');
    overlayHideImmediate(reconnectOverlayEl, 'reconnect');
    S.resultOpen = false;
    S.confirmOpen = false;
    S.promoOpen = false;
    S.pendingPromo = null;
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
    if (showOverlay) overlayOpen(reconnectOverlayEl, 'reconnect');
    else overlayClose(reconnectOverlayEl, 'reconnect');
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
    if (wantCreate) {
      q += '&create=1';
      // 创建房间时告诉服务端要创建哪种棋类房间（不带时默认五子棋）
      if (gameParam) q += '&game=' + encodeURIComponent(gameParam);
    } else if (wantSpectate) q += '&spectate=1';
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
    // 以服务端下发的游戏类型为准（旧房间没有 game 字段时按五子棋处理）
    var roomGame = msg.room.game === CHESS_GAME ? CHESS_GAME : DEFAULT_GAME;
    S.game = roomGame;
    if (gameParam !== roomGame) { gameParam = roomGame; updateInviteBase(); }
    // 五子棋：识别“对手刚刚落子、现在轮到自己”，开启短暂的本地落子锁（防止原本想点提醒却误落子）
    var myC = colorOf(newRole);
    var prevSameRound = !!(prev && prev.id === msg.room.id && (Number(prev.round) || 1) === (Number(msg.room.round) || 1));
    if (roomGame !== CHESS_GAME && myC && prevSameRound &&
        prev.status === 'playing' && msg.room.status === 'playing' &&
        Number(prev.turn) !== myC && Number(msg.room.turn) === myC &&
        (Number(msg.room.moveCount) || 0) === (Number(prev.moveCount) || 0) + 1) {
      S.turnLockUntil = Date.now() + TURN_LOCK_MS;
    } else if (!prevSameRound || msg.room.status !== 'playing') {
      S.turnLockUntil = 0;
    }
    // 是否游客以服务端下发为准（游客只能查看和观战，不能聊天）
    S.guest = !!(msg.you && msg.you.guest);
    if (S.guest) S.me = null;
    S.hasState = true;
    S.moveLockAt = 0;
    S.rematchPending = false;
    S.remindPending = false;

    // 入座后（以及游客查看时）把地址里的 create=1 / spectate=1 清理掉，避免复制地址给好友时对方被拒绝
    var stripped = false;
    if ((S.role !== 'spectator' || S.guest) && (wantCreate || wantSpectate)) {
      wantCreate = false;
      wantSpectate = false;
      stripped = true;
      try { window.history.replaceState(null, '', cleanUrl()); } catch (e) { /* ignore */ }
    }
    // 国际象棋房间：地址里还没有 game 参数时补上，刷新或复制链接都不会丢；五子棋房间则清掉多余的 game 参数
    if (!stripped && roomGame !== DEFAULT_GAME) {
      try {
        var curParams = new URLSearchParams(window.location.search);
        if (curParams.get('game') !== roomGame) {
          curParams.set('game', roomGame);
          window.history.replaceState(null, '', window.location.pathname + '?' + curParams.toString());
        }
      } catch (e) { /* ignore */ }
    } else if (!stripped) {
      try {
        var curParams2 = new URLSearchParams(window.location.search);
        if (curParams2.has('game')) {
          curParams2.delete('game');
          var qs2 = curParams2.toString();
          window.history.replaceState(null, '', window.location.pathname + (qs2 ? '?' + qs2 : ''));
        }
      } catch (e) { /* ignore */ }
    }
    // 自己发出的提醒：同步冷却截止时间
    if (msg.room.reminder && msg.room.reminder.fromColor === myColor()) {
      var cu = toLocal(msg.room.reminder.createdAt) + 2000;
      if (Date.now() < toLocal(msg.room.reminder.expiresAt) && cu > S.remindCooldownUntil) S.remindCooldownUntil = cu;
    }

    // 国际象棋：局面发生变化（走子/换局/结束）后清除本地选子与升变弹窗
    if (roomGame === CHESS_GAME) {
      var bkey = roomGame + ':' + msg.room.id + ':' + (msg.room.round || 1) + ':' + (msg.room.moveCount || 0) + ':' + (msg.room.turn || 0) + ':' + msg.room.status;
      if (S.chessBoardKey && bkey !== S.chessBoardKey) {
        clearChessSelection();
        // 走子/换局/结束后关闭升变弹窗也走淡出动画，避免新状态一到就直接消失
        closePromoOverlay(false);
      }
      S.chessBoardKey = bkey;
    } else {
      clearChessSelection();
      closePromoOverlay(true);
      S.chessBoardKey = '';
    }

    S.winSet = Object.create(null);
    if (roomGame !== CHESS_GAME) {
      var wl = msg.room.winLine || [];
      for (var i = 0; i < wl.length; i++) S.winSet[wl[i].r * SIZE + wl[i].c] = true;
    }

    gateEl.classList.add('hidden');
    S.gateState = null;
    roomMainEl.classList.remove('hidden');
    leaveBtnEl.classList.remove('hidden');
    overlayClose(reconnectOverlayEl, 'reconnect');

    ensureBoardDom();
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
    } else if (code === 'IT_IS_YOUR_TURN' || code === 'BAD_MOVE' || code === 'CELL_OCCUPIED' || code === 'BAD_REMIND' || code === 'REMIND_OCCUPIED' || code === 'ILLEGAL_MOVE' || code === 'EMPTY_SQUARE' || code === 'NOT_YOUR_PIECE') {
      S.remindPending = false;
      S.remindCooldownUntil = 0;
    }
    // 国际象棋走子/提醒被拒后收起选子，方便重新选择
    if (isChess() && S.room) {
      clearChessSelection();
      if (S.room.status === 'playing') renderChessBoard();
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
        { label: '以普通方式进入', kind: 'primary', href: roomUrl(roomId) },
        { label: '返回大厅', kind: 'ghost', href: LOBBY_URL }
      ];
    } else if (code === 'HOST_OFFLINE') {
      icon = '💤';
      title = '房主暂时掉线';
      actions = [
        { label: '改为观战进入', kind: 'primary', href: roomUrl(roomId, '&spectate=1') },
        { label: '返回大厅', kind: 'ghost', href: LOBBY_URL }
      ];
    } else if (code === 'UNSUPPORTED_GAME') {
      icon = '🎮';
      title = '暂不支持该联机游戏';
      desc = msg.message || '暂不支持创建该联机游戏房间，请返回大厅重新选择。';
      actions = [{ label: '返回大厅', kind: 'primary', href: LOBBY_URL }];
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

  /* ---------------- 国际象棋交互：选子 / 走子 / 提醒 / 升变 ---------------- */
  function selectedCandidates(to) {
    var out = [];
    for (var i = 0; i < S.legal.length; i++) if (S.legal[i].to === to) out.push(S.legal[i]);
    return out;
  }

  function selectChessSquare(idx, cs, turnColor) {
    var CE = window.ChessEngine;
    var piece = cs.board[idx];
    if (!piece || !CE || CE.pieceColor(piece) !== turnColor) return false;
    S.selected = idx;
    S.selKey = S.chessBoardKey;
    S.legal = [];
    var all = CE.generateMoves(cs);
    for (var i = 0; i < all.length; i++) if (all[i].from === idx) S.legal.push(all[i]);
    return true;
  }

  function sendChessMove(from, to, promotion) {
    if (S.moveLockAt && Date.now() - S.moveLockAt < 1800) return false;
    S.moveLockAt = Date.now();
    var lockAt = S.moveLockAt;
    var payload = { type: 'move', from: from, to: to };
    if (promotion) payload.promotion = promotion;
    try {
      S.ws.send(JSON.stringify(payload));
    } catch (e) {
      S.moveLockAt = 0;
      showToast('发送失败，请检查网络后重试');
      return false;
    }
    setTimeout(function () { if (S.moveLockAt === lockAt) S.moveLockAt = 0; }, 1900);
    return true;
  }

  function sendChessRemind(from, to, promotion) {
    if (Date.now() < S.remindCooldownUntil) {
      var sec = Math.max(1, Math.ceil((S.remindCooldownUntil - Date.now()) / 1000));
      showToast('提醒太频繁，请 ' + sec + ' 秒后再试');
      return false;
    }
    if (S.remindPending) return false;
    S.remindPending = true;
    S.remindCooldownUntil = Date.now() + 2000;
    var payload = { type: 'remind', from: from, to: to };
    if (promotion) payload.promotion = promotion;
    try {
      S.ws.send(JSON.stringify(payload));
    } catch (e) {
      S.remindPending = false;
      S.remindCooldownUntil = 0;
      showToast('发送失败，请检查网络后重试');
      return false;
    }
    // 服务端无响应时恢复可提醒状态
    setTimeout(function () { if (S.remindPending) S.remindPending = false; }, 2200);
    updateDynamic();
    return true;
  }

  function openPromoOverlay(pending) {
    S.pendingPromo = pending;
    S.promoOpen = true;
    overlayOpen(promoOverlayEl, 'promo');
  }

  function closePromoOverlay(immediate) {
    S.promoOpen = false;
    S.pendingPromo = null;
    if (immediate) overlayHideImmediate(promoOverlayEl, 'promo');
    else overlayClose(promoOverlayEl, 'promo');
  }

  function cancelPromo() {
    if (!S.promoOpen) return;
    closePromoOverlay(false);
    clearChessSelection();
    if (S.room && isChess()) renderChessBoard();
  }

  function choosePromo(type) {
    var pp = S.pendingPromo;
    if (!pp) return;
    var want = String(type || '').toLowerCase();
    closePromoOverlay(false);
    clearChessSelection();
    renderChessBoard();
    if (pp.mode === 'remind') sendChessRemind(pp.from, pp.to, want);
    else sendChessMove(pp.from, pp.to, want);
  }

  function onChessCellClick(r, c) {
    if (S.ended || S.leaving || S.pageLeaving || S.confirmOpen || S.promoOpen) return;
    var room = S.room;
    if (!room) return;
    var my = myColor();

    if (room.status === 'waiting') {
      if (!my) showToast(spectatorDenyText());
      else showToast('等待另一位玩家加入后就可以走棋啦');
      return;
    }
    if (room.status === 'finished') {
      if (!S.resultOpen) showToast('本局已结束，点击「查看结果」可以和对手再来一局');
      return;
    }
    if (!my) { showToast(spectatorDenyText()); return; }
    if (!S.wsOpen || !S.ws || S.ws.readyState !== 1) { showToast('连接已断开，正在重连，请稍候'); return; }

    var CE = window.ChessEngine;
    if (!CE || !CE.generateMoves) { showToast('棋盘引擎加载中，请稍候再试'); return; }
    var idx = r * 8 + c;
    var cs = chessStateOf(room);
    var turnColor = cs.turn;
    var isMyTurn = room.turn === my;
    // 局面已经变化（例如刚收到新 state 但本地选择还停留在旧局面）时丢弃旧选择
    if (S.selected >= 0 && S.selKey !== S.chessBoardKey) clearChessSelection();

    if (S.selected < 0) {
      // 还没选中棋子：只能选择“轮到走棋一方”的棋子（自己的回合选己方子；对手回合选对手子用于发提醒）
      var p = cs.board[idx];
      if (!p) return;
      if (CE.pieceColor(p) !== turnColor) {
        showToast(isMyTurn ? '请选择自己的棋子' : '请选择轮到走棋一方的棋子来提醒');
        return;
      }
      selectChessSquare(idx, cs, turnColor);
      renderChessBoard();
      return;
    }

    var cands = selectedCandidates(idx);
    if (cands.length) {
      if (cands.length > 1) {
        // 兵升变：弹窗选择升变棋子（后/车/象/马）
        openPromoOverlay({ from: S.selected, to: idx, mode: isMyTurn ? 'move' : 'remind', cands: cands });
        return;
      }
      var from = S.selected;
      if (isMyTurn) {
        if (S.moveLockAt && Date.now() - S.moveLockAt < 1800) return;
        clearChessSelection();
        renderChessBoard();
        sendChessMove(from, idx, '');
      } else {
        if (Date.now() < S.remindCooldownUntil) {
          clearChessSelection();
          renderChessBoard();
          var sec = Math.max(1, Math.ceil((S.remindCooldownUntil - Date.now()) / 1000));
          showToast('提醒太频繁，请 ' + sec + ' 秒后再试');
          return;
        }
        if (S.remindPending) return;
        clearChessSelection();
        renderChessBoard();
        sendChessRemind(from, idx, '');
      }
      return;
    }

    // 点到另一枚可走的棋子：改选；点到空白或不能吃的对方棋子：取消选择
    var p2 = cs.board[idx];
    if (p2 && CE.pieceColor(p2) === turnColor) selectChessSquare(idx, cs, turnColor);
    else clearChessSelection();
    renderChessBoard();
  }

  /* ---------------- 棋盘点击：落子 / 提醒 ---------------- */
  function spectatorDenyText() {
    if (S.guest) return '未登录只能查看房间和观战，登录后才能加入对局和聊天';
    return isChess() ? '观战者只能观看和聊天，不能走棋或提醒' : '观战者只能观看和聊天，不能落子或提醒';
  }

  function onCellClick(r, c) {
    if (isChess()) { onChessCellClick(r, c); return; }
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

    // 对手刚落完子后的极短保护期：忽略这次点击，避免“点提醒”刚好撞上对手落子而误下
    if (room.turn === my && Date.now() < S.turnLockUntil) {
      if (S.turnLockToastAt !== S.turnLockUntil) {
        S.turnLockToastAt = S.turnLockUntil;
        showToast('对手刚下完，稍等片刻再落子');
      }
      return;
    }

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

    if (promoChoicesEl) {
      promoChoicesEl.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest('[data-promo]') : null;
        if (!btn) return;
        choosePromo(btn.getAttribute('data-promo'));
      });
    }
    if (promoCancelEl) promoCancelEl.addEventListener('click', cancelPromo);
    if (promoOverlayEl) {
      promoOverlayEl.addEventListener('click', function (ev) { if (ev.target === promoOverlayEl) cancelPromo(); });
    }

    document.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Escape') return;
      if (S.promoOpen) { cancelPromo(); return; }
      if (S.confirmOpen) { closeConfirm(); return; }
      if (S.resultOpen) closeResultOverlay();
    });

    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') nudgeConnection();
    });
    // 页面跳转/关闭或进入往返缓存（bfcache）时主动断开连接，避免已离开的页面仍被服务端计为在线/观战；
    // 若从往返缓存恢复，则重新建立连接（玩家按重连处理，观战者重新计数）。
    window.addEventListener('pagehide', function () {
      if (S.ended || S.leaving) return;
      closeSocket();
    });
    window.addEventListener('pageshow', function (ev) {
      if (!ev.persisted) return;
      if (S.pageLeaving || S.ended || S.leaving) return;
      S.reconnectAttempt = 0;
      connect();
    });
    window.addEventListener('online', nudgeConnection);
    window.addEventListener('resize', function () { if (S.hasState) applyBoardSize(); });
    if (window.ResizeObserver && boardWrapEl) {
      try { new ResizeObserver(function () { if (S.hasState) applyBoardSize(); }).observe(boardWrapEl); } catch (e) { /* ignore */ }
    }
  }

  /* ---------------- 启动 ---------------- */
  function init() {
    // 地址里带了 game=chess-online 时先按国际象棋构建棋盘，避免等待首个 state 时闪一下五子棋棋盘；最终以服务端下发为准
    if (gameParam === CHESS_GAME) {
      S.game = CHESS_GAME;
      document.title = '房间 ' + roomId + ' · 联机国际象棋';
    }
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

  // 引擎脚本（type="module"）可能晚于首个 state 到达：就绪后补一次国际象棋渲染（将军红光/选子依赖引擎）
  var engineSeen = false;
  function tick() {
    if (!engineSeen && window.ChessEngine) {
      engineSeen = true;
      if (S.room && isChess() && S.hasState && !S.pageLeaving && !S.ended && !S.leaving) renderChessBoard();
    }
    if (!S.room || S.pageLeaving || S.ended || S.leaving) return;
    updateDynamic();
  }

  init();
})();
