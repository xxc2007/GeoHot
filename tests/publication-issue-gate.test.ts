// 一份刊物到底算不算「读得到」，现在只有一道门：reports.ts 的 `readableReports`/`listReports`，它数的是
// 还留着引注的那几条。这条测试钉住每个出口都从这道门读——站点索引、v1 列表、`latest`、日报/周报 RSS、
// 邻期链接——而指名的空刊仍然是诚实的空态（200，不是 404），docs/known-issues.md 里那条决定没被改动。
// 同一批断言里还有第 5 条：条目「有没有页面」也只剩 `rules.itemHasPage` 一个答案，所以 summary-only 的条目
// 不会在引用它的日报里被划掉，而引注里那些本库没有的 id 也不再被链向一个 404。
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { SITE } from "@aihot/industry/site";
import { closeDb, sql } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { setVisibility } from "@aihot/backend/admin/content";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { publishArticle } from "@aihot/backend/publication/publish";
import { candidates } from "@aihot/backend/reports/compose";
import { buildApp } from "../apps/api/src/app.ts";

const T = tag();
const SOURCE = `test-issue-gate-${T}`;
const BODY = `完整的中文测试正文 BODY-${T} `.repeat(40);
// 2100 年的刊号：别的测试文件留下的行都更早，所以「最新一期」与列表长度都不受它们影响。
const DAILY_OK = "2100-04-05";
const DAILY_EMPTY = "2100-04-06";
// 补刊的形状：窗口很久以前就合上了，`generated_at` 却是此刻——这正是回填出来的 1 月报纸。
// feed 的 `<pubDate>` 必须跟着窗口走（跟着排版时刻走，聚合器会把历史期次排在当天的报纸前面，
// 而同一条目的 guid 写的又是那一月的号），sitemap 的 `<lastmod>` 反过来该跟着排版走（页确实今天才出现）。
const DAILY_BACKFILL = "2100-04-03";
const DAY = 86_400_000;
const BACKFILL_CLOSE = new Date(Date.now() - 399 * DAY);
const WEEK_OK = "2100-W05";
const WEEK_EMPTY = "2100-W06";
const ABSENT = `absent-${T}`;
const app = await buildApp();

let live = "";
let summaryOnly = "";
let doomed = "";

