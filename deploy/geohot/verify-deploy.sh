#!/usr/bin/env bash
# verify-deploy.sh — GEOHOT 上线后只读验证。任何断言失败 ⇒ 非零退出。
# 不做任何写操作、不重启任何服务。检查面改编自 DEPLOY-PLAN §7，全部对齐代码实测路径。
#
# ★★ 先Baseline再部署 ★★
#   改动 nginx 之前必须先跑一次:  bash verify-deploy.sh --save-baseline
#   它会把主站首页、主站 sitemap 与纪念册 /nc15/ 首页的 sha256 记到 deploy/geohot/baseline-main.txt。
#   （2026-10-07 起根目录是站长的个人介绍站，南昌十五中纪念册搬到 /nc15/ —— 两个邻居都要比。）
#   部署后跑:  bash verify-deploy.sh          —— 逐项断言并比对基线。
#   只想更新基线（确认主站本来就变了）：重新 --save-baseline 并写明原因。
#   基线文件按 key=value 逐行读（不 source）：少一个键就是少一个键，不能让整个脚本以 unbound variable 死掉。
#
# 可用的环境变量:
#   GEOHOT_BASE / MAIN_SITE / GEOHOT_BASE_PATH / BASELINE_FILE / GEOHOT_APP_ROOT
#   GEOHOT_DEPLOYED_AT=<上线日，date -d 认的任意写法>
#     第 7 节用它判断"上线后的第一个 08:00 档期到没到"：没到（或没给）时日报/热榜为空只记 note，
#     过了就变成硬失败。上线当天这两项本来就是空的（见 README-deploy.md 第 0 节决定 1 与
#     DEPLOYMENT.md「还没做的」第一条），不给这个变量又不许它红，才是对这台机器诚实的做法。
set -uo pipefail   # 不用 -e：要收集所有失败再统一退出

