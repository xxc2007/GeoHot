// Reader list for the operator: who has an optional account, how much they sync and when they
// were last here. Each row opens that account's item-level lists (`admin/reader.tsx`) — saved,
// read and reported browsing history, read-only. Anonymous readers produce none of these rows.
import { SITE } from "@aihot/industry/site";
import { Form, Link, useSearchParams } from "react-router";
import type { Route } from "./+types/readers";
import { adminGet } from "../../lib/admin.server";
import { bj } from "../../features/admin/format";
import { ReaderAvatar } from "../../components/ui/ReaderAvatar";
import { AdminPage, Card, Empty, Input, Stat, Time } from "../../features/admin/ui";
import { LoadMore, useInfiniteRows } from "../../features/admin/infinite";

interface Reader {
  id: string;
  email: string;
  nickname: string | null;
  avatar: string | null;
  created_at: string;
  last_login_at: string | null;
  revision: number;
  bytes: number;
  synced_at: string | null;
  stars: number;
  read: number;
  sessions: number;
}

interface Data {
  page: number;
  rows: Reader[];
  hasMore: boolean;
  summary: { accounts: number; signed_in: number; with_data: number };
}

export async function loader({ request }: Route.LoaderArgs) {
  return adminGet<Data>(request, `/api/admin/readers${new URL(request.url).search}`);
}

export const meta: Route.MetaFunction = () => [{ title: `读者 · ${SITE.name} 后台` }];

function ReaderRow({ r }: { r: Reader }) {
  const name = r.nickname || r.email;
  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3.5 sm:px-5 transition-colors hover:bg-bg-sunk/60">
      <ReaderAvatar value={r.avatar} name={name} className="size-9" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[14px] font-medium text-ink">
          <Link to={`/admin/readers/${encodeURIComponent(r.id)}`} className="hover:text-accent">{name}</Link>
          {r.nickname && <span className="ml-2 text-[12.5px] font-normal text-ink-4">{r.email}</span>}
        </p>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-4">
          <span>注册 <Time at={r.created_at} /></span>
          <span aria-hidden="true">·</span>
          <span title={r.last_login_at ? `北京时间 ${bj(r.last_login_at, true)}` : "从未登录"}>
            {r.last_login_at ? <>最近登录 <Time at={r.last_login_at} /></> : "从未登录"}
          </span>
          {r.synced_at && (
            <>
              <span aria-hidden="true">·</span>
              <span>同步于 <Time at={r.synced_at} /></span>
            </>
          )}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-3 text-[12px] text-ink-3">
        <span className="num" title="云端收藏条数（不含已删除）">收藏 {r.stars}</span>
        <span className="num" title="云端已读条数">已读 {r.read}</span>
        <span className="num text-ink-4" title="同步文档大小 / 版本">{Math.round(r.bytes / 1024)} KB · v{r.revision}</span>
        {r.sessions > 0 && <span className="num text-ink-4" title="未过期的登录会话">会话 {r.sessions}</span>}
      </div>
    </li>
  );
}

export default function ReadersAdmin({ loaderData }: Route.ComponentProps) {
  const { summary } = loaderData;
  const [sp] = useSearchParams();
  const { rows, hasMore, loading, error, loadMore } = useInfiniteRows<Reader>("/api/admin/readers", loaderData, sp.toString());
  return (
    <AdminPage
      title="读者"
      subtitle="可选读者账号与同步情况。点开一个账号可以看到它的收藏、已读与浏览清单；这些数据只在管理员后台只读展示，匿名读者不会产生任何这类记录。"
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="读者账号" value={summary.accounts} hint="注册过的邮箱账号" />
        <Stat label="登录过" value={summary.signed_in} hint="至少完成一次验证码登录" tone="ok" />
        <Stat label="有同步数据" value={summary.with_data} hint="云端有一份同步文档" />
      </div>
      <Card
        title="账号列表"
        right={
          <Form method="get" className="w-full max-w-xs">
            <Input name="q" defaultValue={sp.get("q") ?? ""} placeholder="搜索邮箱" aria-label="搜索读者邮箱" />
          </Form>
        }
        pad={false}
      >
        {rows.length ? (
          <ul className="divide-y divide-line-soft">
            {rows.map((r) => <ReaderRow key={r.id} r={r} />)}
          </ul>
        ) : (
          <div className="px-4 py-6 sm:px-5"><Empty>还没有读者账号</Empty></div>
        )}
      </Card>
      <LoadMore hasMore={hasMore} loading={loading} error={error} onLoad={loadMore} empty="没有更多了" />
    </AdminPage>
  );
}