const released = () => ({ releasedAt: new Date(Date.now() - 60_000) });
async function item(label: string): Promise<string> {
  const { articleId } = await upsertMaterial({
    sourceId: SOURCE, url: `https://example.com/${T}-${label}`, title: `${label} ${T}`, bodyText: BODY,
    bodyHtml: `<p>${BODY}</p>`, bodyStatus: "ok", via: "fetch", publishedAt: new Date(),
  });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, reason_zh, score, selected)
            VALUES (${articleId}, 1, 'model', 'pass', 'natural', ${`${label}标题 ${T}`}, ${`${label}提要-${T}`}, '两家信源同时报道', 90, true)`;
  await publishArticle(articleId, released());
  return articleId;
}

async function insertReport(kind: "daily" | "weekly", key: string, content: Record<string, unknown>,
  window?: { start: Date; end: Date }) {
  // 重跑同一个库时这一行必须自己说了算：只更新 content 的话，上一轮留下的窗口会跟着 key 一起复活，
  // 于是"补刊的 pubDate 跟着窗口走"这条断言在第一轮之后比的就不是它自己写进去的那个窗口。
  await sql`INSERT INTO reports (kind, key, window_start, window_end, content, generated_at, origin)
            VALUES (${kind}, ${key},
              ${window ? window.start.toISOString() : sql`now() - interval '10 days'`},
              ${window ? window.end.toISOString() : sql`now()`},
              ${sql.json(content as never)}, now(), 'manual')
            ON CONFLICT (kind, key) DO UPDATE SET content = EXCLUDED.content,
              window_start = EXCLUDED.window_start, window_end = EXCLUDED.window_end, generated_at = EXCLUDED.generated_at`;
}

before(async () => {
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, site_fulltext, syndicate_fulltext, next_fetch_at)
            VALUES (${SOURCE}, 'Issue gate test', 'rss', 'T1', 'editorial', true, true, '2100-01-01')`;
  live = await item("可读");
  summaryOnly = await item("仅摘要");
  doomed = await item("已撤下");
  await sql`UPDATE publications SET visibility = 'summary-only' WHERE article_id = ${summaryOnly}`;

  await insertReport("daily", DAILY_OK, {
    lead: { title: `日报头条-${T}`, leadParagraph: `日报导语-${T}` },
    highlights: [],
    sections: [{ label: "自然与资源", items: [
      { itemId: live, title: `日报条目-${T}`, summary: `DSUM-${T}`, sourceName: "Test", sourceUrl: `https://example.com/live-${T}` },
      { itemId: summaryOnly, title: `仅摘要条目-${T}`, summary: `仅摘要提要-${T}`, sourceName: "Test", sourceUrl: `https://example.com/so-${T}` },
      // 本库没有这个 id：旧刊引的是导入窗口之外的条目，照登是对的，把它链向一个打不开的站内页就不是。
      { itemId: ABSENT, title: `旧刊条目-${T}`, summary: `ABSUM-${T}`, sourceName: "Test", sourceUrl: `https://example.com/absent-${T}` },
    ] }],
    flashes: [],
  });
  await insertReport("daily", DAILY_EMPTY, {
    lead: { title: `空刊头条-${T}`, leadParagraph: `空刊导语-${T}` },
    sections: [{ label: "区域与城乡", items: [
      { itemId: doomed, title: `撤下条目-${T}`, summary: `GONE-${T}`, sourceName: "Test", sourceUrl: `https://example.com/gone-${T}` },
    ] }],
    flashes: [],
  });
  await insertReport("daily", DAILY_BACKFILL, {
    lead: { title: `补刊头条-${T}`, leadParagraph: `补刊导语-${T}` },
    highlights: [],
    sections: [{ label: "自然与资源", items: [
      { itemId: live, title: `补刊条目-${T}`, summary: `BSUM-${T}`, sourceName: "Test", sourceUrl: `https://example.com/bf-${T}` },
    ] }],
    flashes: [],
  }, { start: new Date(BACKFILL_CLOSE.getTime() - DAY), end: BACKFILL_CLOSE });
  await insertReport("weekly", WEEK_OK, {    kind: "weekly", title: `${SITE.name} 周报 · ${WEEK_OK}`, periodStart: "2100-01-26", periodEnd: "2100-02-01",
    headline: `周报头条-${T}`, overview: `周报总述-${T}`,
    themes: [{ heading: "自然与资源", summary: `栏目小结-${T}`, storyRefs: [
      { itemId: live, title: `周报大事-${T}`, summary: `WSUM-${T}`, sourceName: "Test", sourceUrl: `https://example.com/week-${T}` },
    ] }],
    storyOrder: [live], metrics: {},
  });
  await insertReport("weekly", WEEK_EMPTY, {
    kind: "weekly", title: `${SITE.name} 周报 · ${WEEK_EMPTY}`, periodStart: "2100-02-02", periodEnd: "2100-02-08",
    headline: `空周刊头条-${T}`, overview: `空周刊总述-${T}`,
    themes: [{ heading: "区域与城乡", summary: null, storyRefs: [
      { itemId: doomed, title: `周报撤下条目-${T}`, summary: `GWONE-${T}`, sourceName: "Test", sourceUrl: `https://example.com/gone-w-${T}` },
    ] }],
    storyOrder: [doomed], metrics: {},
  });

  // 所有会读到刊物的行都写完、撤完，才让第一个请求建索引缓存（每 60 秒重建一次），这样断言看的都是终态。
  await setVisibility(doomed, { visibility: "withdrawn", reason: "test", version: 0 }, "test");
});

after(async () => {
  await sql`DELETE FROM reports WHERE kind = 'daily' AND key = ANY(${[DAILY_OK, DAILY_EMPTY]}::text[])`;
  await sql`DELETE FROM reports WHERE kind = 'weekly' AND key = ANY(${[WEEK_OK, WEEK_EMPTY]}::text[])`;
  await sql`DELETE FROM articles WHERE source_id = ${SOURCE}`;
  await sql`DELETE FROM sources WHERE id = ${SOURCE}`;
  await app.close();
  await stopBoss();
  await closeDb();
});

const get = async (url: string) => (await app.inject({ method: "GET", url })).body;
const json = async (url: string) => JSON.parse(await get(url)) as any;

