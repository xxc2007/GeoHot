// 英文周报/月报的解析后确定性收敛：2027-01-01 生产实测 default 路由常只差几个字符就越线
// （headline 61–75 / 上限 60，theme summary 815–930 / 上限 800）。这里钉住三件事：
//   1) 阈值不变：61 与 801 仍被原校验拒绝，只有修复后的答复才通过；
//   2) 截短只发生在句界/词界/空白上，不切数字、URL、引号里的半截词；
//   3) 不补写事实：过短的 overview 不靠填充变长，继续按原阈值报错。
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PERIOD_HEADING_MAX,
  PERIOD_HEADLINE_MAX,
  PERIOD_OVERVIEW_MAX,
  PERIOD_OVERVIEW_MIN,
  PERIOD_THEME_SUMMARY_MAX,
  normalizeEnglishPeriodAnswer,
  periodUsable,
} from "../packages/backend/src/editorial/english.ts";

const len = (value: string) => Array.from(value).length;

function answerWith(patch: Partial<{ headline: string; overview: string; themes: Array<{ heading: string; summary: string }> }> = {}) {
  return {
    headline: "Flood gauges revised twice along the middle Yangtze corridor",
    overview:
      "Flood gauges along the middle Yangtze were revised twice within one week, while agency readings for the same reaches differed by up to twelve centimetres. The edition keeps both figures with their gauges and dates instead of averaging them, and it notes which stations were not re-read before publication. A third batch of readings is expected later in the week.",
    themes: [{ heading: "Yangtze flood gauges", summary: "Gauge levels were revised twice and keep their station names." }],
    ...patch,
  };
}

const H60 = "Flood gauges revised twice along the middle Yangtze corridor";

test("headline 60 字符保持不变；61 字符被收进 60 且不留下半截词或悬空连接词", () => {
  assert.equal(len(H60), PERIOD_HEADLINE_MAX);
  assert.equal(normalizeEnglishPeriodAnswer(answerWith({ headline: H60 })).headline, H60);

  const h61 = `${H60}.`;
  assert.equal(len(h61), PERIOD_HEADLINE_MAX + 1);
  const fixed61 = normalizeEnglishPeriodAnswer(answerWith({ headline: h61 })).headline;
  assert.ok(len(fixed61) <= PERIOD_HEADLINE_MAX, `headline 仍超长：${len(fixed61)}`);
  assert.equal(fixed61, H60, "只超出末尾句号时保留同样的完整词");

  const long = "Plateau quake response enters second week, aftershocks continue near highways";
  const fixedLong = normalizeEnglishPeriodAnswer(answerWith({ headline: long })).headline;
  assert.ok(len(fixedLong) <= PERIOD_HEADLINE_MAX);
  assert.equal(fixedLong, "Plateau quake response enters second week", "优先在逗号处收在完整短语");
  assert.doesNotMatch(fixedLong, /[,;:，、；：\-–—]$/u);

  const dangling = `${"Gauge report ".repeat(4)}of longtail`;
  const fixedDangling = normalizeEnglishPeriodAnswer(answerWith({ headline: dangling })).headline;
  assert.ok(len(fixedDangling) <= PERIOD_HEADLINE_MAX);
  assert.doesNotMatch(fixedDangling, /\b(?:and|or|of|the|to|near)$/i, "截断后不能停在悬空连接词上");
});

