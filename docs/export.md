# 文章导出 PDF / Word（geohot-export）

面向读者的「导出 PDF / 导出 Word」功能：每条公开可读条目、每期日报 / 周报 / 月报都能下载排版好的 A4 文件。
调研与版式依据见 2026-12-28 的方案（条目页 + 三报；自绘 PDF + 原生 DOCX + 独立低优先级导出服务 + 内容指纹磁盘缓存）。

## 1. 读者入口与接口

- 条目页「更多操作」菜单：**导出 PDF**、**导出 Word**（`apps/web/app/routes/item.tsx`）。
- 日报 / 周报 / 月报页头：**导出：PDF · Word**（`apps/web/app/features/report/ReportPaper.tsx`，仅 `report.readable` 的期次显示）。
- 中英两套文案：`apps/web/app/lib/i18n/pages/item.ts`、`apps/web/app/lib/i18n/report.ts`、后端模板字典 `packages/backend/src/export/labels.ts`。

接口（`apps/api/src/routes/export.ts`，经 `/geohot` 前缀对外）：

| 路由 | 说明 |
|---|---|
| `GET /api/site/items/:id/export/:format?lang=zh\|en` | format = `pdf` \| `docx`；条目不存在或公开页面不可读（撤稿、未发布、仅标签稿等）→ 404 |
| `GET /api/site/reports/:kind/:key/export/:format?lang=zh\|en` | kind = `daily` \| `weekly` \| `monthly`；期次不存在或 `readable=false` → 404 |

返回头：`Content-Type`（PDF / DOCX MIME）、`Content-Disposition: attachment; filename="geohot-…"; filename*=UTF-8''GEOHOT-…`、
`ETag: W/"export-<指纹前 32 位>"`（`If-None-Match` 命中 304）、`Cache-Control: private, max-age=0, must-revalidate`、
`X-Robots-Tag: noindex`、`X-Content-Type-Options: nosniff`。附件不进 CDN 缓存；撤稿或改稿后指纹变化，旧 URL 立即 404 或响应新文件。

> nginx 层注意：主 location 开着 `proxy_cache`（`geohot-public-cache.conf`），哪怕导出路由在 map 里是 BYPASS，
> nginx 也不会把客户端的 `If-None-Match` 转给上游，导出响应是 `private` 不可缓存 → 客户端只能拿到 200 整包。
> 所以 `/geohot/api/site/{items,reports}/` 有单独的 `proxy_cache off` location，见
> `deploy/geohot/nginx/geohot-export-location.conf`（需在 `xxc2007.me` 的 `:80` 与 `:443` server 块里 include，
> 两个 server 块都要，Cloudflare 是 80 明文回源）。

导出范围与门槛（`packages/backend/src/export/data.ts`）：
- 条目：`loadItemDetail(id, { lang })` 返回 `found` 才导出；读的是与页面相同的 `siteItemDetail` 投影。全文版解析正文 HTML 为块（段落/标题/列表/引用/代码/表格/图片与图注）；`readingMode=summary-licence`、英文 strict 缺正文等只导出标题与摘要，并在纸面印上「摘要版」说明；`body.truncated` 时印上「节选：展示前 N 字 / 原文约 M 字」；X 条目的原推/译文走同一正文通道，`x.media` 最多附 4 张图。
- 期次：`loadReport(kind, key, lang)` 为真且 `readable` 才导出；期号取 `reports.issue_no`。已撤下/不可用的引用不进导出版（脚注说明略去多少条）。
- 图片只取「原始地址」（`resolveImageSource`），经既有 `produceImage` 出口/缓存取回并重编码为 JPEG（单篇最多 10 张），所以图片代理签名轮换不会让缓存指纹漂移。
- 匿名可下（内容本来就公开）；按 IP 每分钟 12 次限流（`@fastify/rate-limit` 路由级配置）；生成忙碌/超时返回 503 + `Retry-After`。

## 2. 导出服务 `geohot-export`