test("an issue whose citations have all been withdrawn is advertised by nothing", async () => {
  // Raw citation counts would still see one item in each of these two issues and advertise them with an
  // empty table of contents; archive, sitemap and llms.txt already dropped them.
  const dailies = await json("/api/v1/dailies");
  const dates = dailies.items.map((i: any) => i.date);
  assert.ok(dates.includes(DAILY_OK), "the issue with something left to read is listed");
  assert.ok(!dates.includes(DAILY_EMPTY), "an issue whose only citation was withdrawn is not advertised");

  const siteDailies = (await json("/api/site/reports/daily")).items.map((e: any) => e.key);
  assert.deepEqual([siteDailies.includes(DAILY_OK), siteDailies.includes(DAILY_EMPTY)], [true, false], "the site index agrees");

  const weeklies = (await json("/api/v1/weeklies")).items.map((i: any) => i.week);
  assert.ok(weeklies.includes(WEEK_OK) && !weeklies.includes(WEEK_EMPTY), "the weekly list uses the same gate");
  assert.equal((await json("/api/v1/weeklies/latest")).report.week, WEEK_OK, "latest skips the newer empty issue");
  assert.equal((await json("/api/v1/dailies/latest")).report.date, DAILY_OK, "and so does the daily latest");

  const dailyFeedXml = await get("/feed/daily.xml");
  assert.ok(dailyFeedXml.includes(`>daily-${DAILY_OK}<`), "the daily feed carries the readable issue");
  assert.ok(!dailyFeedXml.includes(`>daily-${DAILY_EMPTY}<`), "and never the emptied one");
  const weeklyFeedXml = await get("/feed/weekly.xml");
  assert.ok(weeklyFeedXml.includes(`>weekly-${WEEK_OK}<`) && !weeklyFeedXml.includes(`>weekly-${WEEK_EMPTY}<`), "same for the weekly feed");

  // 补刊那一期的两个日期出口要各说各话：RSS 的 `<pubDate>` 跟着**窗口**（那一期报道的哪几天），
  // sitemap 的 `<lastmod>` 跟着**排版时刻**（这个 URL 确实是今天才出现的）。
  // 这条断言只有补刊形状才验得出来：其余 fixture 的窗口与排版时刻都是同一个 now()。
  const bfItem = dailyFeedXml.split("<item>").find((s) => s.includes(`>daily-${DAILY_BACKFILL}<`));
  assert.ok(bfItem, "补刊那一期也在日报 feed 里");
  // 比时刻不比字符串：库里的 timestamptz 带微秒，`toUTCString()` 只到秒，字符串相等会在整秒边界上假红。
  // 判别力不靠那几毫秒——不修的话这里读到的是"此刻"，与窗口相隔 399 天。
  const stamp = /<pubDate>([^<]+)<\/pubDate>/.exec(bfItem!)?.[1];
  assert.ok(stamp, "这一条有 pubDate");
  assert.ok(Math.abs(Date.parse(stamp!) - BACKFILL_CLOSE.getTime()) < 2_000,
    `pubDate 要说窗口合上的那一刻，不是排版那一刻：读到 ${stamp}`);
  assert.ok(Date.parse(stamp!) < Date.now() - 300 * DAY, "pubDate 更不能是今天");
  // /sitemap.xml is now a sitemap index; report pages live in the reports shard.
  const indexXml = await get("/sitemap.xml");
  assert.ok(indexXml.includes("/sitemaps/reports.xml"), "the sitemap index points at the reports shard");
  const bfMap = (await get("/sitemaps/reports.xml")).split("<url>").find((s) => s.includes(`/daily/${DAILY_BACKFILL}`));
  assert.ok(bfMap, "补刊那一期也进了 sitemap");
  assert.ok(!bfMap!.includes(`<lastmod>${BACKFILL_CLOSE.toISOString().slice(0, 10)}`),
    `lastmod 不该把今天才出现的页说成 ${BACKFILL_CLOSE.toISOString().slice(0, 10)}：${bfMap!.match(/<lastmod>[^<]*/)?.[0] ?? ""}`);

  // Neighbour links come from the same index: /daily/<ok> must not offer 前一日 pointing at a blank paper.
  const report = await json(`/api/site/reports/daily/${DAILY_OK}`);
  assert.notEqual(report.next, DAILY_EMPTY, "a blank issue is not offered as the next page");

  // The honest empty state for a *named* blank issue is unchanged (docs/known-issues.md, and pinned in
  // tests/publication.test.ts): it answers, it says there is nothing in it, it is not a 404 and not a 500.
  const blank = await json(`/api/v1/weeklies/${WEEK_EMPTY}`);
  assert.equal(blank.report.week, WEEK_EMPTY);
  assert.equal(blank.report.sections[0].items.length, 0, "the withdrawn citation is not served");
  const siteBlank = await json(`/api/site/reports/weekly/${WEEK_EMPTY}`);
  assert.equal(siteBlank.sections[0].items[0].available, false, "the page marks it struck-through instead of hiding the issue");
});

