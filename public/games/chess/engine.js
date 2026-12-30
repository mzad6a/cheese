/* 国际象棋规则 + AI 引擎（浏览器和 Cloudflare Worker 共用，无任何依赖）
 *
 * 棋盘：长度 64 的数组，下标 = r * 8 + c
 *   r = 0 是第 8 横排（黑方底线），r = 7 是第 1 横排（白方底线）
 *   c = 0..7 对应 a..h 列
 * 棋子：大写为白方（P N B R Q K），小写为黑方（p n b r q k），空位是 ''
 * 白方先手。
 */

export const WHITE = 'w';
export const BLACK = 'b';
export const GLYPHS = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };

const FILES = 'abcdefgh';
const PROMO_TYPES = ['q', 'r', 'b', 'n'];

/* ---------------- 基础工具 ---------------- */

export function pieceColor(p) {
  if (!p) return '';
  return p === p.toUpperCase() ? WHITE : BLACK;
}

export function sqToAlg(idx) {
  return FILES.charAt(idx & 7) + String(8 - (idx >> 3));
}

export function algToSq(text) {
  const s = String(text || '').toLowerCase();
  const c = FILES.indexOf(s.charAt(0));
  const rank = Number(s.charAt(1));
  if (c < 0 || !Number.isInteger(rank) || rank < 1 || rank > 8) return -1;
  return (8 - rank) * 8 + c;
}

export function initialBoard() {
  return [
    'r', 'n', 'b', 'q', 'k', 'b', 'n', 'r',
    'p', 'p', 'p', 'p', 'p', 'p', 'p', 'p',
    '', '', '', '', '', '', '', '',
    '', '', '', '', '', '', '', '',
    '', '', '', '', '', '', '', '',
    '', '', '', '', '', '', '', '',
    'P', 'P', 'P', 'P', 'P', 'P', 'P', 'P',
    'R', 'N', 'B', 'Q', 'K', 'B', 'N', 'R'
  ];
}

export function initialState() {
  return {
    board: initialBoard(),
    turn: WHITE,
    castling: { wk: true, wq: true, bk: true, bq: true },
    ep: -1,
    halfmove: 0,
    fullmove: 1
  };
}

export function cloneState(s) {
  return {
    board: s.board.slice(),
    turn: s.turn,
    castling: { wk: !!s.castling.wk, wq: !!s.castling.wq, bk: !!s.castling.bk, bq: !!s.castling.bq },
    ep: typeof s.ep === 'number' ? s.ep : -1,
    halfmove: s.halfmove || 0,
    fullmove: s.fullmove || 1
  };
}

export function findKing(board, color) {
  const k = color === WHITE ? 'K' : 'k';
  for (let i = 0; i < 64; i++) {
    if (board[i] === k) return i;
  }
  return -1;
}

const KNIGHT_OFFSETS = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
const KING_OFFSETS = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
const ROOK_DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const BISHOP_DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];

