#!/usr/bin/env bash
# Writes the systemd units for the /geohot/ deployment and reloads systemd.
# 2026-10-15 起默认路线是**安装 deploy/geohot/systemd/ 里 ALL_UNITS 那 33 个单元**（带加固块；目录里现有
# 33 个 .service + 17 个 .timer，共 50 个单元文件）；
# 下面内联生成的那四个只在 GEOHOT_APP_ROOT 指到别处时用，而且**不带加固块**。
# Written after the first deployment attempt failed on three things, all of which are fixed here:
#   1. the units pointed at a checkout that does not exist — see APP_ROOT below. All four scripts read the
#      one install-path variable (GEOHOT_APP_ROOT); the systemd/*.service templates under deploy/geohot/ are
#      plain text (systemd has no variable interpolation here), so they hard-code the same default and are
#      only correct for that path — bootstrap-server.sh step 10 refuses to install them otherwise.
#   2. every unit needs HOME=/opt/geohot (the geohot account has no login shell) and an absolute
#      --env-file path — a relative one resolves against the unit's own WorkingDirectory and the unit
#      crash-loops with "node: .env: not found";
#   3. each unit carries a MemoryMax so an OOM inside GEOHOT cannot take nginx or Artalk with it —
#      that is the whole point of running a second service on a 900 MB box.
#
# These are the minimal long-lived units — the four processes a reader-visible page needs. The eight units the live box runs
# (the four below plus the two workbuddy bridges and archive's .service/.timer) all live as templates in
# deploy/geohot/systemd/, and that directory is now the default source. bootstrap-server.sh step 10 and
# this script install the same files, so the two routes no longer disagree.
#
# Run as a user with sudo. Idempotent: it overwrites the unit files, which is the point.
#
# ★ 2026-10-05 之前：这个脚本没有 dry-run，一跑就直接 `sudo tee` 写
#   /etc/systemd/system/geohot-{brain,api,worker,web}.service 并 `systemctl daemon-reload`，
#   没有开关、也不先备份旧单元。现在默认 DRY-RUN（与同目录三个脚本一个规矩）：不加 `--apply`
#   就只把四个单元打进终端、一行 sudo 都不发；仍然不自动备份，要留底自己跑下面那条 cp。对比：bootstrap-server.sh、fix-bare-path.sh、rollback.sh
#   默认都是 DRY-RUN，要 `--apply` 才动手；verify-deploy.sh 是纯只读。也就是说"先看一眼会发生什么"
#   这件事在本脚本里没有内置，得自己做：
#       sudo systemctl cat geohot-web            # 现状（改之前留个底）
#       sudo cp -a /etc/systemd/system/geohot-*.service /root/units-backup-$(date +%F)/
#   写完确认：systemctl list-units 'geohot-*' 与 systemctl cat <单元> 两处都该看到你预期的
#   APP_ROOT（GEOHOT_APP_ROOT，默认 /opt/geohot/app）与绝对 --env-file 路径。
#   这一句在 2026-10-15 作废：本脚本默认装的就是带加固块的那一份（ALL_UNITS 的 33 个单元），
#   与 bootstrap-server.sh 第 10 节同源；只有 GEOHOT_APP_ROOT 指到别处时才退回下面内联生成的四个。
#   装完后本脚本会自己跑一遍 verify-config-drift.sh，跑不动或有漂移都按失败退出（以前那里写的是
#   `| grep -c '' || true`，核对脚本缺失时也印"0 处"，那道闸门永远不会红）。
set -euo pipefail
# One install path for the whole deploy package (bootstrap / install-units / verify-deploy / rollback and
# the systemd/ templates all default to this value). Override with GEOHOT_APP_ROOT=/other/path.
APP_ROOT="${GEOHOT_APP_ROOT:-/opt/geohot/app}"
APP_ROOT="${APP_ROOT%/}"   # 去掉结尾斜杠：`/opt/geohot/app/` 曾经会掉进下面那条**未加固**的生成路线
APP_HOME="${APP_ROOT%/*}"          # /opt/geohot — HOME= for the units (the geohot account has none)

# 默认 DRY-RUN，和同目录的 bootstrap-server.sh / fix-bare-path.sh / rollback.sh 一个规矩：不加 --apply 就
# 只把四个单元打进终端，一行 sudo 都不发、不碰 /etc/systemd、不 daemon-reload。这台机器上正在跑的东西
# 不会因为"先看一眼"被动到。
APPLY=0
for arg in "$@"; do
  case "$arg" in
    --apply) APPLY=1 ;;
    *) echo "未知参数: $arg（可用: --apply）" >&2; exit 2 ;;
  esac
