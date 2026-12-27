// 联机五子棋的纯规则工具（不依赖 Workers 运行时，方便单独测试）

export const BOARD_SIZE = 15;
export const EMPTY = 0;
export const BLACK = 1;
export const WHITE = 2;

export function createEmptyBoard() {
  return new Array(BOARD_SIZE * BOARD_SIZE).fill(EMPTY);
}

export function cellIndex(r, c) {
  return r * BOARD_SIZE + c;
}

// 棋盘坐标：列 A~O，行 1~15，例如中心是 H8
export function coordLabel(r, c) {
  return String.fromCharCode(65 + c) + (r + 1);
}

export function roleLabel(color) {
  return color === BLACK ? '黑方' : color === WHITE ? '白方' : '观战';
}

// 只检查刚落下的 (r, c) 是否形成五连（6 颗及以上也算）
export function checkWin(board, r, c, color) {
  if (!Array.isArray(board) || color !== BLACK && color !== WHITE) return null;
  if (!Number.isInteger(r) || !Number.isInteger(c)) return null;
  if (r < 0 || r >= BOARD_SIZE || c < 0 || c >= BOARD_SIZE) return null;
  if (board[cellIndex(r, c)] !== color) return null;

  const directions = [[0, 1], [1, 0], [1, 1], [1, -1]];
  for (let d = 0; d < directions.length; d++) {
    const dr = directions[d][0];
    const dc = directions[d][1];
    const cells = [{ r, c }];

    let nr = r - dr;
    let nc = c - dc;
    while (nr >= 0 && nr < BOARD_SIZE && nc >= 0 && nc < BOARD_SIZE && board[cellIndex(nr, nc)] === color) {
      cells.unshift({ r: nr, c: nc });
      nr -= dr;
      nc -= dc;
    }

    nr = r + dr;
    nc = c + dc;
    while (nr >= 0 && nr < BOARD_SIZE && nc >= 0 && nc < BOARD_SIZE && board[cellIndex(nr, nc)] === color) {
      cells.push({ r: nr, c: nc });
      nr += dr;
      nc += dc;
    }

    if (cells.length >= 5) return cells;
  }
  return null;
}

export function isBoardFull(board) {
  if (!Array.isArray(board)) return false;
  for (let i = 0; i < board.length; i++) {
    if (board[i] === EMPTY) return false;
  }
  return board.length === BOARD_SIZE * BOARD_SIZE;
}

/* ---------------- 聊天内容校验 ---------------- */

export const CHAT_MAX_LEN = 100;
export const CHAT_HISTORY_MAX = 50;

// 禁止控制字符、零宽空格、双向控制符、变体选择符补充区、标签字符等；
// 允许常见 emoji 组合使用的 ZWJ（\u200d）、变体选择符-16（\ufe0f）与组合用包围键帽（\u20e3）
const CHAT_FORBIDDEN_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u2065\u2066-\u206f\ufeff\ufff9-\ufffb\u{e0001}\u{e0020}-\u{e007f}\u{e0100}-\u{e01ef}]/u;

export function sanitizeChatText(raw) {
  if (typeof raw !== 'string') {
    return { ok: false, code: 'CHAT_EMPTY', message: '消息格式不正确' };
  }
  // 换行/制表符统一成空格，再去掉首尾空白
  const text = raw.replace(/[\t\n\r]+/g, ' ').trim();
  if (!text) {
    return { ok: false, code: 'CHAT_EMPTY', message: '消息不能为空' };
  }
  if (CHAT_FORBIDDEN_RE.test(text)) {
    return { ok: false, code: 'CHAT_INVISIBLE', message: '消息不能包含控制字符或零宽字符等不可见字符' };
  }
  // 只由 emoji 连接符/变体选择符组成的消息，显示出来是空白，也拒绝
  const visible = text.replace(/[\u200d\ufe0f\u20e3]/g, '').trim();
  if (!visible) {
    return { ok: false, code: 'CHAT_EMPTY', message: '消息不能为空' };
  }
  if (Array.from(text).length > CHAT_MAX_LEN) {
    return { ok: false, code: 'CHAT_TOO_LONG', message: '单条消息最多 ' + CHAT_MAX_LEN + ' 个字' };
  }
  return { ok: true, value: text };
}
