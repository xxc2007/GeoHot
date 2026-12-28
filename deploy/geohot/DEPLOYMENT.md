# 部署记录：xxc2007.me/geohot/

2026-10-19 新增可选的[服务器调度 / 本机内容执行角色](CONTENT-EXECUTOR.md)。默认 all 保持原行为；拆分需要受控交接，不是启动第二个完整 worker。

2026-10-01 实装。这份记录写的是**实际做了什么、怎么验证的、哪一步曾经猜错**，
不是计划。主站（南昌十五中纪念册）全程未被改动，每一步都有哈希可比。

## 结果

- 线上地址：`https://xxc2007.me/geohot/`
- 主站：`https://xxc2007.me/` = **51432 字节，sha256 `4edf0fc53636a680…`**，与开工前基线逐字节一致
- **2026-10-07 之后，上面这一行是历史记录**：域名根换成了站长自己的个人介绍站（`/var/www/intro`），
  南昌十五中纪念册搬到 `https://xxc2007.me/nc15/`（`/var/www/nc15`，首页 51557 字节 / `6313aabee215ccc7…`），
  而 `/var/www/nanchang15/index.html` 仍在盘上、逐字节未变（`4edf0fc53636a680…`）。所以"没动隔壁"这条不变量
  现在管的是**两个**站，`verify-deploy.sh --save-baseline` 一次记三个哈希：根首页、根 sitemap、`/nc15/` 首页。
  **介绍站自己还在动**：第四十八轮上线期间（10:43 记基线 → 10:59 复验）根首页哈希换了三次
  （`9d75c015… → 285c1e3a… → d6c98baf…`），`/etc/nginx/sites-available/xxc2007.me` 在 10:56 被改过一次，
  而 `/nc15/` 全程未变。所以第 1 节那条"根首页哈希变了"**在本轮是预期红**——判红之前先比 mtime 与基线的
  `captured_at`（脚本的失败提示里写了这一步），确认是本站动过才回滚；介绍站那轮收尾后重记一次基线即可。
- **域名根的 `robots.txt` 现在归介绍站所有**（`/var/www/intro/robots.txt`）。它保留了本站三条 `Disallow`
  （`/geohot/admin`、`/geohot/starred`、`/geohot/feedback`）并照旧放行 `/geohot/api/v1/` 与 `/geohot/api/mcp`，
  但搬家时**把本站的 Sitemap 行丢了**。2026-10-07 第四十八轮补回一行 `Sitemap: https://xxc2007.me/geohot/sitemap.xml`
  （改前备份在 `/opt/geohot/backups/robots.root.*.bak`）。robots.txt 是**按主机**读的——`/geohot/robots.txt`
  那份对爬虫不作数，所以这一行只能待在根文件里；介绍站以后重新部署 `robots.txt` 时要带上它，否则会再次静默失联。
- 常驻单元按装机清单核对 `active`（verify-deploy.sh 第 2 节）：`geohot-api`(3001) ·
  `geohot-worker` · `geohot-web`(3000) · `geohot-export`(3100，PDF/DOCX 导出排版，单并发、Nice 15、
  MemoryMax 320M；缺了它只影响未命中的导出请求返回 503，见 docs/export.md) 无条件必备，
  `geohot-workbuddy`(3065) · `geohot-workbuddy-cn`(3066) 装了才要求 active，只监听 `127.0.0.1`，
  每个都带 `MemoryMax`（160/200/240/320/200/200/320 MB），OOM 只会杀自己。
  **`geohot-brain`(3055) 的判据是"开机自启了才要求 active"**：本机自 2026-10-21 起 inactive 且
  unit disabled，是有意状态——判定改走 `LLM_BASE_URL`（`https://apihub.agnes-ai.com/v1`）网关，
  backend 不再有活跃的 3055 stub 消费者（`provenance.ts` 只解析历史回执里的 `usage.brain` 块；
  2026-10-30 实测 3055 无监听、无连接、worker 日志 24 小时无 brain 流量）。unit 文件留在
  `/etc/systemd/system` 只是一段没在用的文本，验收脚本只对 enabled 却 inactive 判红；
  disabled 且 inactive 记 note。哪台机器重新依赖 3055，就 `systemctl enable --now geohot-brain`，
  验收脚本会重新要求它 active。
- **读者面内存保护（2026-10-15 实测后加）**：`geohot-api` 与 `geohot-web` 各带 `MemoryLow=150M / 90M`
  （≈ 各自己的常驻工作集）。背景：891 MB 的机器上内存超售，内核把这两个进程共约 350 MB 换到 77 MB/s 的
  机械盘 swap 上，读者每点一次分类都要从磁盘把页换回来——实测主缺页 2,180 次/秒、点一次卡 2–6 s。
  加保护 + 重启两个单元后：读者路径稳定 40–70 ms，10 次请求的换入从 18,948 页降到 563 页。
  worker 刻意**不加**保护：它是压力的吸收方，读者面优先。配套 `vm.swappiness=10`
  （`/etc/sysctl.d/99-geohot-memory.conf`，`bootstrap-server.sh` 第 1 节会写、立即 `sysctl -p`），
  让内核在超售时优先丢可再读的文件缓存，而不是换出应用匿名页。新机器恢复时会自动带上这三条；
  手工装的老机器用 `systemctl show geohot-api -p MemoryLow` 核对，为空就是没带上。
- 服务器：Ubuntu 22.04，`<ssh-user>@<server-ip>`，Node v24.21.0，
  **PostgreSQL 17 本机（PGDG apt 源；Ubuntu 22.04 自带的 14 不在本站支持区间，见 bootstrap-server.sh 第 6 节）**，
  swap 2 GB（**部署前就存在**，不是这次加的）
- 安装目录：`/opt/geohot/app` —— 现在它是 `GEOHOT_APP_ROOT` 的默认值，bootstrap / install-units /
  verify-deploy / rollback 四个脚本都读这一个变量；`deploy/geohot/systemd/*.service` 是文本模板
  （systemd 在这里没有变量插值可用），写死的是同一个默认值，换路径时不能用模板
  （以前同一个包里有 `/opt/geohot/GEOHOT` 与 `/opt/geohot/app` 两套写法，`install-units.sh` 头里还把前者当 bug 写着）

