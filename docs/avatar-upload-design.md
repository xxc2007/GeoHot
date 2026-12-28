# 自定义头像上传：调研对照与方案

日期：2026-12-28。用户此前定过「只做内置标记 + 配色、不做上传」，本日改为支持上传自定义图片；下面记录主流产品做法与本仓库的落地取舍。

## 主流产品对照

| 产品 | 选图与裁剪 | 格式与大小 | 服务端与缓存 | 占位与回退 |
| --- | --- | --- | --- | --- |
| GitHub | 个人设置里选图，网页内调整方形裁切 | PNG / JPG / GIF，< 1 MB，< 3000×3000，建议约 500×500 | 上传后替换账号头像；多个尺寸由站点下发，用户未设时可用 Gravatar 或生成的 identicon | 新账号默认 identicon，无图也可回退 Gravatar |
| Gravatar | 站外上传，按邮箱哈希查找 | JPEG / PNG / HEIC（常见说法 < 10 MB），站点可请求 1–2048 px | 地址由邮箱哈希 + 查询尺寸组成，CDN 按尺寸分发 | 无图时返回默认头像（mystery person / 站点缺省图） |
| Discord | 客户端选图并裁为方形；Nitro 支持动图头像 | PNG / JPG / WebP / GIF 等，大小随套餐/类型变化 | CDN 地址为 `/avatars/<user_id>/<avatar_hash>.<ext>?size=N`；换图即换 hash，天然破缓存 | 无头像时用默认品牌头像（按用户着色/组合） |
| Slack | 客户端上传并裁剪，生成 24–1024 px 多档 | JPG / PNG / WebP / GIF；建议方形至少 512–1024 px（上限随版本/套餐变化） | 多档尺寸由 CDN 分发，换图后 URL 变化 | 默认字母/人像占位图 |
| Notion | 上传工作区图标/头像并在上传器里裁切 | 工作区上传支持 JPG / PNG / WebP / GIF 等；免费版单文件 5 MB（付费更高） | 上传到工作区对象存储/CDN，按引用展示 | 未设置时用页面 emoji/首字母或默认人像 |
| X | 上传时提供拖动/缩放裁剪框，按方形裁切 | JPEG / GIF / PNG，< 2 MB，建议 400×400 | 图片地址带图片 id/hash 与尺寸、格式后缀；换图即换路径 | 无头像时默认灰色人像/首字母占位 |

共同结论：

- **客户端先做形状与体积控制**：方形裁切、显示预览、限制格式与体积，减少失败与大文件上传。
- **服务端不信任客户端**：按文件头（magic bytes）识别格式，拒绝 SVG/伪装文件，重新解码编码并去掉 EXIF 等元数据。
- **URL 必须随图变化**：把随机/哈希文件名写进地址，配合不可变缓存；换图或删除时旧地址失效。
- **始终保留占位回退**：没上传、上传失败或图片坏掉时回退默认/生成头像。
- **常见坑**：只改前端 accept 不挡伪装 MIME；直接存原图带 EXIF 位置；允许 SVG 带来脚本风险；固定文件名导致 CDN 长期缓存旧图；原图过大拖慢上传与存储；多设备同步只存本地或只存二进制不进同步文档；注销后残留文件。

参考来源：GitHub Docs「Profile reference」（PNG/JPG/GIF <1MB、<3000×3000）；X Help Center「Help with uploading a profile photo」（JPEG/GIF/PNG <2MB，建议 400×400）；Discord Developers API Reference（Image Formatting：ids + hashes、CDN 尺寸参数）；Slack 帮助/第三方实测（24–1024 px 多档、方形建议）；Gravatar 文档与第三方指南（邮箱哈希、最长边 2048 px、JPEG/PNG/HEIC）；Notion Help「Images, files & media」（免费版单文件 5MB、支持 JPG/PNG/WebP/GIF）。

## 本仓库现状

