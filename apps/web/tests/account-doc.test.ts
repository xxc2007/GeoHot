// Account merge rules (pure account-doc.ts): entries merge per item, the later change wins, a later
// removal carries a timestamp, cloud-only items survive, and reading the merged document back gives
// ordered local lists. No window/localStorage needed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalDoc, fingerprintOf, fingerprintsOf, fromDocPatch, mergeWithLocal, normalizeDoc } from "../app/lib/account-doc.ts";
import { DEFAULT_AVATAR } from "@aihot/contracts/account";

const savedAt = (day: number) => `2026-12-${String(day).padStart(2, "0")}T00:00:00.000Z`;
const star = (id: string, title: string, day = 1) => ({
  id, title, summary: null, sourceName: "来源", savedAt: savedAt(day), publishedAt: null, score: null, aiSelected: true,
});

test("merge keeps both sides: cloud-only items stay, local items upload, newest entry per id wins", () => {
  const cloud = normalizeDoc({
    v: 1,
    stars: {
      a: { t: 100, v: star("a", "云端旧标题", 1) },
      c: { t: 150, v: star("c", "只在云端", 2) },
    },
    read: {
      r1: { t: 10, v: true },
      r3: { t: 5, v: true },
    },
    prefs: {
      theme: { t: 999, v: "dark" },
      timelineOrder: { t: 999, v: "asc" },
    },
  });
  const local = {
    stars: [star("a", "本机新标题", 1), star("b", "只在本机", 3)],
    read: ["r2", "r1"],
    prefs: { theme: "light" as const, timelineOrder: "desc" as const },
  };
  const stamps = {
    stars: { a: 200, b: 200, c: 300 }, // c removed locally after the cloud copy was saved
    read: { r2: 200 },
    prefs: { theme: 2000, timelineOrder: 2000 },
  };
  const merged = mergeWithLocal(cloud, local, stamps, 10_000);
  assert.ok(merged.stars);
  assert.equal(merged.stars!.a!.v!.title, "本机新标题", "newer local edit wins");
  assert.equal(merged.stars!.a!.t, 200);
  assert.equal(merged.stars!.b!.v!.title, "只在本机", "local-only item is kept");
  assert.equal(merged.stars!.c!.v, null, "newer local removal is kept as a tombstone");
  assert.equal(merged.stars!.c!.t, 300);
  assert.ok(merged.read!.r1 && merged.read!.r2 && merged.read!.r3, "read history is a union");
  assert.equal(merged.prefs!.theme!.v, "light", "newer local preference wins");
  assert.equal(merged.prefs!.timelineOrder!.v, "desc");

  const patch = fromDocPatch(merged);
  assert.deepEqual(patch.stars?.map((s) => s.id), ["b", "a"], "tombstones are dropped, savedAt order kept");
  assert.deepEqual(patch.read, ["r2", "r1", "r3"], "read list ordered by newest mark");
  assert.equal(patch.theme, "light");
  assert.equal(patch.timelineOrder, "desc");
});

test("cloud-only data reaches a fresh device without touching local data", () => {
  const cloud = normalizeDoc({
    v: 1,
    stars: { x: { t: 50, v: star("x", "另一台设备收藏", 4) } },
    read: { r9: { t: 60, v: true } },
    prefs: { theme: { t: 70, v: "dark" } },
  });
  const local = { stars: [], read: [], prefs: { theme: null, timelineOrder: "desc" as const } };
  // Fresh login stamps the local stars/read ids (none here); prefs defaults are not stamped.
  const merged = mergeWithLocal(cloud, local, { stars: {}, read: {}, prefs: {} }, 10_000);
  const patch = fromDocPatch(merged);
  assert.deepEqual(patch.stars?.map((s) => s.id), ["x"]);
  assert.deepEqual(patch.read, ["r9"]);
  assert.equal(patch.theme, "dark");
  assert.equal(patch.timelineOrder, undefined, "no timeline preference in either copy leaves it alone");

  const freshAnonymous = fromDocPatch(mergeWithLocal(normalizeDoc(null), { stars: [star("n", "匿名收藏", 5)], read: ["r8"], prefs: { theme: null, timelineOrder: "desc" } }, { stars: { n: 10_000 }, read: { r8: 10_000 }, prefs: {} }, 10_000));
  assert.deepEqual(freshAnonymous.stars?.map((s) => s.id), ["n"], "first login uploads anonymous local stars");
  assert.deepEqual(freshAnonymous.read, ["r8"]);
});

