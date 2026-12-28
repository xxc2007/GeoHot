import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

const url = new URL("../deploy/geohot/nginx/geohot-export-location.conf", import.meta.url);
const conf = existsSync(url) ? readFileSync(url, "utf8") : "";
const doc = readFileSync(new URL("../docs/export.md", import.meta.url), "utf8");

test("导出 location 片段在仓库里，且只覆盖 items/reports 两棵子树", () => {
  assert.ok(existsSync(url), "deploy/geohot/nginx/geohot-export-location.conf 应当在仓库里");
  assert.match(conf, /location \^~ \/geohot\/api\/site\/items\/ \{/);
  assert.match(conf, /location \^~ \/geohot\/api\/site\/reports\/ \{/);
  // 不能用正则 location：主 location 的 ^~ 会让正则不再参与匹配。
  assert.doesNotMatch(conf, /^\s*location\s+~/m);
  // 不能动 /geohot/api/site/ 全树（timeline/pool/… 在 public cache 的 map 里，关掉会丢边缘缓存）。
  assert.doesNotMatch(conf, /location \^~ \/geohot\/api\/site\/ \{/);
});

test("导出 location 关掉 proxy_cache（否则 nginx 吞掉 If-None-Match，304 变 200）", () => {
  // 2026-12-28 线上实测：主 location include 了 geohot-public-cache.conf（proxy_cache geohot_public），
  // 即使路由为 BYPASS，客户端条件请求也拿不到上游 304；关缓存后直通才成立。
  const blocks = conf.split(/location \^~ \/geohot\/api\/site\/(?:items|reports)\/ \{/).slice(1);
  assert.equal(blocks.length, 2);
  for (const block of blocks) {
    assert.match(block, /^\s*proxy_cache\s+off;/m);
    assert.match(block, /proxy_pass http:\/\/127\.0\.0\.1:3000;/);
    assert.match(block, /include \/etc\/nginx\/snippets\/geohot-public-admission\.conf;/);
    assert.doesNotMatch(block.slice(0, block.indexOf("}")), /include \/etc\/nginx\/snippets\/geohot-public-cache\.conf;/);
  }
});

test("部署文档与导出文档都记下了这层 nginx 要求", () => {
  assert.match(doc, /geohot-export-location\.conf/);
  assert.match(doc, /proxy_cache/);
});
