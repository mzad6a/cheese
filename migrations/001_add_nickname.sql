-- 升级已有数据库（部署新代码之前执行；此时旧代码仍能正常读写）
-- 1. users 表新增 nickname 列
-- 2. 老用户先用原用户名占位（例如旧规则下注册的中文用户名账号，昵称就是原用户名）
ALTER TABLE users ADD COLUMN nickname TEXT;
UPDATE users SET nickname = username WHERE nickname IS NULL OR nickname = '';
