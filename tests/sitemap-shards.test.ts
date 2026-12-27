// The sitemap index shards URLs by kind; routes/sitemap consumers rely on these names.
import assert from "node:assert/strict";
import { test } from "node:test";
import { shardOf } from "@aihot/backend/publication/sitemap";

test("sitemap shard names: pages, topics, stories, reports, monthly items and the English series", () => {
  const d = new Date("2026-12-27T00:00:00Z");
  assert.equal(shardOf({ loc: "/" }), "pages");
  assert.equal(shardOf({ loc: "/all" }), "pages");
  assert.equal(shardOf({ loc: "/topics/qinghai-tibet-plateau", lastmod: d }), "topics");
  assert.equal(shardOf({ loc: "/story/abc", lastmod: d }), "stories");
  assert.equal(shardOf({ loc: "/daily/2026-12-26", lastmod: d }), "reports");
  assert.equal(shardOf({ loc: "/daily/archive", lastmod: d }), "pages");
  assert.equal(shardOf({ loc: "/items/x1", lastmod: d }), "items-2026-12");
  assert.equal(shardOf({ loc: "/en", lastmod: d }), "en-pages");
  assert.equal(shardOf({ loc: "/en/items/x1", lastmod: d }), "en-items-2026-12");
  assert.equal(shardOf({ loc: "/en/story/abc", lastmod: d }), "en-stories");
  assert.equal(shardOf({ loc: "/en/topics/qinghai-tibet-plateau", lastmod: d }), "en-topics");
  assert.equal(shardOf({ loc: "/en/daily/2026-12-26", lastmod: d }), "en-reports");
});