// (r, c) 是否被 by 方（'w' / 'b'）的棋子攻击
export function isSquareAttacked(board, r, c, by) {
  // 兵
  if (by === WHITE) {
    const pr = r + 1;
    if (pr < 8) {
      if (c > 0 && board[pr * 8 + c - 1] === 'P') return true;
      if (c < 7 && board[pr * 8 + c + 1] === 'P') return true;
    }
  } else {
    const pr = r - 1;
    if (pr >= 0) {
      if (c > 0 && board[pr * 8 + c - 1] === 'p') return true;
      if (c < 7 && board[pr * 8 + c + 1] === 'p') return true;
    }
  }
  // 马
  const kn = by === WHITE ? 'N' : 'n';
  for (let i = 0; i < 8; i++) {
    const rr = r + KNIGHT_OFFSETS[i][0], cc = c + KNIGHT_OFFSETS[i][1];
    if (rr >= 0 && rr < 8 && cc >= 0 && cc < 8 && board[rr * 8 + cc] === kn) return true;
  }
  // 王
  const kg = by === WHITE ? 'K' : 'k';
  for (let i = 0; i < 8; i++) {
    const rr = r + KING_OFFSETS[i][0], cc = c + KING_OFFSETS[i][1];
    if (rr >= 0 && rr < 8 && cc >= 0 && cc < 8 && board[rr * 8 + cc] === kg) return true;
  }
  // 车 / 后（直线）
  const rq1 = by === WHITE ? 'R' : 'r', rq2 = by === WHITE ? 'Q' : 'q';
  for (let d = 0; d < 4; d++) {
    let rr = r + ROOK_DIRS[d][0], cc = c + ROOK_DIRS[d][1];
    while (rr >= 0 && rr < 8 && cc >= 0 && cc < 8) {
      const p = board[rr * 8 + cc];
      if (p) {
        if (p === rq1 || p === rq2) return true;
        break;
      }
      rr += ROOK_DIRS[d][0];
      cc += ROOK_DIRS[d][1];
    }
  }
  // 象 / 后（斜线）
  const bq1 = by === WHITE ? 'B' : 'b', bq2 = by === WHITE ? 'Q' : 'q';
  for (let d = 0; d < 4; d++) {
    let rr = r + BISHOP_DIRS[d][0], cc = c + BISHOP_DIRS[d][1];
    while (rr >= 0 && rr < 8 && cc >= 0 && cc < 8) {
      const p = board[rr * 8 + cc];
      if (p) {
        if (p === bq1 || p === bq2) return true;
        break;
      }
      rr += BISHOP_DIRS[d][0];
      cc += BISHOP_DIRS[d][1];
    }
  }
  return false;
}

export function inCheck(state, color) {
  const col = color || state.turn;
  const ksq = findKing(state.board, col);
  if (ksq < 0) return false;
  return isSquareAttacked(state.board, ksq >> 3, ksq & 7, col === WHITE ? BLACK : WHITE);
}

/* ---------------- 走法生成 ---------------- */

function newMove(from, to, piece, captured, promotion, flags) {
  return {
    from,
    to,
    piece,
    captured: captured || '',
    promotion: promotion || '',
    flags: flags || { double: false, ep: false, castle: '' }
  };
}

