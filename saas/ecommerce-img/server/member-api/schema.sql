-- TU Scale 会员账号与积分：腾讯云同机 MySQL 8（Docker 容器，不对外开放端口）
CREATE TABLE IF NOT EXISTS users (
  id VARCHAR(36) PRIMARY KEY,
  email VARCHAR(254) NOT NULL UNIQUE,
  phone VARCHAR(32) NULL,
  created_at BIGINT NOT NULL,
  last_login_at BIGINT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS sessions (
  id CHAR(64) PRIMARY KEY,
  user_id VARCHAR(36) NOT NULL,
  expires_at BIGINT NOT NULL,
  created_at BIGINT NOT NULL,
  INDEX idx_sessions_user (user_id),
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS verification_codes (
  email VARCHAR(254) PRIMARY KEY,
  code_hash CHAR(64) NOT NULL,
  expires_at BIGINT NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  sent_at BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS points_ledger (
  id VARCHAR(36) PRIMARY KEY,
  user_id VARCHAR(36) NOT NULL,
  delta INT NOT NULL,
  kind VARCHAR(32) NOT NULL,
  ref_id VARCHAR(64) NULL,
  expires_at BIGINT NULL,
  created_at BIGINT NOT NULL,
  UNIQUE KEY uq_ledger_ref (user_id, kind, ref_id),
  INDEX idx_ledger_user (user_id, created_at),
  CONSTRAINT fk_ledger_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS batch_usage (
  id VARCHAR(36) PRIMARY KEY,
  user_id VARCHAR(36) NOT NULL,
  day CHAR(10) NOT NULL,
  image_count INT NOT NULL,
  charged_points INT NOT NULL DEFAULT 0,
  status VARCHAR(16) NOT NULL,
  created_at BIGINT NOT NULL,
  INDEX idx_batch_user_day (user_id, day),
  CONSTRAINT fk_batch_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS recharge_orders (
  out_trade_no VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(36) NOT NULL,
  plan_id VARCHAR(32) NOT NULL,
  amount_fen INT NOT NULL,
  points INT NOT NULL,
  status VARCHAR(16) NOT NULL,
  transaction_id VARCHAR(64) NULL,
  code_url VARCHAR(512) NULL,
  refunded_fen INT NOT NULL DEFAULT 0,
  refunded_points INT NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  paid_at BIGINT NULL,
  updated_at BIGINT NOT NULL,
  INDEX idx_orders_user (user_id, created_at),
  CONSTRAINT fk_orders_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS refunds (
  out_refund_no VARCHAR(64) PRIMARY KEY,
  out_trade_no VARCHAR(64) NOT NULL,
  user_id VARCHAR(36) NOT NULL,
  refund_fen INT NOT NULL,
  refund_points INT NOT NULL,
  status VARCHAR(16) NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  INDEX idx_refunds_order (out_trade_no),
  CONSTRAINT fk_refunds_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS usage_records (
  id VARCHAR(36) PRIMARY KEY,
  user_id VARCHAR(36) NOT NULL,
  day CHAR(10) NOT NULL,
  kind VARCHAR(16) NOT NULL,
  image_count INT NOT NULL,
  success_count INT NULL,
  reserved_points INT NOT NULL DEFAULT 0,
  charged_points INT NOT NULL DEFAULT 0,
  status VARCHAR(16) NOT NULL,
  created_at BIGINT NOT NULL,
  settled_at BIGINT NULL,
  INDEX idx_usage_user_day (user_id, day, status),
  CONSTRAINT fk_usage_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