test("one rule decides whether a cited item has a page, and the TOC link follows it", async () => {
  const report = await json(`/api/site/reports/daily/${DAILY_OK}`);
  const cited = new Map<string, any>(report.sections[0].items.map((i: any) => [i.itemId, i]));

  // A `summary-only` item has a page: it opens from 收藏, so the paper quoting it must not strike it through.
  assert.equal(cited.get(summaryOnly).available, false, "a summary-only citation still opens");
  assert.equal(cited.get(summaryOnly).hasPage, false);
  assert.equal(cited.get(ABSENT).available, true, "an imported citation remains quoted");
  assert.equal(cited.get(ABSENT).hasPage, false, "retaining a citation never invents a site page");
  assert.equal(cited.get(summaryOnly).summary, null, "and keeps what the paper published with it");
  assert.equal((await app.inject({ method: "GET", url: `/api/site/items/${summaryOnly}` })).statusCode, 404);
  assert.equal((await json(`/api/site/items/availability?ids=${summaryOnly}`))[summaryOnly], "unavailable", "and the three outlets say the same thing");
  assert.equal(cited.get(live).available, true, "a normal citation opens as it always did");

  // The feed links what opens, links the original for an imported citation this database does not hold,
  // and links nothing when there is nothing to link.
  const feedXml = await get("/feed/daily.xml");
  assert.ok(feedXml.includes(`/items/${live}`), "the readable citation links to its site page");
  assert.ok(!feedXml.includes(`/items/${ABSENT}`), "an id with no row here is not linked to a page that would 404");
  assert.ok(feedXml.includes(`https://example.com/absent-${T}`), "and is offered the original article instead");
  assert.ok(feedXml.includes(`旧刊条目-${T}`), "quoted as published, still");
  const v1 = await json(`/api/v1/dailies/${DAILY_OK}`);
  const imported = v1.report.sections[0].items.find((i: any) => i.title === `旧刊条目-${T}`);
  assert.ok(imported);
  assert.equal(imported.links.aihot, null);
  assert.equal(imported.links.original, `https://example.com/absent-${T}`);
  assert.ok(!JSON.stringify(imported.attribution).includes(`/items/${ABSENT}`), "attribution never cites a missing page");
  assert.ok(JSON.stringify(imported.attribution).includes(`/daily/${DAILY_OK}`), "the issue remains the attribution source");
});

test("report candidates are ordered deterministically, so the numbered brief readers' fixtures quote stays put", async () => {
  // A private window in the past: only this test's rows are in it. Equal scores used to keep whatever order
  // the row scan returned (the SELECT has no ORDER BY), so a rerun could renumber the same story 26 or 27.
  const day = Date.UTC(2019, 4, 3);
  const at = (ms: number) => new Date(day + ms);
  const ids = { early: at(0), sameA: at(3_600_000), sameB: at(3_600_000) };
  const made: Record<string, string> = {};
  for (const [label, time] of Object.entries(ids)) {
    const { articleId } = await upsertMaterial({
      sourceId: SOURCE, url: `https://example.com/${T}-order-${label}`, title: `${label} ${T}`, bodyText: BODY,
      bodyHtml: `<p>${BODY}</p>`, bodyStatus: "ok", via: "fetch", publishedAt: time, discoveredAt: time,
    });
    await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, reason_zh, score, selected)
              VALUES (${articleId}, 1, 'model', 'pass', 'natural', ${`排序标题 ${label} ${T}`}, ${`${label}提要`}, '两家信源同时报道', 90, true)`;
    // Released at its own moment, so the candidate window takes it by timeline_at.
    await publishArticle(articleId, { now: time, releasedAt: time });
    made[label] = articleId;
  }
  const window = [at(-3_600_000), at(7_200_000)] as const;
  const order = async () => (await candidates(window[0], window[1])).map((r) => r.itemId).filter((id) => Object.values(made).includes(id));
  const first = await order();
  assert.equal(first.length, 3, "all three are in the window");
  assert.equal(first[0], made.early, "the earliest of the equal scores comes first");
  const tied = first.slice(1);
  assert.deepEqual(new Set(tied), new Set([made.sameA, made.sameB]), "the two items sharing a moment and a score are the rest");
  assert.deepEqual(tied, [...tied].sort((x, y) => x.localeCompare(y)), "and they keep id order, not row order");
  assert.deepEqual(await order(), first, "and the same window gives the same order twice");
});

test("「已出 N 期」和归档页说的是同一个数", async () => {
  // /about 那格印的是 `stats.dailies`。第三十四轮之前它自己数 `reports WHERE kind='daily'` 的全部行，
  // 于是同一站上「12 期日报」（线上实测）与归档的「共 2 期」并存——差的 10 期是排得出、但引注已撤或
  // 本来就没有内容的空刊。现在这个数由读层那道门给，出口不再各算各的。
  const stats = await json("/api/site/stats");
  const archive = await json("/api/site/reports/daily");
  assert.ok(archive.items.length >= 1 && archive.items.some((e: any) => e.key === DAILY_OK), "归档本身有内容（否则下一条断言恒真）");
  assert.equal(stats.dailies, archive.items.length, "关于页的期数 = 归档列出的期数");
  assert.ok(stats.dailies < (await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM reports WHERE kind = 'daily'`)[0]!.n,
    "库里数出来的行必须比这个多：本文件就造了一期空刊");
});