function generatePseudoMoves(state, color) {
  const b = state.board;
  const moves = [];
  const enemy = color === WHITE ? BLACK : WHITE;
  const pushPawn = (from, to, captured, isPromo, flags) => {
    if (isPromo) {
      for (let k = 0; k < 4; k++) moves.push(newMove(from, to, b[from], captured, PROMO_TYPES[k], flags));
    } else {
      moves.push(newMove(from, to, b[from], captured, '', flags));
    }
  };

  for (let from = 0; from < 64; from++) {
    const p = b[from];
    if (!p || pieceColor(p) !== color) continue;
    const r = from >> 3, c = from & 7;
    const type = p.toLowerCase();

    if (type === 'p') {
      const dir = color === WHITE ? -1 : 1;
      const startRow = color === WHITE ? 6 : 1;
      const promoRow = color === WHITE ? 0 : 7;
      const oneR = r + dir;
      if (oneR >= 0 && oneR < 8) {
        const one = oneR * 8 + c;
        if (!b[one]) {
          pushPawn(from, one, '', oneR === promoRow, null);
          if (r === startRow) {
            const twoR = r + 2 * dir;
            const two = twoR * 8 + c;
            if (!b[two]) {
              moves.push(newMove(from, two, p, '', '', { double: true, ep: false, castle: '' }));
            }
          }
        }
        for (let dc = -1; dc <= 1; dc += 2) {
          const nc = c + dc;
          if (nc < 0 || nc > 7) continue;
          const to = oneR * 8 + nc;
          const tp = b[to];
          if (tp && pieceColor(tp) === enemy) {
            pushPawn(from, to, tp, oneR === promoRow, null);
          } else if (!tp && to === state.ep) {
            const capSq = r * 8 + nc;
            const capP = b[capSq];
            if (capP && pieceColor(capP) === enemy && capP.toLowerCase() === 'p') {
              moves.push(newMove(from, to, p, capP, '', { double: false, ep: true, castle: '' }));
            }
          }
        }
      }
      continue;
    }

    if (type === 'n' || type === 'k') {
      const offs = type === 'n' ? KNIGHT_OFFSETS : KING_OFFSETS;
      for (let i = 0; i < 8; i++) {
        const rr = r + offs[i][0], cc = c + offs[i][1];
        if (rr < 0 || rr > 7 || cc < 0 || cc > 7) continue;
        const to = rr * 8 + cc;
        const tp = b[to];
        if (tp && pieceColor(tp) === color) continue;
        moves.push(newMove(from, to, p, tp || '', '', null));
      }
      if (type === 'k') {
        const enemyCol = color === WHITE ? BLACK : WHITE;
        if (color === WHITE && from === 60) {
          if (state.castling.wk && b[60] === 'K' && b[63] === 'R' && !b[61] && !b[62] &&
              !isSquareAttacked(b, 7, 4, enemyCol) && !isSquareAttacked(b, 7, 5, enemyCol) && !isSquareAttacked(b, 7, 6, enemyCol)) {
            moves.push(newMove(60, 62, p, '', '', { double: false, ep: false, castle: 'K' }));
          }
          if (state.castling.wq && b[60] === 'K' && b[56] === 'R' && !b[57] && !b[58] && !b[59] &&
              !isSquareAttacked(b, 7, 4, enemyCol) && !isSquareAttacked(b, 7, 3, enemyCol) && !isSquareAttacked(b, 7, 2, enemyCol)) {
            moves.push(newMove(60, 58, p, '', '', { double: false, ep: false, castle: 'Q' }));
          }
        } else if (color === BLACK && from === 4) {
          if (state.castling.bk && b[4] === 'k' && b[7] === 'r' && !b[5] && !b[6] &&
              !isSquareAttacked(b, 0, 4, enemyCol) && !isSquareAttacked(b, 0, 5, enemyCol) && !isSquareAttacked(b, 0, 6, enemyCol)) {
            moves.push(newMove(4, 6, p, '', '', { double: false, ep: false, castle: 'K' }));
          }
          if (state.castling.bq && b[4] === 'k' && b[0] === 'r' && !b[1] && !b[2] && !b[3] &&
              !isSquareAttacked(b, 0, 4, enemyCol) && !isSquareAttacked(b, 0, 3, enemyCol) && !isSquareAttacked(b, 0, 2, enemyCol)) {
            moves.push(newMove(4, 2, p, '', '', { double: false, ep: false, castle: 'Q' }));
          }
        }
      }
      continue;
    }

    // 滑行棋子：车、象、后
    let dirs;
    if (type === 'r') dirs = ROOK_DIRS;
    else if (type === 'b') dirs = BISHOP_DIRS;
    else dirs = ROOK_DIRS.concat(BISHOP_DIRS);
    for (let d = 0; d < dirs.length; d++) {
      let rr = r + dirs[d][0], cc = c + dirs[d][1];
      while (rr >= 0 && rr < 8 && cc >= 0 && cc < 8) {
        const to = rr * 8 + cc;
        const tp = b[to];
        if (!tp) {
          moves.push(newMove(from, to, p, '', '', null));
        } else {
          if (pieceColor(tp) === enemy) moves.push(newMove(from, to, p, tp, '', null));
          break;
        }
        rr += dirs[d][0];
        cc += dirs[d][1];
      }
    }
  }
  return moves;
}

// 执行一步棋，返回新的局面（不修改原局面）
export function makeMove(state, move) {
  const b = state.board.slice();
  const piece = b[move.from];
  const color = pieceColor(piece);
  const type = piece ? piece.toLowerCase() : '';
  const flags = move.flags || {};
  const next = {
    board: b,
    turn: color === WHITE ? BLACK : WHITE,
    castling: { wk: !!state.castling.wk, wq: !!state.castling.wq, bk: !!state.castling.bk, bq: !!state.castling.bq },
    ep: -1,
    halfmove: (state.halfmove || 0) + 1,
    fullmove: (state.fullmove || 1) + (color === BLACK ? 1 : 0)
  };
  let captured = b[move.to];
  b[move.from] = '';
  if (flags.ep) {
    const capSq = move.to + (color === WHITE ? 8 : -8);
    captured = b[capSq];
    b[capSq] = '';
  }
  if (move.promotion) {
    b[move.to] = color === WHITE ? move.promotion.toUpperCase() : move.promotion.toLowerCase();
  } else {
    b[move.to] = piece;
  }
  if (flags.castle) {
    const r = move.from >> 3;
    if (flags.castle === 'K') {
      b[r * 8 + 5] = b[r * 8 + 7];
      b[r * 8 + 7] = '';
    } else {
      b[r * 8 + 3] = b[r * 8 + 0];
      b[r * 8 + 0] = '';
    }
  }
  if (type === 'k') {
    if (color === WHITE) { next.castling.wk = false; next.castling.wq = false; }
    else { next.castling.bk = false; next.castling.bq = false; }
  }
  // 车移动或被吃：a8=0 h8=7 a1=56 h1=63
  if (move.from === 63 || move.to === 63) next.castling.wk = false;
  if (move.from === 56 || move.to === 56) next.castling.wq = false;
  if (move.from === 7 || move.to === 7) next.castling.bk = false;
  if (move.from === 0 || move.to === 0) next.castling.bq = false;
  if (flags.double) next.ep = (move.from + move.to) >> 1;
  if (type === 'p' || captured) next.halfmove = 0;
  return next;
}

