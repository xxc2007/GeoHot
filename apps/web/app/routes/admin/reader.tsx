// One reader, item level, read-only: the saved list, the read list and the browsing history the
// signed-in browser reported. Titles for saved rows come from the stored document; read and history
// rows take theirs from the publication, so a taken-down item keeps its row without a title. Newest
// first, one tab at a time, endless scroll — the same shape as the other admin lists.
import { SITE } from "@aihot/industry/site";
import { Link, useSearchParams } from "react-router";
import type { Route } from "./+types/reader";
import { adminGet } from "../../lib/admin.server";
import { bj } from "../../features/admin/format";
import { ReaderAvatar } from "../../components/ui/ReaderAvatar";
import { AdminPage, Badge, Card, Empty, FilterChips, Stat, Time } from "../../features/admin/ui";
import { LoadMore, useInfiniteRows } from "../../features/admin/infinite";

interface Profile {
  id: string;
  email: string;
  nickname: string | null;
  avatar: string | null;
  created_at: string;
  last_login_at: string | null;
  revision: number;
  bytes: number;
  synced_at: string | null;
  sessions: number;
}

interface StarRow {
  id: string;
  title: string | null;
  source_name: string | null;
  saved_at: string | null;
  published_at: string | null;
  score: number | null;
  ai_selected: boolean;
}

interface ReadRow {
  id: string;
  at: number | null;
  title: string | null;
  source_name: string | null;
}

interface HistoryRow {
  id: string;
  first_opened_at: string | null;
  last_opened_at: string | null;
  visits: number;
  title: string | null;
  source_name: string | null;
}

type Row = StarRow | ReadRow | HistoryRow;
type Tab = "stars" | "read" | "history";

interface Data {
  profile: Profile;
  counts: { stars: number; read: number; history: number };
  tab: Tab;
  page: number;
  rows: Row[];
  hasMore: boolean;
}

export async function loader({ request, params }: Route.LoaderArgs) {
  return adminGet<Data>(request, `/api/admin/readers/${encodeURIComponent(params.id)}${new URL(request.url).search}`);
}

export const meta: Route.MetaFunction = ({ loaderData }) => [
  { title: `${loaderData?.profile.nickname || loaderData?.profile.email || "读者"} · ${SITE.name} 后台` },
];

function titleOf(row: Row): string {
  return row.title || "（条目标题已不可读）";
}

function ItemLine({ row, extra }: { row: Row; extra: React.ReactNode }) {
  return (
    <li className="flex flex-wrap items-start gap-3 px-4 py-3 sm:px-5">
      <div className="min-w-0 flex-1">
        <Link to={`/admin/content/${encodeURIComponent(row.id)}`} className="block text-[13.5px] font-medium leading-snug text-ink hover:text-accent">
          {titleOf(row)}
        </Link>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-4">
          {row.source_name && <span className="max-w-[16rem] truncate">{row.source_name}</span>}
          {row.source_name && <span aria-hidden="true">·</span>}
          <code className="font-mono text-[11.5px]">{row.id}</code>
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2 text-[12px] text-ink-3">{extra}</div>
    </li>
  );
}

/** A stored millisecond stamp (read rows) as Beijing wall-clock text; anything else is a dash. */
function stamp(ms: unknown): string {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "—";
  return bj(new Date(ms).toISOString());
}

export default function ReaderAdmin({ loaderData }: Route.ComponentProps) {
  const { profile, counts } = loaderData;
  const [sp] = useSearchParams();
  const tab = loaderData.tab;
  const query = new URLSearchParams(sp);
  query.delete("page");
  const { rows, hasMore, loading, error, loadMore } = useInfiniteRows<Row>(
    `/api/admin/readers/${encodeURIComponent(profile.id)}`,
    loaderData,
    query.toString(),
  );
  const name = profile.nickname || profile.email;
  return (
    <AdminPage
      title={
        <span className="flex items-center gap-3">
          <ReaderAvatar value={profile.avatar} name={name} className="size-9" />
          {name}
        </span>
      }
      subtitle={
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {profile.nickname && <span>{profile.email}</span>}
          <span>注册 <Time at={profile.created_at} /></span>
          <span aria-hidden="true">·</span>
          <span title={profile.last_login_at ? `北京时间 ${bj(profile.last_login_at, true)}` : "从未登录"}>
            {profile.last_login_at ? <>最近登录 <Time at={profile.last_login_at} /></> : "从未登录"}
          </span>
          <span aria-hidden="true">·</span>
          <span>同步文档 {Math.round(profile.bytes / 1024)} KB · v{profile.revision}</span>
          {profile.sessions > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span>{profile.sessions} 个未过期会话</span>
            </>
          )}
        </span>
      }
      actions={<Link to="/admin/readers" className="text-[12.5px] text-ink-3 hover:text-ink">← 返回读者列表</Link>}
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="收藏" value={counts.stars} hint="云端保存的条目" />
        <Stat label="已读" value={counts.read} hint="标记过已读的条目" />
        <Stat label="浏览记录" value={counts.history} hint="登录后上报的条目（保留 90 天）" />
      </div>
      <Card
        title="条目清单"
        right={<Badge tone="muted">只读</Badge>}
        pad={false}
      >
        <div className="border-b border-line px-4 py-3 sm:px-5">
          <FilterChips
            param="tab"
            options={[
              { value: "", label: "收藏", count: counts.stars },
              { value: "read", label: "已读", count: counts.read },
              { value: "history", label: "浏览", count: counts.history },
            ]}
          />
        </div>
        {rows.length ? (
          <ul className="divide-y divide-line-soft">
            {rows.map((row) =>
              tab === "stars" ? (
                <ItemLine
                  key={row.id}
                  row={row}
                  extra={
                    <>
                      {(row as StarRow).score !== null && <span className="num">{Number((row as StarRow).score).toFixed(0)}</span>}
                      <span>收藏 {bj((row as StarRow).saved_at)}</span>
                    </>
                  }
                />
              ) : tab === "read" ? (
                <ItemLine key={`${tab}:${row.id}`} row={row} extra={<span>已读 {stamp((row as ReadRow).at)}</span>} />
              ) : (
                <ItemLine
                  key={row.id}
                  row={row}
                  extra={
                    <>
                      <span>{((row as HistoryRow).visits ?? 1) > 1 ? `看过 ${(row as HistoryRow).visits} 次` : "1 次"}</span>
                      <span title={bj((row as HistoryRow).first_opened_at, true)}>最近 {bj((row as HistoryRow).last_opened_at)}</span>
                    </>
                  }
                />
              ),
            )}
          </ul>
        ) : (
          <div className="px-4 py-6 sm:px-5">
            <Empty>{tab === "stars" ? "这个账号还没有收藏" : tab === "read" ? "这个账号还没有已读记录" : "这个账号还没有浏览记录"}</Empty>
          </div>
        )}
      </Card>
      <LoadMore hasMore={hasMore} loading={loading} error={error} onLoad={loadMore} empty="没有更多了" />
    </AdminPage>
  );
}
