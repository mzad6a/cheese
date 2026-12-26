-- 升级已有数据库（部署新代码之前执行；带默认值的加列对旧代码完全兼容）
-- 1. avatar：头像。空字符串表示默认头像 👤，或预设表情，或 160×160 图片的 data URL
-- 2. signature：个性签名，最多 60 个字，空字符串表示未填写
ALTER TABLE users ADD COLUMN avatar TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN signature TEXT NOT NULL DEFAULT '';
