// 联机五子棋房间服务（Cloudflare Durable Objects + WebSocket Hibernation）
// - WuziqiLobby：全局唯一，维护房间列表并实时推送给大厅里的所有连接
// - WuziqiRoom：每个房间一个对象，负责棋盘裁判、观战、提醒、聊天、断线重连、再来一局

import { DurableObject } from 'cloudflare:workers';
import {
  BOARD_SIZE, BLACK, WHITE, EMPTY,
  createEmptyBoard, cellIndex, coordLabel, roleLabel,
  checkWin, isBoardFull, sanitizeChatText, CHAT_HISTORY_MAX
} from './game.js';
import ChessEngine from './chess-engine.js';

/* ---------------- 规则常量 ---------------- */

const ROOM_ID_RE = /^\d{6}$/;
const DEFAULT_GAME = 'wuziqi-online';
const CHESS_GAME = 'chess-online';
const ONLINE_GAMES = new Set([DEFAULT_GAME, CHESS_GAME]); // 统一大厅当前支持创建房间的联机游戏
const CHESS_MAX_MOVES_KEPT = 60;            // 仅保留最近若干步棋谱用于展示
const CHESS_MAX_REP_KEYS = 300;             // 局面重复检测保留的最近局面数
const DISCONNECT_GRACE_MS = 30 * 1000;      // 掉线后保留座位 30 秒
const REMIND_TTL_MS = 10 * 1000;            // 提醒标记保留 10 秒
const REMIND_COOLDOWN_MS = 2 * 1000;        // 同一玩家提醒间隔
const CHAT_MIN_INTERVAL_MS = 500;           // 聊天最小发送间隔
const CHAT_WINDOW_MS = 10 * 1000;
const CHAT_WINDOW_MAX = 10;                 // 10 秒内最多 10 条
const FINISHED_TTL_MS = 30 * 60 * 1000;     // 对局结束后保留 30 分钟（看结果/再来一局）
const HEARTBEAT_INTERVAL_MS = 15 * 1000;    // 心跳检查间隔
// 浏览器后台标签页的定时器可能被限制到约 1 分钟一次，阈值留足余量避免误判掉线
const HEARTBEAT_STALE_MS = 100 * 1000;      // 超过 100 秒没有任何客户端消息视为掉线
const MAX_ROOMS = 100;                      // 大厅同时展示的房间上限
const LOBBY_CREATE_COOLDOWN_MS = 1000;
const LOBBY_MAX_HOSTED = 5;                 // 同一用户同时作为房主的未结束房间上限
const LOBBY_PENDING_TTL_MS = 15 * 1000;
const LOBBY_RECENT_TTL_MS = 60 * 60 * 1000; // 结束的房间 1 小时内不复用房间号

const CLOSE_DISSOLVED = 4000;
const CLOSE_EXPIRED = 4001;
const CLOSE_REJECTED = 4004;
const CLOSE_HEARTBEAT = 4008;

/* ---------------- 小工具 ---------------- */

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

function isWebSocketUpgrade(request) {
  return String(request.headers.get('Upgrade') || '').toLowerCase() === 'websocket';
}

function safeSend(ws, data) {
  try {
    ws.send(typeof data === 'string' ? data : JSON.stringify(data));
  } catch (e) { /* 连接已断开 */ }
}

function safeClose(ws, code, reason) {
  try {
    ws.close(code, reason);
  } catch (e) { /* 可能已经被关闭 */ }
}

function replyClose(ws, code, reason) {
  if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) {
    safeClose(ws, code, reason);
  } else {
    try { ws.close(); } catch (e) { /* ignore */ }
  }
}

function makeCid() {
  try { return crypto.randomUUID(); } catch (e) { return Date.now().toString(36) + Math.random().toString(36).slice(2); }
}

function safeDeserialize(ws) {
  try { return ws.deserializeAttachment() || null; } catch (e) { return null; }
}

function isActiveStatus(status) {
  return status === 'waiting' || status === 'playing';
}

function cleanText(value, maxLen) {
  return typeof value === 'string' ? value.slice(0, maxLen) : '';
}

// 只保留渲染需要的短字段；大头像 data URL 不下发，前端按需通过 /api/user/:id 加载
function cleanProfile(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = Number(raw.id);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const username = cleanText(raw.username, 32);
  const rawAvatar = typeof raw.avatar === 'string' ? raw.avatar : '';
  const hasImg = raw.hasImg === true || rawAvatar.startsWith('data:image/');
  const avatar = (rawAvatar.startsWith('data:') || rawAvatar.length > 16) ? '' : rawAvatar;
  return {
    id,
    username,
    nickname: cleanText(raw.nickname, 32) || username || ('玩家' + id),
    title: cleanText(raw.title, 20),
    avatar,
    hasImg
  };
}

function profileFromUrl(url) {
  const raw = url.searchParams.get('_u');
  if (!raw) return null;
  try { return cleanProfile(JSON.parse(raw)); } catch (e) { return null; }
}

// 未登录访客：由 Pages Function 在确认没有会话后打上 _g=1（并清掉任何客户端传入的 _u）
function isGuestFromUrl(url) {
  return url.searchParams.get('_g') === '1';
}

function randomRoomId() {
  const n = crypto.getRandomValues(new Uint32Array(1))[0];
  return String(100000 + (n % 900000));
}

function makePlayer(profile, connected) {
  return {
    id: profile.id,
    username: profile.username,
    nickname: profile.nickname,
    title: profile.title,
    avatar: profile.avatar,
    hasImg: !!profile.hasImg,
    connected: !!connected,
    disconnectedAt: null,
    deadline: null
  };
}

function publicPlayer(p) {
  if (!p) return null;
  return {
    id: p.id,
    username: p.username,
    nickname: p.nickname,
    title: p.title,
    avatar: p.avatar,
    hasImg: !!p.hasImg,
    connected: !!p.connected,
    leftAfterFinish: !!p.leftAfterFinish,
    disconnectedAt: p.disconnectedAt || null,
    deadline: p.deadline || null
  };
}

function summaryPlayer(p) {
  if (!p) return null;
  return {
    id: p.id,
    username: p.username,
    nickname: p.nickname,
    title: p.title,
    avatar: p.avatar,
    hasImg: !!p.hasImg,
    connected: !!p.connected,
    leftAfterFinish: !!p.leftAfterFinish
  };
}

function pushSystem(state, text, now) {
  state.chatSeq = (state.chatSeq || 0) + 1;
  state.chat.push({
    id: 'm' + state.chatSeq,
    kind: 'system',
    role: 'system',
    text,
    ts: now
  });
  if (state.chat.length > CHAT_HISTORY_MAX) {
    state.chat.splice(0, state.chat.length - CHAT_HISTORY_MAX);
  }
}

// 校验并归一化创建房间时传入的游戏标识；空值按默认游戏（五子棋）处理，未知游戏返回 ''
function normalizeGame(raw) {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_GAME;
  const game = String(raw);
  return ONLINE_GAMES.has(game) ? game : '';
}