// 生成当前行棋方的合法走法（已经排除走后己方王被将军的走法）
export function generateMoves(state, opts) {
  const legal = !opts || opts.legal !== false;
  const moves = generatePseudoMoves(state, state.turn);
  if (!legal) return moves;
  const me = state.turn;
  const enemy = me === WHITE ? BLACK : WHITE;
  const out = [];
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    const next = makeMove(state, m);
    const ksq = findKing(next.board, me);
    if (ksq < 0) continue;
    if (!isSquareAttacked(next.board, ksq >> 3, ksq & 7, enemy)) out.push(m);
  }
  return out;
}

/* ---------------- 局面判定 ---------------- */

export function isInsufficientMaterial(board) {
  const pieces = [];
  for (let i = 0; i < 64; i++) {
    const p = board[i];
    if (!p) continue;
    const t = p.toLowerCase();
    if (t === 'k') continue;
    if (t === 'p' || t === 'r' || t === 'q') return false;
    pieces.push({ t, light: ((i >> 3) + (i & 7)) % 2 === 0 });
  }
  if (pieces.length === 0) return true;
  if (pieces.length === 1) return true; // K + 单马/单象 对 K
  // 只剩象且全部在同一色格上
  if (pieces.every(x => x.t === 'b')) {
    const light = pieces[0].light;
    return pieces.every(x => x.light === light);
  }
  return false;
}

export function gameStatus(state) {
  const check = inCheck(state);
  const moves = generateMoves(state);
  if (!moves.length) {
    if (check) {
      return { over: true, result: 'checkmate', winner: state.turn === WHITE ? BLACK : WHITE, check: true };
    }
    return { over: true, result: 'stalemate', winner: null, check: false };
  }
  if ((state.halfmove || 0) >= 100) return { over: true, result: 'fifty', winner: null, check };
  if (isInsufficientMaterial(state.board)) return { over: true, result: 'material', winner: null, check };
  return { over: false, result: null, winner: null, check };
}

// 校验并执行一步棋：返回 { ok:true, move, next } 或 { ok:false, code, message }
export function validateMove(state, from, to, promotion) {
  if (!state || !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from > 63 || to < 0 || to > 63) {
    return { ok: false, code: 'BAD_MOVE', message: '走棋位置无效' };
  }
  if (from === to) return { ok: false, code: 'ILLEGAL_MOVE', message: '这样走不符合国际象棋规则' };
  const piece = state.board[from];
  if (!piece) return { ok: false, code: 'EMPTY_SQUARE', message: '起点没有棋子' };
  if (pieceColor(piece) !== state.turn) {
    return { ok: false, code: 'NOT_YOUR_PIECE', message: '不能移动对方的棋子' };
  }
  const moves = generateMoves(state);
  const cands = [];
  for (let i = 0; i < moves.length; i++) {
    if (moves[i].from === from && moves[i].to === to) cands.push(moves[i]);
  }
  if (!cands.length) return { ok: false, code: 'ILLEGAL_MOVE', message: '这样走不符合国际象棋规则' };
  let move = cands[0];
  if (cands.length > 1) {
    const want = String(promotion || '').toLowerCase();
    let found = null;
    for (let i = 0; i < cands.length; i++) {
      if (cands[i].promotion === want) { found = cands[i]; break; }
    }
    move = found || cands[0]; // 没传或无效的升变默认升后
  }
  return { ok: true, move, next: makeMove(state, move) };
}

