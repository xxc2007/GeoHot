// Behaviour of the admin endless-scroll state machine: the route component stays mounted across
// ?tab= switches and reader changes, so rows/page/loading must reset with the source and in-flight
// page responses from the previous tab/reader must be ignored.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  infiniteReducer,
  initialInfiniteState,
  syncInfiniteState,
  type AdminPage,
} from "../app/features/admin/infinite-state.ts";

interface Row {
  id: string;
}
const page = (p: number, ids: string[], hasMore = false): AdminPage<Row> => ({ page: p, rows: ids.map((id) => ({ id })), hasMore });
const ids = (rows: Row[]) => rows.map((row) => row.id);

test("reader tab switch resets rows/page and ignores the old tab's in-flight response", () => {
  const path = "/api/admin/readers/reader-1";
  const starsFirst = page(1, ["star-1"], true);
  let state = initialInfiniteState(path, starsFirst, "");
  // Scroll the saved list to page 2 first.
  state = infiniteReducer(state, { type: "start", path, query: "", first: starsFirst });
  state = infiniteReducer(state, { type: "append", path, query: "", first: starsFirst, body: page(2, ["star-2"], true) });
  assert.deepEqual(ids(state.rows), ["star-1", "star-2"]);
  assert.equal(state.page, 2);

  // Switch to the read tab: new loader page + new query, same route component.
  const readFirst = page(1, ["read-1"], true);
  const readQuery = "tab=read";
  const switched = syncInfiniteState(state, path, readFirst, readQuery);
  assert.notEqual(switched, state, "a new tab must produce a fresh state");
  assert.deepEqual(ids(switched.rows), ["read-1"], "the read tab must not render saved rows");
  assert.equal(switched.page, 1);
  assert.equal(switched.hasMore, true);
  assert.equal(switched.loading, false);
  assert.equal(switched.error, null);

  // A late page-3 response for the saved tab must be dropped, not appended to the read list.
  const staleAppend = infiniteReducer(switched, {
    type: "append", path, query: "", first: starsFirst, body: page(3, ["star-3"], false),
  });
  assert.equal(staleAppend, switched, "stale response must be a no-op");
  const staleFailure = infiniteReducer(switched, { type: "fail", path, query: "", first: starsFirst, error: "旧标签失败" });
  assert.equal(staleFailure, switched, "stale failure must not mark the new tab failed");
  assert.equal(staleFailure.error, null);

  // Continue loading the read tab itself.
  const loading = infiniteReducer(switched, { type: "start", path, query: readQuery, first: readFirst });
  assert.equal(loading.loading, true);
  const readPage2 = infiniteReducer(loading, { type: "append", path, query: readQuery, first: readFirst, body: page(2, ["read-2"], false) });
  assert.deepEqual(ids(readPage2.rows), ["read-1", "read-2"]);
  assert.equal(readPage2.page, 2);
  assert.equal(readPage2.hasMore, false);
  assert.equal(readPage2.loading, false);
});

test("switching to another reader resets the list under the same tab query", () => {
  const query = "tab=history";
  const firstA = page(1, ["a-1"], true);
  let state = initialInfiniteState("/api/admin/readers/a", firstA, query);
  state = infiniteReducer(state, { type: "start", path: "/api/admin/readers/a", query, first: firstA });
  state = infiniteReducer(state, { type: "append", path: "/api/admin/readers/a", query, first: firstA, body: page(2, ["a-2"], true) });
  assert.equal(state.page, 2);

  const firstB = page(1, ["b-1"], true);
  const switched = syncInfiniteState(state, "/api/admin/readers/b", firstB, query);
  assert.deepEqual(ids(switched.rows), ["b-1"], "reader B must not show reader A's history");
  assert.equal(switched.page, 1);
  assert.equal(switched.hasMore, true);

  const staleAppend = infiniteReducer(switched, {
    type: "append", path: "/api/admin/readers/a", query, first: firstA, body: page(3, ["a-3"], false),
  });
  assert.equal(staleAppend, switched, "late rows from reader A must not land in reader B");

  // Continue loading reader B.
  const loading = infiniteReducer(switched, { type: "start", path: "/api/admin/readers/b", query, first: firstB });
  const page2 = infiniteReducer(loading, { type: "append", path: "/api/admin/readers/b", query, first: firstB, body: page(2, ["b-2"], false) });
  assert.deepEqual(ids(page2.rows), ["b-1", "b-2"]);
  assert.equal(page2.page, 2);
});

test("a fresh loader page resets an errored list and a retry clears the error", () => {
  const path = "/api/admin/readers/reader-1";
  const query = "tab=read";
  const first = page(1, ["read-1"], true);
  let state = initialInfiniteState(path, first, query);
  state = infiniteReducer(state, { type: "fail", path, query, first, error: "HTTP 503" });
  assert.equal(state.error, "HTTP 503");
  assert.equal(state.loading, false);

  const refreshed = page(1, ["read-1", "read-new"], false);
  const resynced = syncInfiniteState(state, path, refreshed, query);
  assert.notEqual(resynced, state);
  assert.deepEqual(ids(resynced.rows), ["read-1", "read-new"]);
  assert.equal(resynced.error, null);
  assert.equal(resynced.hasMore, false);

  // Same source: sync keeps identity so renders do not loop.
  assert.equal(syncInfiniteState(resynced, path, refreshed, query), resynced);

  // Retry clears the previous failure, then appends its page.
  let retry = infiniteReducer(resynced, { type: "start", path, query, first: refreshed });
  assert.equal(retry.error, null);
  assert.equal(retry.loading, true);
  retry = infiniteReducer(retry, { type: "append", path, query, first: refreshed, body: page(2, ["read-2"], false) });
  assert.deepEqual(ids(retry.rows), ["read-1", "read-new", "read-2"]);
  assert.equal(retry.loading, false);
});
