import { SITE } from "@aihot/industry/site";
import { useState } from "react";
import type { Route } from "./+types/settings";
import { adminGet } from "../../lib/admin.server";
import { useAdminAction } from "../../features/admin/action";
import { bj, num } from "../../features/admin/format";
import { AdminPage, Button, Card, Input, ReasonDialog, Stat } from "../../features/admin/ui";

interface Settings {
  budgets: Array<{ service: string; per_minute: number; per_hour: number; per_day: number; note: string | null; updated_at: string; used_day: number; used_hour: number }>;
}

export async function loader({ request }: Route.LoaderArgs) {
  return adminGet<Settings>(request, "/api/admin/settings");
}

export const meta: Route.MetaFunction = () => [{ title: `设置 · ${SITE.name} 后台` }];

const FIELDS = [
  { key: "perMinute" as const, label: "每分钟" },
  { key: "perHour" as const, label: "每小时" },
  { key: "perDay" as const, label: "每天" },
];

function BudgetEditor({ b }: { b: Settings["budgets"][number] }) {
  const { run, pending } = useAdminAction();
  const [v, setV] = useState({ perMinute: b.per_minute, perHour: b.per_hour, perDay: b.per_day });
  const [open, setOpen] = useState(false);
  const changed = v.perMinute !== b.per_minute || v.perHour !== b.per_hour || v.perDay !== b.per_day;
  const pct = b.per_day > 0 ? Math.min(100, Math.round((b.used_day / b.per_day) * 100)) : 0;
  return (
    <li className="px-4 py-4 sm:px-5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="mono text-[13px] font-semibold text-ink">{b.service}</span>
            {b.note && <span className="text-[12px] text-ink-4">{b.note}</span>}
          </div>
          <p className="mt-0.5 text-[11.5px] text-ink-4">最近修改 {bj(b.updated_at, true)}</p>
        </div>
        <div className="num flex items-center gap-4 text-[12px] text-ink-3">
          <span>1 小时 <span className="font-medium text-ink-2">{num(b.used_hour)}</span></span>
          <span>24 小时 <span className="font-medium text-ink-2">{num(b.used_day)}</span></span>
        </div>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-[repeat(3,minmax(0,1fr))_auto] sm:items-end">
        {FIELDS.map((f) => (
          <label key={f.key} className="block">
            <span className="mb-1 block text-[11.5px] text-ink-4">{f.label}</span>
            <Input
              type="number"
              min={0}
              inputMode="numeric"
              value={v[f.key]}
              onChange={(e) => setV({ ...v, [f.key]: Math.max(0, Math.floor(Number(e.target.value) || 0)) })}
              className="text-right"
            />
          </label>
        ))}
        <div className="col-span-2 flex sm:col-span-1 sm:self-end">
          <Button size="sm" tone="primary" disabled={!changed} onClick={() => setOpen(true)}>保存</Button>
        </div>
      </div>
      <div className="mt-2.5 flex items-center gap-2">
        <div className="h-1 flex-1 overflow-hidden rounded-full bg-bg-sunk" aria-hidden="true">
          <div className="h-full rounded-full bg-accent/60" style={{ width: `${pct}%` }} />
        </div>
        <span className="num text-[11px] text-ink-4">今日 {pct}%</span>
      </div>
      <ReasonDialog
        open={open}
        title={`调整 ${b.service} 的请求上限`}
        description="上限是付费请求的熔断：超过后请求暂停并按窗口重试。填 0 表示立即停用这个服务。"
        confirmLabel="保存"
        busy={pending === "budget"}
        onClose={() => setOpen(false)}
        onSubmit={async (reason) => (await run("PUT", `/api/admin/budgets/${encodeURIComponent(b.service)}`, { ...v, reason }, { label: "budget", success: "上限已更新" })) !== null}
      />
    </li>
  );
}

export default function SettingsAdmin({ loaderData: s }: Route.ComponentProps) {
  const usedHour = s.budgets.reduce((sum, b) => sum + b.used_hour, 0);
  const usedDay = s.budgets.reduce((sum, b) => sum + b.used_day, 0);
  const latest = s.budgets.reduce<string | null>((acc, b) => (!acc || b.updated_at > acc ? b.updated_at : acc), null);
  return (
    <AdminPage title="设置" subtitle="不改代码就能调整的运营参数。每次修改都需要填写原因，并写入审计记录。">
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="受控服务" value={s.budgets.length} hint="付费请求按服务分别限额" />
        <Stat label="近 1 小时用量" value={num(usedHour)} hint={`近 24 小时 ${num(usedDay)}`} />
        <Stat label="最近修改" value={latest ? bj(latest, true) : "—"} hint="全部改动可在审计中回看" />
      </div>

      <Card title="付费请求上限" right={<span>超出后请求暂停，按窗口自动重试</span>} pad={false}>
        <ul className="divide-y divide-line-soft">
          {s.budgets.map((b) => <BudgetEditor key={`${b.service}-${b.updated_at}`} b={b} />)}
        </ul>
        {s.budgets.length === 0 && <p className="px-5 py-6 text-[13px] text-ink-4">还没有配置受控服务。</p>}
      </Card>

      <Card title="这些上限怎么生效">
        <div className="grid gap-3 text-[12.5px] leading-relaxed text-ink-3 sm:grid-cols-3">
          <p><span className="font-medium text-ink-2">每分钟</span><br />短时突发保护，避免一次任务把并发打满。</p>
          <p><span className="font-medium text-ink-2">每小时 / 每天</span><br />控制付费调用的总花费；填 0 表示立即停用该服务。</p>
          <p><span className="font-medium text-ink-2">保存</span><br />需要填写原因；保存后立即生效，旧值会留在审计里。</p>
        </div>
      </Card>
    </AdminPage>
  );
}
