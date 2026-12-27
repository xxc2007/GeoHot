# 验证码邮件送达：诊断、发信通道与 DNS（2026-12-27）

## 1. 现象与根因

现象：GEOHOT 登录验证码邮件（发件人显示 GEOHOT、主题「GEOHOT 登录验证码」）被 Gmail 归入垃圾邮件。

诊断方法：用线上现有配置（`/opt/geohot/app/.env` 的 `FEEDBACK_SMTP_*`）真实发送一封验证码邮件到 mail-tester 测试邮箱，读取原始邮件头与认证结果。

抓到的实际结果（修复前）：

- `From: =?UTF-8?B?R0VPSE9U?= <xxc200707@qq.com>`，SMTP envelope sender 也是 `xxc200707@qq.com`（未配置 `ACCOUNT_MAIL_FROM` / `ACCOUNT_SMTP_*`，复用 `FEEDBACK_SMTP_*` 的 QQ 邮箱）。
- `Received-SPF: Pass`（`client-ip=162.62.57.87`，`helo=out162-62-57-87.mail.qq.com`，qq.com 的 SPF 包含 `spf.mail.qq.com`）。
- `DKIM: pass`，`d=qq.com; s=s201512`，仅覆盖 `From:To:Subject:Date`。
- `DMARC: pass (p=quarantine)`，`header.from=qq.com`。
- `Message-ID` 由 QQ 中继补上（`<...@qq.com>`）。
- SpamAssassin 原始分 0.6/5（mail-tester 9.4/10），命中：`FREEMAIL_FROM`、`FREEMAIL_ENVFROM_END_DIGIT`、`SUBJ_ALL_CAPS`(0.5)、`FROM_EXCESS_BASE64`。
- 站点域名 `xxc2007.me` 没有 `_dmarc` 记录；根 SPF 只有 Namecheap 邮件转发（`include:spf.efwd.registrar-servers.com ~all`）；From 域名与站点域名不一致。

根因判定：技术上 SPF/DKIM/DMARC 全过，但认证的是 `qq.com`（免费邮箱共享中继），不是 `xxc2007.me`。Gmail 对"免费邮箱地址 + 品牌显示名（GEOHOT）+ 验证码模板 + 链接指向另一域名"的组合按仿冒/低信任发件人处理，且该发件人对 Gmail 无发送信誉，因此直接进垃圾箱。邮件头缺陷（ASCII 显示名多余 base64、单文本却套 multipart/mixed、固定边界、提交时缺 Message-ID）进一步加重了过滤信号，但换成自有域名认证发信才是根治。

## 2. 修复

代码改动（`packages/backend/src/accounts/mail.ts`、`packages/backend/src/notify/email.ts`）：

1. 可插拔事务邮件通道：`ACCOUNT_MAIL_PROVIDER=resend|brevo|mailgun|postmark|smtp`，`ACCOUNT_MAIL_FROM` 为自有域名发件地址。未显式指定 provider 时，检测到以下任一 key 自动选对应服务商；都没有才回退 SMTP/QQ：
   - Resend：`RESEND_API_KEY`（From 必填 `ACCOUNT_MAIL_FROM`）
   - Brevo：`BREVO_API_KEY`（From 必填）
   - Mailgun：`MAILGUN_API_KEY` + `MAILGUN_DOMAIN`（`MAILGUN_API_REGION=eu` 走 EU 端点）
   - Postmark：`POSTMARK_SERVER_TOKEN`（From 必填）
2. 所有验证码邮件头规范化：ASCII 显示名改为引号包裹的 `"GEOHOT"`；生成唯一 `Message-ID`；无附件时单 `text/plain; charset=UTF-8` base64 正文（不再套 multipart/mixed），仅带截图附件时才用随机 multipart 边界；新增 `Auto-Submitted: auto-generated`、`X-Auto-Response-Suppress: All`。
3. 修复反馈邮件转发路径同用 `buildFeedbackMail`，同样获得新头部与单部件正文；反馈带截图时仍为 multipart/mixed。

## 3. DNS 记录（手动添加）

Cloudflare DNS 区域 `xxc2007.me`（NS：cesar.ns.cloudflare.com / karsyn.ns.cloudflare.com）。本机与服务器均没有 Cloudflare API 凭据，以下记录需在 Cloudflare 控制台手动添加。

### 3.1 立刻可加（不依赖服务商）

| 类型 | 名称 | 内容 | 说明 |
|---|---|---|---|
| TXT | `_dmarc` | `v=DMARC1; p=none; rua=mailto:xxc200707@gmail.com; adkim=s; aspf=s` | 先观察汇总报告；确认自有域名发信稳定后改为 `p=quarantine`，再考虑 `p=reject`。 |

不要改动根域现有 SPF（Namecheap 邮件转发依赖它）。

### 3.2 选 Resend（推荐，免费 3000 封/月）

按 Resend 控制台 Domains → Add Domain `xxc2007.me` 显示的值为准（区域不同字段值可能不同），典型为：

| 类型 | 名称 | 内容 |
|---|---|---|
| TXT | `resend._domainkey` | 控制台给出的 DKIM 公钥（`p=...`） |
| TXT | `send` | `v=spf1 include:amazonses.com ~all` |
| MX | `send` | `feedback-smtp.us-east-1.amazonses.com`（优先级 10，以控制台区域为准） |

说明：Resend 用 `send.xxc2007.me` 作 envelope/MAIL FROM，与 From 的 `xxc2007.me` 属同一组织域，DMARC relaxed 对齐通过；无需改动根域 SPF。

### 3.3 选 Brevo（免费 300 封/天）

| 类型 | 名称 | 内容 |
|---|---|---|
| TXT | `mail._domainkey` | Brevo 控制台给出的 DKIM 记录 |
| TXT | `@` | 在现有 SPF 字符串后追加 ` include:spf.brevo.com`（保留原有 `include:spf.efwd.registrar-servers.com`） |

### 3.4 选 Mailgun / Postmark

按控制台 Domains 页面逐条添加（SPF 用服务商给出的 `include:` 追加到根域或 MAIL FROM 子域，DKIM 为服务商生成的 `*._domainkey` TXT，Mailgun 另有 Return-Path CNAME）。上线前用服务商面板的 Verify 按钮确认全绿。

### 3.5 切到自有域名通道的服务器 `.env`（用户本人操作，勿把 key 发到聊天里）

```
ACCOUNT_MAIL_PROVIDER=resend
ACCOUNT_MAIL_FROM=noreply@xxc2007.me
RESEND_API_KEY=<在 Resend 控制台生成的 API Key>
```

保存后重启 API 服务（`sudo systemctl restart geohot-api`），`GET /api/site/account/options` 仍返回 `mail:true`；之后发一封 Gmail 验证码邮件核对原始邮件头的 `spf=pass`、`dkim=pass header.d=xxc2007.me`、`dmarc=pass header.from=xxc2007.me`。

## 4. 验证记录

见本任务交付报告（根因诊断、修复前后 mail-tester 报告、Gmail 实测结论、部署与回归结果）。
