-- 升级已有数据库（部署新代码之后执行）
-- 1. 重建 users 表：username / nickname 均不区分大小写唯一、nickname 必填、created_at 统一为整数秒
-- 2. 建立昵称唯一索引
-- 3. 删除不再使用的图形验证码表（注册已改用 Cloudflare Turnstile）
CREATE TABLE users_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  nickname TEXT NOT NULL COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

INSERT INTO users_new (id, username, nickname, password_hash, created_at)
SELECT
  id,
  username,
  COALESCE(NULLIF(nickname, ''), username),
  password_hash,
  CAST(created_at AS INTEGER)
FROM users;

DROP TABLE users;
ALTER TABLE users_new RENAME TO users;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_nickname ON users(nickname COLLATE NOCASE);
DROP TABLE IF EXISTS captchas;
