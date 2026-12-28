# 分享卡片设计：纸面编辑系统

日期：2026-12-27

本站对外被转发的图片有三处：链接预览用的 1200×630 OG 卡（`apps/api/src/og/render.ts`）、旧版固定海报 `GET /og/posters/:id.png`（1080×1440，`apps/api/src/og/poster.ts`），以及全文长图的头部与页脚（1080 宽，`apps/api/src/og/long-poster.ts`）。改版前三者各自为政：OG 卡是深色霓虹渐变加青色评分圆环，海报与长图又是另一套配色，转发出去不像同一个站点。

本次改版先做了联网调研，再把三处收进同一套「纸面编辑」视觉系统。

## 调研结论（参考来源）

- **Open Graph image best practices**（ogimg.in）：缩略图优先——卡片在 300 px 宽时仍要能读出标题（「3 秒测试」）；标题 72–96 px、行高 1.02–1.1、紧字距；kicker 22–28 px；标志与文字距边至少 64 px，重点内容留在中间 80%；不要把正文段落塞进卡片（摘要交给 og:description）；正文对比度 ≥ 4.5:1、大标题 ≥ 3:1；同一类内容用固定版式；单一强调色；体积 < 1 MB。
  https://www.ogimg.in/learn/open-graph-image-best-practices
- **Social sharing OG images: specs & tools**（plainblackcreative.com）：1200×630（1.91:1）、PNG/JPG、< 1 MB、注意平台缓存；配 alt 文本。
  https://plainblackcreative.com/blog/social-sharing-og-images-specs-tools
- **OG preview 工具与设计分析**（coherencedaddy.com）：留白、字重层级、白底/浅底加单一强调色、细线 footer 是最稳定的组合。
  https://coherencedaddy.com/og-preview
- **一线产品卡片实样对照**（抓取并人工对比了首页与文章卡）：Stripe（浅底大字＋细色带）、Linear（极简高对比）、Vercel（白底巨型标题＋几何网格）、GitHub（文章卡信息层级）、Notion（左白文字＋右彩色块）、Figma、Railway、Cloudflare、Stripe/Vercel/GitHub 文章卡。

综合下来，优秀卡片共有的不是装饰，而是：**浅底墨字的高对比、一个强调色、一个固定的版式骨架、超大且克制的标题、以及缩到缩略图仍成立的识别标记**。旧卡的霓虹渐变、发光圆环与荧光色在缩略图下只会变糊。

## 设计系统（三处共用）

令牌（`apps/api/src/og/render.ts` 导出，`poster.ts` 与 `long-poster.ts` 引用）：

| 用途 | 值 |
| --- | --- |
| 纸面底 | `#f4f5f2`（PAPER） |
| 主墨色 | `#152224`（INK） |
| 次级墨色 | `#3d4c4f`（INK_SOFT） |
| 弱化文字 | `#667679`（MUTED） |
| 细分隔线 | `#d5dcd9`（LINE） |
| 品牌强调色 | `#176b75`（ACCENT，青蓝） |
| 浅强调底 | `#e6efee`（ACCENT_SOFT） |
| 语义变体色带 | 热点 `#b4482f`、热榜/琥珀 `#8a6420` |

共用的三个品牌记号：

- `wordmark()`：站点字标「圆点 + GEOHOT」，紧字距，与网页顶栏的 Wordmark 一致。
- `geoMarker()`：圆环加圆心点，呼应站点加载态 RingMark，是卡片的「测绘标记」。
- `geoBand()`：右侧竖色带（顶部圆环、中部大数字评分或竖排分类、底部短横线）。

## 1200×630 OG 卡

固定骨架（每类页面同构，只换内容）：

- 左栏 1016 px，内边距 58/48/48/72 px，文本宽 896 px（满足 ≥ 64 px 安全区）。
- 顶部：字标（34 px）＋域名（24 px）；有评分时标题上方加分类 kicker（圆点 + 强调色文字）。
- 标题：从 88 px 起依次试 88 / 76 / 64 / 56 / 50 px（行预算 2 / 2 / 3 / 3 / 4），取**第一个能把整条标题完整放下**的字号；只有最小字号也放不下才按视觉宽度截断，中文与混合文不留孤立省略号、英文按单词边界断开。行高 1.14，紧字距。旧做法按字数分档，23 字的中文标题会落到 76 px / 2 行被砍掉后半句，卡片下半部空一大片。
- 副标题（deck）：最多两行，27 px，超出即截断（与 og:description 互补，不在卡里放正文段落）。
- 底部：有 meta 时画一条细线并列出「来源 · 分类 · 日期」。
- 右侧 184 px 色带：有评分显示大数字 + 「精选评分 / AI 评分」；无评分显示分类（纯中文 ≤ 9 字竖排，英文横排）。
- 强调色语义：默认 teal；热点、热榜类页面用对应变体色；字标圆点始终 teal。

## 1080×1440 旧版海报

纸面底、字标 + 日期、分类 kicker 与「精选 · N 分」胶囊、自适应标题（86/72/60/52 px）、摘要（32 px，最多 5 行）、来源行、白底圆角二维码卡片（圆环标记 + 「长按识别二维码」）、品牌脚注。接口与导出签名保持不变，旧链接不失效。

## 全文长图

- 头部改为与 OG 卡同构：左侧字标 + 日期、分类 kicker、标题（按视觉宽度规划字号，优先整行、避免单字成行，正常换行不切断英文单词）、原题与 meta；右侧 156 px 色带（评分 badge 或分类）。标题上方与色带不重复展示同一分类。
- 来源行不再重复已在来源名里出现的作者/机构（例：来源「CGTN · 世界」不再额外拼一次「CGTN」）；论文的长作者名单单独一行并截断为一行，避免占满头部。
- 正文、导读卡、图片、长文提示、页脚二维码等既有逻辑不变；页脚标题行加入圆环标记，配色对齐令牌。

## 版式守卫

- 模板版本是缓存键的一部分，改版必须 bump：`SHARE_CARD_VERSION`（industry/site.ts，og-2026-12-28.1，API 的 `OG_TEMPLATE_VERSION` 与网页 og:image 的 `?v=` 共用它）、`POSTER_TEMPLATE_VERSION`（poster-2026-12-27.2）、`LONG_POSTER_TEMPLATE_VERSION`（long-poster-2026-12-28.4）。
- 测试：`tests/og-card-design.test.ts`（视觉宽度截断、标题分档、色带配色、真实渲染 1200×630 PNG 与 ETag 变化）；`tests/long-poster.test.ts`、`tests/long-poster-route.test.ts`；`tests/og-capacity.test.ts`、`tests/og-cache.test.ts`、`tests/media-performance.test.ts` 做回归。