function firstTurnOf(game) {
  // 五子棋黑方（1）先手；国际象棋白方（2）先行（房间内用 BLACK=1 / WHITE=2 表示黑白方）
  return game === CHESS_GAME ? WHITE : BLACK;
}

function firstMoveText(game) {
  return game === CHESS_GAME ? '白方先行。' : '黑方先手。';
}

/* 把房间的棋盘/回合/棋谱等重置为一盘全新的棋（不修改 game/status/round/players/chat） */
function applyFreshBoard(s) {
  s.moveCount = 0;
  s.lastMove = null;
  s.winLine = [];
  s.result = null;
  s.reminder = null;
  s.rematch = { black: false, white: false };
  s.cooldown = {};
  s.moves = [];
  s.check = false;
  if (s.game === CHESS_GAME) {
    const init = ChessEngine.initialState();
    s.board = init.board;
    s.turn = firstTurnOf(CHESS_GAME);
    s.chess = {
      castling: { ...init.castling },
      ep: init.ep,
      halfmove: init.halfmove,
      fullmove: init.fullmove,
      rep: [ChessEngine.positionKey(init)]
    };
  } else {
    s.board = createEmptyBoard();
    s.turn = firstTurnOf(DEFAULT_GAME);
    s.chess = null;
  }
}

// 用房间状态还原出国际象棋引擎的局面对象
function chessStateOf(s) {
  const c = s.chess || {};
  const castling = c.castling || {};
  return {
    board: s.board.slice(),
    turn: s.turn === WHITE ? 'w' : 'b',
    castling: { wk: !!castling.wk, wq: !!castling.wq, bk: !!castling.bk, bq: !!castling.bq },
    ep: typeof c.ep === 'number' ? c.ep : -1,
    halfmove: c.halfmove || 0,
    fullmove: c.fullmove || 1
  };
}

function chessNotation(move, status) {
  const f = move.flags || {};
  let text;
  if (f.castle === 'K') text = 'O-O';
  else if (f.castle === 'Q') text = 'O-O-O';
  else {
    text = ChessEngine.sqToAlg(move.from) + (move.captured ? 'x' : '-') + ChessEngine.sqToAlg(move.to);
    if (move.promotion) text += '=' + String(move.promotion).toUpperCase();
  }
  if (status && status.over && status.result === 'checkmate') text += '#';
  else if (status && status.check) text += '+';
  return text;
}

function createWaitingState(roomId, hostProfile, now, rawGame) {
  const game = normalizeGame(rawGame) || DEFAULT_GAME;
  const hostStartsBlack = crypto.getRandomValues(new Uint32Array(1))[0] % 2 === 0;
  const state = {
    id: roomId,
    game,
    status: 'waiting',
    round: 1,
    createdAt: now,
    startedAt: null,
    finishedAt: null,
    players: hostStartsBlack
      ? { black: makePlayer(hostProfile, true), white: null }
      : { black: null, white: makePlayer(hostProfile, true) },
    chat: [],
    chatSeq: 0,
    rate: {}
  };
  applyFreshBoard(state);
  pushSystem(state, `房间已创建，等待${hostStartsBlack ? '白方' : '黑方'}加入。把房间号或邀请链接发给好友吧！`, now);
  return state;
}

function validCoord(r, c) {
  return Number.isInteger(r) && Number.isInteger(c) && r >= 0 && r < BOARD_SIZE && c >= 0 && c < BOARD_SIZE;
}

function validSquare(idx) {
  return Number.isInteger(idx) && idx >= 0 && idx < 64;
}

/* ---------------- 大厅 Durable Object ---------------- */

