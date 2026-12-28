# 我的空间：个人主页空间设计

日期：2026-12-28

## 目标

把原本只藏在「账号与同步」弹窗里的账号入口，扩展成一个可回看的个人阅读空间：`/me`（英文 `/en/me`，导航名「我的空间 / My space」）。首屏回答三个问题：这是谁、读了多少、接下来能做什么；其余内容用标签页收纳。

## 调研与参考

- **Profile Page Design: 7 UI Examples Worth Copying**（Studio Huncho）
  https://studiohuncho.com/blog/profile-page-design
  优秀个人主页的共同点：身份第一屏（头像/姓名/一句话）、用真实数据而不是形容词证明（置顶内容、活动日历）、一个主动作、统计收成一行、其余内容放进标签页而不是堆成长页。
- **GitHub Profile**
  左侧身份与关注入口，右侧置顶仓库与贡献日历——用"随时间发生的活动"讲故事。
- **Readwise Reader / 个人阅读仪表盘**（nheer.com 的 Hardcover 阅读主页实践）
  https://nheer.com/posts/2025/11/2025-11-29_reading-page-hardcover
  顶部放关键阅读统计（本年度阅读量、完成数、日均页数），接着是正在读与最近读完，再往下才是完整历史。
- **Letterboxd 个人主页**（影迷日记与 Four Favorites 把「最爱」和「按时间记录」放在最显眼处）
  https://www.dumate.cn/s/m/ag_BGk44Lfe
  轻量记录（看过/日记）降低摩擦，按时间排列形成可回看的历史。
- **20 Profile Page Design Examples**（Eleken）
  https://www.eleken.co/blog-posts/profile-page-design
  个人页是用户在产品里的"自己的角落"：一部分来自注册资料，一部分由系统自动记录（注册时间、最近活动等）；数据要能被用户看懂、可管理。

## 页面结构

### 1. 身份头部

- 头像（内置标记配色或上传图片；未登录时显示访客图标），标题显示邮箱或「本机访客」，下方一句话说明空间包含什么。
- 状态行：已登录显示同步状态与上次同步时间；未登录显示「仅本机」。
- 一个主操作：未登录是「登录 / 同步」；已登录是「立即同步」，旁边是较安静的「账号与同步」。

### 2. 统计条（四格）

| 指标 | 来源 | 说明 |
| --- | --- | --- |
| 已读 | `aihot-read-items`（随账号同步） | 打开过的条目数 |
| 收藏 | `aihot-starred-items`（随账号同步） | 稍后再看的内容数 |
| 累计阅读 | `aihot-reading-history` 的 `activeSeconds` 合计 | 按页面可见时长统计 |
| 今日阅读 | 每条记录 `days[今天]` 合计 | 附带「今日 N 篇 · 连续 N 天」 |

连续天数：从今天（或昨天）起，向前数连续有浏览记录的天数；按北京时间日历日计算。

### 3. 标签页

- **概览**：左侧「最近浏览」「最近收藏」预览；右侧「近 7 天阅读」柱状图、「常看分类」占比条、「数据说明」。
- **浏览记录**：按北京时间分组（今天 / 昨天 / 日期），每条显示打开时间、标题、来源、分类、阅读时长、浏览次数；可单条移除，清空前需二次确认；底部说明随登录态切换：未登录只在本机，登录后条目与打开时间记到账号（保留 90 天、每账号最多 500 条，阅读时长仍只在本机），登录状态下移除/清空会同步删除云端对应记录。
- **收藏**：按收藏时间倒序显示标题、摘要、来源、发布时间、收藏时间；可取消收藏；提供「导入 / 导出与管理」进入原 `/starred` 页；已下架或仅摘要的条目保留原有提示。

### 4. 入口

- 桌面侧栏「内容」组新增「我的空间」（`/me`）。
- 移动端「更多」页「偏好」组新增「我的空间」，底部标签栏高亮「更多」。
- 已登录的「账号与同步」弹窗新增主按钮「进入我的空间」；原同步、退出、注销流程不变。
- 绿色登录成功条与账号面板保持原有行为。

## 数据模型与隐私边界

