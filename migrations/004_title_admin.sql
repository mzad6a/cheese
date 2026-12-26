-- 升级已有数据库（部署新代码之前执行；带默认值的加列对旧代码完全兼容）
-- 1. title：头衔，空字符串表示没有头衔，由管理员在「账号设置 → 头衔管理」中授予
-- 2. is_admin：1 表示管理员，可以授予/清除任意用户的头衔
ALTER TABLE users ADD COLUMN title TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0;

-- 站点所有者账号设为管理员
UPDATE users SET is_admin = 1 WHERE username = '编程猫' COLLATE NOCASE;