test("merge is commutative for identical timestamps and tombstones win ties", () => {
  const one = normalizeDoc({ v: 1, stars: { s: { t: 5, v: star("s", "A") } } });
  const two = normalizeDoc({ v: 1, stars: { s: { t: 5, v: star("s", "B") } } });
  const ab = JSON.stringify(mergeWithLocal(one, { stars: [star("s", "B")], read: [], prefs: { theme: null, timelineOrder: "desc" } }, { stars: { s: 5 } }, 100).stars);
  const ba = JSON.stringify(mergeWithLocal(two, { stars: [star("s", "A")], read: [], prefs: { theme: null, timelineOrder: "desc" } }, { stars: { s: 5 } }, 100).stars);
  assert.equal(ab, ba);
  const removalWins = mergeWithLocal(normalizeDoc({ v: 1, stars: { s: { t: 5, v: star("s", "A") } } }), { stars: [], read: [], prefs: { theme: null, timelineOrder: "desc" } }, { stars: { s: 5 } }, 100);
  assert.equal(removalWins.stars!.s!.v, null);
});

test("normalizeDoc drops malformed entries and prototype keys", () => {
  const doc = normalizeDoc(JSON.parse('{"v":1,"stars":{"good":{"t":1,"v":{"id":"good","title":"标题","summary":null,"sourceName":"","savedAt":"2026-12-27T00:00:00.000Z","publishedAt":null,"score":null,"aiSelected":false}},"bad":{"t":-1,"v":null},"__proto__":{"t":1,"v":null}},"read":{"good":{"t":2,"v":true},"bad":{"t":2,"v":"x"}},"prefs":{"theme":{"t":3,"v":"blue"},"timelineOrder":{"t":4,"v":"asc"},"other":{"t":5,"v":"x"}}}'));
  assert.deepEqual(Object.keys(doc.stars!), ["good"]);
  assert.deepEqual(Object.keys(doc.read!), ["good"]);
  assert.deepEqual(Object.keys(doc.prefs!), ["timelineOrder"]);
  assert.equal(canonicalDoc(doc), canonicalDoc(normalizeDoc(JSON.parse(JSON.stringify(doc)))));
});

test("fingerprints change when a local item, read mark or preference changes", () => {
  const base = { stars: [star("s", "A", 1)], read: ["r1"], prefs: { theme: "light" as const, timelineOrder: "desc" as const } };
  const fp1 = fingerprintsOf(base);
  const fp2 = fingerprintsOf({ ...base, stars: [star("s", "B", 1)] });
  assert.notEqual(fp1.stars!.s, fp2.stars!.s);
  assert.notEqual(fingerprintOf(star("s", "A", 1)), fingerprintOf(star("s", "A", 2)));
  const fp3 = fingerprintsOf({ ...base, read: ["r1", "r2"] });
  assert.notEqual(fp1.read!.r2, fp3.read!.r2);
  const fp4 = fingerprintsOf({ ...base, prefs: { theme: "dark", timelineOrder: "desc" } });
  assert.notEqual(fp1.prefs!.theme, fp4.prefs!.theme);
});

