# 读者账号：邮箱 + 6 位验证码登录与跨设备同步（2026-12-27）

本文记录 GEOHOT 新增的**可选**读者账号功能：邮箱 + 6 位数字验证码登录，登录后把收藏、已读与偏好（深浅色主题、事件页时间线排序、昵称与内置头像）同步到读者登录的每台设备，并上报登录状态下打开的条目与时间（浏览记录，见第 7 节）。不登录时网站照常使用，所有本地数据仍只保存在读者自己的浏览器里，匿名读者的浏览记录不会产生任何上行请求。

## 1. 上游调研与取舍

- 上游公开仓库 `KKKKhazix/AIHOT` 的 `main`（本任务调研时 `8e6990c`）公开了同步数据契约 `packages/contracts/src/sync.ts`：每个集合是按条目 id 存的时间戳条目 `{ t, v }`，`v: null` 表示删除，合并逐条取较新的一份、同时间用确定性排序；但它公开的 `apps/` 与 `packages/backend/` 里没有账号路由/表/前端（账号实现不在公开 main 中）。
- 线上 AIHOT 的账号接口与前端行为经其页面脚本核对为：`/api/site/account` 下的 `options / code / verify / bind-email / logout / logout-all / delete / data`，客户端用 `x-reader-account` 头与 `If-None-Match: "<account>:<revision>"` 条件请求同步文档，`PUT /data` 带 `base` 做乐观版本锁，本地键 `aihot-account`、`aihot-account-doc`。
- GEOHOT 没有「卡册」「自改 Prompt」这类上游模块，因此按本站实际数据移植：同步**收藏、已读、偏好**三个集合；接口路径、错误码与合并语义沿用上游口径，实现按本站的 Fastify + PostgreSQL + React Router 代码重写。
- 本次未做第三方登录（微信/飞书），仅邮箱验证码；GEOHOT 的读者账号与后台管理员会话完全分离，读者会话不能访问任何 `/api/admin/*`。

## 2. 改动文件

后端与契约：

- `database/migrations/0133_reader_accounts.sql`：新增 `reader_accounts`、`reader_login_codes`、`reader_sessions`、`reader_account_data`。
- `packages/contracts/src/sync.ts`：同步条目类型、`mergeEntries` / `readEntries` / `stableJson`（上游契约移植）。
- `packages/contracts/src/account.ts`：账号、偏好键、同步文档集合与上限常量。
- `packages/backend/src/accounts/service.ts`：验证码生成/哈希/过期/错误次数/发送频率、账号与会话、同步文档校验与乐观版本写入、退出所有设备、注销账号。
- `packages/backend/src/accounts/mail.ts`：验证码邮件发送；复用现有 SMTP 通道，可单独配置专用发信邮箱。
- `packages/backend/src/notify/email.ts`：`buildFeedbackMail` 支持自定义发件人显示名（默认值不变）。
- `apps/api/src/routes/account.ts`：`/api/site/account/*` 路由、同源校验、Cookie、ETag/304。
- `apps/api/src/app.ts`、`apps/api/src/http/respond.ts`：注册路由；Problem 响应支持附加字段（如 `triesLeft`）。
- `.env.example`：说明账号登录复用 `FEEDBACK_SMTP_*`，以及可选的 `ACCOUNT_*` 配置。

前端：

- `apps/web/app/lib/account.ts`：账号状态仓库（React `useSyncExternalStore`）、验证码登录/退出/确认操作、同步循环与冲突重试。
- `apps/web/app/lib/account-doc.ts`：纯函数同步文档构造/合并/回写（可在 Node 测试里直接跑）。
- `apps/web/app/lib/local-state.ts`：新增 `subscribeLocalData`、`applySyncedLocal`；时间线排序变化现在会通知订阅者。
- `apps/web/app/components/shell/Account.tsx`：桌面侧栏入口、登录/账号弹窗（邮箱步骤、6 位验证码步骤、登录后同步状态、退出登录、退出所有设备、注销账号确认、焦点与滚动管理）。
- `apps/web/app/components/shell/Sidebar.tsx`、`apps/web/app/root.tsx`、`apps/web/app/routes/more.tsx`：侧栏与「更多」页入口，根壳初始化同步与渲染弹窗。
- `apps/web/app/lib/i18n/account.ts`（中英文案）、`lib/i18n/pages/more.ts`、`lib/i18n/pages/starred.ts`（提示文案更新）。

隐私与更新日志：