test("v1 列表带 before 游标：回填出来的早期日报机器侧也点得到", async () => {
  // `/api/v1/dailies` 一页最多 180 条，而回填后约 300 期——没有游标时最早那 120 期在机器出口上
  // 是点不到的（llms.txt 把它写成「历史索引」，那它就得真是历史索引）。游标是**排他**的：
  // ?before=X 给的是严格早于 X 的那批，客户端拿本页最旧的期号当下一页的游标即可。
  const all = await json("/api/v1/dailies?limit=180");
  const dates = all.items.map((i: any) => i.date as string);
  assert.ok(dates.includes(DAILY_OK) && dates.includes(DAILY_BACKFILL), "本页含最新可读期与补刊那期（否则下面的断言恒真）");
  const paged = await json(`/api/v1/dailies?limit=180&before=${DAILY_OK}`);
  const pagedDates = paged.items.map((i: any) => i.date as string);
  assert.ok(!pagedDates.includes(DAILY_OK), "游标必须是排他的：before=D 不该再给 D 自己");
  assert.ok(pagedDates.includes(DAILY_BACKFILL), "更早的那一期要翻得出来");
  assert.ok(pagedDates.every((d: string) => d < DAILY_OK), `不该出现比游标更晚的期：${pagedDates.join(" ")}`);
  // 期号形状按 kind 各自校验：日期的假日历、周号的非法周，都不许被当成"往前翻完了"。
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/dailies?before=2026-02-30" })).statusCode, 400, "2 月 30 日不是日期");
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/weeklies?before=2100-W99" })).statusCode, 400, "不存在的周不是游标");
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/dailies?before=2100-04-03&x=1" })).statusCode, 400, "严格查询照样拒绝没声明的参数");
  const wk = await json("/api/v1/weeklies?before=2100-W06");
  assert.ok(wk.items.some((i: any) => i.week === WEEK_OK) && !wk.items.some((i: any) => i.week === WEEK_EMPTY),
    "周报列表用同一个游标：W06 之前的那期还在，W06 自己不出现");
});

test("服务出去的 OpenAPI 文档也说得出 before 这个游标", async () => {
  // 代码接了这个参数而契约不写，等于只有读源码的人知道历史翻得动：agent 照着契约就永远停在最新那一页。
  // 文档是 `static.ts` 现读现补的（上游那份 reference 不改），所以补上去这件事本身也要被钉住。
  const doc = JSON.parse(await get("/openapi-v1.json")) as any;
  for (const p of ["/api/v1/dailies", "/api/v1/weeklies", "/api/v1/monthlies"]) {
    const params = doc.paths?.[p]?.get?.parameters ?? [];
    assert.ok(params.some((x: any) => x?.name === "before" && x?.in === "query"), `${p} 的契约里没有 before 游标`);
  }
  assert.ok(!JSON.stringify(doc).includes("{{"), "文档占位符都要被替换掉（含新加的那段描述）");
});