## 验证过的证据（可复跑）

```bash
curl -s https://xxc2007.me/ | wc -c                      # 51432
curl -s https://xxc2007.me/geohot/ -o /tmp/g.html
grep -oE '/geohot/assets/[^"]+\.css' /tmp/g.html | head -1   # 再 curl 该 URL → 200 104016 字节
for u in all hot daily topics weekly monthly feed.xml sitemap.xml llms.txt api/health api/v1/items openapi-v1.json; do
  curl -s -o /dev/null -w "%{http_code} $u\n" https://xxc2007.me/geohot/$u; done   # 全 200
sudo systemctl is-active geohot-brain geohot-api geohot-worker geohot-web           # 全 active
sudo journalctl -u geohot-web -n 3                                                 # "web started"
```

## 实际执行的四步

1. **代码**：`git archive HEAD` 打包 → 服务器 `sudo tar -xzf … -C /opt/geohot/app --owner=geohot --group=geohot`。
   解包后必须 `sudo chown -R geohot:geohot /opt/geohot/app`——root 解出来的目录会让
   `npm run build` 在写 `apps/web/build/` 时拿到 `Permission denied (os error 13)`。
   两个细节值得写下来，因为 2026-10-02 的一次热更把这两句都跳过了：`--owner/--group` 与那句 chown
   **缺一个都会中招**，而报错点看着毫无关——构建删不掉 `build/` 是因为它是 `apps/web/` 里的一个条目，
   要的是**父目录**的写权限，`build/` 自己是不是 geohot owned 毫无关系。只改几个源文件时，同一对命令
   带上路径即可（`git archive HEAD apps/web/app/root.tsx …`），但第 2 步的带前缀构建一步都不能省。
   （这次实装走的是离线搬运；`bootstrap-server.sh` 第 2 节的默认路径是直接 clone 公开仓库
   `https://github.com/xxc2007/GeoHot.git`（`GEOHOT_REPO_URL` 可覆盖），并且它在 clone 前实测远端可达、
   连不上就把上面这套离线命令原样打给你 —— 不再拿一个占位地址去撞 git。）
2. **前端**：带子路径构建，且在 cgroup 内存上限内跑（非特权用户的 `systemd-run` 会要 polkit 交互认证，必须 sudo）：
   ```bash
   sudo systemd-run --quiet --pipe --wait --uid=geohot --gid=geohot \
     --property=MemoryMax=900M --property=MemorySwapMax=1500M \
     --property=WorkingDirectory=/opt/geohot/app \
     env HOME=/opt/geohot BASE_PATH=/geohot NODE_ENV=production npm run build -w @aihot/web
   ```
   `--property=WorkingDirectory=` 不能省：`systemd-run` 默认在 `/` 起进程，npm 会报
   `ENOENT /package.json`。`BASE_PATH=/geohot` 也不能省——**这是构建期的事**：vite 把前缀烧进 bundle，
   不带它打出来的页面 200、每个 `/geohot/assets/*` 都 404。bootstrap-server.sh 第 9 节把这一个值参数化为
   `GEOHOT_BASE_PATH`（默认 `/geohot`；域名根部署显式写 `GEOHOT_BASE_PATH=""`），nginx 片段与 `SITE_URL`
   的前缀都必须与它一致。
   **这一整条现在就是 `bootstrap-server.sh` 第 9 节跑的**（上限由 `GEOHOT_BUILD_MEMORY_MAX` /
   `GEOHOT_BUILD_MEMORY_SWAP_MAX` 参数化，默认仍是 900M/1500M）；本机没有 `systemd-run` 时它拒绝裸跑，
   要裸跑得显式 `GEOHOT_ALLOW_UNCAPPED_BUILD=1`——把 vite 放上限之外赌的是一台 891 MB 机器上的
   nginx、Artalk 与 PostgreSQL。
   `env HOME=/opt/geohot` 也不能省：`sudo -u geohot` 与 `runuser -u geohot` 都**保留调用者的 HOME**，
   而 geohot 没有登录 shell，于是 npm 把缓存写进操作者的家目录、构建时以 EACCES 收场。
   同一个道理，第 3/4/8/9 节所有以 geohot 身份跑 node/npm/git 的地方现在都走一个带 `env HOME=$APP_HOME`
   的前缀，`install-units.sh` 与 `systemd/*.service` 里的 `Environment=HOME=` 是它的运行期对应物。
3. **单元**：`bash deploy/geohot/install-units.sh --apply`（不带 `--apply` 是预演，什么都不会写）。**2026-10-15 起这是一条路，不是两条**：
   默认路径（`GEOHOT_APP_ROOT=/opt/geohot/app`）下它直接安装 `deploy/geohot/systemd/` 里的 **20 个单元**（`ALL_UNITS`）；那个目录里共有 **28 个单元模板**（18 个 `.service` + 10 个 `.timer`）、**3 个 drop-in 目录**（20 个 `.conf`）与 2 个独立 `.conf` 片段，递归合计 50 个文件
   （brain/api/worker/web + 两条 workbuddy 桥 + archive 的 .service/.timer），带加固块
   （`NoNewPrivileges`/`PrivateTmp`/`ProtectSystem=strict`/`ReadWritePaths`/`ProtectKernel*`…）；
   只有当 `GEOHOT_APP_ROOT` 指向别处（模板里 `/opt/geohot/app` 是写死的，systemd 不做插值）才退回
   脚本内联生成的那四个单元，并且会明说**退回的这一份不带加固块**。
   为什么合并：以前两条路各自成立——照 `install-units.sh` 恢复的机器拿到的是**零沙箱**的四个单元，
   照 bootstrap 第 10 节装的那台才有加固，而两台机器都自称"照仓库恢复成功"。这就是"通过 GitHub 也能随时迁移"
   这句话里的洞，2026-10-15 在生产上量到（`verify-config-drift.sh` 第 1 节当场报出 api/brain/web/worker 四处
   缺加固块，与工单 #194 第二条是同一件事）。同一天顺手发现并修掉一条更要命的：生产 CN 桥的单元里有
   `Environment=WORKBUDDY_VARIANT=workbuddy` 与 `WORKBUDDY_BRIDGE_PORT=3066` 两行，仓库模板没有 ⇒
   照仓库恢复的机器会用国际版变体去连中国版凭据、并和另一条抢 3065，那扇门静默死掉。
   装完由 `deploy/geohot/verify-config-drift.sh` 逐单元比对（去注释后必须逐字节相等），它同时核对
   `.env` 的**键名**是否都在 `.env.example` 里、单元引用的 EnvironmentFile 在不在仓库或已登记的机器侧清单、
   以及 `ExecStart` 指向的代码入口是否存在；**它只打印键名与路径，永不打印值**。
   这一节以前只有三个 unit 文件（`geohot-brain.service` 是 2026-10-02 补的）：`install-units.sh` 一直会写它，
   而 `systemd/` 里没有，于是照模板装的那台机器上四个单元变成三个，`MODEL_CALLS_ENABLED` 的缺省又是
   `true`（`packages/backend/src/config.ts:92`），分析调用就全部打给一个没人听的 127.0.0.1:3055。