- `industry/pages/privacy.md` / `privacy.en.md`：新增「可选的读者账号与邮箱验证码登录」；更新本机数据、服务器日志、不做什么等段落。
- `industry/pages/terms.md` / `terms.en.md`：说明阅读仍无需注册，可选账号只用于同步。
- `industry/changelog.json`：新增 `2026-12-27T19:30` 条目（`v10.0.1`）。

测试：

- `tests/account-login.test.ts`：发信内容与验证码、10 分钟有效期、错误次数递减与 5 次锁定、60 秒重发冷却、邮箱每小时/每日上限、无 SMTP 配置时 mail_off、同步文档校验/冲突/上限、退出与退出所有设备、注销。
- `tests/account-routes.test.ts`：HTTP 路由、同源校验、Cookie 属性（含生产子路径 `/geohot` + `Secure`）、ETag/304、冲突、退出。
- `apps/web/tests/account-doc.test.ts`：合并策略（云端独有保留、本地独有的上传、最新修改胜出、删除时间戳、已读并集、偏好冲突、同时间确定性、异常数据丢弃、指纹检测）。

## 3. 数据库迁移（0133_reader_accounts.sql / 0134_reader_history.sql）

- `reader_accounts`：`id uuid`（默认 `gen_random_uuid()`）、`email`（小写、唯一）、`created_at`、`last_login_at`。
- `reader_login_codes`：`email / purpose(login|logout-all|delete) / code_hash / expires_at / attempts / consumed_at / created_at / ip_hash`；索引 `(email,purpose,id desc)`、`created_at`、`(ip_hash,created_at)`。只存验证码的 HMAC-SHA256，不存明文；`ip_hash` 是带密钥的 HMAC 前 32 位十六进制，不存明文 IP。
- `reader_sessions`：`id_hash`（会话令牌的 SHA-256，唯一）、`account_id`（级联删除）、`user_agent`（截断 300 字符）、`created_at / last_seen_at / expires_at`。
- `reader_account_data`：`account_id` 主键（级联删除）、`revision bigint`、`doc jsonb`、`bytes`、`updated_at`。
- `reader_history`（0134）：`account_id uuid`（引用 `reader_accounts`，级联删除）、`article_id text`、`first_opened_at` / `last_opened_at timestamptz`、`visits integer`（1–100000），主键 `(account_id, article_id)`，索引 `(account_id, last_opened_at DESC)` 与 `(last_opened_at)`；`article_id` 故意不加外键，条目下架或删除后行仍保留。

所有表都向后兼容增量（`CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS`），不修改旧表。

## 4. 接口与安全

基础路径 `/api/site/account`（与站点其它公开接口同源、经 web 进程代理；全部 `Cache-Control: no-store`；写操作校验 `Origin`/`Sec-Fetch-Site` 同源）。

| 方法与路径 | 说明 |
|---|---|
| `GET /options` | `{ mail: boolean }`：当前是否具备发信通道且未关闭账号登录 |
| `POST /code` | `{ email, purpose? }` → `{ ok: true, retryAfter: 60 }`；错误 `invalid_email`(400) / `too_many`(429, retryAfter) / `mail_full`(429) / `mail_off`(503) / `temporarily_unavailable`(503) |
| `POST /verify` | `{ email, code }` → `{ account: { id, email } }` 并 `Set-Cookie: geohot_reader`；错误 `wrong_code`(400, triesLeft) / `code_expired`(400) / `too_many`(429, 每地址 15 分钟 30 次) |
| `POST /logout` | 删除当前会话并清除 Cookie，204 |
| `POST /logout-all` | `{ email, code }`（purpose=`logout-all`）→ 删除该账号全部会话，204 |
| `POST /delete` | `{ email, code }`（purpose=`delete`）→ 删除账号、同步数据、会话与该邮箱验证码记录，204 |
| `GET /data` | 需登录 Cookie + `x-reader-account`；返回 `{ revision, doc }`；支持 `If-None-Match: "<account>:<revision>"` → 304 |
| `PUT /data` | `{ base, doc }` → `{ revision, doc }`；`base` 不等于当前版本时 409 `conflict`（retryAfter 5）；文档过大 413 `too_large`；写过于频繁 429 `sync_limited` |
| `POST /history` | `{ items?: [{ id, first, last, visits }], remove?: string[], clear?: boolean }` → `{ saved, removed }`；需登录 Cookie；单次 items / remove 各最多 200，`last >= first`，`visits` 为 1–100000 整数；与 `PUT /data` 共用每账号每分钟 60 次写入限额，超限 429 `sync_limited`；跨站 403 |

验证码与限额：