test("theme summary 800 原样保留；801 被收进 800 并收在句末；theme heading 同样遵守 60 上限", () => {
  const s800 = `${"Word ".repeat(159)}Word.`;
  assert.equal(len(s800), PERIOD_THEME_SUMMARY_MAX);
  const kept = normalizeEnglishPeriodAnswer(answerWith({ themes: [{ heading: "Yangtze flood gauges", summary: s800 }] })).themes[0]!;
  assert.equal(kept.summary, s800);

  const s801 = `${"Word ".repeat(159)}Wordx.`;
  assert.equal(len(s801), PERIOD_THEME_SUMMARY_MAX + 1);
  const raw = answerWith({ themes: [{ heading: H60, summary: s801 }] });
  assert.match(periodUsable(raw, 1) ?? "", /theme summary: 801 chars \(1-800\)/, "阈值仍按 800 校验");
  const fixed = normalizeEnglishPeriodAnswer(raw);
  const summary = fixed.themes[0]!.summary;
  assert.ok(len(summary) <= PERIOD_THEME_SUMMARY_MAX, `summary 仍超长：${len(summary)}`);
  assert.match(summary, /[.!?…]["'”’)\]]?$/u, "截短后必须收在完整句子上");
  assert.ok(!summary.includes("Wordx"), "被截掉的词不能留下半截");
  assert.equal(periodUsable(fixed, 1), null);

  const heading61 = `${H60}.`;
  const fixedHeading = normalizeEnglishPeriodAnswer(answerWith({ themes: [{ heading: heading61, summary: s800 }] })).themes[0]!.heading;
  assert.ok(len(fixedHeading) <= PERIOD_HEADING_MAX);
  assert.equal(fixedHeading, H60);
});

test("截断落在引号内时补齐闭合引号；句界处的引号原样保留", () => {
  const quotedLong =
    'The bulletin said "' +
    "gauge readings were revised twice and transfer counts changed again ".repeat(18);
  const fixed = normalizeEnglishPeriodAnswer(answerWith({ themes: [{ heading: "Yangtze flood gauges", summary: quotedLong }] })).themes[0]!.summary;
  assert.ok(len(fixed) <= PERIOD_THEME_SUMMARY_MAX);
  assert.equal(periodUsable({ ...answerWith(), themes: [{ heading: "Yangtze flood gauges", summary: fixed }] }, 1), null);
  assert.equal((fixed.match(/"/g) ?? []).length % 2, 0, "引号必须成对");
  assert.match(fixed, /[.!?…]["'”’)\]]?$/u);
  assert.ok(fixed.includes('The bulletin said "'));

  const sentence = 'The bulletin said "gauge readings were revised twice."';
  const repeated = Array.from({ length: 20 }, () => sentence).join(" ");
  const withSentences = normalizeEnglishPeriodAnswer(answerWith({ themes: [{ heading: "Yangtze flood gauges", summary: repeated }] })).themes[0]!.summary;
  assert.ok(len(withSentences) <= PERIOD_THEME_SUMMARY_MAX);
  assert.ok(withSentences.endsWith('twice."'), "句界后带闭合引号的整句应原样保留");
});

test("URL 与数字不被截成半截：URL 越过 800 时整条丢弃，数字仍保持完整", () => {
  const url = "https://example.org/geohot/data?station=123456789&period=weekly";
  const lead = "Gauge context words ".repeat(40).trim();
  assert.ok(len(lead) < PERIOD_THEME_SUMMARY_MAX);
  const over = `${lead} ${url} trailing context.`;
  assert.ok(len(over) > PERIOD_THEME_SUMMARY_MAX);
  const fixed = normalizeEnglishPeriodAnswer(answerWith({ themes: [{ heading: "Yangtze flood gauges", summary: over }] })).themes[0]!.summary;
  assert.ok(len(fixed) <= PERIOD_THEME_SUMMARY_MAX);
  assert.ok(!fixed.includes("https://"), "越线 URL 不能只留下半截");
  assert.doesNotMatch(fixed, /https?:\/\/[^\s]*$/u);

  const wholeUrl = answerWith({
    themes: [{ heading: "Yangtze flood gauges", summary: `Readings are documented at ${url} for the week.` }],
  });
  const fixedUrl = normalizeEnglishPeriodAnswer(wholeUrl).themes[0]!.summary;
  assert.ok(fixedUrl.includes(url), "放得下的 URL 必须完整保留");

  const numbers =
    "The mean value 3.14 mm was recorded at station 1,234.56 with 45.67% coverage. " +
    "Agency readings were revised and archived with station names. ".repeat(11) +
    "Another long sentence crosses the eight hundred character boundary with more wording and 9.87% values.";
  const fixedNumbers = normalizeEnglishPeriodAnswer(answerWith({ themes: [{ heading: "Yangtze flood gauges", summary: numbers }] })).themes[0]!.summary;
  assert.ok(len(fixedNumbers) <= PERIOD_THEME_SUMMARY_MAX);
  assert.ok(fixedNumbers.includes("3.14"), "完整数字不能被拆开");
  assert.ok(fixedNumbers.includes("1,234.56"));
  assert.ok(fixedNumbers.includes("45.67%"));
  assert.ok(!/[0-9]$/.test(fixedNumbers.replace(/\.$/, "")), "不能在数字中间截断");
});

test("overview 去掉字段标签并压在 200–2400 字符内；过短不补写、仍由原阈值报错", () => {
  const body =
    "Agency readings differed by tenths and gauges by centimetres while stations kept their own dates and sources. ";
  const labeled = `Overview: ${body.repeat(4)}`;
  const clean = normalizeEnglishPeriodAnswer(answerWith({ overview: labeled })).overview;
  assert.ok(!/^(?:overview|\*\*overview)/i.test(clean), "字段标签要剥掉");
  assert.ok(len(clean) >= PERIOD_OVERVIEW_MIN && len(clean) <= PERIOD_OVERVIEW_MAX);
  assert.match(clean, /[.!?…]["'”’)\]]?$/u);

  const over = `**Overview:** ${body.repeat(30)}`;
  assert.ok(len(over) > PERIOD_OVERVIEW_MAX);
  const fixedOver = normalizeEnglishPeriodAnswer(answerWith({ overview: over })).overview;
  assert.ok(len(fixedOver) >= PERIOD_OVERVIEW_MIN && len(fixedOver) <= PERIOD_OVERVIEW_MAX);
  assert.ok(!fixedOver.startsWith("Overview"));
  assert.equal(periodUsable(answerWith({ overview: fixedOver }), 1), null);

  const short = "Too short overview.";
  const shortFixed = normalizeEnglishPeriodAnswer(answerWith({ overview: short })).overview;
  assert.equal(shortFixed, short, "归一化不负责把过短的内容补长");
  assert.match(periodUsable(answerWith({ overview: shortFixed }), 1) ?? "", /^overview:/);
});

test("主题顺序与数量保持；61/801 的原始答复仍被拒，仅归一化后的答复通过原校验", () => {
  const raw = answerWith({
    headline: `${H60}.`,
    themes: [
      { heading: "Yangtze flood gauges", summary: `${"Word ".repeat(159)}Wordx.` },
      { heading: "Plateau seismic readings", summary: "Two agency magnitudes differ by a tenth and both are printed." },
    ],
  });
  assert.match(periodUsable(raw, 2) ?? "", /headline: 61 chars \(1-60\)/, "阈值不放宽");
  const fixed = normalizeEnglishPeriodAnswer(raw);
  assert.equal(fixed.themes.length, 2);
  assert.deepEqual(fixed.themes.map((theme) => theme.heading), ["Yangtze flood gauges", "Plateau seismic readings"]);
  assert.equal(periodUsable(fixed, 2), null);
});