4. **nginx**：把 `geohot.nginx.conf片段` 注入 `xxc2007.me` 的每个 server 块，`nginx -t` 通过后 `reload`。
   四条硬约束（`^~`、不剥前缀、两个监听都要、每一处 `/geohot` 必须等于构建期 `GEOHOT_BASE_PATH`）写在该片段头部，
   前三条都是**页面 200 而静态资源 404** 这类静默故障，只看状态码发现不了。
   若启用导出功能（geohot-export），再把 `deploy/geohot/nginx/geohot-export-location.conf` 放到
   `/etc/nginx/snippets/geohot-export-location.conf`，并在 `xxc2007.me` 的 `:80` 与 `:443` 两个 server 块里
   `include` 它（server 作用域、`location ^~ /geohot` 之前）：主 location 的 `proxy_cache` 会把导出接口的
   `If-None-Match` 吞掉，导致公网永远 200（详见 `docs/export.md`）。以后 `deploy.sh` 会自动同步该 snippet。

## 曾经猜错的地方（留档，免得下次再猜）

| 症状 | 真正原因 |
|---|---|
| `ssh <ssh-user>@…` 被拒 | 登录用户不是云厂商的默认账号（按你的机器填） |
| `node: .env: not found` + 单元反复重启 | 相对 `--env-file=.env` 相对的是单元自己的 `WorkingDirectory` |
| 公网 404、直连 443 却 200 | Cloudflare **80 端口明文回源**，`:80` 的 vhost 没有 location |
| 页面 200，CSS/JS 全 404 | 同 vhost 的 `~* \.(css\|js\|…)$` 正则覆盖了普通前缀 location，要用 `^~` |
| 页面 200，资源 404（另一种） | 反向剥了 `/geohot` 前缀，而应用带 BASE_PATH 构建、自己归一化路径，不能剥 |
| 改完 nginx 仍 404 | 注入了 `www.xxc2007.me` 那个 vhost——`www.xxc2007.me` 的字符串里含 `xxc2007.me`，必须按 server_name **整词**匹配 |
| 挂在子路径后，`/geohot/weekly` 与 `/geohot/monthly` 渲染成日报 | 服务端拿**原始请求路径**做前缀判断：`pathname.startsWith("/weekly")` 对 `/geohot/weekly` 永远不成立，于是静默退回日报（`apps/web/app/features/report/format.ts` 的 `kindFromPath`）。已改成按**路径段**匹配（`segments.includes("weekly")`），与挂在哪个前缀无关。注意先用 `appPath()` 剥前缀的写法在服务端 bundle 里**没有生效**，所以不要退回那种依赖构建期 base 的写法——`root.tsx` 的 `isAdminPath` 用的是 `appPath()`，它依赖服务端 bundle 里存在 `import.meta.env.BASE_URL` |
| 浏览器打开 `xxc2007.me/geohot`（无尾斜杠）看到应用的 404 | 那条 `return 308 /geohot/` 把 https 访客送去 **http**（CF 明文回源，Location 按连接协议拼）。**当时写的"已删除该跳转"是错的**：客户端路由的 basename 是 `/geohot`，裸路径照样解析不到首页，删了跳转只是把 404 从服务端挪到浏览器里。正解是保留这条 exact-match 跳转、把目标写死成 `https://$host/geohot/`（`fix-bare-path.sh` 插入的那个块、`geohot.nginx.conf片段` `# ---- ADD ----` 之后的第一块），同时把主 location 放宽为 `^~ /geohot`；应用对两种写法返回同一份页面，但**站内客户端跳转不过 nginx**，只有 URL 被规范化成 `/geohot/` 才治得干净 |
| 进去正常，点热点榜再点回来就 404 | **客户端路由匹配不了裸 basename**：basename 是 `/geohot`，客户端路由把 `/geohot` 解析成空路径，落到 404 路由（服务端 SSR 会归一化，所以直接打开是好的——这就是「一开始能看，点出去再点回来就不行」）。且客户端跳转不过 nginx，那条 308 救不了它。修法：首页入口（侧栏「精选」、移动底栏、Logo、各处「回到精选」）改成真实锚点指向 `<base>/`，即 `/geohot/`；实测 `pushState` 到 `/geohot` 渲染 404、`/geohot/` 渲染精选，是路由层面的确定性行为，不是猜测 |

## 子路径的第三次咬人：首页筛选标签（2026-10-01 深夜）

症状：首页点「一手 / 自然地理 / …」标签，地址变成 `xxc2007.me/geohot?category=physical`（**裸 basename + 查询串**），
客户端路由解析不了 → 404 页。

根因与前两次同源：React Router 在 basename 下把「根路径 + 查询串」解析成裸 basename。前两次分别修了
导航链接与 `kindFromPath` 的前缀判断，这次轮到首页那排 `CategoryTabs base="/"`。

修法：`TabItem` 增加 `hard` 标记，为真时渲染**真实锚点**而不是 router Link；`CategoryTabs` 在
`base === "/"` 时用 `publicPath()` 给出完整地址（`/geohot/?category=…`）。`/all` 那排（base="/all"）
不受影响，继续走客户端路由。

