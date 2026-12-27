-- 2026-12-27 读者账号：邮箱 + 6 位验证码登录，登录后收藏 / 已读 / 偏好（主题与事件时间线排序）跨设备同步。
-- 不登录时这些数据仍只存在读者自己的浏览器里。验证码只存 HMAC，网络来源只存带密钥的哈希。
CREATE TABLE IF NOT EXISTS reader_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz,
  CONSTRAINT reader_accounts_email_chk CHECK (email = lower(email) AND char_length(email) BETWEEN 3 AND 254)
);
CREATE UNIQUE INDEX IF NOT EXISTS reader_accounts_email_key ON reader_accounts (email);

CREATE TABLE IF NOT EXISTS reader_login_codes (
  id bigserial PRIMARY KEY,
  email text NOT NULL,
  purpose text NOT NULL DEFAULT 'login',
  code_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  ip_hash text,
  CONSTRAINT reader_login_codes_purpose_chk CHECK (purpose IN ('login', 'logout-all', 'delete')),
  CONSTRAINT reader_login_codes_attempts_chk CHECK (attempts BETWEEN 0 AND 20)
);
CREATE INDEX IF NOT EXISTS reader_login_codes_email_idx ON reader_login_codes (email, purpose, id DESC);
CREATE INDEX IF NOT EXISTS reader_login_codes_created_idx ON reader_login_codes (created_at);
CREATE INDEX IF NOT EXISTS reader_login_codes_ip_idx ON reader_login_codes (ip_hash, created_at);

CREATE TABLE IF NOT EXISTS reader_sessions (
  id bigserial PRIMARY KEY,
  id_hash text NOT NULL UNIQUE,
  account_id uuid NOT NULL REFERENCES reader_accounts(id) ON DELETE CASCADE,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS reader_sessions_account_idx ON reader_sessions (account_id);
CREATE INDEX IF NOT EXISTS reader_sessions_expires_idx ON reader_sessions (expires_at);

CREATE TABLE IF NOT EXISTS reader_account_data (
  account_id uuid PRIMARY KEY REFERENCES reader_accounts(id) ON DELETE CASCADE,
  revision bigint NOT NULL DEFAULT 0,
  doc jsonb NOT NULL DEFAULT '{"v":1}'::jsonb,
  bytes integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
