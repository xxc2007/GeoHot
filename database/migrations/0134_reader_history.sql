-- 2026-12-28 登录读者的浏览记录：登录后打开条目时上报条目 id 与打开时间，供后台「读者」详情页
-- 显示条目级的浏览清单。匿名读者不上报；阅读时长、每日分桶与历史列表快照仍只留在读者本机。
-- 保留期与上限：只保留最近 90 天、每个账号最多 500 条（写入时就地裁剪，cleanupOldRows 再兜一次）。
-- article_id 故意不加外键：浏览记录是指向条目的快照，条目被删除后这行仍应存在（后台读不到标题时
-- 退回显示条目 id），而不是跟着条目一起消失。
CREATE TABLE IF NOT EXISTS reader_history (
  account_id      uuid NOT NULL REFERENCES reader_accounts (id) ON DELETE CASCADE,
  article_id      text NOT NULL,
  first_opened_at timestamptz NOT NULL,
  last_opened_at  timestamptz NOT NULL,
  visits          integer NOT NULL DEFAULT 1 CHECK (visits BETWEEN 1 AND 100000),
  PRIMARY KEY (account_id, article_id)
);
CREATE INDEX IF NOT EXISTS reader_history_account_idx ON reader_history (account_id, last_opened_at DESC);
CREATE INDEX IF NOT EXISTS reader_history_opened_idx ON reader_history (last_opened_at);
