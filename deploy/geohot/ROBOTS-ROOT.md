# 域名根 robots.txt 与 Cloudflare 托管规则（2026-12-27）

## 现状

- 爬虫只读取域名根 `https://xxc2007.me/robots.txt`；GEOHOT 的 `/geohot/robots.txt` 只是站点级副本，对爬虫不作数。
- 根文件由个人介绍站拥有（服务器 `/var/www/intro/robots.txt`），但线上响应在它之前被 Cloudflare 注入了一段
  `# BEGIN Cloudflare Managed content`（Cloudflare「Bot Preference Sync」/ 托管 robots）：
  - `User-agent: *` 带 `Content-Signal: search=yes, ai-train=no, use=reference`；
  - 随后对 `Baiduspider`、`PetalBot`、`KimiBot`、`Bytespider`、`GPTBot`、`ClaudeBot`、`anthropic-ai`、`CCBot`、
    `Amazonbot`、`meta-externalagent`、`Google-Extended` 等具名 UA 整段 `Disallow: /`。
- 这些具名规则会覆盖 GEOHOT 公开 `llms.txt` / MCP / API 的姿态：百度、神马、Kimi、Bytespider 等中文搜索与
  AI 爬虫无法抓取 GEOHOT，训练类爬虫同样被整域拒绝。服务器上没有可修改该设置的 Cloudflare 令牌
  （`/etc/letsencrypt/cloudflare.ini` 只有 DNS:Edit；无 cloudflared / CLOUDFLARE_API_TOKEN 环境）。

## 正确修改途径（需站长在 Cloudflare 控制台操作，或补充 Zone Settings 权限令牌）

依据 Cloudflare 文档 <https://developers.cloudflare.com/bots/additional-configurations/managed-robots-txt/>：

1. Cloudflare Dashboard → 选择 `xxc2007.me` → **Security → Settings**；
2. 按 **Bot traffic** 过滤 → **AI Crawler and Agent access policies**；
3. 将 **Search / Agent / Training** 策略调到允许（或至少 Search、Agent 为 Allow；Training 可按版权偏好保留 Disallow）；
4. 关闭 **Enable Bot Preference Sync**（托管规则只在这些策略为 Block/Disallow 时生成，关掉后不再前置注入）；
5. 在服务器上备份 `/var/www/intro/robots.txt` 后，用仓库里的
   [`robots.root.proposed.txt`](robots.root.proposed.txt) 替换（保留根 sitemap 与 `/nc15/` 的可爬性）；
6. 复核：`curl -s https://xxc2007.me/robots.txt | head` 不应再出现 `# BEGIN Cloudflare Managed content`；
   `curl -A Baiduspider -I https://xxc2007.me/geohot/` 与 `curl -A OAI-SearchBot -I https://xxc2007.me/geohot/` 正常 200。

> 在 Cloudflare 托管段仍生效时，只替换服务器上的根文件不会解除上述具名 UA 的屏蔽；仓库内同时提供了
> `apps/api/src/routes/static.ts` 的站点级 robots（`/geohot/robots.txt`）作为镜像与审计口径。

## 本次本站可做的部分

- 已更新 GEOHOT 站点级 `/geohot/robots.txt`：按「AI 检索 / AI 训练 / 搜索引擎 / 商业 SEO / 默认」分组，
  明示允许 `/geohot/api/v1/` 与 `/geohot/api/mcp`，拒绝 `/geohot/admin/`、`/geohot/starred`、`/geohot/feedback` 及其余 API。
- 已在 `apps/web/app/root.tsx` 与 `/geohot/llms.txt` 保持机器入口一致；根 robots 仍需按上文在 Cloudflare 完成。