- 6 位数字（`crypto.randomInt`），10 分钟有效，一次性；同一邮箱+用途新发即作废旧码；最多错 5 次，第 5 次后作废，错误响应带 `triesLeft`。
- 发送限额：同一邮箱同一用途 60 秒 1 次；同一邮箱每小时 5 次、每天（北京时间）10 次；同一哈希网络来源每小时 10 次、每天 30 次；全站每天默认 200 封（`ACCOUNT_MAIL_DAILY_LIMIT` 可调）。
- 验证限额：同一地址 15 分钟最多 30 次（进程内存）。
- 同步写入限额：每账号每分钟最多 60 次（进程内存）；文档上限 200,000 字节、收藏条目 1500、已读条目 6000、偏好 16。
- 清理：发送请求时按 5% 概率清理 2 天前的验证码记录与已过期会话。

会话与 Cookie：

- Cookie 名 `geohot_reader`：`HttpOnly; SameSite=Lax; Path=/geohot`（根部署为 `/`）；`SITE_URL` 为 https 时加 `Secure`；`Max-Age=7776000`（90 天）。
- 32 字节随机令牌，数据库仅存 SHA-256；校验走 Cookie 哈希查询，不读取令牌原文。
- `GET/PUT /data` 要求 Cookie 会话与 `x-reader-account` 一致，否则 401/409 `account_changed`；读者会话不授予任何后台权限。

邮件：

- 可插拔事务邮件通道（2026-12-27 起）：`ACCOUNT_MAIL_PROVIDER=resend|brevo|mailgun|postmark` + `ACCOUNT_MAIL_FROM`（自有域名发件地址）+ 对应 API key（`RESEND_API_KEY` / `BREVO_API_KEY` / `MAILGUN_API_KEY` + `MAILGUN_DOMAIN` / `POSTMARK_SERVER_TOKEN`）；未显式指定时检测到 API key 自动选择对应服务商。HTTP 通道由 `packages/backend/src/accounts/mail.ts` 直接调用各服务商 API，From 为 `"GEOHOT" <ACCOUNT_MAIL_FROM>`。
- 回退：QQ 邮箱 SMTP（`packages/backend/src/notify/email.ts` 的 `smtpTransport`，隐式 TLS，默认 `smtp.qq.com:465`），优先读取 `ACCOUNT_SMTP_USER/PASS/HOST/PORT`、`ACCOUNT_MAIL_FROM`，否则回退到 `FEEDBACK_SMTP_*`。QQ 中继只会签 `d=qq.com` 的 DKIM、SPF 也只对 qq.com 对齐，Gmail 会把免费邮箱发出的品牌验证码邮件归入垃圾箱（诊断与 DNS 见 `docs/mail-deliverability.md`）。
- 邮件头（两条通道共同）：ASCII 显示名 `"GEOHOT"` 引号包裹（不再 base64，消除 FROM_EXCESS_BASE64）、唯一 `Message-ID`、单 `text/plain; charset=UTF-8` base64 正文（无附件时不套 multipart/mixed）、随机 multipart 边界（仅附件时）、`Auto-Submitted: auto-generated` 与 `X-Auto-Response-Suppress: All`。`ACCOUNT_LOGIN_ENABLED=false` 可整体关闭。密钥只在服务器 `.env`，不进仓库/日志。发信串行（`CapacityGate(1,0)`），只给会成功处理的请求发信（非登录用途对不存在账号不发信但响应一致，避免枚举）。

## 5. 合并策略（不丢数据）

- 浏览器本地仍是离线真相：收藏、已读的每次本地变更被记录为对应条目的时间戳（`aihot-account` 中的 `fp` 指纹 + `stamps`），发送同步时与云端文档逐条合并。
- 合并规则（`packages/contracts/src/sync.ts`）：同一 id 取 `t` 较新的一份；`t` 相同用确定性序列（删除优先）；没有冲突的条目两边都保留（并集）。删除用 `v: null` 墓碑表示，旧设备离线同步不会把已删除条目复活；同时云端独有数据会写回本机。
- 首次登录：本机匿名数据全部打上时间戳上传，与云端逐条合并，不覆盖也不清空；新设备默认偏好（未设置主题、默认排序）不上传，因此云端偏好会生效；已在本机显式选择的主题/排序才覆盖云端。
- 退出登录：只把本机标记为已退出并停止同步，不清空本机收藏/已读/偏好（可继续匿名使用）；再次登录同一账号继续合并。换另一个账号登录时先清掉本机原账号的收藏与已读，避免串号。
- 同步接口用 `revision` 乐观锁：`PUT /data` 的 `base` 过期返回 409，客户端自动重取最多 3 次；网络等待期间用户又改了本地数据时不覆盖本地新改动，而是保留时间戳并再同步一轮；退出登录前若仍有未同步改动会先尝试同步，未成功则提示「还有改动没同步完」。
- 浏览记录不进同步文档，也不在设备间回填；它按条目独立上报与合并（见第 7 节）。换另一个邮箱登录时，本机原账号的收藏、已读与浏览记录会先清掉；退出登录、退出所有设备、注销账号与收到 401 时都会重置上报缓存（`historySent`）。