/* ---------------- 局面评估 ---------------- */

const PIECE_VALUE = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };

// 位置价值表：白方视角，下标 0 = a8 … 63 = h1
const PST_P = [
  0, 0, 0, 0, 0, 0, 0, 0,
  50, 50, 50, 50, 50, 50, 50, 50,
  10, 10, 20, 30, 30, 20, 10, 10,
  5, 5, 10, 25, 25, 10, 5, 5,
  0, 0, 0, 20, 20, 0, 0, 0,
  5, -5, -10, 0, 0, -10, -5, 5,
  5, 10, 10, -20, -20, 10, 10, 5,
  0, 0, 0, 0, 0, 0, 0, 0
];
const PST_N = [
  -50, -40, -30, -30, -30, -30, -40, -50,
  -40, -20, 0, 0, 0, 0, -20, -40,
  -30, 0, 10, 15, 15, 10, 0, -30,
  -30, 5, 15, 20, 20, 15, 5, -30,
  -30, 0, 15, 20, 20, 15, 0, -30,
  -30, 5, 10, 15, 15, 10, 5, -30,
  -40, -20, 0, 5, 5, 0, -20, -40,
  -50, -40, -30, -30, -30, -30, -40, -50
];
const PST_B = [
  -20, -10, -10, -10, -10, -10, -10, -20,
  -10, 0, 0, 0, 0, 0, 0, -10,
  -10, 0, 5, 10, 10, 5, 0, -10,
  -10, 5, 5, 10, 10, 5, 5, -10,
  -10, 0, 10, 10, 10, 10, 0, -10,
  -10, 10, 10, 10, 10, 10, 10, -10,
  -10, 5, 0, 0, 0, 0, 5, -10,
  -20, -10, -10, -10, -10, -10, -10, -20
];
const PST_R = [
  0, 0, 0, 0, 0, 0, 0, 0,
  5, 10, 10, 10, 10, 10, 10, 5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  0, 0, 0, 5, 5, 0, 0, 0
];
const PST_Q = [
  -20, -10, -10, -5, -5, -10, -10, -20,
  -10, 0, 0, 0, 0, 0, 0, -10,
  -10, 0, 5, 5, 5, 5, 0, -10,
  -5, 0, 5, 5, 5, 5, 0, -5,
  0, 0, 5, 5, 5, 5, 0, -5,
  -10, 5, 5, 5, 5, 5, 0, -10,
  -10, 0, 5, 0, 0, 0, 0, -10,
  -20, -10, -10, -5, -5, -10, -10, -20
];
const PST_K_MID = [
  -30, -40, -40, -50, -50, -40, -40, -30,
  -30, -40, -40, -50, -50, -40, -40, -30,
  -30, -40, -40, -50, -50, -40, -40, -30,
  -30, -40, -40, -50, -50, -40, -40, -30,
  -20, -30, -30, -40, -40, -30, -30, -20,
  -10, -20, -20, -20, -20, -20, -20, -10,
  20, 20, 0, 0, 0, 0, 20, 20,
  20, 30, 10, 0, 0, 10, 30, 20
];
const PST_K_END = [
  -50, -40, -30, -20, -20, -30, -40, -50,
  -30, -20, -10, 0, 0, -10, -20, -30,
  -30, -10, 20, 30, 30, 20, -10, -30,
  -30, -10, 30, 40, 40, 30, -10, -30,
  -30, -10, 30, 40, 40, 30, -10, -30,
  -30, -10, 20, 30, 30, 20, -10, -30,
  -30, -30, 0, 0, 0, 0, -30, -30,
  -50, -30, -30, -30, -30, -30, -30, -50
];
const PST = { p: PST_P, n: PST_N, b: PST_B, r: PST_R, q: PST_Q };