**这一类问题的判定标准**（下次直接照这个查）：凡是「目标指向应用根 + 带查询串」的链接，在 basename 下都会
退化成裸前缀；指向非根路径的（`/all`、`/hot`…）都正常。全站自检一行：
`grep -rn "base=\"/\"|to=\"/\"" apps/web/app` —— 每个命中都要确认它渲染的是真实锚点。

修完实测：首页 8 个标签目标全部 200（未筛选 25 条 → 一手 20、自然地理 20、人文 4、区域 12、地信 5、野外 2、观点 6）；
首页 59 个站内链接、/all 79 个、/hot 32 个、/topics 70 个、/about 29 个、/more 27 个**逐条访问全部 200，异常 0**。

## 二次修复：无尾斜杠的 404（2026-10-01 晚；2026-10-02 更正本节口径）

线上症状：访问 `https://xxc2007.me/geohot`（不带斜杠）看到应用自己的 404「这里没有内容」。

排查（都是实测，不是推断）：

```bash
curl -sI https://xxc2007.me/geohot | grep -i location    # Location: http://xxc2007.me/geohot/
curl -s -o /dev/null -w '%{http_code} %{num_redirects}\n' -L https://xxc2007.me/geohot   # 200 但 redirects=1
# 源站绕过 CF：
curl -k --resolve xxc2007.me:443:<server-ip> https://xxc2007.me/geohot   # 308 → https://…（443 直连时是对的）
# 应用本身：
curl http://127.0.0.1:3000/geohot  | wc -c    # 147116，标题与首页一致，无 404 标记
curl http://127.0.0.1:3000/geohot/ | wc -c    # 147116，同一份
```

结论：404 不是应用的错——应用对两种写法返回**同一份**首页。问题在那条 308 的**目标**：相对写法按连接协议
拼成 `http://`，而本站的 Cloudflare 是明文回源、且没有强制 http→https，于是访客被送到一个明文 URL，
链路在这里断掉。

### 这一节以前写错过一件事，现在按三份产物对齐

旧版这里写的是「修复 = 删掉 `location = /geohot` 跳转，把主 location 由 `^~ /geohot/` 放宽成 `^~ /geohot`，
两种写法都由应用直答」。**跳转没有被删，也不该被删**，三份产物现在口径一致：

| 产物 | 实际内容 | 与旧说法的关系 |
|---|---|---|
| `fix-bare-path.sh`（默认 DRY-RUN，`--apply` 才动文件） | 按花括号配平切出每一个顶层 `server` 块，只在**含 `^~ /geohot` 的那些块**里检查有没有 `location = /geohot`；有就跳过，没有就在该块的 `^~` 那行之前插一份 | 它要求这一条**存在**才叫装好，不是"确认它已被删掉"；以前它用 `replace(anchor, block+anchor, 1)` 只插**第一处**，另一个 vhost 漏掉 |
| 同上，找不到任何 `^~ /geohot` 时 | 打印 "no server block contains …" 并退出 2（片段还没贴就别跑这个脚本） | 主 location 确实放宽到不带尾斜杠了，这一条是真的 |
| 同上，只找到一个挂了 `/geohot` 的 server 块时 | 打印 "only ONE server block carries the … locations" 并退出 3，**一个字节都不写**；确实只有一个监听就 `GEOHOT_ALLOW_SINGLE_VHOST=1` 明确授权 | 片段第 3 条要求 :80 与 :443 两个都有（Cloudflare 明文回源），所以"只修一半"不再被静默接受 |
| `geohot.nginx.conf片段` 的 `# ---- ADD ----` 第一块 | 同一条 308，目标写死 `https://$host/geohot/` | 片段一直是这个口径 |

为什么必须保留：客户端路由的 basename 是 `/geohot`，裸 `/geohot` 被解析成空路径、落到 404 路由；
服务端 SSR 会归一化，所以"直接打开好的、点出去再点回来就 404"。站内跳转不过 nginx，只有把 URL 本身
规范化成 `/geohot/` 才治得住（上一节那排首页标签是同一根因的第三个面）。

代价也写进片段了（那条 `# ⚠️ 代价：scheme 写死成 https` 的注释）：`return 308 https://$host/...` 把 scheme 写死，**这个 location
只能挂在真有 TLS 的 vhost 上**；明文 staging vhost 里留它会把访客送去打不开的 https 地址。

### 现场判定（本次未连服务器，以下两条命令给执行者跑）

```bash
sudo nginx -T 2>/dev/null | grep -n 'location = /geohot' || echo "当前没有那条 308"
curl -s -o /dev/null -w '%{http_code} %{num_redirects} %{url_effective}\n' -L https://xxc2007.me/geohot
#   有 308 → 200 1 https://xxc2007.me/geohot/  （跳转在正常工作，这正是片段与脚本的口径）
#   没有   → 200 0 https://xxc2007.me/geohot   （旧版"删跳转"留下的状态；站内点回来会 404）
```

旧版记的 `200 0` 与"跳转仍在"互相矛盾，说明跑那次修复时这条 exact-match 不在站点文件里；要让线上回到
三份产物一致的形态，就按 `fix-bare-path.sh` 走一次：先不带参数跑（默认 DRY-RUN，它会把**每一个**挂了
`^~ /geohot` 的 server 块逐个列出来，标明"已有 308 / 将要插入"），确认计划对了再加 `--apply`——它先备份、
只对缺这一条的那些块各插一份（已有的不动、也不动别的行）、`nginx -t` 通过才 `reload`，测试不过就回滚备份，
`restart` 一律不许。它还会在"整个文件只有一个 server 块挂了 /geohot"时拒绝写入（片段第 3 条要求两个监听都有），
那种情况下要先把片段补进另一个 vhost。`verify-deploy.sh` 第 2 节有裸前缀断言，
跑一次就能看出是哪种状态。

浏览器端复核（真实 Chrome，非 curl，2026-10-01 那次）：`h1=精选`、无 404 文案、25 个条目链接、样式表
`/geohot/assets/root-*.css` 已加载（`cssRulesLoaded: true`）、body 底色 `rgb(250,249,246)` 即站点米白。

