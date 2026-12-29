# 前沿地理论文条目的「下载原论文 PDF」

面向读者：`前沿地理` 分类里信息源为学术论文（期刊论文、预印本）的条目，在正文末尾、来源行之后显示「下载原论文 PDF」（英文页 `Download original paper (PDF)`），点击新窗口直达开放获取 PDF。**只有已校验能直接拿到 PDF 的条目才显示入口；没有合法 OA 直链的条目什么都不显示**（不显示灰按钮或「暂无 PDF」占位）。

## 1. 哪些条目算论文、识别什么标识

`packages/backend/src/publication/paper-pdf.ts` 的 `parsePaperIdentity(url)` 只看原文 URL（现有 `articles.raw` 只有 `guid`，没有 DOI 字段；`publications.url` 是唯一稳定来源）：

| URL 形态 | 识别结果 |
|---|---|
| `arxiv.org/abs/<id>`、`/pdf/<id>` | arXiv ID（旧式 `math.GT/0309136` 也支持） |
| `doi.org/10.x/...` | DOI |
| `*.onlinelibrary.wiley.com/doi/.../10.x`（AGU、ESA、RMetS、RGS-IBG 等子域） | DOI |
| `link.springer.com/(article|chapter)/10.x`、`journals.sagepub.com/doi/...`、`tandfonline.com/doi/...`、`pnas.org/doi/...`、`pubs.acs.org/doi/...`、`science.org/doi/...` | DOI |
| `nature.com/articles/sXXXXX-YYY-ZZZZZ-W` | DOI `10.1038/s...`（`d41586-...` 是新闻，不算论文） |
| `frontiersin.org/.../articles/10.3389/...` | DOI + 出版社 PDF 候选 |
| `journals.plos.org/<journal>/article?id=10.1371/...` | DOI + 出版社 printable PDF 候选 |
| `*.copernicus.org/...`、`doi.org/10.5194/...`（含 EGUsphere 预印本） | DOI + Copernicus PDF 候选 |
| `sciencedirect.com/science/article/pii/<PII>` | PII（再用 Crossref 按原标题查 DOI） |
| `*.pensoft.net/article/<n>/`、`*.arphahub.com/article/<n>/`、`eartharxiv.org/repository/view/<n>/`、`hal.science/hal-...`、OJS `/article/view/<n>` | 落地页（读取 `citation_pdf_url` / `citation_doi`） |
| 中文期刊官网 `*.cn/CN/10.x/...`（地理学报、地理研究、资源科学、地球信息科学学报、自然资源学报、热带地理等） | DOI + 落地页 `citation_pdf_url` |
| `pmc.ncbi.nlm.nih.gov/articles/PMC...`、`europepmc.org/article/PMC/...` | PMCID |
| `biorxiv.org/content/10.1101/...`、`medrxiv.org/content/10.1101/...` | DOI（`10.1101/...`，去版本后缀） |

其他页面（高校新闻、Phys.org、The Conversation、科学网、YouTube、院所动态等）返回 `null`，记为 `not_paper`，不发任何外部请求。

## 2. 合法且可校验的 OA PDF 获取途径

调研结论（2026-12-28 实测）与代码里的顺序：

1. **确定性 OA 出版社规则**（不发元数据 API）：arXiv（`https://arxiv.org/pdf/<id>`，所有 e-print 均可自由下载，元数据 CC0，下载须守 arXiv 使用条款）；Copernicus 期刊/EGUsphere（全部 OA，`10.5194/<journal>-<vol>-<page>-<year>` → `https://<journal>.copernicus.org/articles/...pdf`）；Frontiers（全部 OA，`/articles/10.3389/.../pdf` 会 301 到带刊名的最终地址，存重定向后的 URL）；PLOS（全部 OA，`/<journal>/article/file?id=<doi>&type=printable`）。
2. **落地页 `citation_pdf_url`**（Highwire/Zotero 通用元数据，仅用于已知 OA / 预印本 / 中文期刊官网 / OJS）：Pensoft（BDJ、Nature Conservation、One Ecosystem、ARPHA 系列）与 EarthArXiv、HAL、中文期刊、OJS 会议论文集。只取出版方自己在页面上声明的 PDF 地址。
3. **Unpaywall API**（按 DOI，免费，必须带真实邮箱；官方文档：100,000 次/天，建议 <4 次/秒）：主索引，返回 `is_oa`、`best_oa_location.url_for_pdf` 与所有 `oa_locations[].url_for_pdf`（附 `license`/`host_type`）。条款上 `is_oa=false` 直接记 `closed_access`；若 OA 记录没有 `url_for_pdf`（如部分 Elsevier OA），再读其 `url_for_landing_page` 的 `citation_pdf_url`。实测 Wiley AGU 的 OA 条目能返回 `onlinelibrary.wiley.com/doi/pdfdirect/...`，Copernicus / Nature OA / PNAS / Springer / 部分中文 OA 刊也能返回对应 PDF 地址。
4. **Semantic Scholar Graph API** 的 `openAccessPdf.url`（无 key 共享池，偶发 429）：仅在 Unpaywall 404（新 DOI 未收录）或 Unpaywall 的 OA 候选（含非出版社拦截域名）PDF 校验失败时兜底；不用于已明确 `closed` 的条目，也不用于候选全落在已知出版社拦截域名（Nature/Springer/Wiley/PNAS/SAGE/T&F/Elsevier/ACS/Science 等）的情况——那里 S2 只会返回同一个被拦截的地址。
5. **Crossref REST API**（`mailto` polite pool）：只用于把 ScienceDirect PII 按原标题（`originalTitle` 优先）查到 DOI，再走 Unpaywall；标题不匹配（token 覆盖率 < 0.7）不采用。
6. Europe PMC / PMC：只在 URL 本身就是 PMCID 时作为确定性候选，当前数据没有 PMC 链接；bioRxiv/medRxiv 有 URL 模式支持（当前 0 条），走 DOI + Unpaywall。
7. **不采用**：OpenAlex（2026 起无 key 共享 $0.10/天额度、需注册 key 才有 $1/天，不适合批量回填；`best_oa_location` 与 Unpaywall 同源，故不重复接）、Sci-Hub 等盗版镜像、绕过付费墙、无 OA 确认的通用页面抓取。