done

emit_unit() {
  if [[ $APPLY == 1 ]]; then sudo tee "$1" >/dev/null
  else printf '\n---- 将写入 %s ----\n' "$1"; cat; fi
}

# ★ 2026-10-15：一台机器只该有一条恢复路线。以前这里生成的四个单元**没有加固块**
#   （NoNewPrivileges / PrivateTmp / ProtectSystem=strict / ReadWithPaths / ProtectKernel*…），
#   而 deploy/geohot/systemd/*.service 那份有——两条都在仓库里、都叫"恢复单元"，
#   照哪一条走取决于你跑了哪个脚本，这就是"GitHub 也能随时迁移"这句话里的洞：
#   新机器跑本脚本会静默拿到一套零沙箱的单元（工单 #194 第二条讲的就是它）。
#   现在：默认路径下直接安装 systemd/ 那一份（ALL_UNITS 的 33 个单元齐全、带加固、与线上现值已对齐），
#   只有当 GEOHOT_APP_ROOT 指到别处（模板里 /opt/geohot/app 是写死的，systemd 不做变量插值）
#   才退回下面的生成路线，并且明说退回来的是没有加固块的那一份。
TEMPLATE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/systemd"
ALL_UNITS=(geohot-brain.service geohot-api.service geohot-worker.service geohot-web.service
           # 2026-12-28：PDF/DOCX 导出排版服务（回环 3100，单并发、低优先级，MemoryMax 320M）。
           geohot-export.service
           geohot-workbuddy.service geohot-workbuddy-cn.service geohot-archive.service geohot-archive.timer
           # 2026-11-04 补登：这三条只活在过去的工作流注释里，机器上装着、仓库里没有，照仓库恢复不出这台机器。
           geohot-liveness.service geohot-liveness.timer
           geohot-r115-reader-gate.service geohot-r115-reader-gate.timer
           # 2026-11-05 补登：reader-recovery-ready.sh 原本假设"一分钟一次连续两次健康"，
           # 但仓库里没有任何单元按这个节律调它 —— TRIP 之后的 RELEASE 永远凑不齐样本。
           geohot-recovery-ready.service geohot-recovery-ready.timer
           geohot-swap-cache.service
           geohot-magpie.service geohot-magpie-update.service geohot-magpie-update.timer
           geohot-pricing-check.service geohot-pricing-check.timer
           # 2026-11-18：价卡异步保守校验（只核对 seed 数值组合，不改写费率；失败沿用最后成功价并 stale）。
           geohot-pricing-rates-refresh.service geohot-pricing-rates-refresh.timer
           # 2026-11-09 补登：媒体预热专用进程。原来是部署时在机器上手写的单元，
           # verify-config-drift.sh 因此永远报「装着但仓库里没有同名模板」。
           geohot-media.service
           # 2026-11-14 补登：box 保活常驻进程（站长要求 box 24 小时不休眠、不依赖本机）。
           # 它住在主库上，靠 MCP 会话每分钟一次真实调用把沙箱「用着」，平台才不会回收。
           geohot-box-hold.service
           # 2026-11-15 补登：InstaBox 免费档 30 分钟没人用就自动暂停，而沙箱里的执行器只往外连
           # （SSH 隧道），平台看不到入向活动 —— 主库每 20 分钟打一次 /wake 记账并把它叫醒。
           geohot-instabox-hold.service
           # 2026-11-16：执行器昼夜档从主库 ALL_UNITS 移除——role-day/night 调用 /opt/geohot/bin/role-window.sh
           # 写 /opt/geohot-exec/.env，但执行器节点由 bootstrap/setup-exec.sh 自带 geohot-exec-window.sh 做同样的事。
           # 主库装这套只会在执行器上产出 203/EXEC failed 单元，不再随主库安装。
           # 2026-11-14 补登：主库只有一块慢盘，页面冷算要 3.5–15 秒，而 nginx 缓存 60 秒一过期，
           # 每一分钟就有一个真实读者替全站付这份钱。预热器把「付钱的人」换成定时器。
           geohot-warm-pages.service geohot-warm-pages.timer
           # 2026-11-15 补登：首页与「全部」是读者面最贵的两屏（时间线 + 收录池现算）。
           # 后台流水线一开，冷请求 2.5–5 秒，而 nginx 缓存 60 秒就过期 —— 让预热带 60 秒来一次，
           # 真读者就永远命中缓存。其余四屏仍由上面那个 2 分钟的 timer 负责。
           geohot-warm-hot.service geohot-warm-hot.timer
           # 2026-11-15：收据两表（receipts 2.8 GB / receipt_attempts 596 MB）上累积了 8 万多死元组，
           # autovacuum 在下午自己触发，把慢盘打到 io 98.6、读者页 5 秒。改成表上放宽阈值、
           # 真正的回收只在这个 04:10 的窗口里做（SKIP_LOCKED，不跟线上读写抢锁）。
           geohot-vacuum-maintenance.service geohot-vacuum-maintenance.timer
           # 2026-11-16：891 MB 的主库在内存压力下会把自己打死 —— `memory full avg10` 到 96、
           # swap 用掉 833 MB 时，`io some avg10` 也是 99，`/api/health` 要 274 秒。
           # 重启 api/web 把被换出的页收回来，io 从 98.57 掉到 7.02。这个 timer 每 5 分钟看一眼。
           geohot-memory-guard.service geohot-memory-guard.timer)