- 单元：`deploy/geohot/systemd/geohot-export.service`（`MemoryHigh=288M` / `MemoryMax=320M` / `MemorySwapMax=512M` / `CPUQuota=50%` / `Nice=15` / `OOMScoreAdjust=500`，只监听 `127.0.0.1:3100`）。
- 进程：`apps/api/src/export-service.ts`，`node --env-file=.env apps/api/src/export-service.ts`。
- 协议（仅回环，无鉴权；与 brain/magpie 一样只信任本机）：
  - `GET /health` → `{ ok: true, active, queued, inflight }`。
  - `POST /render` 体 `{ type: "item"|"report", id|kind+key, lang, format, fingerprint }`：缓存文件已存在直接 200 `{ ok:true, cached:true }`；否则进入**单并发队列**生成。队列满 429；调用方断开或单任务超时（`EXPORT_JOB_TIMEOUT_MS`，缺省 25 s）会中止渲染（`AbortSignal` 合作式取消）；生成数据的指纹与请求指纹不一致返回 409（API 重读一次）；源不可用 404。
- API 侧（`packages/backend/src/export/client.ts`）：先查共享缓存文件；未命中才 `POST /render`，超时 `EXPORT_REQUEST_TIMEOUT_MS`（缺省 20 s）；自身不加载 pdfkit/docx。缓存命中时直接流式返回文件。
- 缓存：`EXPORT_CACHE_DIR`（缺省 `$AIHOT_DATA_DIR/exports`，线上即 `/opt/geohot/app/.data/exports`）；目录 `items/<指纹>.<ext>`、`reports/<指纹>.<ext>`；指纹 = `sha256({ 模板版本, 格式, 规范快照 })`（`packages/backend/src/export/cache.ts`）。每次访问刷新 mtime；导出服务启动时、每 10 分钟、每 25 个任务后按 LRU 清理，超 30 天也清；容量 `EXPORT_CACHE_MAX_MB`（缺省 2048）、TTL `EXPORT_CACHE_TTL_DAYS`（缺省 30）。写文件先写临时文件再原子 rename。
- 模板版本：`packages/backend/src/export/version.ts` 的 `EXPORT_TEMPLATE_VERSION`，改版式/字体/文案时 +1。

## 3. 模板与字体

- 版式引擎：`packages/backend/src/export/pdf-kit.ts`（中文避头尾、两端对齐、孤行/寡行、标题与下文同页、图注、链接注释、二维码、页眉页脚页码、面板）；渲染器 `pdf.ts`、`docx.ts`；双语字典 `labels.ts`；日期 `dates.ts`；正文清洗 `content.ts`（同时清掉源站「【大 中 小】/【打印】/【关闭】/日期 + 来源：…」样板行）。
- 字体（`assets/export-fonts/`，OFL 1.1，许可原文 `LICENSE`、说明 `NOTICE.md`）：
  - `noto-serif-sc-400.otf`（Regular，完整 GBK 两字节区 + 标点/上下标/符号，约 6.7 MB）——正文与默认回退；
  - `noto-serif-sc-600.otf` / `-700.otf`（SemiBold/Bold，GB2312 + 标点/符号 + 导出模板用字，约 2.2 MB 各）；
  - 栏目标签/元信息用仓库已有的 `assets/og-fonts/noto-sans-sc-{400,700}.ttf`。
  - PDF 运行时用 pdfkit 内嵌字体对象的 `hasGlyphForCodePoint` 判断缺字：SemiBold/Bold/Sans 缺字回退到 Regular（例如生僻字、上标）；字体由 pdfkit 子集嵌入，输出 PDF 约 0.4–0.7 MB。
  - DOCX 不嵌字：正文/标题用 **宋体**、标签/元信息用 **微软雅黑**（西文 Georgia / Segoe UI），Windows Word/WPS 直接可读，macOS Word 自动替换。
- 重新生成字体（只有在改字符集或重新拉源文件时才需要；生成结果随仓库提交）：

```bash
# 源 OTF 可用 EXPORT_FONT_SRC_DIR 指向本地目录（文件名 NotoSerifSC-{Regular,SemiBold,Bold}.otf），
# 否则从 notofonts/noto-cjk 下载到系统临时目录并做 sha256 校验。
node scripts/export/build-fonts.mjs
```

  脚本用 `subset-font`（HarfBuzz WASM）并传 `noLayoutClosure + noHinting`：Bold/SemiBold 的 CFF 布局闭包在 9k 字符集上会失败；中文排版不需要 GSUB/GPOS 闭合，PDF 阅读器自带 hinting。

