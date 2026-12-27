# 登录成功页与全文长图海报（2026-12-27）

本次两项读者体验改动：验证码登录成功后的即时反馈从「账号与同步」管理面板换成绿色全屏成功页；分享海报从固定 1080×1440 信息卡换成反映详情页全部实际内容的全文长图。

## 1. 调研结论与取舍

### 1.1 登录成功页

- 原实现：`apps/web/app/components/shell/Account.tsx` 的 AccountDialog 在 `view.signedIn` 为真时直接渲染管理面板（邮箱、已同步、收藏/已读计数、立即同步、退出登录、退出所有设备、注销账号）；验证码校验成功后状态一翻，用户立刻看到管理面板。
- 同类做法：邮箱验证码/魔法链接登录一般在验证通过后给一个明确的成功画面（成功对勾 + 账号 + 继续）再让用户回到阅读，管理面板留给之后的主动入口。本站已有 `Presence` 进出场动画、`anim-pop-in` / `anim-draw` 关键帧、`--ok` 绿色语义变量与聚焦陷阱约定，可复用而不引第三方动画库。
- 采用：AccountDialog 新增 `justVerified` 状态（只在验证码通过且弹窗仍打开时置真）。为真时整个弹窗切到全屏绿色渐变成功页：品牌、关闭按钮、白色圆形对勾（描边动画）、同步状态胶囊、标题「登录成功」、账号邮箱、说明、「继续浏览」（关闭）与「账号与同步」（切回管理面板）。关闭/重新打开、点击「账号与同步」都会清除 `justVerified`，原管理面板及全部原有功能原样保留；中英文词条与移动端布局都已覆盖。

### 1.2 全文长图海报

- 原实现：`apps/api/src/og/poster.ts` 用 satori 排一张 1080×1440 的卡片（标题、摘要、来源、日期、评分、二维码、品牌），由 `GET /og/posters/:id.png` 返回；`PosterSheet.tsx` 只拿到 `id` 与 `title`，预览框固定 3:4。
- 数据来源：详情页通过 `loadItemDetail` + `siteItemDetail` 同一读取层拿到标题、摘要、评分理由、正文 HTML（已清洗、按语言投影）、媒体与标签；`readingMode` 为 `summary-licence` 时没有正文（来源仅授权摘要），不得编造。正文图片在投影时被 `proxyBodyImages` 改写成带签名的 `/api/img-proxy?...&u=原图` 地址。
- 方案比较：
  - 客户端 DOM→canvas（html2canvas 一类）：需要新增依赖，跨域外链图会污染画布，字体/阴影/分页保真难控，手机端内存与 Canvas 尺寸上限同样存在。
  - 服务端 satori + sharp：站点已有 OG 管线（字体、uqr 二维码、磁盘缓存、单并发 `ogRenderCapacity` 闸门、读取层投影），输出确定、可缓存、可被 ETag/304 与 CDN 复用；图片加载可复用 `produceImage`（SSRF 防护、磁盘缓存、下载/转码闸门）。
  - 结论：服务端 satori + sharp。
- 生产内存约束：读者节点 891 MB，API 单元 `MemoryMax=320M`。整张 1080×25000 的 RGB 原图约 80 MB，再叠加 sharp 画布会顶到上限。因此长图按独立 tile 渲染：satori 每次只排不超过约 2500 px 的块（使用自动高度、不设固定高、不裁切），sharp 逐块转 PNG，再用 `apps/api/src/og/png.ts` 把每块解码成 RGB 行、逐行交给一个 zlib deflate 流直接写 IDAT，峰值内存约等于一个 tile 加压缩结果。
- 版面：头部（品牌、日期、分类/评分、完整标题、原题、来源/作者/发布时间）→ AI 导读卡片 → 推荐理由卡片 → 正文（h1–h6、段落、有序/无序列表含嵌套、引用、代码、表格按行、图片与图注、分割线）→ 媒体配图 → 引用帖 → 主题/标签 → 页脚二维码与品牌。正文按字数分四档字号（34/31/28/26 px）与行距/段距。
- 长内容与画布上限：目标高度上限 `LONG_POSTER_MAX_HEIGHT = 30000` px（1080 宽约 3240 万像素，手机可解码、可保存）。按估算高度把内容装进 2500 px 的 tile；超出预算时在条目边界停住，并在页脚前插入明确提示（中文：「内容较长：全文约 X 字，本图已展示前 Y 字；其余内容请长按识别文末二维码阅读全文。」英文同义），页脚与二维码始终完整。绝不静默截断而不说明。
- 图片：从正文块/extras 收集图片地址，解析 img-proxy 的 `u` 参数取原始 http(s) 地址；最多 12 张，单张 10 秒超时，宽不超过 936、高不超过 1400（等比例），经 `produceImage(url,"full")` 取回后压成 JPEG data URL 内嵌；加载失败或超过 12 张时保留占位/提示与 alt 文本。data:image 内嵌图（测试样本）直接走本地转码，不外发。
- 摘要型条目：`readingMode === "summary-licence"` 时 `bodyHtml` 恒为 null，长图只输出标题、元信息、AI 摘要、来源与页脚，并写入页面同款「来源仅准摘要」说明；不编造正文。strict 英文页（`ENGLISH_TEXT=strict`）没有英文稿时，详情页本身只显示英文回退标题与说明，长图也按该投影输出，不把中文正文当英文。

## 2. 改动文件

