// Pure state for the admin endless-scroll lists. The route component is NOT remounted when a tab,
// filter or reader changes (React Router keeps it mounted and only hands it new loaderData/search),
// so the hook must reset from the new loader page and ignore responses from the source it left.
// Keeping these transitions outside React makes tab switch / reader switch / page append testable.
export interface AdminPage<T> {
  page: number;
  rows: T[];
  hasMore: boolean;
}

export interface InfiniteState<T> {
  path: string;
  query: string;
  /** The loader page this list belongs to; a new loaderData object is a new source. */
  first: AdminPage<T>;
  rows: T[];
  page: number;
  hasMore: boolean;
  loading: boolean;
  error: string | null;
}

export type InfiniteAction<T> =
  | { type: "start"; path: string; query: string; first: AdminPage<T> }
  | { type: "append"; path: string; query: string; first: AdminPage<T>; body: AdminPage<T> }
  | { type: "fail"; path: string; query: string; first: AdminPage<T>; error: string };

export function initialInfiniteState<T>(path: string, first: AdminPage<T>, query: string): InfiniteState<T> {
  return { path, query, first, rows: first.rows, page: first.page, hasMore: first.hasMore, loading: false, error: null };
}

export function sameInfiniteSource<T>(state: InfiniteState<T>, path: string, first: AdminPage<T>, query: string): boolean {
  return state.path === path && state.query === query && state.first === first;
}

/** Follow the current route state: a changed path (another reader), query (tab/filter) or loader page resets to page 1. */
export function syncInfiniteState<T>(state: InfiniteState<T>, path: string, first: AdminPage<T>, query: string): InfiniteState<T> {
  return sameInfiniteSource(state, path, first, query) ? state : initialInfiniteState(path, first, query);
}

export function infiniteReducer<T>(state: InfiniteState<T>, action: InfiniteAction<T>): InfiniteState<T> {
  // A next-page response from a tab/filter/reader the user already left must not append its rows
  // to the new list or mark it loading/failed.
  if (!sameInfiniteSource(state, action.path, action.first, action.query)) return state;
  switch (action.type) {
    case "start":
      return { ...state, loading: true, error: null };
    case "append":
      return { ...state, rows: [...state.rows, ...action.body.rows], page: action.body.page, hasMore: action.body.hasMore, loading: false, error: null };
    case "fail":
      return { ...state, loading: false, error: action.error };
  }
}