export class WuziqiLobby extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.rooms = {};
    this.recent = {};
    this.pending = {};
    this.lastCreateByUser = {};
    this.ctx.blockConcurrencyWhile(async () => {
      const saved = await this.ctx.storage.get('lobby');
      if (saved && typeof saved === 'object') {
        this.rooms = saved.rooms && typeof saved.rooms === 'object' ? saved.rooms : {};
        this.recent = saved.recent && typeof saved.recent === 'object' ? saved.recent : {};
      }
    });
  }

  async fetch(request) {
    if (!isWebSocketUpgrade(request)) {
      return json({ ok: false, code: 'UPGRADE_REQUIRED', message: '需要 WebSocket 连接' }, 426);
    }
    const url = new URL(request.url);
    const profile = profileFromUrl(url);
    const guest = !profile && isGuestFromUrl(url);
    if (!profile && !guest) return json({ ok: false, code: 'BAD_USER', message: '用户信息无效' }, 400);

    const now = Date.now();
    if (this.prune(now)) await this.save();
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({
      role: 'lobby',
      cid: makeCid(),
      userId: profile ? profile.id : 0,
      guest,
      profile,
      lastSeen: now
    });
    safeSend(server, { type: 'lobby', rooms: this.listRooms(now), serverNow: now });
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    if (typeof message !== 'string' || message.length > 4096) return;
    let msg;
    try { msg = JSON.parse(message); } catch (e) { return; }
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;
    const att = safeDeserialize(ws);
    if (!att || att.role !== 'lobby') return;
    const now = Date.now();

    if (msg.type === 'ping') {
      ws.serializeAttachment({ ...att, lastSeen: now });
      if (this.prune(now)) {
        await this.save();
        this.broadcastLobby();
      }
      safeSend(ws, { type: 'pong', t: now });
      return;
    }
    if (msg.type === 'create') {
      await this.handleCreate(ws, att, now, msg.game);
    }
  }

  async webSocketClose(ws, code, reason, wasClean) {
    replyClose(ws, code, reason);
  }

  webSocketError(ws, error) {
    // 关闭事件会随后触发，交给 webSocketClose 处理即可
  }

  /* ---------- 房间列表 ---------- */

  prune(now) {
    let changed = false;
    for (const id of Object.keys(this.recent)) {
      if (now - Number(this.recent[id] || 0) > LOBBY_RECENT_TTL_MS) {
        delete this.recent[id];
        changed = true;
      }
    }
    for (const id of Object.keys(this.pending)) {
      if (now > Number(this.pending[id] || 0)) {
        delete this.pending[id];
        changed = true;
      }
    }
    for (const [id, room] of Object.entries(this.rooms)) {
      if (!room || (room.status !== 'waiting' && room.status !== 'playing' && room.status !== 'finished')) {
        delete this.rooms[id];
        changed = true;
        continue;
      }
      if (room.status === 'finished') {
        // 新记录使用 finishedAt；旧大厅记录没有该字段时，用 startedAt/createdAt 兜底清理。
        const finishedAt = Number(room.finishedAt || room.startedAt || room.createdAt || 0);
        if (finishedAt && now - finishedAt >= FINISHED_TTL_MS) {
          delete this.rooms[id];
          this.recent[id] = now;
          changed = true;
        }
      }
    }
    return changed;
  }

  listRooms(now = Date.now()) {
    const list = Object.values(this.rooms).filter(r => r && (r.status === 'waiting' || r.status === 'playing' || r.status === 'finished'));
    list.sort((a, b) => {
      const rank = status => status === 'waiting' ? 0 : status === 'playing' ? 1 : 2;
      const wa = rank(a.status);
      const wb = rank(b.status);
      if (wa !== wb) return wa - wb;
      const ta = Number(a.startedAt || a.createdAt || 0);
      const tb = Number(b.startedAt || b.createdAt || 0);
      if (tb !== ta) return tb - ta;
      return String(b.id).localeCompare(String(a.id));
    });
    return list;
  }

  broadcastLobby() {
    const payload = JSON.stringify({ type: 'lobby', rooms: this.listRooms(), serverNow: Date.now() });
    for (const ws of this.ctx.getWebSockets()) {
      safeSend(ws, payload);
    }
  }

  async save() {
    await this.ctx.storage.put('lobby', { rooms: this.rooms, recent: this.recent });
  }

  async handleCreate(ws, att, now, rawGame) {
    if (att.guest || !att.profile) {
      safeSend(ws, { type: 'error', code: 'UNAUTHORIZED', message: '登录后才能创建房间' });
      return;
    }
    const game = rawGame === undefined || rawGame === null || rawGame === '' ? DEFAULT_GAME : String(rawGame);
    if (!ONLINE_GAMES.has(game)) {
      safeSend(ws, { type: 'error', code: 'UNSUPPORTED_GAME', message: '暂不支持创建该联机游戏房间' });
      return;
    }

    const dirty = this.prune(now);
    const rooms = Object.values(this.rooms).filter(r => r && isActiveStatus(r.status));

    if (rooms.length >= MAX_ROOMS) {
      safeSend(ws, { type: 'error', code: 'LOBBY_FULL', message: '当前房间数量已达上限，请稍后再试' });
      return;
    }
    const last = Number(this.lastCreateByUser[att.userId] || 0);
    if (now - last < LOBBY_CREATE_COOLDOWN_MS) {
      safeSend(ws, { type: 'error', code: 'CREATE_TOO_FAST', message: '创建太频繁，请稍一秒再试' });
      return;
    }
    // 房主可能执黑也可能执白，等待房间只有一人；统计该用户参与的所有未结束房间
    const hosted = rooms.filter(r =>
      (r.black && r.black.id === att.userId) || (r.white && r.white.id === att.userId)
    ).length;
    if (hosted >= LOBBY_MAX_HOSTED) {
      safeSend(ws, { type: 'error', code: 'TOO_MANY_ROOMS', message: '你已有多个未结束的房间，请先结束或解散后再创建' });
      return;
    }

    let roomId = '';
    for (let i = 0; i < 200; i++) {
      const candidate = randomRoomId();
      if (!this.rooms[candidate] && !this.recent[candidate] && !this.pending[candidate]) {
        roomId = candidate;
        break;
      }
    }
    if (!roomId) {
      safeSend(ws, { type: 'error', code: 'NO_ROOM_ID', message: '暂时无法创建房间，请稍后再试' });
      return;
    }

    this.pending[roomId] = now + LOBBY_PENDING_TTL_MS;
    this.lastCreateByUser[att.userId] = now;
    safeSend(ws, { type: 'created', roomId, game });
    if (dirty) {
      try { await this.save(); } catch (e) { /* ignore */ }
    }
  }

  /* ---------- 供房间对象调用的 RPC ---------- */

  async updateRoom(summary) {
    if (!summary || typeof summary !== 'object' || !ROOM_ID_RE.test(String(summary.id || ''))) {
      return { ok: false };
    }
    const now = Date.now();
    const id = String(summary.id);
    this.prune(now);
    if (summary.status === 'waiting' || summary.status === 'playing' || summary.status === 'finished') {
      // 旧房间摘要没有 game 字段时归入五子棋，保持统一大厅的数据结构一致
      this.rooms[id] = {
        ...summary,
        game: ONLINE_GAMES.has(summary.game) ? summary.game : DEFAULT_GAME
      };
      delete this.recent[id];
      delete this.pending[id];
    } else {
      delete this.rooms[id];
      this.recent[id] = now;
      delete this.pending[id];
    }
    await this.save();
    this.broadcastLobby();
    return { ok: true };
  }

  async removeRoom(roomId) {
    const id = String(roomId || '');
    if (!ROOM_ID_RE.test(id)) return { ok: false };
    const now = Date.now();
    this.prune(now);
    delete this.rooms[id];
    delete this.pending[id];
    this.recent[id] = now;
    await this.save();
    this.broadcastLobby();
    return { ok: true };
  }
}

/* ---------------- 房间 Durable Object ---------------- */