**给访客的提醒**：修好前浏览器可能缓存了那个 404，需要硬刷新（Ctrl+F5 / Cmd+Shift+R）才会看到新结果。

## 已知取舍：后台会话 cookie 的 `Path=/`（2026-10-02 记）

`packages/backend/src/admin/auth.ts:56-58` 的 `cookie()` 用 `Path=/`，没有随部署前缀收窄，所以
`aihot_admin` 会发给同域名下的**每一个**应用（本站与主站纪念册、Artalk 共用 `xxc2007.me`）。
本次**只记录、不改**，两个原因：

1. 改它不在这一轮的允许范围内（`admin/auth.ts` 归别的执行者），而在 `config.ts`/`app.ts` 侧另拼一份
   `Path` 会变成两处写 cookie，比现状更糟；
2. 收窄本身有代价：`Path=/geohot` 与老访客浏览器里已存的 `Path=/` 是两个不同的 cookie，登录会话会
   同时出现两份 `aihot_admin`，而 `parseCookies`（`admin/auth.ts:47-54`）取的是头部里**后出现**的那一个——
   老 cookie 到期前谁覆盖谁取决于浏览器排序。真要改，得同时把旧 cookie 以 `Path=/` 显式清一次
   （`Max-Age=0`），并准备好"上线后所有管理员重登一次"。

暴露面本身有限：会话令牌是随机串、库里只存 SHA-256（`admin/auth.ts` 头注），cookie 是 `HttpOnly` +
`SameSite=Lax`，且只在 https 下带 `Secure`（`routes/admin-auth.ts:23` 随 `SITE_URL` 的 scheme）；
同域下的其它应用能带上它、但不能读它（HttpOnly），除非那台应用有 XSS。所以要防的是"同域另一应用被攻破
后拿它当凭据"，属纵深防御，不是紧急漏洞。

**要改时的正确写法**（留给以后）：`Path` 用 `deployBase(config.siteUrl)`（`packages/contracts/src/http-policy.ts:129-137`，
`apps/api/src/routes/static.ts:75` 已经是这个用法），域名根部署返回 `""` → 保持 `Path=/` 不变；
`fix-bare-path.sh` 那类"浏览器路径"与 api 的根相对路径不冲突，因为浏览器看到的始终是 `/geohot/…`。

## 还没做的

- **日报/周报/月报尚未生成**（`reports` 表为空）：worker 在本机 16:17 才起，当天 08:00 的档期已过。
  上游有 catch-up 逻辑，下一次调度或手动触发后会出刊；在那之前 `/daily` 是诚实的空态。
- 未做外部监控与自动重启之外的自愈；日志用 `journalctl -u geohot-*`。
- 主站与 GEOHOT 共用 Cloudflare 的 SSL 模式（回源明文）。要改成 Full(strict) 属于主站配置变更，
  需站主决定，本次未动。
- **恢复与搬家**：备份一直有文档，恢复以前哪儿都没有。现在写在 `README-deploy.md` 第 6.1 节（`pg_dump -Fc` →
  传输 → `createdb` → `pg_restore -j`（custom 格式支持并行，PG 16/17 都是）→ 数一遍那七张关键表 → 重跑 smoke）与第 10 节（换域名/换服务器的清单，
  含"哪些密钥必须重新签发"和"改 `industry/**` 必须重建 web"）。本次没有在那台机器上跑过恢复——
  那一节是写给下一次真要搬的人的，第一次跑要人在旁边。
- **读者优先的硬底线（2026-11-04 实测定下来的）**：`geohot-worker.service.d/zzzzzzz-reader-first-memory.conf`
  把 worker 钉在 `MemoryHigh=90M` / `MemoryMax=150M` / `MemorySwapMax=128M`（2026-11-05 #154 把
  120M/200M 收紧到这一组并把值写进基座 drop-in——只 `set-property` 的话一次重启就退回旧值）。
  同一台 891MB / 2 vCPU 的机器上，worker 不受约束时首页要 15.0–17.3 秒才回 503；
  停掉 worker 立刻回到 0.30–0.52 秒；只加这三条内存线（并发不变）首页就是 0.28–0.84 秒，worker 照跑。
  也就是说这台机器的瓶颈是内存换页，不是 CPU——**先给 worker 划线，再谈吞吐**。
  另外 `zz-reader-safety-20261026.conf` 已经给了 `CPUWeight=20` / `IOWeight=20` / `Nice=5` /
  `NODE_OPTIONS=--max-old-space-size=128`，新文件不再重复这些键（重复写会按 drop-in 排序互相覆盖，看不出谁在生效）。
- **只做读者面的机器（2026-11-06 定下来的形态）**：891MB / 2 vCPU 那台机器跑不了 worker。
  同一晚上逐分钟实测：`WORKER_ROLE=all` 起来 60 秒 load 19.4、首页 20 秒超时；换 `coordinator`
  也在 000/3.5s 之间横跳；停掉立刻回到 0.03–0.14 秒。所以那台机器的正确形态是
  **`/etc/geohot/readers-only` 在位 + `geohot-worker` stopped & disabled**，抓取与分析交给
  杭州/武汉的 `geohot-exec-worker`（后台「协同节点」能看到谁在岗）。置位/解除都用
  `bash /opt/geohot/bin/readers-only.sh on|off|status`——`verify-deploy.sh` 认这个标记
  （worker 允许 inactive，但必须 disabled），`deploy.sh` 重启单元时直接跳过 worker，
  两条路都不再需要人记着。没有这个标记的机器照旧要求 api/worker/web 三单元全 active。
- **构建不要落在生产机上（2026-11-06 23:1x 定下来的形态）**：同一台机器上跑
  `npm run build -w @aihot/web` 会把 load 顶到 31、首页 503，随后 `deploy.sh` 的 `timeout 1500`
  到期退出——**六个单元一个都没重启**，站点靠手工救回来。所以 `deploy.sh` 增加了 `--web-prebuilt`
  （或 `GEOHOT_WEB_PREBUILT=1`）：在部署机上先构建，只把 `apps/web/build` 打成制品传过去，
  服务器只负责解包、合并上一版 assets、重启。两条硬约束随之而来：
  ①制品只能对 **HEAD** 构建（`--rev` 与 HEAD 不一致时脚本拒绝），否则盘上的 build 与源码不是同一棵树；
  ②在 Git Bash 里构建必须 `MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'`，否则 MSYS 把
  `BASE_PATH=/geohot` 当路径转成 `C:/Users/…/geohot`，装上去就是全站 404（2026-11-07 00:2x 真踩过）。
  脚本里已经带上了这两个变量，另有一道 `grep -q 'C:/Users' build/server/index.js` 的兜底。