- 前端：React Router + React 19，现有内置头像为 `mark:color`（`packages/contracts/src/account.ts`、`ReaderAvatar.tsx`），`/me` 的身份编辑区只有内置标记与配色；账号同步文档 `prefs` 里已有 `avatar` 键（`account-doc.ts`）。
- 后端：Fastify + PostgreSQL + `sharp`（backend/api 均已声明），已有反馈附件 multipart 解析与 `.data` 数据目录；`AIHOT_DATA_DIR` 默认 `<app>/.data`，systemd `ReadWritePaths` 已含 `/opt/geohot/app/.data`。
- 部署与备份：`deploy.sh` 的代码快照排除 `.data` 且解包不删除旧文件；`portable-backup.sh` 打包 `.data`（排除缓存/本地备份）；`backup.ts` 将指定数据子目录与数据库 dump 一起上传对象存储。
- 公开路由：web 进程把 `/api/*` 代理到 API；Nginx 不需要新增 location 或静态目录。
- 后台：`admin/readers.ts` 直接读 `doc->prefs->avatar->>'v'` 交给 `ReaderAvatar`，新引用格式无需改表或查询形状。

## 选定方案与取舍

1. **浏览器预处理**：选图后检查 `image/png|jpeg|webp` 与 ≤2 MB；`createImageBitmap`（失败回退 `<img>`）解码后居中裁成方形，Canvas 输出 512×512 WebP（quality 0.88），只作为预览与待上传 Blob；**点保存时才上传**，取消不会留下孤儿文件。
2. **服务端严格校验与重编码**：`POST /api/site/account/avatar`（仅已登录读者 Cookie + 同源校验，bodyLimit 3 MB）。先看大小与 magic bytes（PNG/JPEG/WebP，拒绝 SVG/文本），再用 `sharp` `.rotate()` 自动按 EXIF 摆正、`resize(512,512, cover, centre)`、`.webp({quality:84})`，默认不写元数据，从而剥离 EXIF/注释；异常统一 400 `avatar_invalid_type` / `avatar_invalid_image`、413 `avatar_too_large`。
3. **存储与命名**：落盘到 `config.dataDir/avatars/<32位随机十六进制>.webp`（生产 `/opt/geohot/app/.data/avatars`），权限 0750/0640，`wx` 写入；每次上传都生成新名字，旧文件立即删除，旧 URL 立刻失效。`backup.ts` 的每日文件备份加入 `avatars`；部署/便携备份已保留 `.data`。
4. **每账号限制**：数据库 `reader_avatars`（迁移 `0135_reader_avatars.sql`）每个 `account_id` 只有一行；10 秒冷却 + 每小时最多 8 次（进程内窗口），并发用账号行锁串行化；替换成功才删旧文件，失败清理新文件。
5. **同步文档**：`prefs.avatar` 存 `img:<file>.webp`（随机不可枚举）；`PUT /data` 校验图片归属（不能引用别人账号的文件），找不到的旧引用回落默认内置头像以免旧设备卡在 400；改回内置头像或删除该偏好时清理 `reader_avatars` 行并删文件；`DELETE` 注销账号在事务里先记下文件、级联删行后删文件。换账号登录清空本机昵称/头像；注销后如本机还保存上传引用则回退默认头像。
6. **公开读取与回退**：`GET /api/site/avatars/:file` 仅接受随机文件名格式，先查 `reader_avatars` 行再读文件，返回 `image/webp`、`Cache-Control: public, max-age=31536000, immutable`、`X-Content-Type-Options: nosniff`；删除行或文件后返回 404。`ReaderAvatar` 遇到 `img:` 引用渲染 `<img>`（`onError` 回退到内置默认 SVG），内置值继续渲染 SVG；后台读者列表/详情与我的空间共用该组件。
7. **取舍**：不接 Gravatar/第三方 CDN、不引入对象存储或付费服务；不做拖拽缩放裁剪（自动居中方形 + 预览已覆盖需求），不支持动图 GIF 头像（统一静态 WebP）；图片走 API 公开路由而非 Nginx alias——少动 Nginx 配置、复用现有 `/api` 代理与部署流程，代价是每次图片请求多一次 DB 存在性查询，但文件名不可变且浏览器/Cloudflare 可长缓存。

## 隐私与规则要点

- 隐私说明：新增「上传头像（可选）」条目，写清大小/格式、重编码去元数据、本地持久目录与备份保留、公开地址可被任何拿到地址的人查看、每账号一张/冷却/小时上限、换图/改回内置/注销删除、后台可见与回退内置。同步更新第 1、2、8、9 条相关句子。
- 使用规则：页首说明补充头像上传的存储位置、公开可访问性、删除时机与上传者须有权使用图片。