if [[ "$APP_ROOT" == "/opt/geohot/app" && -d "$TEMPLATE_DIR" ]]; then
  echo "route=templates  从 $TEMPLATE_DIR 安装 ${#ALL_UNITS[@]} 个单元（带加固块；这一条与线上现值一致）"
  src_missing=0
  for u in "${ALL_UNITS[@]}"; do
    [[ -f "$TEMPLATE_DIR/$u" ]] || { echo "✗ 模板缺失：$TEMPLATE_DIR/$u"; src_missing=1; }
  done
  (( src_missing )) && exit 2
  for u in "${ALL_UNITS[@]}"; do
    dest="/etc/systemd/system/$u"
    if [[ $APPLY == 1 ]]; then
      sudo mkdir -p /root/geohot-units-backup && sudo chmod 700 /root/geohot-units-backup
      if [[ -f "$dest" ]] && ! cmp -s "$TEMPLATE_DIR/$u" "$dest"; then
        sudo cp -a "$dest" "/root/geohot-units-backup/$(date -u +%Y%m%dT%H%M%SZ)-$u"
      fi
      sudo cp "$TEMPLATE_DIR/$u" "$dest"
      echo "wrote $u"
    else
      printf '\n---- 将写入 %s（取自 systemd/%s）----\n' "$dest" "$u"
      if [[ -f "$dest" ]]; then diff "$dest" "$TEMPLATE_DIR/$u" | sed 's/^/    /' || true; else cat "$TEMPLATE_DIR/$u"; fi
    fi
  done
  if [[ $APPLY == 0 ]]; then
    echo
    echo "DRY-RUN 结束：上面是将要写进 /etc/systemd/system 的 ${#ALL_UNITS[@]} 个单元（左=线上现值，右=仓库模板）。确认后：bash install-units.sh --apply"
    exit 0
  fi
  # drop-in 也要一起装：这十份 *.service.d/*.conf 是工作流一层层叠上去的（EnvironmentFile / MemoryMax /
  # Restart），机器上在生效、仓库里没有 = 照仓库恢复出来的单元跑的不是这台机器。2026-11-04 把它们收进
  # systemd/<unit>.service.d/ 并在这里一起拷，只拷贝、不改任何一份的内容。
  for d in "$TEMPLATE_DIR"/*.service.d "$TEMPLATE_DIR"/*.timer.d; do
    [[ -d "$d" ]] || continue
    unit="$(basename "$d")"
    sudo mkdir -p "/etc/systemd/system/$unit"
    for f in "$d"/*.conf; do
      [[ -f "$f" ]] || continue
      sudo cp "$f" "/etc/systemd/system/$unit/$(basename "$f")"
      echo "wrote $unit/$(basename "$f")"
    done
  done
  sudo systemctl daemon-reload
  # 新机器上光有单元还不够：geohot-archive.timer 装着、而 /etc/geohot/archive-cycle.conf 不在，
  # archive-cycle.sh 会退回脚本默认值（MAX_ITEMS=100 / PER_MONTH=30 / SLICES=6），
  # 跟仓库样例（40/500/12）差一个量级，而且 verify-config-drift.sh 第 5 节会因此判红——
  # 于是"照 GitHub 恢复"这条路自己走不通。仓库里有样例，就在这里补上，已有的一律不动。
  valve_src="$(dirname "$TEMPLATE_DIR")/archive-cycle.conf.example"
  if [[ ! -e /etc/geohot/archive-cycle.conf ]]; then
    if [[ ! -f "$valve_src" ]]; then
      echo "✗ 缺 $valve_src，而这台机器装了归档定时器又没有 /etc/geohot/archive-cycle.conf" >&2
      exit 2
    fi
    sudo mkdir -p /etc/geohot && sudo install -m 644 "$valve_src" /etc/geohot/archive-cycle.conf
    echo "wrote /etc/geohot/archive-cycle.conf（取自 archive-cycle.conf.example；里面的 APPLY=0 是刻意的默认，归档不会自动写库，要它落库就改成 1）"
  fi
  missing=()
  for u in "${ALL_UNITS[@]}"; do
    [[ -n "$(systemctl list-unit-files "$u" --no-legend)" ]] || missing+=("$u")
  done
  if (( ${#missing[@]} )); then
    echo "✗ 装完仍缺：${missing[*]}" >&2; exit 1
  fi
  drift_log=$(mktemp -t geohot-drift.XXXXXX)
  # 用 sudo 跑：这一节要读 0600 的 $APP_ROOT/.env（本脚本其余步骤本来就一路 sudo）。
  # 应用根要显式传过去，否则自定义 GEOHOT_APP_ROOT 的机器上门禁会去核对默认的 /opt/geohot/app。
  if sudo env "GEOHOT_APP_ROOT=$APP_ROOT" bash "$(dirname "${BASH_SOURCE[0]}")/verify-config-drift.sh" >"$drift_log" 2>&1
  then rc=0; else rc=$?; fi
  if [ "$rc" != 0 ] && [ "$rc" != 1 ]; then
    cat "$drift_log" >&2; rm -f "$drift_log"
    echo "✗ 装完跑不动漂移核对（verify-config-drift.sh rc=$rc，2=这台机器核对不了）—— 这一条不能算通过" >&2; exit 1
  fi
  if ! grep -q '^RESULT:' "$drift_log"; then
    cat "$drift_log" >&2; rm -f "$drift_log"
    echo "✗ 漂移核对没给出 RESULT 行（rc=$rc）——没读到结论就不能算装完" >&2; exit 1
  fi
  if [ "$rc" != 0 ]; then
    # 只打印 RESULT/DRIFT 两行的话，"到底哪一行不一样"那份（已脱敏的）diff 就跟着临时文件一起删了，
    # 操作者拿到一句没法执行的"装完仍有漂移"。红的时候把整份输出留下。
    cat "$drift_log" >&2; rm -f "$drift_log"
    echo "✗ 装完仍有漂移（上面是完整核对输出）" >&2; exit 1
  fi
  grep -E '^(DRIFT:|RESULT:)' "$drift_log" || true
  rm -f "$drift_log"
  # 闸门脚本与单元同源：/opt/geohot/bin/{r115-reader-gate,r114-drain-decide,reader-recovery-ready}.sh
  # 在线上跑，仓库里的 deploy/geohot/bin/ 是它们唯一的源。以前靠手工 scp，于是"仓库改了、机器没改"
  # 这类漂移没人发现（2026-11-04 就靠手工装了重启宽限）。这里随模板一起同步，安装后机器与仓库一致。
  SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  if [ -d "$SELF_DIR/bin" ]; then
    install -d -m 755 /opt/geohot/bin
    install -m 755 "$SELF_DIR"/bin/*.sh /opt/geohot/bin/
    echo "synced $(find "$SELF_DIR/bin" -maxdepth 1 -name '*.sh' | wc -l) gate script(s) into /opt/geohot/bin"
  fi
  echo "installed ${#ALL_UNITS[@]} units from templates; verify-config-drift 全绿"
  echo "enable+start with: sudo systemctl enable --now geohot-brain geohot-api geohot-worker geohot-web geohot-workbuddy geohot-workbuddy-cn && sudo systemctl enable --now geohot-archive.timer"
  exit 0
fi
echo "route=generated  GEOHOT_APP_ROOT=$APP_ROOT ≠ /opt/geohot/app，模板里的绝对路径不适用；"
echo "                  下面生成的四个单元**不带加固块**，装完请手工补一份 systemd drop-in 或把仓库模板里的路径改掉。"

# The editorial-brain stub. It is load-bearing here: config.ts:92 defaults MODEL_CALLS_ENABLED to true, so
# a box without this process makes every analysis call against a dead 127.0.0.1:3055 and reports nothing.
# bootstrap-server.sh step 5 writes that valve into .env explicitly; this unit is the other leg of the deal.
emit_unit /etc/systemd/system/geohot-brain.service <<UNIT
[Unit]
Description=GEOHOT editorial brain (local OpenAI-compatible stub, 127.0.0.1:3055)
After=network.target

[Service]
User=geohot
Group=geohot
WorkingDirectory=$APP_ROOT
EnvironmentFile=$APP_ROOT/.env
Environment=NODE_ENV=production
Environment=AIHOT_ENVIRONMENT=production
Environment=HOME=$APP_HOME
Environment=BRAIN_PORT=3055
MemoryMax=160M
MemorySwapMax=400M
ExecStart=/usr/bin/node tooling/brain-stub.ts
Restart=on-failure
RestartSec=5
# The worker drains in-flight jobs on stop; systemd's 90 s default SIGKILLs mid-drain, which is the
# outcome-unknown path (a job that ran but never recorded). Give every unit the worker's budget:
# STOP_TIMEOUT_MS = 255 s, itself longer than one reasoning call (240 s in providers/llm.ts) + margin.
TimeoutStopSec=285

[Install]
WantedBy=multi-user.target
UNIT

for n in api worker web; do
  wd="$APP_ROOT"; [ "$n" = web ] && wd="$APP_ROOT/apps/web"
  max=240M; [ "$n" = web ] && max=320M; [ "$n" = api ] && max=200M
  case "$n" in
    api)    tag="GEOHOT api (Fastify, 127.0.0.1:3001)"; exec="/usr/bin/node --env-file=.env apps/api/src/main.ts"; after="postgresql.service geohot-brain.service"; host="Environment=API_HOST=127.0.0.1";;
    worker) tag="GEOHOT worker (pg-boss queues + schedules; SINGLE INSTANCE ONLY)"; exec="/usr/bin/node --env-file=.env apps/worker/src/main.ts"; after="postgresql.service geohot-brain.service"; host="";;
    web)    tag="GEOHOT web (SSR, 127.0.0.1:3000)"; exec="/usr/bin/node --env-file=$APP_ROOT/.env server.ts"; after="geohot-api.service"; host="Environment=WEB_HOST=127.0.0.1";;
  esac
  # No BASE_PATH here on purpose: apps/web/server.ts:46-49 takes the prefix from the built bundle, so a
  # runtime Environment=BASE_PATH= line is inert — editing it and restarting changes nothing. The prefix is
  # a build-time variable (bootstrap-server.sh step 9: BASE_PATH='${GEOHOT_BASE_PATH}' npm run build).
  emit_unit "/etc/systemd/system/geohot-$n.service" <<UNIT
[Unit]
Description=$tag
After=network.target $after

[Service]
User=geohot
Group=geohot
WorkingDirectory=$wd
EnvironmentFile=$APP_ROOT/.env
Environment=NODE_ENV=production
Environment=AIHOT_ENVIRONMENT=production
Environment=HOME=$APP_HOME
Environment=TZ=Asia/Shanghai
$host
MemoryMax=$max
MemorySwapMax=600M
ExecStart=$exec
Restart=on-failure
RestartSec=5
# The worker drains in-flight jobs on stop; systemd's 90 s default SIGKILLs mid-drain, which is the
# outcome-unknown path (a job that ran but never recorded). Give every unit the worker's budget:
# STOP_TIMEOUT_MS = 255 s, itself longer than one reasoning call (240 s in providers/llm.ts) + margin.
TimeoutStopSec=285

[Install]
WantedBy=multi-user.target
UNIT
done

if [[ $APPLY == 0 ]]; then
  echo
  echo "DRY-RUN 结束：上面就是将要写进 /etc/systemd/system 的四个单元。确认后：bash install-units.sh --apply"
  exit 0
fi
sudo systemctl daemon-reload
# 装完要逐个点名核对。两版都不行：
# · 以前只把数量打给人看，"写了三个、少一个"也能一路走到 enable——少的那个进程不会报错，
#   只是那条链路静默停摆（少 geohot-brain 就是每一次分析都打到没人听的端口）。
# · 改成 `!= 4` 之后又错在另一头：这台机器上现在装的是 8 个 geohot-* 单元
#   （workbuddy 桥 + archive 的 .service/.timer 都由 systemd/ 模板装），
#   拿全局计数当"本脚本的四个装齐了没"的判据，在真机上必然报 ✗。
missing=()
for n in geohot-brain.service geohot-api.service geohot-worker.service geohot-web.service; do
  [[ -n "$(systemctl list-unit-files "$n" --no-legend)" ]] || missing+=("$n")
done
installed=$(systemctl list-unit-files 'geohot*' --no-legend | wc -l)
echo "installed: $installed units on this box (this script writes 4, APP_ROOT=$APP_ROOT)"
if (( ${#missing[@]} )); then
  echo "✗ 本脚本该装的单元里缺：${missing[*]} —— 已有的 geohot-* 单元："
  systemctl list-unit-files 'geohot*' --no-legend
  exit 1
fi
echo "the site prefix is baked into the web bundle — rebuild with BASE_PATH if it changes, do not edit these units"
echo "enable+start with: sudo systemctl enable --now geohot-brain geohot-api geohot-worker geohot-web"