- `api`/`worker`/`web` 三个模板这轮补上了 `MemoryMax`（160/200/240/320 那一组）。
  **2026-10-15 起两条路线已经并成一条**：`install-units.sh` 在默认 `GEOHOT_APP_ROOT=/opt/geohot/app` 下
  安装的就是 `deploy/geohot/systemd/` 这套模板（默认 20 个单元，目录里共 28 个单元模板；带 `ProtectSystem=strict` 等加固块），
  四个常驻单元的 `TimeoutStopSec` 也已经与线上一致（都是 285——多给不伤，少给才会在 drain 中途 SIGKILL），
  所以本节以前那句"模板按进程分档 30/90/285、走哪条就用哪条，别混"作废。
  只剩一种情况还会用到旧的内联生成路线：`GEOHOT_APP_ROOT` 指向别处（模板里的绝对路径是写死的），
  脚本会在那条路上明说自己给的是**不带加固块**的四个单元。装完一律跑 `verify-config-drift.sh` 复核。

## 热更新：改了什么就重启谁（2026-10-02、2026-10-04 各踩到一次）

- **`industry/changelog.json` 改了不用重启任何进程**（2026-10-06 起按 mtime 重读，见 `packages/backend/src/site/meta.ts`；
  2026-10-17 再次实测：只 `cat >` 覆盖文件、没有 restart，几秒后 `/api/site/changelog` 就发新条目）。
  但**必须按内容断言，不能看状态码**：`curl …/api/site/changelog | grep <新标题>`，
  并且注意 api 的响应带 `max-age=300, s-maxage=300` 与 ETag，读者侧最多还要等 5 分钟才看到（2026-10-02 那次
  "只重启 web、内容没变"其实是同一类问题的另一半：状态码全绿不等于发的是新内容）。
- **改了 `tooling/*.ts` 里的进程内代码（`tooling/brain-stub.ts`）→ 必须 `systemctl restart geohot-brain`。**
  这是 2026-10-04 查出来的第二个「状态码全绿而行为是错的」：`geohot-brain` 从 2026-10-01 16:17 起
  `active` 了三天，而这三天里 `tooling/brain-stub.ts` 被改过两次（`f35da0a` 2026-10-02 把 summarize
  缺稿默认值从 `condense` 改成 `empty`、`c9f893b` 2026-10-03 把中文门槛做成结构性的）。Node 在启动时把
  整个 `.ts` 读进内存，**它不热更新自己的代码**——`tooling/fixtures/**`、`industry/prompts/**`、
  `industry/taxonomy.ts` 是 mtime 热读的，所以「改了 taxonomy 就生效」很容易让人误以为这个进程也是
  热更新的。后果：进程一直按旧的 `condense` 行事，把**英文原标题与英文正文的机械截断**写进
  `title_zh` / `summary_zh`（`analyze.ts` 的中文闸门因此形同虚设），每天一两百到五百条条目带着
  拉丁文标题留在 `analyses` 里。
  判据不能靠 mtime：`git archive` 给整棵树的每个文件盖上的是**提交时刻**，整包升级后源码 mtime 必然
  晚于进程启动时刻。改用内容哈希——`brain-stub.ts` 在 healthz 里报出自己启动时读进内存那份代码的
  `source.sha256`，`verify-deploy.sh` 拿磁盘上同一文件重算比对，不一致就是「在跑旧代码」（硬失败）。
  这一条已在 `verify-deploy.sh` 第 2 节里落地，整包升级会自动查。
- 只改前端（`apps/web/**`）→ 重建 web（带 `BASE_PATH=/geohot`）并重启 `geohot-web`。
- **重建（`npm run build -w @aihot/web`）之后必须重启 `geohot-web`——只重建不重启，全站交互无声死亡**（2026-10-11 本机实测）：进程内存里持着**旧的** server 构建，SSR HTML 引用的还是旧 chunk 哈希，而磁盘 `build/client/assets/` 已被新构建整个换掉，旧哈希的文件不存在了——12 个资源里 10 个 404（HTML 引 `assets/manifest-795cf4f0.js`，磁盘上是 `manifest-e51859e7.js`）。症状极阴险：页面 200、SSR 内容正常、**控制台零报错**（JS 压根没加载），React Router 永不水合，灯箱/目录抽屉/深浅色/更多菜单/搜索全部退化成整页刷新。判据：把 SSR HTML 里引用的每个 `/assets/*` 逐个 curl 一遍，有 404 即此症；修法只有一条——重启 web（新构建已在磁盘上，重启即加载与之配对的那份 server 构建，两边哈希重新咬合）。整包升级顺序里 build 与 `systemctl restart` 是相邻两步，别拆开中间去干别的。
- 只改后端（`apps/api`、`packages/backend/**`）→ 重启 `geohot-api` 与 `geohot-worker`。
- **改了 `jobs/queue.ts` 的 `QUEUE_OPTIONS`（任务重试次数、过期窗口）→ 也是重启 api/worker 就生效**，
  但要知道它凭什么生效：pg-boss 的 `createQueue` 对已存在的队列是空操作（2026-10-06 实测：库里那一格
  一直停在旧值，代码改了三次都没进库），现在由 `ensureQueue` 在进程第一次碰到该队列时用 `updateQueue`
  把库里那行对齐代码——逐列 UPDATE，不重建队列，等待中的任务一条不掉。验收一条 SQL 就够：
  `SELECT name, expire_seconds, retry_limit FROM pgboss.queue WHERE name='content.analyze'`。
  两个例外：`policy` 与 `partition` 建好后改不了（只报 warn，要改得人工处理），对齐失败也只报不抛，
  因为入队是在业务事务里 await 的，抛出去会连带发布回滚。
