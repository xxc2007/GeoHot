-- 2026-12-28 可选的自定义上传头像：每个账号最多保留一张当前图片。
-- 同步文档只存不透明的引用 img:<file_name>；图片字节存放在服务器本机持久目录
-- config.dataDir/avatars（生产为 /opt/geohot/app/.data/avatars，部署不删、备份包含）。
CREATE TABLE IF NOT EXISTS reader_avatars (
  account_id  uuid PRIMARY KEY REFERENCES reader_accounts (id) ON DELETE CASCADE,
  file_name   text NOT NULL UNIQUE CHECK (file_name ~ '^[a-f0-9]{32}\.webp$'),
  bytes       integer NOT NULL CHECK (bytes > 0),
  width       integer NOT NULL CHECK (width > 0),
  height      integer NOT NULL CHECK (height > 0),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