// 返回白方视角的分数（正数对白方有利）
export function evaluate(state) {
  const b = state.board;
  let score = 0;
  let phaseMat = 0;
  let wB = 0, bB = 0;
  for (let i = 0; i < 64; i++) {
    const p = b[i];
    if (!p) continue;
    const t = p.toLowerCase();
    if (t === 'k') continue;
    const val = PIECE_VALUE[t];
    if (t !== 'p') phaseMat += val;
    if (p === p.toUpperCase()) {
      score += val;
      if (t === 'b') wB++;
    } else {
      score -= val;
      if (t === 'b') bB++;
    }
  }
  const endgame = phaseMat <= 1300;
  for (let i = 0; i < 64; i++) {
    const p = b[i];
    if (!p) continue;
    const t = p.toLowerCase();
    const white = p === p.toUpperCase();
    const idx = white ? i : (i ^ 56);
    const table = t === 'k' ? (endgame ? PST_K_END : PST_K_MID) : PST[t];
    score += (white ? 1 : -1) * table[idx];
  }
  if (wB >= 2) score += 30;
  if (bB >= 2) score -= 30;
  return score;
}

/* ---------------- 搜索（负极大值 + α-β 剪枝 + 静态搜索） ---------------- */

const MATE = 100000;
const INF = 1000000;
const TIMEOUT = { timeout: true };

function orderMoves(moves, pvMove) {
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    let s = 0;
    if (pvMove && m.from === pvMove.from && m.to === pvMove.to && (m.promotion || '') === (pvMove.promotion || '')) s += 1000000;
    if (m.captured) s += 10000 + PIECE_VALUE[m.captured.toLowerCase()] * 10 - PIECE_VALUE[m.piece.toLowerCase()];
    if (m.promotion) s += 8000 + PIECE_VALUE[m.promotion];
    if (m.flags && m.flags.castle) s += 500;
    m._ord = s;
  }
  moves.sort(function (a, b) { return b._ord - a._ord; });
  return moves;
}