test("uploaded avatar references normalize, merge and patch back intact", () => {
  const ref = `img:${"b".repeat(32)}.webp`;
  const cloud = normalizeDoc({ v: 1, prefs: { avatar: { t: 100, v: ref } } });
  assert.equal(cloud.prefs!.avatar!.v, ref);
  const rejected = normalizeDoc({ v: 1, prefs: { avatar: { t: 1, v: "img:../evil.webp" } } });
  assert.deepEqual(Object.keys(rejected.prefs!), []);
  const local = { stars: [], read: [], prefs: { theme: null, timelineOrder: "desc" as const, avatar: ref } };
  const merged = mergeWithLocal(cloud, local, { stars: {}, read: {}, prefs: { avatar: 500 } }, 1000);
  assert.equal(merged.prefs!.avatar!.v, ref);
  assert.equal(merged.prefs!.avatar!.t, 500);
  const patch = fromDocPatch(merged);
  assert.equal(patch.avatar, ref);
  assert.ok(fingerprintsOf(local).prefs!.avatar, "uploaded avatar takes part in change detection");
});

test("nickname and avatar normalize, merge by time and clear like other preferences", () => {
  const cloud = normalizeDoc({
    v: 1,
    prefs: { nickname: { t: 100, v: "旧昵称" }, avatar: { t: 100, v: "star:amber" } },
  });
  assert.equal(cloud.prefs!.nickname!.v, "旧昵称");
  assert.equal(cloud.prefs!.avatar!.v, "star:amber");
  // Values outside the fixed lists, and blank names, are dropped on both sides.
  const rejected = normalizeDoc({ v: 1, prefs: { nickname: { t: 1, v: "   " }, avatar: { t: 1, v: "unicorn:pink" } } });
  assert.deepEqual(Object.keys(rejected.prefs!), []);
  const local = { stars: [], read: [], prefs: { theme: null, timelineOrder: "desc" as const, nickname: "阿樵", avatar: "leaf:moss" } };
  const merged = mergeWithLocal(cloud, local, { prefs: { nickname: 500, avatar: 500 }, stars: {}, read: {} }, 1000);
  assert.equal(merged.prefs!.nickname!.v, "阿樵");
  assert.equal(merged.prefs!.avatar!.v, "leaf:moss");
  const patch = fromDocPatch(merged);
  assert.equal(patch.nickname, "阿樵");
  assert.equal(patch.avatar, "leaf:moss");
  // Clearing the name is a removal with a time, not the old name coming back.
  const cleared = mergeWithLocal(merged, { stars: [], read: [], prefs: { theme: null, timelineOrder: "desc", nickname: null, avatar: "leaf:moss" } }, { prefs: { nickname: 900 }, stars: {}, read: {} }, 1000);
  assert.equal(cleared.prefs!.nickname!.v, null);
  assert.equal(fromDocPatch(cleared).nickname, null);
});

test("a snapshot from before the identity keys existed is not read as an edit", () => {
  // Upgrading a browser that already had a sync snapshot: its stored fingerprints hold only theme and
  // timelineOrder. Comparing that with a fresh snapshot (default avatar, no nickname) must not report
  // a change, or the first sync would stamp a removal the other devices never made.
  const quiet = fingerprintsOf({ stars: [], read: [], prefs: { theme: null, timelineOrder: "desc" } });
  assert.deepEqual(Object.keys(quiet.prefs!).sort(), ["theme", "timelineOrder"]);
  const named = fingerprintsOf({ stars: [], read: [], prefs: { theme: null, timelineOrder: "desc", nickname: "阿樵", avatar: "leaf:moss" } });
  assert.equal(named.prefs!.nickname, "阿樵");
  assert.equal(named.prefs!.avatar, "leaf:moss");
  // Going back to the default avatar is the same as never choosing one.
  const reset = fingerprintsOf({ stars: [], read: [], prefs: { theme: null, timelineOrder: "desc", nickname: "阿樵", avatar: DEFAULT_AVATAR } });
  assert.equal(reset.prefs!.avatar, undefined);
  assert.equal(reset.prefs!.nickname, "阿樵");
});