BASE="${GEOHOT_BASE:-https://xxc2007.me/geohot}"
# Asset hrefs scraped from the page already carry the prefix, so they are requested against the origin.
# Appending them to $BASE produced /geohot/geohot/assets/… and failed a correct deployment.
ORIGIN=$(printf '%s' "$BASE" | sed -E 's#^(https?://[^/]+).*#\1#')
MAIN="${MAIN_SITE:-https://xxc2007.me}"
# 站点前缀跟着 BASE 走，两处不可能对不上（要单独指定就设 GEOHOT_BASE_PATH；根路径部署留空）。
# 下面第 3、4 节那些断言曾经把 /geohot 写死在 grep 里，那对根路径部署是必然红的。
host_part="${BASE#*://}"; base_path=""
[[ "$host_part" == */* ]] && base_path="/${host_part#*/}"
PREFIX="${GEOHOT_BASE_PATH-$base_path}"
PREFIX="${PREFIX%/}"; [[ -n "$PREFIX" ]] && PREFIX="/${PREFIX#/}"   # 归一化："" 或 /geohot
UA="Mozilla/5.0 (Windows NT 10.0) Chrome/126"
HERE="$(cd "$(dirname "$0")" && pwd)"
BASELINE_FILE="${BASELINE_FILE:-$HERE/baseline-main.txt}"
# One install path for the whole deploy package (GEOHOT_APP_ROOT; bootstrap / install-units / rollback and
# the systemd/ templates all default to the same value).
APP_ROOT="${GEOHOT_APP_ROOT:-/opt/geohot/app}"
FAILS=0
FAIL_LIST=()

ok()   { echo "  ✓ $*"; }
bad()  { echo "  ✗ $*" >&2; FAILS=$((FAILS+1)); FAIL_LIST+=("$*"); }
note() { echo "  · $*"; }

status_of() { curl -s -A "$UA" -o /dev/null -w '%{http_code}' --max-time 30 "$1"; }

# 邻居站正文的哈希，写基线和比对都走这一个函数。三个坑一起堵：
# ① `curl -s` 不看状态也不看正文——站点正在 502 时喂给 sha256sum 的是空正文的哈希（e3b0c442…），
#    于是此后每一轮都对一个坏掉的邻居报"字节级一致"：最需要重取基线的那一刻，恰好是把不变量作废的那一刻；
# ② 少了 --max-time，一个卡住的上游能把整轮验收挂在那里；
# ③ 根首页（站长的介绍站）里有 Cloudflare 的邮箱混淆链接，它的 payload **每次请求都重新编码**，
#    逐字节哈希因此永远不稳定（实测三次抓取三个哈希）——所以哈希的是剥掉这些 payload 之后的正文，
#    实测同一份内容三次抓取同一个哈希；/nc15/ 与 sitemap 里没有这种链接，走同一条路不受影响。
EMPTY_SHA=e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
TMPBL=$(mktemp) || exit 1
trap 'rm -f "$TMPBL"' EXIT
fetch_sha() { # fetch_sha <url> —— 打印可信正文的哈希；取不到就返回非零（调用方决定是红还是跳过）
  curl -fsS -A "$UA" --max-time 30 -o "$TMPBL" "$1" 2>/dev/null || return 1
  [[ -s "$TMPBL" ]] || return 1
  local sum
  sum=$(sed -E 's@/cdn-cgi/l/email-protection#[0-9a-fA-F]*@/cdn-cgi/l/email-protection@g' "$TMPBL" | sha256sum | cut -d' ' -f1)
  [[ -n "$sum" && "$sum" != "$EMPTY_SHA" ]] || return 1
  printf '%s' "$sum"
}

# ---------------------------------------------------------------------------
if [[ "${1:-}" == "--save-baseline" ]]; then
  echo "记录邻居站基线（部署前必做，只读）: $BASELINE_FILE"
  # 取不到可信正文就拒绝写盘（判据在上面的 fetch_sha：非 2xx、空正文、空哈希一律返回非零）。
  # 先算再写：`echo "k=$(false)"` 的退出码是 echo 的，命令替换失败传不出来。
  home_sum=$(fetch_sha "$MAIN/") || { echo "✗ 取不到 $MAIN/ —— 拒绝写基线" >&2; exit 1; }
  sitemap_sum=$(fetch_sha "$MAIN/sitemap.xml") || { echo "✗ 取不到 $MAIN/sitemap.xml —— 拒绝写基线" >&2; exit 1; }
  # 2026-10-07 起根目录归站长的个人介绍站，纪念册搬到 /nc15/。"没动隔壁"这条不变量现在管的是**两个**邻居，
  # 所以两个都记：拿不到 /nc15/ 就拒绝写基线（和首页同样的理由——空正文的哈希不是基线）。
  nc15_sum=$(fetch_sha "$MAIN/nc15/") || { echo "✗ 取不到 $MAIN/nc15/ —— 拒绝写基线" >&2; exit 1; }
  # 基线属于哪个域名也记下来：换域名部署时旧基线必然"哈希变了"，那不是回滚的理由
  # （bootstrap-server.sh 的注释一直承诺有这道检查，脚本里以前没有）。
  {
    echo "main_site=$MAIN"
    echo "main_home_sha256=$home_sum"
    echo "main_sitemap_sha256=$sitemap_sum"
    echo "nc15_home_sha256=$nc15_sum"
    echo "captured_at=$(date -u +%FT%TZ)"
  } > "$BASELINE_FILE"
  cat "$BASELINE_FILE"
  exit 0
fi

# ---------------------------------------------------------------------------
echo "== 1. 邻居站未受影响（根＝个人介绍站、/nc15/＝纪念册；与部署前基线比对）=="
if [[ -f "$BASELINE_FILE" ]]; then
  # 基线文件是给人看的 key=value，不是脚本；source 它有两个毛病：① 缺键时下面那些
  # ${main_home_sha256:0:12} 会在 set -u 下直接以"unbound variable"死掉 —— 报告变成"脚本自己炸了"，
  # 而真相是"基线里没有这一项"；② source 等于执行别人的文件。所以按键读出来，读不到就是空串。
  baseline_get() { # baseline_get <KEY> —— 没有这个键 / 文件读不到 ⇒ 空串（绝不 unbound）
    local line
    line="$(grep -m1 -E "^[[:space:]]*$1[[:space:]]*=" "$BASELINE_FILE" 2>/dev/null | tr -d '\r' || true)"
    printf '%s' "${line#*=}"
  }
  base_home="$(baseline_get main_home_sha256)"
  base_sitemap="$(baseline_get main_sitemap_sha256)"
  base_at="$(baseline_get captured_at)"
  if [[ -z "$base_home" && -z "$base_sitemap" ]]; then
    bad "基线文件 $BASELINE_FILE 里既没有 main_home_sha256 也没有 main_sitemap_sha256 —— 这不是\"主站变了\"，是基线根本没记上（被截断？手改过？）。重新跑 bash verify-deploy.sh --save-baseline"
  fi
  [[ -n "$base_at" ]] && note "基线采集于 $base_at" || note "基线没有 captured_at 这一行（旧版格式，或写入时被打断）"
  base_site="$(baseline_get main_site)"
  if [[ -n "$base_site" && "$base_site" != "$MAIN" ]]; then
    bad "基线是属于 $base_site 的，现在要比对的是 $MAIN —— 这不是主站被改，是拿错了基线：人工确认后重新 --save-baseline"
  elif [[ -z "$base_site" ]]; then
    note "基线没有 main_site 这一行（旧版格式），无法确认它属于哪个域名"
  fi
  # 三处比对走同一个函数：取不到正文是"无法比对"，不是"邻居被改"，也不许拿空正文的哈希去冒充一致。
  # <标签> <基线键值> <url> <不一致时的提示>
  compare_sha() {
    local label="$1" base="$2" url="$3" hint="${4:-}" now
    if [[ -z "$base" ]]; then bad "$label 无法比对：基线里没有这一项（人工确认后重跑 --save-baseline）"; return; fi
    if ! now=$(fetch_sha "$url"); then bad "$label 取不到可信正文（$url）—— 无法比对：先确认邻居站在线，再判断是谁动的"; return; fi
    if [[ "$now" == "$base" ]]; then ok "$label 字节级一致（sha256=${now:0:12}…）"
    else bad "$label 哈希变了！基线=${base:0:12}… 现在=${now:0:12}…${hint:+ —— $hint}"; fi
  }
  # 2026-10-07 起根目录是站长自己的介绍站，它随时可能重新部署，所以这一条红了先取证再决定：
  # 比 mtime 与基线的 captured_at，确认是本站动过才回滚（/nc15/ 那一项是稳定的，能对照）。
  compare_sha "根站（介绍站）首页" "$base_home" "$MAIN/" \
    '先别回滚：比一下 stat -c %y /var/www/intro/index.html /etc/nginx/sites-available/xxc2007.me 与基线 captured_at，再看 /nc15/ 那一项；确认是本站动过才执行 rollback.sh'
  compare_sha "根 sitemap" "$base_sitemap" "$MAIN/sitemap.xml" '基线已失效？先人工确认再更新基线'
  # 纪念册 2026-10-07 搬到 /nc15/：老基线没有这一行时只记 note，不判红——少一个键不该变成"这次部署有问题"，
  # 但重记一次基线之后它就是硬断言了。
  base_nc15="$(baseline_get nc15_home_sha256)"
  if [[ -z "$base_nc15" ]]; then
    note "基线没有 nc15_home_sha256（旧格式）：/nc15/ 未纳入比对，重跑 --save-baseline 就会带上"
  else
    compare_sha "纪念册 /nc15/ 首页" "$base_nc15" "$MAIN/nc15/" '本站没有理由动它：先确认不是介绍站那侧的部署'
  fi
else
  bad "没有基线文件 $BASELINE_FILE —— 无法证明主站未受影响。部署前应先 --save-baseline。"
fi
[[ "$(status_of "$MAIN/")" == "200" ]] && ok "主站 200" || bad "主站首页非 200"
# Artalk（systemd + SQLite 自托管）反代照旧
artalk=$(status_of "$MAIN/comment/")
[[ "$artalk" =~ ^(200|301|302|404)$ ]] && ok "Artalk /comment/ 返回 $artalk（在既有语义内）" || bad "Artalk /comment/ 返回 $artalk —— 可能被新 nginx 片段遮断"

# ---------------------------------------------------------------------------
echo "== 2. GEOHOT 路由状态（前缀下）=="
# 常驻单元：api/worker/web 三个无条件必备；geohot-brain 自 2026-10-30 起改为"装了才判"（见下方守卫）——
# 判定已走 LLM_BASE_URL 网关，brain inactive 的机器不再有分析请求打到没人听的 127.0.0.1:3055。
if command -v systemctl >/dev/null 2>&1; then
  # 只有"这台机器根本没有 systemd"才可以跳过这一节。systemctl 在、而 geohot-* 一个都没装，
  # 是这条不变量最坏的那种破法（四个常驻进程一个都不在），以前它被写成"没有单元文件就免检"，
  # 于是脚本对着一个空机器报 ALL CHECKS PASSED。
  if [[ -z "$(systemctl list-unit-files 'geohot-*' --no-legend 2>/dev/null)" ]]; then
    bad "systemd 里没有任何 geohot-* 单元 —— 常驻进程一个都没装（见 deploy/geohot/install-units.sh）"
  else
    # geohot-brain 的判据是"开机自启了才要求 active"（2026-10-30 二次对齐）：unit 文件留在
    # /etc/systemd/system 只是一段没在用的文本——只要它 disabled（不自启），它就不是这台机器的
    # 常驻链路，机器判定走 LLM_BASE_URL 网关（.env:20），3055 上没有活跃消费者（provenance.ts
    # 只解析历史回执的 usage.brain 块）。enable 却 inactive 才判红：那是"嘴上说要跑、实际没跑"，
    # 属于真故障；disabled 且 inactive 记 note，便于人看到这台机器当前不跑 stub。
    brain_enabled="$(systemctl is-enabled geohot-brain.service 2>/dev/null || true)"
    brain_state="$(systemctl is-active geohot-brain.service 2>/dev/null || true)"
    if [[ "$brain_enabled" == "enabled" || "$brain_enabled" == "enabled-runtime" || "$brain_enabled" == "static" ]]; then
      [[ "$brain_state" == "active" ]] && ok "geohot-brain active" \
        || bad "geohot-brain 状态=$brain_state（开机自启）—— 自启却不运行就是模型这一路断了，修它或明确 disable"
    elif [[ "$brain_state" == "active" ]]; then
      ok "geohot-brain active（临时运行，未自启）"
    else
      note "geohot-brain disabled+inactive：本机不跑 3055 stub，判定走 LLM_BASE_URL 网关（有意状态，见 DEPLOYMENT.md 常驻单元一节）"
    fi
    # api/web 是读者面，任何机器都得在岗。worker 不一样：891MB 的本机跑任何角色的 worker 都会把
    # 首页拖到 000（2026-11-06 19:1x 实测：起 worker 60 秒后 load 19.4、home 超时；停掉立刻回到
    # 0.03–0.14s）。所以「这台机器只做读者面」是一个合法且应当被验收承认的形态，但必须写在磁盘上，
    # 不能靠人记住——/etc/geohot/readers-only 在位时 worker 允许 inactive，且必须以 disabled 落定
    # （否则重启机器会自己把它拉起来，把读者面再打一次）。没有这个标记的机器照旧要求三单元全 active。
    for u in geohot-api geohot-web; do
      state=$(systemctl is-active "$u" 2>/dev/null || true)
      [[ "$state" == "active" ]] && ok "$u active" || bad "$u 状态=$state —— api/web 是读者面，必须 active（见 deploy/geohot/systemd/）"
    done
    # 导出排版服务（2026-12-28）：部署会把 geohot-export.service 铺到 /etc/systemd/system，
    # 装了就必须 active —— 它不在时只有未命中的导出请求会 503（缓存命中的下载照常）。判据按"装了才判"，
    # 与 workbuddy 桥同一口径：没装这一单元的旧机器不因此判红。
    if [[ -n "$(systemctl list-unit-files geohot-export.service --no-legend 2>/dev/null)" ]]; then
      state=$(systemctl is-active geohot-export 2>/dev/null || true)
      [[ "$state" == "active" ]] && ok "geohot-export active" \
        || bad "geohot-export 状态=$state —— 导出排版服务未运行，未命中的 PDF/Word 导出会 503（见 docs/export.md）"
    fi
    reader_only=""
    if sudo -n test -f /etc/geohot/readers-only 2>/dev/null; then reader_only=1; fi
    worker_state=$(systemctl is-active geohot-worker 2>/dev/null || true)
    worker_enabled=$(systemctl is-enabled geohot-worker 2>/dev/null || true)
    if [[ -n "$reader_only" ]]; then
      if [[ "$worker_state" == "active" ]]; then
        bad "geohot-worker active，但这台机器标了 /etc/geohot/readers-only —— 读者面优先的机器不该同时跑 worker（实测会把首页拖到超时）：停掉并 disable，或删掉标记"
      elif [[ "$worker_enabled" == "enabled" || "$worker_enabled" == "enabled-runtime" ]]; then
        bad "geohot-worker 已停但仍是 $worker_enabled —— 下次重启会自己起来，把读者面再打一次；systemctl disable geohot-worker"
      else
        ok "geohot-worker 有意停用（/etc/geohot/readers-only，$worker_state/$worker_enabled）：本机只做读者面，抓取与分析交给常驻执行器"
      fi
    else
      [[ "$worker_state" == "active" ]] && ok "geohot-worker active" \
        || bad "geohot-worker 状态=$worker_state —— 没有 /etc/geohot/readers-only 的机器，三单元都要 active（见 deploy/geohot/systemd/）"
    fi
    # 另外两条是 2026-10-10 之后加上的链路。它们不在常驻三单元里，所以这一节以前对它们的存在与死活一概不问：
    # workbuddy 桥装了却停着，判定调用会静默改道或全停；archive.timer 没在岗，档案就不再进口，
    # 已出的刊期默认不重排，后来到的条目就永久缺席。两种都没有报错，只有内容变薄。
    # 判据是"装了才要求，没装不判红"——不是每台机器都跑档案进口。
    if [[ -n "$(systemctl list-unit-files geohot-workbuddy.service --no-legend 2>/dev/null)" ]]; then
      state=$(systemctl is-active geohot-workbuddy 2>/dev/null || true)
      [[ "$state" == "active" ]] && ok "geohot-workbuddy active" \
        || bad "geohot-workbuddy 状态=$state —— 它承担这台机器上大部分判定调用，装了却停着就是模型这一路没了"
    fi
    # 第二条桥（中国版，127.0.0.1:3066）装了就必须查，而且**不能只查活不活**。
    # 它的配置来自 /opt/geohot/workbuddy-cn.env（systemd 的 EnvironmentFile 会盖过 .env，
    # 顺序有意义），少了那个文件、或它写的是国际版的值，3066 上就会跑着一条
    # "读国际版凭据的桥"：进程 active、/healthz 200、判定照样花钱，但中国版那份额度根本没接上——
    # 而这正是我们接第二条桥的唯一理由。所以这里读 healthz 自报的 variant/region 来判，不猜。
    if [[ -n "$(systemctl list-unit-files geohot-workbuddy-cn.service --no-legend 2>/dev/null)" ]]; then
      state=$(systemctl is-active geohot-workbuddy-cn 2>/dev/null || true)
      if [[ "$state" != "active" ]]; then
        bad "geohot-workbuddy-cn 状态=$state —— 中国版渠道停了，国际版被账号级频率墙挡住时就没有备份门了"
      else
        cn_hz="$(curl -s --max-time 10 http://127.0.0.1:3066/healthz || true)"
        cn_variant=$(printf '%s' "$cn_hz" | tr -d ' \n' | grep -oE '"variant":"[a-z-]+"' | head -1 | sed -E 's/.*:"(.*)"/\1/')
        cn_uid=$(printf '%s' "$cn_hz" | tr -d ' \n' | grep -oE '"uid":"[0-9a-f]{6,}' | head -1 | sed -E 's/.*:"(.*)"/\1/')
        if [[ -z "$cn_variant" ]]; then
          note "3066 的 /healthz 没报 account.variant（桥版本太旧或没答）——这一条判不了，去 curl 一次亲眼看"
        elif [[ "$cn_variant" != "workbuddy" ]]; then
          bad "3066 上跑的桥 variant=$cn_variant，不是 workbuddy（中国版）——它读的是别的渠道的凭据，中国版额度没接上"
        else
          ok "geohot-workbuddy-cn active，variant=$cn_variant uid=${cn_uid:-未报}…"
        fi
      fi
    fi
    if [[ -n "$(systemctl list-unit-files geohot-archive.timer --no-legend 2>/dev/null)" ]]; then
      armed=$(systemctl is-enabled geohot-archive.timer 2>/dev/null || true)
      state=$(systemctl is-active geohot-archive.timer 2>/dev/null || true)
      [[ "$armed" == "enabled" && "$state" == "active" ]] && ok "geohot-archive.timer enabled+armed" \
        || bad "geohot-archive.timer enabled=$armed active=$state —— 定时器不在岗就没有新的档案进口（archive.service 是 oneshot，不要求它 active）"
    fi
  fi
fi
# 编辑大脑的代码是不是"进程里那一份"。
# 2026-10-04 的真实漏检：geohot-brain 从 2026-10-01 16:17 起一直是 active，而这三天里
# tooling/brain-stub.ts 被改过两次（f35da0a 2026-10-02、c9f893b 2026-10-03）。Node 启动时把整个
# .ts 读进内存，所以进程一直在跑旧代码：summarize 缺人工稿时的默认值还是 condense，于是它把**英文
# 原标题与英文正文的机械截断**写进 title_zh / summary_zh（analyze.ts 的中文闸门因此形同虚设），
# 每天一两百到五百条条目带着拉丁文标题留在库里。单元是 active、healthz 是 200、日志没有 error——
# 状态码这一类断言全绿，而行为是错的。
# 唯一可靠的判据是内容哈希：进程在 healthz 里报出**它启动时读进内存那份代码**的 sha256
# （tooling/brain-stub.ts 的 SOURCE_SHA256），这里拿磁盘上的同一文件重算一次比对。不一致就是跑旧代码。
# 不用 mtime 比较：`git archive` 给整棵树盖上的是**提交时刻**，整包升级后源码 mtime 必然晚于进程
# 启动时刻，用"源码比进程新"判会每次部署都误报。
# 与上面的单元检查同一份判据：brain 没在跑（无论 unit 文件在不在，disabled 即不跑）的机器，
# healthz 无人应答，走 3055 探测只会白等 10 秒还留一条噪音 note——brain_state 已在上面算过，
# 非 active 就不再探测。
if [[ "$brain_state" != "active" ]]; then
  note "geohot-brain 未运行，healthz 指纹与出货契约检查整体跳过"
  brain_hz=""
else
  brain_hz="$(curl -s --max-time 10 http://127.0.0.1:3055/healthz || true)"
fi
brain_sha="$(printf '%s' "$brain_hz" | tr -d ' \n' | grep -oE '"sha256":"[0-9a-f]{64}"' | head -1 | sed -E 's/.*:"([0-9a-f]{64})"/\1/')"
if [[ -z "$brain_sha" ]]; then
  note "brain healthz 没报 source.sha256（stub 没答？或版本太旧），跳过这一条"
else
  disk_sha="$(sha256sum "$APP_ROOT/tooling/brain-stub.ts" 2>/dev/null | cut -d' ' -f1)"
  if [[ -z "$disk_sha" ]]; then
    note "读不到 $APP_ROOT/tooling/brain-stub.ts，无法比对 brain 代码指纹"
  elif [[ "$brain_sha" == "$disk_sha" ]]; then
    ok "geohot-brain 跑的就是磁盘上这份代码（sha256=${brain_sha:0:12}…）"
  else
    bad "geohot-brain 在跑旧代码：healthz 自报 ${brain_sha:0:12}…，磁盘上是 ${disk_sha:0:12}…。Node 不热更新自己的代码，必须 sudo systemctl restart geohot-brain —— 2026-10-04 就是这样让旧默认值 condense 把英文原标题写进 title_zh、并让公开池里出现整条英文卡片的"
  fi
fi
# 出货契约：stub 只回空稿、等人工中文稿。condense/echo 是开发与测试显式打开的（tooling/brain-stub.ts:32-41
# 记着 2026-10-02 那次"中文站出现整条英文卡片"的事故）。生产上这一项必须是 empty。
# brain 未安装时 brain_hz 已被置空，这里同样只走 note 分支，不会对着空串误报。
hz_sum="$(printf '%s' "$brain_hz" | tr -d ' \n' | grep -oE '"summarize":"[a-z]+"' | head -1 | sed -E 's/.*:"([a-z]+)"/\1/')"
if [[ -z "$hz_sum" ]]; then
  note "读不到 brain healthz 的 defaults.summarize（stub 没在 127.0.0.1:3055 上答，或单元未安装），跳过这一条"
elif [[ "$hz_sum" == "empty" ]]; then
  ok "brain 缺人工稿时回空稿（summarize=empty）"
else
  bad "brain 的 summarize 默认值是 $hz_sum，不是 empty —— 生产上它会把英文原标题/正文截断成 title_zh / summary_zh，中文闸门形同虚设（见 tooling/brain-stub.ts:32-41 记的线上事故）"
fi
# WorkBuddy 桥与 brain 是同一个形状的进程：Node 把 .ts 一次读进内存，改了文件不重启就还在跑旧代码；
# 而它现在承担这台机器上约七成八的判定调用，跑旧代码的代价不是"某个页面不对"，是**整条中文稿的产量**。
# 2026-10-12 的评审就是拿这条问的：单元 active、端口 200，而桥的文件已经换过一版。
# 桥的 /healthz 自报 source.sha256 与 account.ok（tooling/workbuddy-bridge.ts 启动时算的那份），
# 所以两件事都能在这里判掉：跑的是不是磁盘那份，以及凭据读得到读不到。
if [[ -n "$(systemctl list-unit-files geohot-workbuddy.service --no-legend 2>/dev/null)" ]]; then
  wb_body="$(mktemp)"; wb_code="$(curl -s -o "$wb_body" -w '%{http_code}' --max-time 10 http://127.0.0.1:3065/healthz || true)"
  wb_hz="$(cat "$wb_body" 2>/dev/null || true)"; rm -f "$wb_body"
  wb_sha="$(printf '%s' "$wb_hz" | tr -d ' \n' | grep -oE '"sha256":"[0-9a-f]{64}"' | head -1 | sed -E 's/.*:"([0-9a-f]{64})"/\1/')"
  if [[ "$wb_code" == "401" ]]; then
    # 桥设了 WORKBUDDY_BRIDGE_TOKEN 时匿名读不到 healthz。这一条**没做成**，但也别把它说成做成了：
    # 带 token 的读法不写在这里，因为那会把口令放进命令行，而这台机器的 `ps` 会把整条命令行连库口令一起打出来。
    note "workbuddy 桥要 token（HTTP 401）：代码指纹与 account.ok 这两条本次没读到，需要时带 .env 里的 WORKBUDDY_BRIDGE_TOKEN 手工问一次 /healthz"
  elif [[ -z "$wb_sha" ]]; then
    bad "geohot-workbuddy 装着，但 /healthz 答不出 source.sha256（HTTP ${wb_code:-无应答}）—— 桥没在 3065 上答话，或那一版还没这个字段；这时判定调用可能整条没了"
  else
    wb_disk="$(sha256sum "$APP_ROOT/tooling/workbuddy-bridge.ts" 2>/dev/null | cut -d' ' -f1)"
    if [[ -z "$wb_disk" ]]; then
      bad "读不到 $APP_ROOT/tooling/workbuddy-bridge.ts，无法比对桥的代码指纹（单元装着且在答，文件却不在 $APP_ROOT 下 —— 检查一下 GEOHOT_APP_ROOT 与单元里的 WorkingDirectory 是否同一处）"
    elif [[ "$wb_sha" == "$wb_disk" ]]; then
      ok "geohot-workbuddy 跑的就是磁盘上这份代码（sha256=${wb_sha:0:12}…）"
    else
      bad "geohot-workbuddy 在跑旧代码：healthz 自报 ${wb_sha:0:12}…，磁盘上是 ${wb_disk:0:12}… —— sudo systemctl restart geohot-workbuddy（它会等在飞的那次调用写完，TimeoutStopSec=285）"
    fi
  fi
  # account.ok=false 的意思是凭据读不到：桥活着、端口通着、每一条调用都失败，
  # 而 worker 侧看到的只是"这扇门一直报错"，随后被 sickServices 判病、静默改道到别家。
  case "$(printf '%s' "$wb_hz" | tr -d ' \n')" in
    *'"account":{"ok":true'*) ok "workbuddy 桥的凭据读到了（account.ok=true）" ;;
    *'"account":{"ok":false'*) bad "workbuddy 桥 account.ok=false —— .env 的 WORKBUDDY_CREDENTIAL_JSON 指着的凭据读不到，判定会整条链路静默改道" ;;
    *) note "workbuddy healthz 没报 account.ok，跳过这一条" ;;
  esac