- **头像上传（2026-12-28 增补）**：已登录读者可在身份编辑区选择 PNG/JPG/WebP（≤2 MB），浏览器居中裁成 512×512 WebP 预览，点保存时上传到 `POST /api/site/account/avatar`；图片存服务器 `.data/avatars/<32 位随机名>.webp`，同步文档只存 `img:<file>` 引用，公开只读地址为 `/api/site/avatars/<file>`。每账号一张、10 秒冷却、每小时 8 次；换图会换新文件名并删旧文件，改回内置头像时随同步文档更新删旧文件，注销账号级联删除记录与文件。无图或加载失败回退内置头像。调研对照见 `docs/avatar-upload-design.md`。
- **浏览记录：未登录时只保存在这台设备**（`localStorage` 键 `aihot-reading-history`），不上传、不进入账号同步文档；登录后（`apps/web/app/lib/account.ts` 的 `reportHistory` / `flushHistory`）只上报 `id / first / last / visits` 四项到 `POST /api/site/account/history`，存进 `reader_history` 表：保留 90 天、每账号最多 500 条、单次最多 200 条、与同步文档共用每账号每分钟 60 次写入限额，服务端按 `least/greatest` 幂等合并。阅读时长、按日分桶、标题/来源/评分等列表快照仍只在本机。登录状态下移除单条或清空会发送 `remove` / `clear` 同步删除云端对应行；换账号登录时本机原账号的浏览记录会先清掉（与收藏、已读一致）。
- 收藏、已读与偏好仍走原有账号同步（`stars` / `read` / `prefs`），本次没有改变服务端契约与合并规则。
- **后台读者详情**：`GET /api/admin/readers/:id`（`packages/backend/src/admin/readers.ts` 的 `readerDetail`）与 `apps/web/app/routes/admin/reader.tsx` 只读展示单个账号的收藏（文档里的标题快照）、已读（文档 + 内容库标题）与浏览记录（`reader_history` + 内容库标题），按标签 100 条分页、无限滚动；`adminReadOrBusy` 只读包装，不写数据也不写审计。
- 记录结构 `LocalHistoryItem`：
  - `id`、`title`、`sourceName`、`category`、`score`、`aiSelected`：打开时的快照；
  - `firstOpenedAt` / `lastOpenedAt` / `visits`：首次打开、最近打开与打开次数；
  - `activeSeconds`：累计阅读秒数；
  - `days`：最近 30 天按北京时间日期分桶的秒数（用于 7 天柱状图与今日阅读）。
- 上限：`HISTORY_LIMIT = 800` 条；单条 `days` 仅保留最近 30 天；`activeSeconds` 上限 30 天。
- 计时：条目页可见时每 15 秒写入一次；切到后台 `visibilitychange` 立即结算；`pagehide` 与组件卸载做最后同步落盘（`addReadingTimeSync`），保证整页跳转/关闭不丢最后一截时间。只统计页面可见时间，不统计后台标签页。
- 旧数据：本次发布前只有「已读」ID 列表，没有历史快照与时长，因此历史列表与时长从发布后开始累计；「已读」统计仍显示原有累计数。

## 关键文件

- `apps/web/app/routes/me.tsx`：页面本体（概览 / 浏览记录 / 收藏）。
- `apps/web/app/lib/account.ts`：账号状态仓库、同步循环与浏览记录上报（`reportHistory` / `reportHistoryRemove` / `reportHistoryClear`）。
- `packages/backend/src/accounts/service.ts`、`database/migrations/0134_reader_history.sql`：浏览记录上报校验、幂等合并、90 天保留期与每账号 500 条上限。
- `packages/backend/src/admin/readers.ts`、`apps/web/app/routes/admin/reader.tsx`：后台读者详情页（收藏 / 已读 / 浏览记录，只读、仅管理员）。
- `apps/web/app/lib/local-state.ts`：`getHistory` / `recordHistory` / `addReadingTime` / `addReadingTimeSync` / `removeHistoryItem` / `clearHistory` / `useHistory`。
- `apps/web/app/lib/space-stats.ts`：纯统计函数（时长文案、连续天数、7 天柱、分类、按天分组），便于单测。
- `apps/web/app/lib/i18n/pages/me.ts`：中英文案。
- `apps/web/app/routes/item.tsx`：打开条目时记录浏览快照并启动阅读计时。
- `apps/web/app/components/shell/nav.ts`、`Sidebar.tsx`、`routes/more.tsx`、`components/shell/Account.tsx`：入口与账号弹窗链接。
- `apps/web/app/routes.ts`：注册 `/me` 与 `/en/me`。

## 测试

- `apps/web/tests/space-stats.test.ts`：时长文案、总计/今日/连续天数/7 天柱/分类、>按天分组与日期标题。
- `apps/web/tests/local-state.test.ts`：新增「browsing history records visits, reading time, removal and clearing」，覆盖去重排序、访问次数、时长累加、同步落盘与清空。
- 后端 `tests/account-login.test.ts`：新增 `reportReaderHistory` 用例，覆盖幂等合并、remove / clear、保留期与 500 条上限、非法输入与注销级联删除。
- 后端 `tests/account-routes.test.ts`：新增 `POST /api/site/account/history` 的同源校验、登录要求与账号一致性校验。
- 既有 `account-doc.test.ts`、`login-poster-ui.test.ts` 保证账号同步与登录成功条不被破坏。
- 本地浏览器验收：访客空态、已登录（模拟账号接口）桌面与手机截图、三个标签页、清空二次确认、从账号面板进入我的空间、条目页打开后记录浏览与阅读时长。