### 校验规则（宁可漏，不可假）

任何一个候选 PDF 地址都要经过 `probePdfUrl` 真实请求（GET `Range: bytes=0-2047`，跟随最多 5 次重定向，15 s 超时，读前 2 KB 后主动取消流，不整包下载）：

- 200/206 且 `Content-Type` 为 `application/pdf` → 通过；
- 或在 `application/octet-stream` / 空 Content-Type 下，响应体以 `%PDF-` 开头 → 通过（中文期刊官网常见：如资源科学、地理学报、地球信息科学学报、自然资源学报直接返回 octet-stream 下载且文件头是 PDF）；
- HTML 登录页/403/404/410/429/5xx/超时 → 不通过；`Content-Type: text/html` 的 200 不会当成 PDF。

**没有「仅凭元数据就显示」的路径。** 实测 2026-12-28：Wiley AGU `pdfdirect` 对服务器返回 403、Nature / Springer PDF 返回 503（Cloudflare / 区域访问限制）、PNAS 403；这些候选无法校验为 PDF，因此记为 `none`（`no_direct_pdf`），页面不显示按钮。这符合「点一下就能直接打开/下载才显示」的口径；若日后这些出版社在读者网络可正常访问，下一轮复核（30 天）或手动重跑脚本会重新校验并放行。

## 3. 数据表与缓存状态

迁移：`database/migrations/0136_article_paper_pdfs.sql`，表 `article_paper_pdfs`，主键 `article_id`（随 `articles` 级联删除）：

| 列 | 说明 |
|---|---|
| `status` | `available`（已校验 PDF 直链，页面显示）/ `none`（确认没有合法 OA 直链，不显示）/ `error`（临时失败，稍后重试） |
| `reason` | `not_paper` / `closed_access` / `no_oa_location` / `no_direct_pdf` / `landing_unreachable` / `missing_email` / `bad_email` / `rate_limited` / `timeout` / `network` / `http_error` / `server_error` / `internal` |
| `doi` / `arxiv_id` / `pmcid` | 从 URL / 落地页 / Crossref 解析出的论文标识 |
| `pdf_url` / `pdf_source` / `pdf_license` / `pdf_host_type` / `verified_by` | 仅 `available` 时写入；`verified_by='http_pdf'` 表示经过 HTTP 校验 |
| `attempts` | 连续失败次数（`available` / `none` 归零），用于退避 |
| `check_after` / `checked_at` | 下次复核时间与本次检查时间 |

复核窗口（`paperPdfCheckAfter`）：`available` 30 天；`none` 30 天；`not_paper` 365 天；`error` 退避 1 h → 6 h → 24 h → 72 h → 168 h（封顶周级）。这样解析失败/无 OA 都不会反复打外部接口。

## 4. 写入时机：Worker + 回填脚本

- **Worker 定时任务** `papers.pdf`（`apps/worker/src/schedules.ts`，每 10 分钟，限 20 条，`refreshPendingPaperPdfs`）：取出「没有缓存行的 `publications.category='frontier'` 且 `visibility='public'`」或 `check_after <= now()` 的条目，解析并写回；遵守礼貌节流（Unpaywall 每 ~280 ms 一次、Semantic Scholar 每 ~1.1 s 一次、Crossref 每 ~150 ms 一次）。新采集的前沿论文会自动排队覆盖。
- **存量回填** `scripts/backfill-paper-pdfs.ts`（可断点续跑，每批立即写库并推进 `check_after`）：