export class WuziqiRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.state = null;
    this.closedCids = new Set();
    this.ctx.blockConcurrencyWhile(async () => {
      const saved = await this.ctx.storage.get('state');
      this.state = saved && typeof saved === 'object' ? saved : null;
    });
  }

  /* ---------- 连接生命周期 ---------- */

  async fetch(request) {
    if (!isWebSocketUpgrade(request)) {
      return json({ ok: false, code: 'UPGRADE_REQUIRED', message: '需要 WebSocket 连接' }, 426);
    }
    const url = new URL(request.url);
    const profile = profileFromUrl(url);
    const guest = !profile && isGuestFromUrl(url);
    if (!profile && !guest) return json({ ok: false, code: 'BAD_USER', message: '用户信息无效' }, 400);
    const userId = profile ? profile.id : 0;
    const roomId = String(url.searchParams.get('room') || '').trim();
    if (!ROOM_ID_RE.test(roomId)) return json({ ok: false, code: 'BAD_ROOM', message: '房间号不正确' }, 400);

    const wantCreate = url.searchParams.get('create') === '1';
    const wantSpectate = url.searchParams.get('spectate') === '1';
    const now = Date.now();

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const response101 = () => new Response(null, { status: 101, webSocket: client });

    // 房间不存在、房间号冲突等：先通过已建立的 WebSocket 发一条 fatal 再关闭，方便前端展示原因
    const reject = (code, message, closeCode = CLOSE_REJECTED) => {
      const cid = makeCid();
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({
        role: 'room', cid, userId, guest, spectator: true, reject: true, profile, lastSeen: now
      });
      this.closedCids.add(cid);
      safeSend(server, { type: 'fatal', code, message });
      // 等 101 握手与 fatal 消息发出去后再关闭；若在返回 101 之前立刻 close，部分客户端收不到关闭帧
      setTimeout(() => safeClose(server, closeCode, code), 50);
      return response101();
    };

    let createdNow = false;
    if (!this.state) {
      if (!wantCreate) return reject('ROOM_NOT_FOUND', '房间不存在或已解散');
      // 未登录访客不能创建房间
      if (guest) return reject('LOGIN_REQUIRED', '登录后才能创建房间');
      const wantGame = normalizeGame(url.searchParams.get('game'));
      if (!wantGame) return reject('UNSUPPORTED_GAME', '暂不支持创建该联机游戏房间');
      this.state = createWaitingState(roomId, profile, now, wantGame);
      createdNow = true;
    } else if (wantCreate && !guest) {
      // 房主刷新页面时 URL 里可能还带着 create=1，只要房主本人就按重连处理；房主可能执黑或执白
      // 游客链接里即使带着 create=1 也只按观战处理
      if (!this.colorOfUser(userId)) {
        return reject('ROOM_EXISTS', '房间号已被占用，请返回大厅重新创建');
      }
    }

    const state = this.state;
    let color = this.colorOfUser(userId);
    let joinedAsWhite = false;
    let reconnected = false;
    let firstSpectator = false;
    let stateChanged = createdNow;

    if (!createdNow && color) {
      const key = color === BLACK ? 'black' : 'white';
      const p = state.players[key];
      if (p && !p.connected) {
        reconnected = true;
        if (state.status !== 'finished') p.connected = true;
        p.disconnectedAt = null;
        p.deadline = null;
        if (state.status !== 'finished') {
          pushSystem(state, `${roleLabel(color)} ${p.nickname} 重新连接了。`, now);
        }
        stateChanged = true;
      }
    } else if (!createdNow && !color && !wantSpectate && !guest && state.status === 'waiting') {
      const joinKey = state.players.black ? 'white' : 'black';
      const otherKey = joinKey === 'black' ? 'white' : 'black';
      const host = state.players[otherKey];
      if (!host) {
        // 正常状态下不会发生；防御性观战
      } else {
        if (!host.connected) {
          // 房主掉线等待重连期间不接受新玩家入座，避免开局后一方立刻因超时判负
          return reject('HOST_OFFLINE', '房主暂时掉线，请稍后再加入或先观战');
        }
        applyFreshBoard(state);
        state.players[joinKey] = makePlayer(profile, true);
        state.status = 'playing';
        state.startedAt = now;
        state.round = state.round || 1;
        color = joinKey === 'black' ? BLACK : WHITE;
        joinedAsWhite = joinKey === 'white';
        stateChanged = true;
        pushSystem(state, `${profile.nickname} 加入房间，对局开始！${firstMoveText(state.game)}`, now);
      }
    } else if (!color) {
      // 观战者：未登录访客只能观战且不写入系统消息，避免刷屏；登录用户首次进入仍提示“进入观战”
      if (guest) {
        firstSpectator = true;
      } else if (!this.hasActiveSpectatorSocket(userId)) {
        firstSpectator = true;
        pushSystem(state, `${profile.nickname} 进入观战。`, now);
        stateChanged = true;
      }
    }

    const cid = makeCid();
    const isSpectator = color === 0;
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({
      role: 'room',
      cid,
      userId,
      guest,
      spectator: isSpectator,
      profile,
      lastSeen: now
    });

    if (stateChanged) await this.save();
    this.broadcastState(now);

    if (isActiveStatus(state.status) && (createdNow || joinedAsWhite || reconnected || firstSpectator)) {
      await this.syncLobby();
    }
    await this.scheduleAlarm();
    return response101();
  }

  async webSocketMessage(ws, message) {
    if (typeof message !== 'string' || message.length > 4096) {
      safeSend(ws, { type: 'error', code: 'BAD_MESSAGE', message: '消息格式不正确' });
      return;
    }
    let msg;
    try { msg = JSON.parse(message); } catch (e) {
      safeSend(ws, { type: 'error', code: 'BAD_MESSAGE', message: '消息格式不正确' });
      return;
    }
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

    const att = safeDeserialize(ws);
    if (!att || att.role !== 'room' || att.reject) return;
    const now = Date.now();
    // 任何客户端消息都算心跳（包括落子、提醒、聊天、再来一局）
    ws.serializeAttachment({ ...att, lastSeen: now });

    if (msg.type === 'ping') {
      safeSend(ws, { type: 'pong', t: now });
      return;
    }
    if (!this.state) {
      safeSend(ws, { type: 'fatal', code: 'ROOM_NOT_FOUND', message: '房间不存在或已解散' });
      return;
    }

    switch (msg.type) {
      case 'move': await this.handleMove(ws, att, msg, now); break;
      case 'remind': await this.handleRemind(ws, att, msg, now); break;
      case 'chat': await this.handleChat(ws, att, msg, now); break;
      case 'rematch': await this.handleRematch(ws, att, now); break;
      case 'leave': await this.handleLeave(ws, att, now); break;
      default:
        safeSend(ws, { type: 'error', code: 'UNKNOWN_TYPE', message: '不支持的操作' });
    }
  }

  async webSocketClose(ws, code, reason, wasClean) {
    const att = safeDeserialize(ws);
    try {
      if (att && att.role === 'room') {
        await this.handleDisconnect(ws, att, Date.now());
      }
    } catch (e) { /* 不让清理异常影响关闭握手 */ }
    replyClose(ws, code, reason);
  }

  webSocketError(ws, error) {
    // 关闭事件会随后触发，交给 webSocketClose 处理即可
  }

  /* ---------- 身份 / 在线状态辅助 ---------- */

  colorOfUser(userId) {
    const s = this.state;
    if (!s || !s.players) return 0;
    if (s.players.black && s.players.black.id === userId) return BLACK;
    if (s.players.white && s.players.white.id === userId) return WHITE;
    return 0;
  }

  colorForAtt(att) {
    if (!att || att.spectator) return 0;
    return this.colorOfUser(att.userId);
  }

  roleForAtt(att) {
    const color = this.colorForAtt(att);
    return color === BLACK ? 'black' : color === WHITE ? 'white' : 'spectator';
  }

  isOpenRoomSocket(ws) {
    const a = safeDeserialize(ws);
    if (!a || a.role !== 'room' || a.reject) return false;
    return !this.closedCids.has(a.cid);
  }

  hasOtherActiveSocket(userId, excludeCid) {
    for (const s of this.ctx.getWebSockets()) {
      const a = safeDeserialize(s);
      if (!a || a.role !== 'room' || a.reject || a.guest) continue;
      if (a.cid === excludeCid || this.closedCids.has(a.cid)) continue;
      if (a.userId === userId) return true;
    }
    return false;
  }

  hasActiveSpectatorSocket(userId) {
    for (const s of this.ctx.getWebSockets()) {
      const a = safeDeserialize(s);
      if (!a || a.role !== 'room' || a.reject || a.guest || !a.spectator) continue;
      if (this.closedCids.has(a.cid)) continue;
      if (a.userId === userId) return true;
    }
    return false;
  }

  countSpectators() {
    const ids = new Set();
    for (const s of this.ctx.getWebSockets()) {
      const a = safeDeserialize(s);
      if (!a || a.role !== 'room' || a.reject || !a.spectator) continue;
      if (this.closedCids.has(a.cid)) continue;
      // 每个游客连接单独计数，登录用户按账号去重
      ids.add(a.guest ? ('g:' + a.cid) : ('u:' + a.userId));
    }
    return ids.size;
  }

  hasConnectedPlayerSocket() {
    const s = this.state;
    if (!s) return false;
    for (const ws of this.ctx.getWebSockets()) {
      const a = safeDeserialize(ws);
      if (!a || a.role !== 'room' || a.reject || a.spectator) continue;
      if (this.closedCids.has(a.cid)) continue;
      if (this.colorOfUser(a.userId)) return true;
    }
    return false;
  }

  /* ---------- 发送 / 持久化 ---------- */

  async save() {
    if (!this.state) return;
    await this.ctx.storage.put('state', this.state);
  }

  publicRoom(now) {
    const s = this.state;
    return {
      id: s.id,
      game: s.game || DEFAULT_GAME,
      status: s.status,
      round: s.round,
      createdAt: s.createdAt,
      startedAt: s.startedAt,
      finishedAt: s.finishedAt,
      players: { black: publicPlayer(s.players.black), white: publicPlayer(s.players.white) },
      board: s.board,
      turn: s.turn,
      moveCount: s.moveCount,
      lastMove: s.lastMove ? { ...s.lastMove } : null,
      winLine: s.winLine || [],
      result: s.result ? { ...s.result } : null,
      reminder: s.reminder ? { ...s.reminder } : null,
      rematch: { black: !!(s.rematch && s.rematch.black), white: !!(s.rematch && s.rematch.white) },
      moves: Array.isArray(s.moves) ? s.moves : [],
      check: !!s.check,
      // 国际象棋额外状态（五子棋房间为 null）；rep（重复局面键）只留在服务端不公开
      chess: s.game === CHESS_GAME && s.chess ? {
        castling: {
          wk: !!(s.chess.castling && s.chess.castling.wk),
          wq: !!(s.chess.castling && s.chess.castling.wq),
          bk: !!(s.chess.castling && s.chess.castling.bk),
          bq: !!(s.chess.castling && s.chess.castling.bq)
        },
        ep: typeof s.chess.ep === 'number' ? s.chess.ep : -1,
        halfmove: s.chess.halfmove || 0,
        fullmove: s.chess.fullmove || 1
      } : null,
      chat: s.chat,
      spectatorCount: this.countSpectators()
    };
  }

  broadcastState(now = Date.now()) {
    if (!this.state) return;
    const base = this.publicRoom(now);
    for (const ws of this.ctx.getWebSockets()) {
      const a = safeDeserialize(ws);
      if (!a || a.role !== 'room' || a.reject || this.closedCids.has(a.cid)) continue;
      safeSend(ws, { type: 'state', room: base, you: { role: this.roleForAtt(a), guest: !!a.guest }, serverNow: now });
    }
  }

  broadcastChat(message) {
    const payload = { type: 'chat', message };
    for (const ws of this.ctx.getWebSockets()) {
      const a = safeDeserialize(ws);
      if (!a || a.role !== 'room' || a.reject || this.closedCids.has(a.cid)) continue;
      safeSend(ws, payload);
    }
  }

  sendError(ws, code, message) {
    safeSend(ws, { type: 'error', code, message });
  }

  buildSummary() {
    const s = this.state;
    return {
      id: s.id,
      game: s.game || DEFAULT_GAME,
      status: s.status,
      round: s.round,
      createdAt: s.createdAt,
      startedAt: s.startedAt,
      finishedAt: s.finishedAt,
      black: summaryPlayer(s.players.black),
      white: summaryPlayer(s.players.white),
      spectators: this.countSpectators()
    };
  }

  async syncLobby() {
    if (!this.state) return;
    try {
      const lobby = this.env.WUZIQI_LOBBY;
      if (!lobby) return;
      if (this.state.status === 'waiting' || this.state.status === 'playing' || this.state.status === 'finished') {
        await lobby.getByName('main').updateRoom(this.buildSummary());
      }
    } catch (e) { /* 大厅暂时不可用时不影响房间本身 */ }
  }

  async syncLobbyFinished() {
    await this.syncLobby();
  }

  async removeFromLobby() {
    if (!this.state) return;
    try {
      const lobby = this.env.WUZIQI_LOBBY;
      if (lobby) await lobby.getByName('main').removeRoom(this.state.id);
    } catch (e) { /* ignore */ }
  }

  /* ---------- 棋局操作 ---------- */

  async handleMove(ws, att, msg, now) {
    const s = this.state;
    if (!s || s.status !== 'playing') return this.sendError(ws, 'GAME_NOT_PLAYING', '对局尚未开始或已经结束');
    const color = this.colorForAtt(att);
    if (!color) return this.sendError(ws, 'NOT_A_PLAYER', s.game === CHESS_GAME ? '观战者不能走棋' : '观战者不能落子');
    if (s.turn !== color) return this.sendError(ws, 'NOT_YOUR_TURN', s.game === CHESS_GAME ? '还没轮到你走棋' : '还没轮到你落子');
    if (s.game === CHESS_GAME) return this.handleChessMove(ws, att, msg, now, color);

    const r = Number(msg.r);
    const c = Number(msg.c);
    if (!validCoord(r, c)) return this.sendError(ws, 'BAD_MOVE', '落子位置无效');
    const index = cellIndex(r, c);
    if (s.board[index] !== EMPTY) return this.sendError(ws, 'CELL_OCCUPIED', '这里已经有棋子了');

    s.board[index] = color;
    s.moveCount = (s.moveCount || 0) + 1;
    s.lastMove = { r, c, color, seq: s.moveCount };
    s.reminder = null;

    const me = s.players[color === BLACK ? 'black' : 'white'];
    const winLine = checkWin(s.board, r, c, color);

    if (winLine) {
      this.finishGame(color, 'five', now, `${roleLabel(color)} ${me.nickname} 连成五子，获得胜利！`, winLine);
      await this.save();
      this.broadcastState(now);
      await this.afterFinish(now);
      return;
    }
    if (isBoardFull(s.board)) {
      this.finishGame(0, 'draw', now, '棋盘已下满，本局平局！', []);
      await this.save();
      this.broadcastState(now);
      await this.afterFinish(now);
      return;
    }

    s.turn = color === BLACK ? WHITE : BLACK;
    await this.save();
    this.broadcastState(now);
    await this.scheduleAlarm();
  }

  /* 国际象棋走棋：服务端用引擎做权威裁判，处理将军/将死/逼和/50 回合/三次重复 */
  async handleChessMove(ws, att, msg, now, color) {
    const s = this.state;
    const res = ChessEngine.validateMove(chessStateOf(s), Number(msg.from), Number(msg.to), msg.promotion);
    if (!res.ok) return this.sendError(ws, res.code, res.message);

    const move = res.move;
    const next = res.next;
    const status = ChessEngine.gameStatus(next);
    s.board = next.board;
    s.turn = next.turn === 'w' ? WHITE : BLACK;
    s.check = !!status.check;

    const prevRep = s.chess && Array.isArray(s.chess.rep) ? s.chess.rep : [];
    const rep = prevRep.slice(-(CHESS_MAX_REP_KEYS - 1));
    const repKey = ChessEngine.positionKey(next);
    rep.push(repKey);
    const repetitions = rep.filter(k => k === repKey).length;
    s.chess = {
      castling: { ...next.castling },
      ep: next.ep,
      halfmove: next.halfmove,
      fullmove: next.fullmove,
      rep
    };

    s.moveCount = (s.moveCount || 0) + 1;
    const notation = chessNotation(move, status);
    s.lastMove = {
      from: move.from,
      to: move.to,
      piece: move.piece,
      captured: move.captured || '',
      promotion: move.promotion || '',
      castle: (move.flags && move.flags.castle) || '',
      ep: !!(move.flags && move.flags.ep),
      color,
      notation,
      seq: s.moveCount
    };
    s.moves = (Array.isArray(s.moves) ? s.moves : []).concat(notation).slice(-CHESS_MAX_MOVES_KEPT);
    s.reminder = null;

    const me = s.players[color === BLACK ? 'black' : 'white'];
    if (status.over || repetitions >= 3) {
      let reason = status.over ? status.result : 'repetition';
      let winnerColor = 0;
      let message = '';
      if (reason === 'checkmate') {
        winnerColor = status.winner === 'w' ? WHITE : BLACK;
        message = `${roleLabel(winnerColor)} ${me.nickname} 将死对手，获得胜利！`;
      } else if (reason === 'stalemate') {
        message = '逼和！轮到走棋的一方无子可动，本局平局！';
      } else if (reason === 'fifty') {
        message = '50 回合内双方都没有吃子或移动兵，本局平局！';
      } else if (reason === 'material') {
        message = '双方剩余子力不足以将杀，本局平局！';
      } else if (reason === 'repetition') {
        message = '同一局面出现三次，本局平局！';
      } else {
        reason = 'draw';
        message = '本局平局！';
      }
      this.finishGame(winnerColor, reason, now, message, []);
      await this.save();
      this.broadcastState(now);
      await this.afterFinish(now);
      return;
    }

    await this.save();
    this.broadcastState(now);
    await this.scheduleAlarm();
  }

  /* 国际象棋提醒：建议对手走一步合法的棋（from → to） */
  async handleChessRemind(ws, att, msg, now, color) {
    const s = this.state;
    const from = Number(msg.from);
    const to = Number(msg.to);
    if (!validSquare(from) || !validSquare(to)) return this.sendError(ws, 'BAD_REMIND', '提醒位置无效');
    const res = ChessEngine.validateMove(chessStateOf(s), from, to, msg.promotion);
    if (!res.ok) return this.sendError(ws, 'BAD_REMIND', '只能提醒对手走一步合法的棋');
    const last = Number((s.cooldown && s.cooldown[color]) || 0);
    if (now - last < REMIND_COOLDOWN_MS) {
      const left = Math.max(1, Math.ceil((REMIND_COOLDOWN_MS - (now - last)) / 1000));
      return this.sendError(ws, 'REMIND_COOLDOWN', `提醒太频繁，请 ${left} 秒后再试`);
    }
    s.cooldown = s.cooldown || {};
    s.cooldown[color] = now;
    s.reminder = {
      fromColor: color,
      from: res.move.from,
      to: res.move.to,
      promotion: res.move.promotion || '',
      createdAt: now,
      expiresAt: now + REMIND_TTL_MS
    };
    const me = s.players[color === BLACK ? 'black' : 'white'];
    const moveText = res.move.flags && res.move.flags.castle === 'K' ? 'O-O'
      : res.move.flags && res.move.flags.castle === 'Q' ? 'O-O-O'
      : ChessEngine.sqToAlg(res.move.from) + '-' + ChessEngine.sqToAlg(res.move.to);
    pushSystem(s, `${roleLabel(color)} ${me.nickname} 提醒对手：建议走 ${moveText}`, now);
    await this.save();
    this.broadcastState(now);
    await this.scheduleAlarm();
  }

  async handleRemind(ws, att, msg, now) {
    const s = this.state;
    if (!s || s.status !== 'playing') return this.sendError(ws, 'GAME_NOT_PLAYING', '对局尚未开始或已经结束');
    const color = this.colorForAtt(att);
    if (!color) return this.sendError(ws, 'SPECTATOR_CANNOT_REMIND', '观战者不能落子或提醒');
    if (s.turn === color) return this.sendError(ws, 'IT_IS_YOUR_TURN', s.game === CHESS_GAME ? '现在是你的回合，请直接走棋' : '现在是你的回合，请直接落子');
    if (s.game === CHESS_GAME) return this.handleChessRemind(ws, att, msg, now, color);

    const r = Number(msg.r);
    const c = Number(msg.c);
    if (!validCoord(r, c)) return this.sendError(ws, 'BAD_REMIND', '提醒位置无效');
    if (s.board[cellIndex(r, c)] !== EMPTY) return this.sendError(ws, 'REMIND_OCCUPIED', '只能提醒空位，这里已经有棋子了');

    const last = Number((s.cooldown && s.cooldown[color]) || 0);
    if (now - last < REMIND_COOLDOWN_MS) {
      const left = Math.max(1, Math.ceil((REMIND_COOLDOWN_MS - (now - last)) / 1000));
      return this.sendError(ws, 'REMIND_COOLDOWN', `提醒太频繁，请 ${left} 秒后再试`);
    }

    s.cooldown = s.cooldown || {};
    s.cooldown[color] = now;
    s.reminder = {
      fromColor: color,
      r,
      c,
      createdAt: now,
      expiresAt: now + REMIND_TTL_MS
    };
    const me = s.players[color === BLACK ? 'black' : 'white'];
    pushSystem(s, `${roleLabel(color)} ${me.nickname} 提醒对手：建议下在 ${coordLabel(r, c)}`, now);

    await this.save();
    this.broadcastState(now);
    await this.scheduleAlarm();
  }

  updateChatRate(s, userId, now) {
    const rate = s.rate || (s.rate = {});
    for (const key of Object.keys(rate)) {
      const kept = (Array.isArray(rate[key]) ? rate[key] : []).filter(t => now - Number(t) < CHAT_WINDOW_MS);
      if (kept.length) rate[key] = kept;
      else delete rate[key];
    }
    const times = rate[userId] || [];
    if (times.length > 0 && now - Number(times[times.length - 1]) < CHAT_MIN_INTERVAL_MS) {
      return { ok: false, code: 'CHAT_RATE_LIMIT', message: '发送太快了，慢一点再发' };
    }
    if (times.length >= CHAT_WINDOW_MAX) {
      return { ok: false, code: 'CHAT_RATE_LIMIT', message: '发言太频繁，请稍后再试' };
    }
    times.push(now);
    rate[userId] = times;
    return { ok: true };
  }

  async handleChat(ws, att, msg, now) {
    const s = this.state;
    if (!s) return;
    // 未登录访客只能查看和观战，不能聊天
    if (att.guest || !att.userId) return this.sendError(ws, 'CHAT_LOGIN_REQUIRED', '登录后才能聊天');
    const check = sanitizeChatText(msg.text);
    if (!check.ok) return this.sendError(ws, check.code, check.message);

    const rate = this.updateChatRate(s, att.userId, now);
    if (!rate.ok) return this.sendError(ws, rate.code, rate.message);

    const color = this.colorForAtt(att);
    const role = color === BLACK ? 'black' : color === WHITE ? 'white' : 'spectator';
    const profile = color
      ? s.players[color === BLACK ? 'black' : 'white']
      : (att.profile || { nickname: att.userId ? '观战者' : '玩家', title: '', avatar: '', hasImg: false });

    s.chatSeq = (s.chatSeq || 0) + 1;
    const message = {
      id: 'm' + s.chatSeq,
      kind: 'user',
      role,
      userId: att.userId,
      nickname: profile.nickname,
      title: profile.title || '',
      avatar: profile.avatar || '',
      hasImg: !!profile.hasImg,
      text: check.value,
      ts: now
    };
    s.chat.push(message);
    if (s.chat.length > CHAT_HISTORY_MAX) s.chat.splice(0, s.chat.length - CHAT_HISTORY_MAX);

    await this.save();
    this.broadcastChat(message);
  }

  async handleRematch(ws, att, now) {
    const s = this.state;
    if (!s || s.status !== 'finished') return this.sendError(ws, 'REMATCH_NOT_FINISHED', '当前对局还没结束，不能再来一局');
    const color = this.colorForAtt(att);
    if (!color) return this.sendError(ws, 'NOT_A_PLAYER', '观战者不能发起再来一局');
    const key = color === BLACK ? 'black' : 'white';
    s.rematch = s.rematch || { black: false, white: false };

    // 重复点击直接忽略
    if (s.rematch[key]) {
      this.broadcastState(now);
      return;
    }
    s.rematch[key] = true;

    if (s.rematch.black && s.rematch.white) {
      // 双方同意：交换黑白，重新开局
      const oldBlack = s.players.black;
      const oldWhite = s.players.white;
      s.players.black = oldWhite;
      s.players.white = oldBlack;
      s.round = (s.round || 1) + 1;
      s.status = 'playing';
      applyFreshBoard(s);
      s.startedAt = now;
      s.finishedAt = null;

      // 如果有一方点了同意后马上掉线，新对局也要给它 30 秒重连时间
      for (const k of ['black', 'white']) {
        const p = s.players[k];
        if (!p) continue;
        p.leftAfterFinish = false;
        if (!p.connected) {
          p.disconnectedAt = p.disconnectedAt || now;
          p.deadline = now + DISCONNECT_GRACE_MS;
        } else {
          p.deadline = null;
        }
      }
      const firstText = s.game === CHESS_GAME
        ? `${s.players.white.nickname} 执白先行。`
        : `${s.players.black.nickname} 执黑先手。`;
      pushSystem(s, `双方同意再来一局！交换黑白后第 ${s.round} 局开始，${firstText}`, now);
      await this.save();
      this.broadcastState(now);
      await this.syncLobby();
      await this.scheduleAlarm(now);
    } else {
      await this.save();
      this.broadcastState(now);
    }
  }

  resetWaitingAfterLeave(s, remainingKey, now, message) {
    const remaining = s.players[remainingKey];
    if (!remaining) return false;
    s.status = 'waiting';
    s.round = (s.round || 1) + 1;
    s.createdAt = s.createdAt || now;
    s.startedAt = null;
    s.finishedAt = null;
    applyFreshBoard(s);
    s.players[remainingKey].connected = true;
    s.players[remainingKey].leftAfterFinish = false;
    s.players[remainingKey].disconnectedAt = null;
    s.players[remainingKey].deadline = null;
    pushSystem(s, message, now);
    return true;
  }

  finishGame(winnerColor, reason, now, message, winLine) {
    const s = this.state;
    s.status = 'finished';
    s.finishedAt = now;
    s.winLine = Array.isArray(winLine) ? winLine : [];
    s.result = { winnerColor: winnerColor || 0, reason };
    s.reminder = null;
    s.rematch = { black: false, white: false };
    for (const key of ['black', 'white']) {
      if (s.players[key]) s.players[key].deadline = null;
    }
    if (message) pushSystem(s, message, now);
  }

  async afterFinish(now) {
    // 结束房间仍保留在大厅，供双方和观战者重新进入查看棋盘与再来一局。
    await this.syncLobbyFinished();
    await this.scheduleAlarm(now);
  }

  async handleLeave(ws, att, now) {
    const s = this.state;
    if (!s) {
      safeSend(ws, { type: 'left' });
      safeClose(ws, 1000, 'LEFT');
      return;
    }
    const color = this.colorForAtt(att);

    if (!color) {
      // 观战者 / 已不是玩家的连接：断开即可，由关闭逻辑更新观战人数
      safeSend(ws, { type: 'left' });
      safeClose(ws, 1000, 'LEFT');
      return;
    }

    if (s.status === 'waiting' && s.players[color === BLACK ? 'black' : 'white']) {
      // 等待中的房主解散房间；发起者直接回大厅，其他人看到“房间已解散”
      await this.dissolveRoom('房主已解散房间', ws);
      return;
    }

    if (s.status === 'finished') {
      const key = color === BLACK ? 'black' : 'white';
      s.players[key] = null;
      const remainingKey = key === 'black' ? 'white' : 'black';
      const remaining = s.players[remainingKey];

      if (!remaining) {
        await this.dissolveRoom('双方已退出房间，房间已关闭', ws);
        return;
      }

      this.resetWaitingAfterLeave(s, remainingKey, now, '房间已重置，剩余玩家正在等待新对手加入。');
      await this.save();
      await this.syncLobby();
      this.broadcastState(now);
      safeSend(ws, { type: 'left' });
      safeClose(ws, 1000, 'LEFT');
      return;
    }

    if (s.status === 'playing') {
      const leavingKey = color === BLACK ? 'black' : 'white';
      const remainingKey = color === BLACK ? 'white' : 'black';
      const me = s.players[leavingKey];
      const winner = s.players[remainingKey];
      s.players[leavingKey] = null;

      if (!winner) {
        await this.dissolveRoom('双方已退出房间，房间已关闭', ws);
        return;
      }

      this.resetWaitingAfterLeave(s, remainingKey, now,
        `${roleLabel(color)} ${me.nickname} 认输并退出，房间已重置，${roleLabel(remainingKey === 'black' ? BLACK : WHITE)} ${winner.nickname} 正在等待新对手加入。`);
      await this.save();
      await this.syncLobby();
      this.broadcastState(now);
      safeSend(ws, { type: 'left' });
      safeClose(ws, 1000, 'LEFT');
      return;
    }

    safeSend(ws, { type: 'left' });
    safeClose(ws, 1000, 'LEFT');
  }

  /* ---------- 断线 / 超时 / 清理 ---------- */

  async handleDisconnect(ws, att, now) {
    const s = this.state;
    if (!s || !att || att.role !== 'room' || att.reject) return;
    this.closedCids.add(att.cid);

    if (att.spectator) {
      // 同一登录观战者还有别的标签页连着，观战人数不变；游客每个连接单独计数
      if (!att.guest && this.hasOtherActiveSocket(att.userId, att.cid)) return;
      this.broadcastState(now);
      if (isActiveStatus(s.status)) await this.syncLobby();
      return;
    }

    const color = this.colorOfUser(att.userId);
    if (!color) return;
    // 同一账号另一个标签页仍在线，不视为掉线
    if (this.hasOtherActiveSocket(att.userId, att.cid)) return;

    const key = color === BLACK ? 'black' : 'white';
    const p = s.players[key];
    if (!p || p.id !== att.userId) return;
    if (!p.connected) return; // 已经处理过掉线，避免重复计时

    if (s.status === 'playing') {
      p.connected = false;
      p.disconnectedAt = now;
      p.deadline = now + DISCONNECT_GRACE_MS;
      pushSystem(s, `${roleLabel(color)} ${p.nickname} 掉线了，30 秒内未重连将判负。`, now);
      await this.save();
      this.broadcastState(now);
      await this.syncLobby();
      await this.scheduleAlarm(now);
    } else if (s.status === 'waiting') {
      p.connected = false;
      p.disconnectedAt = now;
      p.deadline = now + DISCONNECT_GRACE_MS;
      pushSystem(s, '房主掉线了，30 秒内未重连房间将解散。', now);
      await this.save();
      this.broadcastState(now);
      await this.syncLobby();
      await this.scheduleAlarm(now);
    } else if (s.status === 'finished') {
      // 结束房间不再因刷新或断线把玩家永久标成掉线。
      // 只有认输主动退出才由 handleLeave 设置 leftAfterFinish。
      await this.save();
      this.broadcastState(now);
    }
  }

  async dissolveRoom(message, leaverWs = null) {
    const s = this.state;
    if (!s) return;
    await this.ctx.blockConcurrencyWhile(async () => {
      const roomId = s.id;
      this.state = null;
      const sockets = this.ctx.getWebSockets().slice();
      for (const ws of sockets) {
        const a = safeDeserialize(ws);
        if (a && a.role === 'room') this.closedCids.add(a.cid);
        if (leaverWs && ws === leaverWs) {
          safeSend(ws, { type: 'left' });
        } else {
          safeSend(ws, { type: 'closed', code: 'ROOM_DISSOLVED', message });
        }
      }
      try {
        const lobby = this.env.WUZIQI_LOBBY;
        if (lobby) await lobby.getByName('main').removeRoom(roomId);
      } catch (e) { /* ignore */ }
      try { await this.ctx.storage.deleteAll(); } catch (e) { /* ignore */ }
      // 先让所有消息（left / closed）发出去，再统一关闭连接；立刻关闭会打断其余连接的关闭帧
      setTimeout(() => {
        for (const ws of sockets) safeClose(ws, CLOSE_DISSOLVED, 'ROOM_DISSOLVED');
      }, 80);
    });
  }

  async expireRoom() {
    const s = this.state;
    if (!s) return;
    await this.ctx.blockConcurrencyWhile(async () => {
      const roomId = s.id;
      this.state = null;
      const sockets = this.ctx.getWebSockets().slice();
      for (const ws of sockets) {
        const a = safeDeserialize(ws);
        if (a && a.role === 'room') this.closedCids.add(a.cid);
        safeSend(ws, { type: 'closed', code: 'ROOM_EXPIRED', message: '房间已结束并关闭' });
      }
      try {
        const lobby = this.env.WUZIQI_LOBBY;
        if (lobby) await lobby.getByName('main').removeRoom(roomId);
      } catch (e) { /* 大厅不可用时，由大厅的 finishedAt TTL 兜底清理 */ }
      try { await this.ctx.storage.deleteAll(); } catch (e) { /* ignore */ }
      setTimeout(() => {
        for (const ws of sockets) safeClose(ws, CLOSE_EXPIRED, 'ROOM_EXPIRED');
      }, 80);
    });
  }

  async scheduleAlarm(now = Date.now()) {
    const s = this.state;
    if (!s) return;
    let next = Infinity;

    if (s.reminder && s.reminder.expiresAt) next = Math.min(next, Number(s.reminder.expiresAt));

    if (isActiveStatus(s.status)) {
      for (const key of ['black', 'white']) {
        const p = s.players[key];
        if (p && !p.connected && p.deadline) next = Math.min(next, Number(p.deadline));
      }
      if (this.hasConnectedPlayerSocket()) {
        next = Math.min(next, now + HEARTBEAT_INTERVAL_MS);
      }
    }
    if (s.status === 'finished' && s.finishedAt) {
      next = Math.min(next, Number(s.finishedAt) + FINISHED_TTL_MS);
    }

    try {
      if (next === Infinity) {
        await this.ctx.storage.deleteAlarm();
      } else {
        await this.ctx.storage.setAlarm(Math.max(next, now + 1));
      }
    } catch (e) { /* ignore */ }
  }

  async alarm() {
    const s = this.state;
    if (!s) return;
    const now = Date.now();

    // 1) 心跳检测：长时间没有任何客户端消息（包括 ping）的连接按掉线处理
    if (isActiveStatus(s.status)) {
      const sockets = this.ctx.getWebSockets().slice();
      for (const ws of sockets) {
        const a = safeDeserialize(ws);
        if (!a || a.role !== 'room' || a.reject || this.closedCids.has(a.cid)) continue;
        const last = Number(a.lastSeen || 0);
        if (now - last > HEARTBEAT_STALE_MS) {
          await this.handleDisconnect(ws, a, now);
          safeClose(ws, CLOSE_HEARTBEAT, 'HEARTBEAT_TIMEOUT');
        }
      }
    }
    if (!this.state) return; // 理论上不会，但保持防御
    const state = this.state;

    // 2) 提醒标记到期
    let changed = false;
    if (state.reminder && state.reminder.expiresAt <= now) {
      state.reminder = null;
      changed = true;
    }

    // 3) 等待中的房主掉线超过 30 秒：解散房间
    const host = state.players.black || state.players.white;
    if (state.status === 'waiting' && host && !host.connected && host.deadline && host.deadline <= now) {
      if (changed) await this.save();
      await this.dissolveRoom('房主超时未归，房间已解散');
      return;
    }

    // 4) 对局中掉线超过 30 秒：判对手获胜
    if (state.status === 'playing') {
      let timedOutColor = 0;
      for (const color of [BLACK, WHITE]) {
        const p = state.players[color === BLACK ? 'black' : 'white'];
        if (p && !p.connected && p.deadline && p.deadline <= now) {
          timedOutColor = color;
          break;
        }
      }
      if (timedOutColor) {
        const other = timedOutColor === BLACK ? WHITE : BLACK;
        const loser = state.players[timedOutColor === BLACK ? 'black' : 'white'];
        const winner = state.players[other === BLACK ? 'black' : 'white'];
        this.finishGame(other, 'timeout', now, `${roleLabel(timedOutColor)} ${loser.nickname} 超时未重连，${roleLabel(other)} ${winner.nickname} 获胜！`, []);
        await this.save();
        this.broadcastState(now);
        await this.afterFinish(now);
        return;
      }
    }

    // 5) 结束后的房间保留 30 分钟，到期清理
    if (state.status === 'finished' && state.finishedAt && state.finishedAt + FINISHED_TTL_MS <= now) {
      await this.expireRoom();
      return;
    }

    if (changed) {
      await this.save();
      this.broadcastState(now);
    }
    await this.scheduleAlarm(now);
  }
}

/* ---------------- Worker 入口 ---------------- */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/health') {
      return json({ ok: true, service: 'cheese-wuziqi-room' });
    }
    // 房间对象只能由 Pages Functions / 同 Worker 内的 Durable Object 调用
    return json({ ok: false, code: 'NOT_FOUND', message: 'Not Found' }, 404);
  }
};