- 改 `tooling/fixtures/**` → 不重启任何单元（编辑大脑 stub 按文件 mtime 热读），但要**重跑分析**：
  回执缓存会让同一个 revision 复用旧答案。用 `node scripts/refill-copy.ts --apply --ids …`（默认
  dry-run）或后台的「重跑分析」；两者都走 attemptTag 这条真新请求路径。
- 新增 npm 依赖 → 提取代码后先在应用目录装依赖再构建：
  `sudo systemd-run --quiet --pipe --wait --uid=geohot --gid=geohot --property=MemoryMax=700M --property=MemorySwapMax=1500M --property=WorkingDirectory=/opt/geohot/app env HOME=/opt/geohot NODE_ENV=production npm install <pkg> -w @aihot/backend --no-audit --no-fund`
  只提取不装依赖，api/worker 会倒在 import 上（2026-10-02 新增 `marked` 时走的就是这条）。
- **一句话记法**：`apps/`、`packages/` 里改的是「被 import 的模块」，进程重启才会重读；
  `industry/**`、`tooling/fixtures/**` 里改的是「运行时按 mtime 热读的数据」，不重启也对——
  而 `tooling/*.ts` **不属于后者**，它是程序本身。

## 整包升级（2026-10-03 第八轮上线时走的顺序，可照抄）

```bash
# 本机：导出被验收过的 HEAD（不含 .env / .data，tar 也不含 git 元数据）
git archive HEAD | gzip > /tmp/geohot-src.tar.gz
# 密钥文件名与登录名一律用占位符：这份文档在公开仓库里，别把真实的用户名和密钥路径写进来。
scp -i ~/.ssh/<你的密钥>.pem /tmp/geohot-src.tar.gz <ssh-user>@<主机>:/tmp/

# 服务器：先备份。**密钥不能进代码包**——`/opt/geohot/app` 里就有 `.env`，默认 umask 下整目录 `tar` 出来的包
# 是 0644 世界可读的（2026-10-11 实测：`app-*.tar.gz` 里确实有 `app/.env`，73 个备份文件里 66 个任何本机进程都能读）。
# 恢复时密钥由 `.env` 自己那份负责，不归代码包管，所以这一步按结果判一次，命中就把包删掉再报错。
sudo -u geohot bash deploy/geohot/snapshot-code.sh            # → /opt/geohot/backups/app-<时间戳>.tar.gz，0600
sudo chmod 750 /opt/geohot/backups            # 备份目录只对 root 与管理员组开放
# 已经存在的旧包按同样口径收紧（保留 scp 那条恢复路径：把组换成登录用户的组，而不是直接 0600 root:root）：
#   sudo chgrp -R <ssh-user> /opt/geohot/backups && sudo chmod -R o-rwx /opt/geohot/backups && sudo chmod -R g+rwX /opt/geohot/backups
sudo tar -xzf /tmp/geohot-src.tar.gz -C /opt/geohot/app --owner=geohot --group=geohot
sudo chown -R geohot:geohot /opt/geohot/app          # ★ 见下面那条坑
sudo -u geohot bash -lc 'cd /opt/geohot/app && node --env-file=.env scripts/migrate.ts'   # 有新迁移就先跑
sudo -u geohot bash -lc 'cd /opt/geohot/app && node --env-file=.env scripts/seed.ts'      # 只增不改，可重复
sudo -u geohot bash -lc 'cd /opt/geohot/app && BASE_PATH=/geohot NODE_ENV=production npm run build -w @aihot/web'
sudo systemctl restart geohot-api geohot-worker geohot-web
# 改了 tooling/brain-stub.ts（或任何 tooling/*.ts）就要连 brain 一起重启 —— 它不热更新自己的代码。
# 整包升级几乎总会带上新的 brain-stub.ts，所以整包升级的默认动作是四个单元全重启：
#   sudo systemctl restart geohot-brain geohot-api geohot-worker geohot-web
# 只改前端/后端而 brain-stub.ts 确实没动时，才可以把 brain 从这一行去掉。verify-deploy.sh 会用
# healthz 里的 source.sha256 与磁盘比对，漏重启 brain 会被它判成硬失败。
cd /opt/geohot/app && sudo -u geohot bash deploy/geohot/verify-deploy.sh   # 必须 ALL CHECKS PASSED
```

**那条 `chown -R` 不是例行公事**：2026-10-03 第一次构建倒在
`EACCES: permission denied, rmdir '/opt/geohot/app/apps/web/build'`——`build/` 自己是 geohot 的，
但它的**父目录 `apps/web` 是 root 的**（早先某次 root 身份解包留下的），而 `react-router build` 要
先删旧产物，删子目录要的是父目录的写权限。整包升级后一律把应用树交回 geohot，别等构建报错再查。

**只动文档或 `industry/changelog.json` 的最小更新**：`industry/changelog.json` 是 **api 进程启动时读入**，
改了它必须 `systemctl restart geohot-api`（否则 `/changelog` 发旧内容，状态码看不出来）；纯前端改动
只需重建 + 重启 web；后端改动重启 api 与 worker。

## 2026-10-11：长程采集期间的更新与回滚

长程档案采集、源码更新和迁移备份共用应用目录下 `.data/archive-cycle/cycle.lock`。更新先暂停 `geohot-archive.timer`，取得同一把锁，排空唯一 worker，再更新源码及必要构建；成功或失败退出都恢复定时器。不要在锁被占用时额外启动采集或另一个分析 worker。

先让在途付费回答正常落账，再停 API/web/brain：本版本 `STOP_TIMEOUT_MS=255000`，worker systemd `TimeoutStopSec=285`；外层等待至少覆盖 systemd 停止窗口，不能先用更短 timeout 强杀。更新不调整模型预算、评分、回执或已有作业。仅后端或 cron 修改可沿用逐字相同的已验收前端构建；前端或行业包修改仍须重新以实际前缀构建。

从 Windows 读取保存的 bash 命令时，先将真实 CRLF 转为 LF，确认 heredoc 结束符独占一行；不要直接把带 `BASH\r` 的末行交给 ssh。2026-10-11 实际发生过健康探测已通过、最后结束符却被当作命令、退出码 127 自动回滚的情况；健康日志中的某一次成功不能代替整个发布命令退出成功和随后的线上验收。