fi
for p in / /all /hot /daily /about /agent /terms /privacy /admin/login /feed.xml /sitemap.xml /llms.txt /openapi-v1.json /manifest.webmanifest /og/site.png /icon.png; do
  case "$p" in
    /admin/login) want='^(200|30[1278])$' ;;   # 登录页存在（重定向也接受）
    *)            want='^200$' ;;
  esac
  # feed/sitemap 是现算的（百万行 sitemap 一次 200–400ms，冷缓存下可能几秒），
  # 而这条检查紧跟在 web/api 重启之后：2026-11-05 19:43 就因为 sitemap 在重启窗口里回转 000 判了失败，
  # 隔 20 秒手动再取是 200 0.26s。给它们三次机会，别把「还在热身」写成「站点坏了」。
  # 2026-11-06 08:14：部署刚重启完 web，`/all` 在冷缓存里回了 503（同一分钟再取 200 1.5s），
  # 一次就判「站点坏了」。页面巡检统一给三次机会——三次都失败才算真故障。
  attempts=3
  code=""
  for attempt in $(seq 1 "$attempts"); do
    code=$(status_of "$BASE$p")
    [[ "$code" =~ $want ]] && break
    [[ "$attempt" -lt "$attempts" ]] && sleep 20
  done
  if [[ "$code" =~ $want ]]; then
    if [[ "$attempts" -gt 1 && "$attempt" -gt 1 ]]; then ok "$p -> $code（第 $attempt 次取到）"; else ok "$p -> $code"; fi
  else bad "$p -> $code（期望 $want）"; fi
  # 2026-11-07 07:00：这一串 16 个页面是连着取的，nginx 的 geohot_bots（burst=10）会把它们
  # 当成爬虫，后几个拿到 429，接着 feed 那几项也读到 HTML 报错页，验收表面「红」了。
  # 验收不是读者、也不是爬虫：给它一秒的呼吸，别用自己的速度证明站点坏了。
  sleep 1