- `packages/backend/src/publication/poster-content.ts`：正文 HTML → 块（标题/段落/列表/引用/代码/表格/图片/分割线），长块切分、图片地址解析、高度估算与 tile 打包（纯函数）。
- `apps/api/src/og/png.ts`：RGB 行块流式写入 8 位 RGB PNG（IHDR/IDAT/IEND、CRC32、filter 0）。
- `apps/api/src/og/long-poster.ts`：`buildLongPosterData`（与详情页同口径投影）、分档排版、图片内嵌、tile 渲染、流式合成、内容哈希 ETag 与磁盘缓存（PNG + 高度/完整性 sidecar）。
- `apps/api/src/routes/og.ts`：新增 `GET /og/long-posters/:id.png`（支持 `?lang=en`），按同一编辑内容缓存策略返回 ETag/304 与 `X-Poster-Width/Height/Complete` 响应头；旧 `/og/posters/:id.png` 保留兼容。
- `apps/web/app/lib/poster-url.ts`：长图地址（部署前缀 + 语言参数）。
- `apps/web/app/features/item/PosterSheet.tsx`：改为全文长图预览：框内上下滚动、加载态/失败重试、尺寸显示、保存 PNG 与系统分享；弹窗宽度 560px、移动端全宽，保留焦点陷阱、Escape 与滚动锁。
- `apps/web/app/lib/i18n/item-ui.ts`、`apps/web/app/lib/i18n/account.ts`：中英文新增文案。
- `apps/web/app/components/shell/Account.tsx`：绿色全屏登录成功页与 `justVerified` 状态；管理面板原样保留。
- `industry/changelog.json`：新增 2026-12-27T21:45 读者可见条目。
- 测试：`tests/long-poster.test.ts`（11 项）、`tests/long-poster-route.test.ts`（2 项）、`apps/web/tests/login-poster-ui.test.ts`（3 项）。

## 3. 验证记录

- 本地：`npm run typecheck` 通过；`npm run build -w @aihot/web` 通过；`node --test apps/web/tests/*.test.ts` 135 项通过；`tests/long-poster.test.ts` 11 项通过；`tests/long-poster-route.test.ts` 2 项通过（真实迁移库 + 真实渲染）；全量后端测试见交付报告。
- 本地端到端（真实 Chrome + 本地完整 PostgreSQL/API/Web + 拦截 SMTP 记录验证码，41 项断言全部通过）：
  - 桌面中文：验证码登录 → 绿色成功页（标题、邮箱、两个出口、无旧面板）→「继续浏览」关闭 → 侧栏重新打开为管理面板（邮箱、已同步、收藏 1 条/已读 1 条、立即同步、退出登录）→ 首次登录把匿名收藏与已读写入云端；
  - 移动端 390×844：海报按需生成 1080×6823、框内可滚动且不溢出视口；退出后重新登录进入绿色成功页、无横向溢出；
  - 英文：`/en/more` 退出再登录显示英文成功页（You're signed in / Continue reading / Account & sync），`Account & sync` 可切到管理面板；`/en/items/:id` 打开英文长图（1080×7174，?lang=en）；
  - 长图：桌面从「保存图片」触发真实浏览器下载得到 PNG（1080×6823、1.19 MB，含测试图片红块、列表、引用、代码、表格、结尾标记、二维码页脚）；正文型与摘要型条目都与详情页内容一致。
- 测试样本：本地库插入一篇中文长文（含 data:image 内嵌图、26 段正文、标题/列表/引用/代码/表格/结尾标记）与一篇英文长文，分别验证生成、下载与中英文页面；未改生产数据。

## 4. 2026-12-27 追加：登录成功态改为顶部居中绿条

站长反馈原全屏绿色成功页「AI 味太重」，要求参考优秀登录成功页面做成上部居中的条状形式（参考 GitHub 等登录后的绿色 flash notice：非模态、轻薄、信息完整、可关闭）。因此：

- 验证码通过后先关闭登录弹窗并恢复正常页面滚动与焦点，再在视口顶部居中显示一条绿色提示条：白色小对勾 +「登录成功」+「邮箱 · 同步状态」+「账号与同步」按钮 + 关闭按钮。
- 提示条不是对话框：不锁滚动、不抢焦点、无遮罩；Escape 或关闭按钮可收起，8 秒后自动收起，鼠标悬停或键盘聚焦时暂停计时。
- 点击条内「账号与同步」打开原管理面板；从侧栏/更多页打开管理面板时提示条自动让位；原登录、管理面板与同步逻辑不变。
- 移动端（390px）下标题与账号/状态分两行显示在条内，宽度不超过视口；英文文案（You're signed in · email · Synced to the cloud · Account & sync）同样适配。
- 旧全屏成功页的 `successLead` / `successContinue` 文案已移除；测试改为断言提示条文案集合，端到端与线上验证改为校验顶部居中位置、非全屏、页面可滚动与两出口。

## 5. 已知边界

- 超过 30000 px 的极长正文会在条目边界停止并写明已展示字数与扫码阅读剩余部分；这是画布/内存上限下的显式降级，不是静默截断。
- 单张长图最多内嵌 12 张图片；更多图片以提示行说明并引导扫码看全文。
- 分类 kicker 沿用既有卡片的中文分类名（与现有 `/og/items` 卡片一致），英文长图的其余文案与页脚为英文。
- 保留旧接口 `/og/posters/:id.png`，旧链接不失效；新界面统一走 `/og/long-posters/`。