以 root 和 `--no-same-owner` 解包回滚应用时，归档中的 `.env` 即使仍为 0600，也可能归属 root，导致 geohot 进程无法读入并反复启动。回滚后、启动前明确恢复该已知配置文件为 geohot:geohot/0600，只检查归属和权限，不打印内容。先停止已启动的新版本 worker 并排空在途请求，再恢复源码；不要让内存中的新模块继续配合磁盘上的旧源码运行。

发布后要求公网 health 返回目标 release、四单元 active、档案 timer active，完整 `verify-deploy.sh` 为 ALL CHECKS PASSED。若启动中曾有 502，保留原日志和真实窗口；只有后续稳定状态才列为上线验收。回滚或迁移备份含私有环境配置，只存放私有目录，不进入公开源码仓库。

## 0068 费用归属迁移的切换边界

`0068_receipt_attempt_billing.sql` 为每次尝试单独保存费用状态：小时/天额度只排除明确 `unbilled` 的行，未知、预留和已消费都占额度；执行失败或放行重试不再免掉旧尝试。缺预算行拒绝新发送。历史 failed/usage-NULL 先保守记 unknown，可能使近 24 小时的使用数上升；不要自动调大上限来绕开它。

迁移只新增常量默认 `unknown` 的非空列，并建立 `NOT VALID` 的检查约束，不执行历史全表 UPDATE 或立即验证扫描；新写入和更新仍受检查约束保护。历史 unknown 与 reserved/billed 对预算完全同义，均占额度，费用安全不依赖精细标签回填。停旧付费调度、暂停档案导入并排空在途请求后，以短 `lock_timeout` 运行正常迁移并登记 `schema_migrations`；等锁失败应退出，在下一安全窗口重试，不能无限等锁或跳过登记。

可在后续低负载维护窗口单独 `ALTER TABLE receipt_attempts VALIDATE CONSTRAINT receipt_attempts_billing_status_check`。若要完善历史标签，必须另审有界主键批次脚本，仅把仍为 unknown 的 received/正费用行记为 billed、pending 行记为 reserved，保留任何已有明确决定；不能把无法证明免费的行改为 unbilled。该可选工作不阻塞预算安全和工作流恢复。

新列默认 unknown 能使旧 writer 漏填时保守计数，但旧二进制的预算谓词仍有 failed/usage-NULL 漏计，**不能让旧、新付费调用进程混跑**。完成迁移后统一更新 API、worker、archive/backfill runner 和手动长驻脚本，核验所有费用读点使用新列，再恢复调度。回滚可保留增量列，但恢复旧源码时须保持付费调用停止，直到安全预算检查重新就位。部署成功需另外完成线上验收，本机测试通过不等于已上线。

`0069_timeline_anchor_covering.sql` 为首页全历史分组提供窄覆盖索引，保留原聚合、日计数和下一发布时间的同次读取。它与 `queryGroupedAnchors` 的局部 custom plan 配套：通用计划不能从参数化中文正则推断固定中文部分索引。索引不包含无界标题或正文；旧索引保留，回滚源码时也可保留新增索引。

与 0068 元数据变更不同，0069 的普通 `CREATE INDEX` 会扫描 `publications`、写索引/WAL，并在事务内阻止并发写入。仅在付费调度和档案写入已暂停、在途操作已排空、资源门禁允许的维护窗口，以短 `lock_timeout` 和有界 `statement_timeout` 运行正常迁移；失败须回滚后另选窗口，不能假登记成功。不要在这里私自换成事务中不能执行的 `CONCURRENTLY`。上线后核验索引 valid/ready、实际参数 custom plan 及一轮受限缓冲区/首页时序；可见性映射未覆盖的脏页仍会访问 heap，本机 index-only 结果不保证生产零 heap fetch。不能以延长缓存、截断历史或跳过撤稿复核替代验收。

历史翻译可显式设置 `GEOHOT_TRANSLATE_FROM=YYYY-MM-DD`，按北京时间当天零点同时圈定正文发现／当前修订与引用父条目的发现范围。非法日期拒绝该轮，不能悄悄退回短窗口。未配置或空值时维持正文最近 30 天、引用最近 3 天，可分别用 `GEOHOT_TRANSLATE_WINDOW_DAYS` / `GEOHOT_TRANSLATE_QUOTE_WINDOW_DAYS` 调整。范围依据发现／修订时间，不是论文发表日；设置前先对账实际最早待译时间。

`content.translate` 仍由唯一 coordinator 执行。正文按 fresh/short 去重交错补足，显式历史模式给最老待译条目首个正文机会；引用每轮先获得一个共享工作槽中的机会，最多一次可能付费的模型派发，正文和引用合计不超过既有 `GEOHOT_TRANSLATE_CONCURRENCY`（默认 3）。不增加模型账号、预算或第二套定时器。Busy/Unknown 回执只延期，不消耗文章翻译尝试、不另拆片购买，也不由翻译器释放；正常故障重试上限、修订和来源译文保护维持。

本补丁不解决超过 60,000 字符的原文尾部，也未把引用进程内失败次数改成持久账本。验收须分别报告 complete、partial、attempts 已满、receipt 等待、范围外与合法排除，不能用当前范围 pending=0 声称全部历史翻译完毕。先排空旧 coordinator，再以相同模型池和原并发启新版本；观察正文完整结果、引用净完成、回执与读者健康后再判断进展。

保留生产已有的单次调用协作停止：`TranslationControl.signal/deadlineAt` 逐层传给正文、折半、缺块重试与引用。`translatePending` 对每轮另设不超过开始后 50 分钟的批次停止边界，给一小时 cron claim 留出当前付费请求落库时间；普通 `budgetMs` 仍只停止领取新文章，不把长正文强行截成重复轮次。到期／signal 只阻止下一批发送，不传给 provider HTTP 的 AbortSignal，也不阻止已发出的答复、回执及可完成的译文落库。所有工作槽排空后本轮才返回；中断不消耗翻译尝试次数。