```bash
node --env-file=.env scripts/backfill-paper-pdfs.ts --dry-run
node --env-file=.env scripts/backfill-paper-pdfs.ts --limit 2000 --concurrency 3
node --env-file=.env scripts/backfill-paper-pdfs.ts            # 全部待处理
```

`--concurrency` 上限 8（并发只放大 PDF 探测的并行度；Unpaywall / Semantic Scholar / Crossref 的礼貌间隔由 store 里的 pacer 全局生效，仍分别不超过约 3.5 / 0.9 / 6.7 次每秒）。可在本地对隧道过来的生产库跑（不占生产内存），也可在服务器 `/opt/geohot/app` 下用 `nice -n 10` 跑。

- **Unpaywall 联系邮箱**：`PAPER_PDF_EMAIL`；未设置时回退 `SITE.contactEmail`（`xxc200707@qq.com`）。官方要求真实邮箱，缺邮箱会记 `missing_email` 错误，不会发出无邮箱请求。
- 覆盖统计（不硬编码数字，现查）：

```bash
node --env-file=.env -e "import('./packages/backend/src/publication/paper-pdf-store.ts').then(async m => { console.log(await m.paperPdfCounts()); process.exit(0) })"
# 或 SQL：
# SELECT status, reason, count(*) FROM article_paper_pdfs GROUP BY 1,2 ORDER BY 3 DESC;
```

## 5. 读取层与页面

- 读取层（`packages/backend/src/publication/detail.ts`）：`loadRow` 左连接 `article_paper_pdfs`，只有「`category='frontier'` 且 `status='available'` 且 `pdf_url` 是 http(s)」才产出 `ItemDetail.paperPdf = { url, source, license }`；其余条目不产出该字段（JSON 里没有 `paperPdf` 键，没有 null 占位）。
- API：`GET /api/site/items/:id` 与 `/api/site/items/:id/original` 在中文与 `?lang=en` 下返回同一个 `paperPdf` 对象（`siteItemDetail` 透传）。匿名可用，不做外部请求；详情页缓存 60 秒（CDN），新回填的条目最多 1 分钟左右可见。
- 页面（`apps/web/app/routes/item.tsx`）：文末来源行 `<p>来源：…</p>` 之后渲染一个胶囊按钮 `<a data-paper-pdf target="_blank" rel="noopener noreferrer">`（`safeExternalHref` 校验，非 http(s) 不渲染），文案来自 `apps/web/app/lib/i18n/pages/item.ts`（中文「下载原论文 PDF」/ 英文「Download original paper (PDF)」）。移动端、桌面、中英文共用同一处；打印时隐藏（`data-print="hide"`）。
- 合规：使用规则第 1 条、隐私说明第 6 条写明该入口是站外直链、来自原出版方或开放获取源、本站不托管/不转载、不绕过付费墙；后台查询只发论文标识/页面地址，不含读者信息、不在打开页面时发生。

## 6. 测试

- `tests/paper-pdf.test.ts`：URL 论文标识解析（各出版社/预印本/中文期刊/非论文）、落地页元数据、候选校验（PDF / octet-stream+%PDF- / HTML 拒绝）、Unpaywall → Semantic Scholar → Crossref 回退、关闭条目不再调 S2、超时/缺失邮箱错误、非论文零请求。
- `tests/paper-pdf-route.test.ts`：缓存 `check_after` 窗口与退避、`refreshPendingPaperPdfs` 单次解析与不重复请求、详情 API 中英文与 `/original` 一致、none/非前沿/非 http(s) URL 不暴露字段。
- `apps/web/tests/item-paper-pdf.test.ts`：SSR 中文/英文按钮、位置在来源行之后、`target`/`rel` 安全属性、无 PDF 时不出现按钮与占位、`javascript:` URL 降级。

## 7. 运维验收

```bash
# 线上 API（示例，换成真实前沿条目 id）
curl -fsS 'https://xxc2007.me/geohot/api/site/items/<id>?lang=zh' | grep -o '"paperPdf"[^}]*}'
curl -fsS 'https://xxc2007.me/geohot/api/site/items/<id>?lang=en' | grep -o '"paperPdf"[^}]*}'
# 校验 PDF URL（跟随跳转，确认 content-type 为 application/pdf 或文件头 %PDF-）
curl -sIL '<pdf_url>' | grep -iE '^HTTP|^content-type'
```

- 线上页面经 Cloudflare 缓存（页面 s-maxage 600），回填后首次可见可能延迟到下次缓存过期；可用 `curl -H 'Cache-Control: no-cache'` 或直接查 API / 源站核验。
- 回滚：删掉迁移表不影响读取（旧代码不读它）；回退代码按 `deploy/geohot/rollback.sh`。