function quiesce(state, alpha, beta, ply, ctx) {
  ctx.nodes++;
  if (ctx.deadline && (ctx.nodes & 511) === 0 && Date.now() > ctx.deadline) throw TIMEOUT;
  const check = inCheck(state);
  if (!check) {
    const stand = evaluate(state) * (state.turn === WHITE ? 1 : -1);
    if (stand >= beta) return stand;
    if (stand > alpha) alpha = stand;
    if (ply >= 24) return alpha;
  }
  const moves = generateMoves(state);
  if (!moves.length) return check ? -(MATE - ply) : 0;
  let tactical;
  if (check) {
    tactical = moves;
  } else {
    tactical = [];
    for (let i = 0; i < moves.length; i++) {
      if (moves[i].captured || moves[i].promotion) tactical.push(moves[i]);
    }
  }
  if (!tactical.length) return alpha;
  orderMoves(tactical, null);
  let best = check ? -INF : alpha;
  for (let i = 0; i < tactical.length; i++) {
    const next = makeMove(state, tactical[i]);
    const score = -quiesce(next, -beta, -alpha, ply + 1, ctx);
    if (score > best) best = score;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best;
}

function negamax(state, depth, alpha, beta, ply, ctx) {
  ctx.nodes++;
  if (ctx.deadline && (ctx.nodes & 511) === 0 && Date.now() > ctx.deadline) throw TIMEOUT;
  if (depth <= 0) return quiesce(state, alpha, beta, ply, ctx);
  if ((state.halfmove || 0) >= 100) return 0;
  const moves = generateMoves(state);
  if (!moves.length) return inCheck(state) ? -(MATE - ply) : 0;
  orderMoves(moves, ctx.pv ? ctx.pv[ply] : null);
  let best = -INF;
  for (let i = 0; i < moves.length; i++) {
    const next = makeMove(state, moves[i]);
    const score = -negamax(next, depth - 1, -beta, -alpha, ply + 1, ctx);
    if (score > best) {
      best = score;
      if (ctx.pv) ctx.pv[ply] = moves[i];
    }
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best;
}

function searchRoot(state, moves, depth, ctx) {
  orderMoves(moves, ctx.pv[0] || null);
  let alpha = -INF;
  let bestMove = moves[0];
  let bestScore = -INF;
  for (let i = 0; i < moves.length; i++) {
    ctx.pv[0] = moves[i];
    const next = makeMove(state, moves[i]);
    // 根节点只关心最大值：窗口为 (-INF, -alpha)，alpha 初值 -INF 时即 (-INF, INF)
    const score = -negamax(next, depth - 1, -INF, -alpha, 1, ctx);
    if (score > bestScore) {
      bestScore = score;
      bestMove = moves[i];
    }
    if (score > alpha) alpha = score;
  }
  return { move: bestMove, score: bestScore };
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = arr[i];
    arr[i] = arr[j];
    arr[j] = t;
  }
  return arr;
}

/* 根据难度选一步棋：
 *   easy   1 层搜索 + 静态搜索，在几个不错的走法里随机，偶尔走神
 *   medium 2 层搜索 + 静态搜索
 *   hard   迭代加深（最多 4 层，约 0.85 秒预算）+ 静态搜索
 */
export function findBestMove(state, difficulty) {
  const moves = shuffle(generateMoves(state));
  if (!moves.length) return null;
  const diff = difficulty === 'easy' || difficulty === 'hard' ? difficulty : 'medium';
  const ctx = { nodes: 0, deadline: 0, pv: [] };

  if (diff === 'easy') {
    if (Math.random() < 0.15) return moves[Math.floor(Math.random() * moves.length)];
    let scored = [];
    for (let i = 0; i < moves.length; i++) {
      const next = makeMove(state, moves[i]);
      let score;
      try {
        score = -quiesce(next, -INF, INF, 1, ctx);
      } catch (e) {
        score = 0;
      }
      scored.push({ m: moves[i], score });
    }
    scored.sort(function (a, b) { return b.score - a.score; });
    const top = scored[0].score;
    const pool = scored.filter(function (x) { return top - x.score <= 60; }).slice(0, 4);
    const r = Math.random();
    const idx = r < 0.55 ? 0 : r < 0.82 ? Math.min(1, pool.length - 1) : Math.min(2, pool.length - 1);
    return pool[idx].m;
  }

  if (diff === 'medium') {
    ctx.pv = [];
    const res = searchRoot(state, moves, 2, ctx);
    return res.move;
  }

  // hard：迭代加深 + 时间预算
  ctx.deadline = Date.now() + 850;
  let bestMove = moves[0];
  for (let depth = 1; depth <= 4; depth++) {
    try {
      const res = searchRoot(state, moves, depth, ctx);
      bestMove = res.move;
      if (Math.abs(res.score) > MATE - 100) break;
    } catch (e) {
      if (e !== TIMEOUT) throw e;
      break;
    }
  }
  return bestMove;
}

/* 局面重复键（用于三次重复局面和棋）：棋盘 + 行棋方 + 易位权 + 吃过路兵目标格 */
export function positionKey(state) {
  const c = state.castling || {};
  // 用固定 64 个字符表示棋盘（空格用 '.' 占位），避免 join('') 丢失棋子所在格
  const boardKey = state.board.map(function (p) { return p || '.'; }).join('');
  // 吃过路兵目标格只有在当前行棋方确实能合法吃过路兵时才影响局面（FIDE 规则）
  let epKey = -1;
  if (typeof state.ep === 'number' && state.ep >= 0) {
    const moves = generateMoves(state);
    for (let i = 0; i < moves.length; i++) {
      if (moves[i].flags && moves[i].flags.ep) { epKey = state.ep; break; }
    }
  }
  return boardKey + '|' + state.turn + '|' +
    (c.wk ? 'K' : '') + (c.wq ? 'Q' : '') + (c.bk ? 'k' : '') + (c.bq ? 'q' : '') + '|' + epKey;
}

const ChessEngine = {
  WHITE, BLACK, GLYPHS,
  pieceColor, sqToAlg, algToSq, initialBoard, initialState, cloneState, findKing,
  isSquareAttacked, inCheck, makeMove, generateMoves, isInsufficientMaterial,
  gameStatus, validateMove, evaluate, findBestMove, positionKey
};
// 浏览器里以 <script type="module" src="/games/chess/engine.js"> 加载时暴露给房间页使用；Worker 中没有 window，不受影响
if (typeof window !== 'undefined') window.ChessEngine = ChessEngine;
export default ChessEngine;
