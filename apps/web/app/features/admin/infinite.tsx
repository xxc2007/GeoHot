// 后台列表的「一直往下拉」：站长 2026-11-14 的原话是「把所有需要按一下下一页的设计全部升级为
// 可以一直下拉的设计」。三个后台列表（审计、反馈、信源）都长成 `{page, rows, hasMore}` 这一副样子，
// 所以这里只写一次：SSR 交出第一页，滚到底再由浏览器去要下一页，追加到同一个列表上。
//
// 用 `appPath()` 拼地址，部署在 `/geohot` 前缀下时也不会指错（同源请求会自动带上会话 cookie）。
// 2026-12-28：筛选标签（读者详情的收藏/已读/浏览、反馈状态、信源健康度）与读者切换都只改
// loaderData/search，不会重挂载路由组件——状态必须跟着来源走，否则会拿旧的行渲染新标签。
import { useCallback, useEffect, useRef, useState } from "react";
import { appPath } from "../../lib/public-path";
import {
  infiniteReducer,
  initialInfiniteState,
  syncInfiniteState,
  type AdminPage,
  type InfiniteAction,
  type InfiniteState,
} from "./infinite-state";

export type { AdminPage } from "./infinite-state";

export function useInfiniteRows<T>(path: string, first: AdminPage<T>, query: string) {
  const [stored, setStored] = useState<InfiniteState<T>>(() => initialInfiniteState(path, first, query));
  // Adjust state during render (React's "state derived from props" pattern) and use the adjusted
  // value in this same render: when the tab/reader/query changes, the new tab must never render a
  // row from the previous source.
  const state = syncInfiniteState(stored, path, first, query);
  if (state !== stored) setStored(state);

  const busy = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  // Leaving a source aborts its in-flight next page. A response that still arrives carries the old
  // `first` object, so the reducer ignores it instead of appending stale rows to the new list.
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
      busy.current = false;
    };
  }, [path, first, query]);

  const loadMore = useCallback(() => {
    if (busy.current || state.loading || !state.hasMore) return;
    busy.current = true;
    const request = { path, query, first };
    setStored((prev) => infiniteReducer(syncInfiniteState(prev, path, first, query), { type: "start", ...request }));
    const controller = new AbortController();
    abortRef.current?.abort();
    abortRef.current = controller;
    const timer = setTimeout(() => controller.abort(), 20_000);
    const params = new URLSearchParams(query);
    params.set("page", String(state.page + 1));
    fetch(appPath(`${path}?${params}`), { headers: { accept: "application/json" }, signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<AdminPage<T>>;
      })
      .then((body) => {
        const action: InfiniteAction<T> = { type: "append", ...request, body };
        setStored((prev) => infiniteReducer(prev, action));
      })
      .catch((cause: unknown) => {
        const action: InfiniteAction<T> = { type: "fail", ...request, error: cause instanceof Error ? cause.message : "读取失败" };
        setStored((prev) => infiniteReducer(prev, action));
      })
      .finally(() => {
        clearTimeout(timer);
        if (abortRef.current === controller) {
          abortRef.current = null;
          busy.current = false;
        }
      });
  }, [path, query, first, state.loading, state.hasMore, state.page]);

  return { rows: state.rows, page: state.page, hasMore: state.hasMore, loading: state.loading, error: state.error, loadMore };
}

/**
 * 滚到底自动续读的那一条。`rootMargin` 提前 600px 触发，读者还没看到底就已经在取了；
 * 取失败时给一颗「再试一次」，不做无限重试（后台每次请求都要过会话与审计）。
 */
export function LoadMore({
  hasMore,
  loading,
  error,
  onLoad,
  empty,
}: {
  hasMore: boolean;
  loading: boolean;
  error: string | null;
  onLoad: () => void;
  empty?: string;
}) {
  const sentinel = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const node = sentinel.current;
    if (!node || !hasMore || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onLoad();
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, onLoad]);

  if (!hasMore && !loading && !error) {
    return empty ? <p className="mt-4 text-center text-[12.5px] text-ink-3">{empty}</p> : null;
  }

  return (
    <div ref={sentinel} className="mt-4 flex flex-col items-center gap-2 text-[13px] text-ink-3" aria-live="polite">
      {error ? (
        <>
          <span>这一页没读到（{error}）</span>
          <button type="button" onClick={onLoad} className="rounded-control px-3 py-1 ring-1 ring-line hover:text-ink">
            再试一次
          </button>
        </>
      ) : (
        <span>{loading ? "正在往下取…" : "继续向下滚动"}</span>
      )}
    </div>
  );
}