done
hc=$(curl -s -A "$UA" --max-time 15 "$BASE/api/health")
echo "$hc" | grep -q '"ok":true' && echo "$hc" | grep -q '"db":"ok"' && ok "/api/health $hc" || bad "/api/health 异常: $hc"
# 裸前缀（无尾斜杠）：nginx 里那条 `location = $PREFIX` 的 308 是承重的（fix-bare-path.sh 里那段
# "the trailing-slash redirect is load-bearing"的注释和它插入的 exact-match 块），
# 客户端路由的 basename 匹配不了裸路径，只在服务端 SSR 是好的。跟随后要 200、跳转 ≤1、且落在 https 上
# （`return 308 https://$host/...` 写死了 scheme，明文 staging vhost 会在这一点断掉 —— 见片段里那条
# "⚠️ 代价：scheme 写死成 https"的注释）。
if [[ -n "$PREFIX" ]]; then
  bare=$(curl -s -A "$UA" -o /dev/null -w '%{http_code} %{num_redirects} %{url_effective}' -L --max-time 30 "$MAIN$PREFIX")
  if [[ "$bare" =~ ^200\ [01]\ https:// ]]; then ok "裸 $PREFIX -> ${bare}（补斜杠由 nginx 做）"
  else bad "裸 $PREFIX -> $bare（期望 200、跳转 ≤1、https 收尾；缺的是 geohot.nginx.conf片段 里那条 location = /geohot 的 308 —— 它把目标写死成 https，见该片段与 fix-bare-path.sh）"; fi
else
  note "域名根部署（GEOHOT_BASE_PATH=\"\"）：没有裸前缀要补斜杠，跳过这一条"
fi

# ---------------------------------------------------------------------------
echo "== 3. 页面内资源 URL 全部落在前缀下 =="
page=$(curl -s -A "$UA" --max-time 30 "$BASE/")
if [[ -z "$PREFIX" ]]; then
  note "跳过根绝对检查：域名根部署的资源本来就以 / 开头，没有前缀可比"
else
  root_abs=$(echo "$page" | grep -Eo '(href|src)="/[^"]*"' | grep -vE "(href|src)=\"$PREFIX" || true)
  if [[ -z "$root_abs" ]]; then ok "无根绝对 href/src"
  else bad "发现逃出前缀的绝对资源（构建没带 BASE_PATH=$PREFIX？）:"; echo "$root_abs" | head -10 | sed 's/^/      /'; fi
fi
# 抽前 8 个前缀下的资源实际请求一遍（这一条就是"HTML 200、每个 css/js 都 404"的那个网）
if [[ -n "$PREFIX" ]]; then
res=$(echo "$page" | grep -Eo "(href|src)=\"$PREFIX/[^\"]*\"" | sed -E 's/.*"([^"]*)".*/\1/' | grep -E "^$PREFIX/(assets|_routes)" | head -8)
if [[ -z "$res" ]]; then note "页面里没抽到 $PREFIX/assets 资源（若改造走 <Links/> 注入属正常，跳过）"
else
  for r in $res; do
    c=$(status_of "${ORIGIN}$r"); [[ "$c" == "200" ]] && ok "asset $r -> 200" || bad "asset $r -> $c"
  done
fi
else
  res=$(echo "$page" | grep -Eo '(href|src)="/(assets|_routes)/[^"]*"' | sed -E 's/.*"([^"]*)".*/\1/' | head -8)
  for r in $res; do
    c=$(status_of "${ORIGIN}$r"); [[ "$c" == "200" ]] && ok "asset $r -> 200" || bad "asset $r -> $c"
  done
fi

# ---------------------------------------------------------------------------
echo "== 4. feeds / sitemap 的 <loc> 带前缀 =="
site_host="${BASE#*://}"; site_host="${site_host%%/*}"
site_host_re="${site_host//./\\.}"        # 点要转义，否则 host 里任何一个字符都算匹配
for f in /feed.xml /sitemap.xml /llms.txt; do
  body=$(curl -s -A "$UA" --max-time 30 "$BASE$f")
  hosts=$(echo "$body" | grep -Eo 'https?://[a-zA-Z0-9.-]+' | sort -u | tr '\n' ' ')
  echo "$hosts" | grep -qF "$site_host" && ok "$f 引用域名: $hosts" || bad "$f 没有任何 $site_host 链接"
  if [[ "$f" == "/llms.txt" ]]; then
    if [[ -z "$PREFIX" ]]; then note "llms.txt：域名根部署，前缀断言不适用（只比域名）"
    elif echo "$body" | grep -qF "$PREFIX"; then ok "llms.txt 链接带前缀 $PREFIX"
    else bad "llms.txt 链接不带 $PREFIX（SITE_URL 没设对？config.ts:54-68）"; fi
  else
    # RSS carries its URLs in <link>, <loc> is the sitemap's element — counting only the second made a
    # correct feed read as "0 links".
    n_all=$(echo "$body" | grep -Eo '<(loc|url|link)>[^<]+' | wc -l)
    n_pre=$(echo "$body" | grep -Eo "<(loc|url|link)>https://${site_host_re}${PREFIX}" | wc -l)
    [[ "$n_all" -gt 0 && "$n_all" -eq "$n_pre" ]] && ok "$f：$n_pre/$n_all 条链接全部落在 https://${site_host}${PREFIX}" || bad "$f：带前缀 $n_pre / 共 $n_all"
  fi
done

# ---------------------------------------------------------------------------
echo "== 5. 后台鉴权：/api/admin/* 必须 401（DEV_AUTH 后门已摘）=="
for p in /api/admin/sources /api/admin/runs /api/admin/monitor/events; do
  c=$(status_of "$BASE$p")
  if [[ "$c" == "401" || "$c" == "403" ]]; then ok "$p -> $c"
  # /api/admin/monitor/* is an AI-only module: with industry/features.ts codexResetMonitor off the routes
  # are never registered (apps/api/src/routes/admin.ts:99-103), so 404 is that module's own gate, not a
  # routing failure. The two always-registered paths above still have to answer 401.
  elif [[ "$p" == "/api/admin/monitor/events" && "$c" == "404" ]]; then note "$p -> 404（codexResetMonitor 关闭，路由未注册，与 api 的 registerLeaderboard 那一道同一开关：apps/api/src/routes/admin.ts 的 if (FEATURES.codexResetMonitor) 与 apps/api/src/app.ts 的 if (FEATURES.leaderboard)）"
  else bad "$p -> $c（期望 401/403；404 也可能是剥前缀路由问题）"; fi
done

# ---------------------------------------------------------------------------
echo "== 6. MCP：initialize 不得 421（host 锁只比 hostname：apps/api/src/routes/mcp.ts 的 SITE_HOST / ALLOWED_HOSTS，421 在 ALLOWED_HOSTS.has(host) 那一行）=="
mcp_http=$(curl -s -o /tmp/geohot_mcp.$$ -w '%{http_code}' -X POST \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2025-06-18' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"verify","version":"1"}}}' \
  --max-time 30 "$BASE/api/mcp")
body_head=$(head -c 160 /tmp/geohot_mcp.$$ 2>/dev/null); rm -f /tmp/geohot_mcp.$$
if [[ "$mcp_http" == "421" ]]; then bad "MCP 421 misdirected（X-Forwarded-Host/Host 传递有误？见 nginx 片段 proxy_set_header Host）"
elif [[ "$mcp_http" == "200" || "$mcp_http" == "206" ]]; then ok "MCP initialize -> $mcp_http: ${body_head:0:120}"
else bad "MCP initialize -> $mcp_http: $body_head"; fi
# DELETE 会话与 OPTIONS 预检在方法集里（mcp.ts:293-299），PUT 应 405。
# Origin 取自 $BASE（第 23 行的 $ORIGIN），不写死部署者的域名：换域名迁移时这一行如果钉死旧域名，
# CORS 预检会因为 Origin 与站点不匹配而回 403，把一次正确的部署判成红的。
c=$(curl -s -o /dev/null -w '%{http_code}' -X OPTIONS -H "Origin: $ORIGIN" --max-time 15 "$BASE/api/mcp")
[[ "$c" == "204" ]] && ok "MCP OPTIONS -> 204" || bad "MCP OPTIONS -> $c（期望 204，mcp.ts:298）"
c=$(curl -s -o /dev/null -w '%{http_code}' -X PUT --max-time 15 "$BASE/api/mcp")
[[ "$c" == "405" ]] && ok "MCP PUT -> 405" || bad "MCP PUT -> $c（期望 405，mcp.ts:300-305）"

# ---------------------------------------------------------------------------
echo "== 7. 内容面：日报、热榜、快照计数 =="
# 上线当天后两项**本来就该是空的**，把它们算成红会把一次正确的部署判成失败：
#   · reports.daily 的档期是 0 8 * * *（Asia/Shanghai，见 apps/worker/src/schedules.ts 的 SCHEDULES 表）。
#     DEPLOYMENT.md「还没做的」第一条记的就是这个：worker 在 16:17 才起，当天 08:00 那一档已经过了。
#   · 热榜要的是被归进同一事件的多条材料；新库里未筛选的默认 UNRELATED（README-deploy.md 第 0 节决定 1）。
# 只有"这台机器已经跑过了它上线之后的第一个 08:00"，空日报才是真故障。判断要知道上线时刻，
# 而那件事 HTTP 面查不到 —— 所以由 GEOHOT_DEPLOYED_AT 显式给（date -d 认的任意写法，如 2026-10-02）。
# 没给就退回 note 并说清"不是不查，是查不到"，不假装知道。
content_expected=0
if [[ -z "${GEOHOT_DEPLOYED_AT:-}" ]]; then
  content_reason="没有 GEOHOT_DEPLOYED_AT —— 无法判断上线后的第一个 08:00 档期到没到，这项只记 note。要它变成硬断言：GEOHOT_DEPLOYED_AT=2026-10-01 bash verify-deploy.sh"
else
  deployed_epoch="$(date -d "$GEOHOT_DEPLOYED_AT" +%s 2>/dev/null || true)"
  bj_hour="$(TZ=Asia/Shanghai date +%-H 2>/dev/null || true)"
  today_eight="$(TZ=Asia/Shanghai date -d "today 08:00" +%s 2>/dev/null || true)"
  if [[ ! "$deployed_epoch" =~ ^[0-9]+$ ]]; then
    content_reason="GEOHOT_DEPLOYED_AT='$GEOHOT_DEPLOYED_AT' 本机 date 解析不了，这项只记 note"
  elif [[ ! "$bj_hour" =~ ^[0-9]+$ || ! "$today_eight" =~ ^[0-9]+$ ]]; then
    content_reason="算不出北京时间的 08:00 边界（date 不支持 TZ=/-d？），这项只记 note"
  else
    # 最近一个**已经过去**的北京 08:00：现在不到 8 点就是昨天那一档，否则就是今天这一档。
    if (( 10#$bj_hour < 8 )); then cutoff=$(( today_eight - 86400 )); else cutoff=$today_eight; fi
    cutoff_h="$(TZ=Asia/Shanghai date -d "@$cutoff" +'%F %H:%M' 2>/dev/null || echo '?')"
    if (( deployed_epoch <= cutoff )); then
      content_expected=1
      content_reason="上线于 $GEOHOT_DEPLOYED_AT，最近一档 $cutoff_h 已经过去 → 空日报/空热榜算硬失败"
    else
      content_reason="上线于 $GEOHOT_DEPLOYED_AT，最近一档 $cutoff_h 早于上线时刻 → 还没有 08:00 跑过，只记 note"
    fi
  fi
fi
snap=$(curl -s -A "$UA" --max-time 30 "$BASE/api/v1/selected/snapshot")
cnt=$(echo "$snap" | grep -Eo '"count":[0-9]+' | head -1 | tr -dc 0-9)
# 这一项**不**跟着放宽：selected 是 seed:curated 当场灌进去的（bootstrap-server.sh 第 8 节），
# 上线那一刻就该有。它是"管道与语料到底通没通"的那个信号，空了就是真出事。
if [[ -n "${cnt:-}" && "$cnt" -ge 1 ]]; then ok "selected/snapshot count=$cnt"; else bad "selected/snapshot 无 count 或为 0（seed:curated 没进去？bootstrap 第 8 节）: ${snap:0:200}"; fi
# 载荷里的 category 必须落在当前词表内。这一项是照着一个真实的漏检补上的：
# 0040/0041 改词表时只 UPDATE 了 publications，而 v1 同步接口读的是 selected_ledger.payload
# 里写入时物化下来的那份拷贝（publish.ts 的 v1Payload + appendLedger）。于是网页全对、
# 公开 API 连着两天对外发已删除的分类 key，直到 2026-10-04 手工 curl 快照才发现。
# 判据不写死 key 表：从部署目录的 industry/taxonomy.ts 现读，词表再改也不会漏。
if [[ -f "$APP_ROOT/industry/taxonomy.ts" ]]; then
  cats=$(grep -oE '\{ key: "[a-z-]+"' "$APP_ROOT/industry/taxonomy.ts" | sed -E 's/.*"([a-z-]+)"/\1/' | sort -u | tr '\n' ' ')
  if [[ -n "$cats" ]]; then
    # 快照里每个 "category":"…" 的值都要在词表内；null 是允许的（未分类）。
    bad_cats=$(echo "$snap" | grep -oE '"category":[[:space:]]*"[a-z-]+"' | sed -E 's/.*"([a-z-]+)"$/\1/' | sort -u | grep -vxF -f <(printf '%s\n' $cats) || true)
    if [[ -z "$bad_cats" ]]; then
      ok "selected/snapshot 的分类都在词表内（$(echo $cats | wc -w) 个 key）"
    else
      # 这是硬失败：机器可读出口发着词表里不存在的分类，客户端只能照单全收。
      bad "selected/snapshot 里有词表外的分类：$(echo $bad_cats | tr '\n' ' ')——0040/0041 那类改词表的迁移漏了 selected_ledger.payload（补法见 0043 的注释）"
    fi
  fi
fi
if [[ "$content_expected" == "1" ]]; then content_check=bad; else content_check=note; fi
note "$content_reason"
daily=$(curl -s -A "$UA" --max-time 30 "$BASE/api/v1/dailies/latest")
if echo "$daily" | grep -Eq '"sections":\s*\[\s*\{'; then
  ok "最新日报含非空 sections（/api/v1/dailies/latest，v1.ts:105）"
else
  $content_check "日报为空/缺 sections（reports.daily 的 08:00 档期没跑，或语料没进窗口？schedules.ts 的 reports.daily 那一行）: ${daily:0:200}"
fi
hot=$(curl -s -A "$UA" --max-time 30 "$BASE/api/v1/hot-topics")
if echo "$hot" | grep -Eq '"items":\s*\[\s*\{'; then
  ok "热榜非空（/api/v1/hot-topics，v1.ts:80）"
else
  $content_check "热榜为空（新料默认 UNRELATED，要 fixture 判断覆盖 —— README-deploy.md 第 0 节决定 1 与故障表那一行）: ${hot:0:200}"
fi
[[ "$content_check" == "note" ]] && note "上面两项按 note 处理；确认已过第一个 08:00 还空着，就带 GEOHOT_DEPLOYED_AT=<上线日> 重跑，它们会变成硬失败"

# ---------------------------------------------------------------------------
echo "== 8. 仓库自带冒烟（只读，15 页 + 15 机器出口，scripts/smoke.ts:12 含 /api/health）=="
# 冒烟要连开 15 个 SSR 页面，这台 891 MB 的机器上没有余量：2026-10-15 那次 verify-deploy
# 与档案进口撞在一起，swap 冲到 900 MB、load 13.6，读者端首页 503 了十来分钟。
# 闸门跑的时候把档案定时器暂时按住，跑完原样还回去——它本来就是 15 分钟一轮，等得起。
timer_was_active=0
if command -v systemctl >/dev/null 2>&1 && [[ "$(systemctl is-active geohot-archive.timer 2>/dev/null)" == "active" ]]; then
  timer_was_active=1
  systemctl stop geohot-archive.timer && note "冒烟期间暂停 geohot-archive.timer（跑完自动恢复）"
fi
if command -v node >/dev/null 2>&1 && [[ -f "$APP_ROOT/scripts/smoke.ts" ]]; then
  # 重启之后的头几十秒里，web 的代理还没接上 api，smoke 会拿回 HTML 错误页
  # （`reader copy SyntaxError: Unexpected token '<', "<html>"`）。2026-10-12 起这条假红反复出现，
  # 每次都要人隔一分钟手工重跑；部署侧的就绪探测只看了 /api/health 与 /geohot/，管不到被代理的 JSON。
  # 所以这里自己重试：最多 3 次、每次间隔 20 秒，第一次就过则不打扰任何人。
  smoke_ok=0
  for attempt in 1 2 3; do
    if (cd "$APP_ROOT" && node scripts/smoke.ts --base "$BASE"); then smoke_ok=1; break; fi
    if (( attempt < 3 )); then
      echo "  … smoke 第 $attempt 次没过，等 20 秒再来（重启窗口内的代理/SSR 还在起）"
      sleep 20
    fi
  done
  if (( smoke_ok )); then
    if (( attempt > 1 )); then ok "smoke.ts 全绿（第 $attempt 次，重启窗口后重试成功）"; else ok "smoke.ts 全绿"; fi
  else
    bad "smoke.ts 有失败项（3 次都失败，见上方输出）"
  fi
else
  note "跳过：本机没有 node 或缺 $APP_ROOT/scripts/smoke.ts（在服务器上跑才有效）"
fi
if [[ "$timer_was_active" == "1" ]]; then
  systemctl start geohot-archive.timer && note "geohot-archive.timer 已恢复：$(systemctl is-active geohot-archive.timer)"
fi

# ---------------------------------------------------------------------------
echo "== 9. 配置漂移（这台机器跑的单元与外部文件，是不是仓库 HEAD 那份能说清楚的）=="
# 这条闸门是恢复演练教出来的：单元里多一行少一行不会让任何测试变红，只会让照仓库恢复出来的
# 新机器安静地少一扇门（本轮抓到过 CN 桥缺 WORKBUDDY_VARIANT / BRIDGE_PORT 那一例）。
# 三条判读口径都是评审挑出来的，别再放松：
#   · 装不上脚本 = 坏了，不是"跳过"（install-units.sh 对同一种情况就是硬失败）；
#   · 绿灯必须真读到一行 RESULT，空输出不算通过（0 字节的脚本 bash 起来也是 rc=0）；
#   · 应用根要显式传给子进程，否则它会去核对默认的 /opt/geohot/app，而不是本机这个。
# 要 root：非 root 时它读不到 0600 的 .env，现在会老实报 DRIFT（上一版那里报的是"键名都有模板位"）。
if [[ ! -f "$HERE/verify-config-drift.sh" ]]; then
  bad "缺 $HERE/verify-config-drift.sh —— 这一轮的漂移闸门没了，不能算验收通过"
else
  drift_out=$(GEOHOT_APP_ROOT="$APP_ROOT" bash "$HERE/verify-config-drift.sh" 2>&1); drift_rc=$?
  verdict=$(printf '%s\n' "$drift_out" | grep '^RESULT:' | head -1)
  if [[ "$drift_rc" != "0" && "$drift_rc" != "1" ]]; then
    bad "漂移核对跑不起来（rc=$drift_rc）：$(printf '%s\n' "$drift_out" | tail -2 | tr '\n' ' ')"
  elif [[ -z "$verdict" ]]; then
    bad "漂移核对没给出 RESULT 行（rc=$drift_rc）——没读到结论就不能算通过"
  elif [[ "$drift_rc" == "0" ]]; then
    if printf '%s\n' "$drift_out" | grep -q '^DRIFT:'; then
      bad "rc=0 却打了 DRIFT 行——判据与结论对不上，当漂移处理："
      printf '%s\n' "$drift_out" | grep '^DRIFT:' | sed 's/^/    /'
    else
      ok "$verdict"
    fi
  else
    printf '%s\n' "$drift_out" | grep -E '^(DRIFT:|RESULT:)' | sed 's/^/    /'
    bad "配置有漂移（上面 DRIFT 行）——这台机器和仓库 HEAD 不一致，恢复出来不会是同一台"
  fi
fi

# ---------------------------------------------------------------------------
echo
if [[ "$FAILS" -gt 0 ]]; then
  echo "RESULT: FAIL（$FAILS 项）"
  printf '  - %s\n' "${FAIL_LIST[@]}"
  exit 1
fi
echo "RESULT: ALL CHECKS PASSED"