## 4. 配置项（都可缺省，线上无需新增 .env 键）

| 变量 | 缺省 | 作用 |
|---|---|---|
| `EXPORT_SERVICE_HOST` / `EXPORT_SERVICE_PORT` | `127.0.0.1` / `3100` | 导出服务监听（单元里写死为 127.0.0.1 / 3100） |
| `EXPORT_SERVICE_URL` | `http://127.0.0.1:3100` | API 调导出服务的地址 |
| `EXPORT_REQUEST_TIMEOUT_MS` | `20000` | API 等待一次生成的上限 |
| `EXPORT_JOB_TIMEOUT_MS` | `25000` | 导出服务单个任务上限（到点中止） |
| `EXPORT_QUEUE_MAX` | `8` | 等待队列长度（满了 429 → API 503） |
| `EXPORT_CACHE_DIR` | `$AIHOT_DATA_DIR/exports` | 指纹缓存目录 |
| `EXPORT_CACHE_MAX_MB` / `EXPORT_CACHE_TTL_DAYS` | `2048` / `30` | LRU 容量上限 / 过期天数 |

## 5. 运维与验收

```bash
sudo systemctl start geohot-export.service && sudo systemctl enable geohot-export.service
curl -fsS http://127.0.0.1:3100/health
curl -fsS -o /tmp/geo.pdf -D - 'http://127.0.0.1:3001/api/site/items/<id>/export/pdf'
curl -fsS -o /tmp/geo.docx -D - 'http://127.0.0.1:3001/api/site/reports/daily/<key>/export/docx'
```

- 304 生效的两层都要在：API 返回弱 ETag（本机 `curl -H 'If-None-Match: …' http://127.0.0.1:3001/...` 应 304），nginx 的导出 location 关掉 `proxy_cache`（`X-Geohot-Public-Cache` 不再出现；带同一 ETag 经公网应 304）。少了后一层只会表现为「公网永远 200」，下载本身仍正常。
- 导出失败（未命中且导出服务不可用）返回 503；`journalctl -u geohot-export -n 50` 可见 `rendered` / `render failed` 行（只含类型、格式、耗时、字节数，不含标题正文）。
- 内存：本机冒烟单进程峰值约 290 MB（pdf + docx 同进程）；线上首次生成后在 `systemctl show geohot-export -p MemoryCurrent -p MemoryPeak` 复核。若被 `MemoryMax` 杀掉，`systemctl status geohot-export` 会显示 `oom-kill` / `status=9/KILL`，此时先看是不是单篇图多/正文长，再按实测调 `EXPORT_JOB_TIMEOUT_MS` 或降低单篇图片上限，保持 320M 上限不变。
- 回滚：把 `geohot-export.service` disable --now 只影响未命中缓存的导出（接口 503）；旧代码回滚按 `deploy/geohot/rollback.sh`。
- 隐私/条款：隐私说明第 4 条写明导出缓存（仅公开内容、按指纹、30 天/容量清理）与按 IP 的内存限流；使用规则第 4 条写明导出文件供个人阅读存档。

## 6. 测试

- `tests/export-content.test.ts`：正文块提取/样板行过滤/链接与标题；
- `tests/export-render.test.ts`：不连网的规范快照 → PDF（A4、页数、字体嵌入相关文本、摘要版/节选/英文/报告期次）与 DOCX（OOXML 包含 PAGE 域、超链接、表格等）渲染 + 指纹稳定性；
- `tests/export-route.test.ts`：真实测试库下条目/期次的导出接口（200、Content-Type、Content-Disposition、大小、ETag/304、404、撤稿后 404、摘要授权、lang=en、限流 429、缓存命中），用真实 `geohot-export` 服务进程或临时服务；
- `tests/export-cache.test.ts`：指纹、原子写、LRU/TTL 清理、缓存路径。