## 6. 验证

### 6.1 自动化测试与构建（本地）

- `npm run typecheck`：通过（contracts / backend / api / worker / tests / scripts / tooling / web）。
- `npm run build -w @aihot/web`：通过。
- `node --test apps/web/tests/*.test.ts`：132 项通过（含新增 `account-doc.test.ts` 5 项）。
- 账号新增后端测试：`tests/account-login.test.ts`（6 项）+ `tests/account-routes.test.ts`（2 项）全部通过。
- 全量 `npm test`：见第 7 节最终结果。
- 本地端到端（真实 Chrome headless + 本地完整 web/api/PostgreSQL，SMTP 以桩记录邮件）：30 项断言全部通过，覆盖：匿名模式与深色主题启动、侧栏入口与弹窗、验证码邮件与 6 位格式、错误验证码剩余次数提示、首次登录合并本机收藏/已读/主题、模拟第二台设备写入云端收藏后「立即同步」合并、退出所有设备（验证码确认 + 旧会话失效）、第二账号普通退出登录、移动端 390px 弹窗布局无溢出、`/en` 英文文案、全程无控制台/JS 错误。截图：`account-dialog-email-desktop.png`、`account-dialog-signed-in-desktop.png`、`account-dialog-merged-desktop.png`、`account-dialog-mobile.png`、`account-dialog-email-en.png`。

### 6.2 线上验证

部署后的线上验收结果（release、options、验证码发送、合成账号登录/同步/退出、隐私页与更新日志、浏览器弹窗）记录在本次交付的中文实现记录《GEOHOT 账号登录实现记录》中；仓库这份文档只记录实现与本地验证。

## 7. 浏览记录上报与后台读者详情（2026-12-28 增补）

- **数据边界**：匿名读者零上行；登录状态下打开条目时，浏览器把本机历史列表中最新的至多 200 条中发生变化的条目，以 `{ id, first, last, visits }` 报到 `POST /api/site/account/history`（1.5 秒防抖、串行发送、失败静默重试，401 时标记退出登录）。阅读时长、按日分桶与列表里的标题/来源/评分快照只留在本机 `aihot-reading-history`。
- **服务端**：`reportReaderHistory`（`packages/backend/src/accounts/service.ts`）先校验（`ARTICLE_ID_PATTERN`、毫秒时间戳、`last >= first`、`visits` 1–100000、单次各 200 条上限），再在事务里执行 `clear` → 整表删、`remove` → 按 id 删、`items` → `unnest` 批量 upsert；`ON CONFLICT` 用 `least(first_opened_at)` / `greatest(last_opened_at)` / `greatest(visits)` 幂等合并。每次写入后就地裁剪：删除超过 90 天未再打开的行，并按 `last_opened_at DESC OFFSET 500` 删除超出每账号 500 条上限的行；`cleanupOldRows` 也会按 90 天兜底清理。
- **本地移除/清空**：`/me` 单条移除调用 `reportHistoryRemove(id)`（只发 `remove`），清空调用 `reportHistoryClear()`（只发 `clear`）；未登录时不发请求。清空确认文案按登录态切换，说明登录后会同时清除账号里的对应记录。
- **后台读者详情**：`GET /api/admin/readers/:id?tab=stars|read|history&page=N` 由 `readerDetail`（`packages/backend/src/admin/readers.ts`）提供，经 `adminReadOrBusy` 只读执行；收藏取同步文档里 `stars` 的非空条目快照并按收藏时间倒序，已读取 `read` 中 `v=true` 的条目并联 `publications` / `sources` 补当前标题与来源，浏览记录读 `reader_history` 并联表补标题来源；每页 100 条 + `hasMore`，前端 `admin/reader.tsx` 用 `useInfiniteRows` / `LoadMore` 无限滚动。页面只读、仅管理员可见，不显示阅读时长。
- **测试**：`tests/account-login.test.ts` 覆盖上报校验、幂等合并、remove / clear、90 天保留、500 条上限与注销级联；`tests/account-routes.test.ts` 覆盖 `POST /api/site/account/history` 的同源校验、未登录 401 与 `x-reader-account` 不一致 409；`apps/web/tests/account-doc.test.ts` 确认浏览记录未进入同步文档集合（`stars` / `read` / `prefs`）。
