-- TU Scale 会员账号与积分（适配旧会员预览 D1 设计：邮箱为主改为手机号为主，新增积分账本）
-- 目标库：Cloudflare D1（测试站 tu-scale-member-test 已建 D1，正式绑定待配置）或腾讯云 MySQL（语法兼容子集，MySQL 需改 AUTOINCREMENT/TEXT 默认值）。
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  phone TEXT NOT NULL UNIQUE,
  email TEXT,
  created_at INTEGER NOT NULL,
  last_login_at INTEGER
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,               -- 随机令牌的哈希，不存明文
  user_id TEXT NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS verification_codes (
  phone TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,           -- 验证码哈希 + 盐，不存明文
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  sent_at INTEGER NOT NULL
);
-- 积分账本：流水只增不改，余额 = SUM(delta)（未过期批次另行计算，见 entitlementLedger）
CREATE TABLE IF NOT EXISTS points_ledger (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  delta INTEGER NOT NULL,            -- 正=入账，负=扣分
  kind TEXT NOT NULL,                -- signup_bonus / recharge / batch_charge / batch_refund / expire
  ref_id TEXT,                       -- 订单号或批量任务号，幂等键
  expires_at INTEGER,                -- 赠送积分到期时间，充值积分可为空
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, kind, ref_id)
);
CREATE TABLE IF NOT EXISTS batch_usage (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  day TEXT NOT NULL,                 -- Asia/Shanghai 日期 YYYY-MM-DD
  image_count INTEGER NOT NULL,
  charged_points INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,              -- reserved / confirmed / released
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ledger_user ON points_ledger(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_batch_user_day ON batch_usage(user_id, day);
