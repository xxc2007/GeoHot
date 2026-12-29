// /en 的静态页、changelog 与主题页在拿到英文接口数据后，整页（含 hydration 与重大更新卡）不应出现中文。
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { createRequestHandler } from "react-router";

const SERVER_BUILD = path.resolve(import.meta.dirname, "../build/server/index.js");
const built = existsSync(SERVER_BUILD);
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

const TOPICS = {
  topics: [{
    slug: "earthquakes", name: "Earthquakes", nameEn: "Earthquakes",
    definition: "Earthquake monitoring and research.", definitionEn: "Earthquake monitoring and research.",
    group: "field", total: 12, recent: 2, indexable: false, latestAt: null,
  }],
  groups: [{ key: "field", name: "Physical & Human Geography", nameEn: "Physical & Human Geography", blurb: "Fields", blurbEn: "Fields" }],
  lang: "en",
};

const ALL_MAJORS = (JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../../../industry/changelog.json"), "utf8")) as {
  releases: Array<{ date: string; time: string; major?: boolean }>;
}).releases.filter((r) => r.major);

const CHANGELOG = {
  latestVersion: "9.0.0",
  releases: [
    ...ALL_MAJORS.map((m, i) => ({
      date: m.date, time: m.time, kind: "Added",
      title: `Major release card ${i + 1}`, body: [`English summary for major card ${i + 1}.`],
      major: true, version: `${i + 2}.0.0`,
    })),
    { date: "2026-12-28", time: "23:55", kind: "Added", title: "Original paper PDFs on frontier items", body: ["Frontier items link a verified PDF."], version: "9.0.3" },
  ],
};

async function render(pathname: string): Promise<string> {
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    if (url.includes("/api/site/meta")) return Response.json({ changelogVersion: null });
    if (url.includes("/api/site/changelog")) return Response.json(CHANGELOG);
    if (url.includes("/api/site/topics")) return Response.json(TOPICS);
    if (url.includes("/api/site/contact")) return Response.json({ makerAvatar: null });
    throw new Error(`测试不放行任何真实请求：${url}`);
  }) as typeof fetch;
  try {
    const build = await import(pathToFileURL(SERVER_BUILD).href);
    const handler = createRequestHandler(build, "production");
    const base = String(build.basename ?? "/").replace(/\/+$/, "");
    const res = await handler(new Request(`https://xxc2007.me${base}${pathname}`));
    assert.equal(res.status, 200, `SSR 没能渲染 ${pathname}`);
    return await res.text();
  } finally {
    globalThis.fetch = real;
  }
}

function visible(html: string): string {
  return html.replace(/<script[\s\S]*?<\/script[^>]*>/gi, " ").replace(/<style[\s\S]*?<\/style[^>]*>/gi, " ").replace(/<[^>]+>/g, " ");
}

test("英文条款页没有中文残留", { skip: built ? false : "需要先 npm run build -w @aihot/web" }, async () => {
  const html = await render("/en/terms");
  assert.equal(CJK.test(visible(html)), false, `英文条款页可见文字仍有中文：${visible(html).match(CJK)?.slice(0, 10)}`);
});

test("英文主题页只渲染英文主题与分组", { skip: built ? false : "需要先 npm run build -w @aihot/web" }, async () => {
  const html = await render("/en/topics");
  assert.ok(visible(html).includes("Earthquakes"));
  assert.equal(CJK.test(html), false, "英文主题页整页（含 hydration）仍有中文");
});

test("英文 changelog 页使用英文接口载荷与英文重大更新卡，整页无中文", { skip: built ? false : "需要先 npm run build -w @aihot/web" }, async () => {
  const html = await render("/en/changelog");
  const text = visible(html);
  assert.ok(text.includes("Original paper PDFs on frontier items"));
  assert.ok(text.includes("Major update"), "英文重大更新卡的 chrome 文案应渲染" );
  assert.equal(CJK.test(html), false, `英文 changelog 页仍有中文：${(html.match(CJK) ? html.slice(Math.max(0, html.search(CJK) - 80), html.search(CJK) + 80) : "")}`);
});
