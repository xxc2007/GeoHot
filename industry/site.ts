// 站点身份和读者看得到的文案。换成你的行业时，先改这个文件。
// 网页和后端都读它；改完重新构建（docker compose up --build）即可生效。
// 域名不在这里：部署时用环境变量 SITE_URL 设置。

export const SITE = {
  /** 站名：导航、页面标题、分享图、RSS、MCP、后台都用它。 */
  name: "GEOHOT",
  /**
   * 行业词：拼进默认说法里，比如“地理日报”“全部地理动态”。
   * 中文词直接连着写，只有以英文字母或数字结尾时才加一个空格（见下面的 withSubject）。
   */
  subject: "地理",
  /** 首页的完整标题（浏览器标签、搜索结果）。 */
  homeTitle: "GEOHOT 地理热点 — 地理动态精选与每日日报",
  /**
   * 一句话介绍：搜索引擎、分享卡片、RSS、llms.txt 会用。
   * 分享卡片只排得下大约 78 个字，这里留出余量。
   */
  description: "盯住台站、卫星机构、统计与规划部门、期刊和研究者的信源，先预筛再按空间显著性打两次分，把同一件事的多方报道并成一个事件，写成中文标题与摘要，每天早上出一份日报。",
  /** 首页左上角和侧边栏下面的一行小字。 */
  tagline: "值得关注的地理动态",
  /** 界面语言（HTML lang、og:locale）。 */
  locale: "zh-CN",
  /**
   * 默认域名，只在没设置 SITE_URL 时使用。本地跑就是 localhost:3000；
   * 上线时把占位域名 geohot.local 换成真实域名，写进环境变量 SITE_URL，不要改这里。
   */
  defaultUrl: "http://localhost:3000",
  /**
   * MCP 工具名的前缀（小写字母、数字、下划线），工具会叫 geohot_get_latest、geohot_search……
   * 已经有人接入后就不要再改。
   */
  mcpPrefix: "geohot",
  /**
   * 安全联系邮箱（选填）。留 null 时 `/.well-known/security.txt` 返回 404、`llms.txt` 省略联系一行——
   * 站主已填真实 QQ 邮箱：security.txt 与 llms.txt 的联系一行自动出现；后台给读者的回复也走这个邮箱发。
   */
  contactEmail: "xxc200707@qq.com" as string | null,
  /**
   * 公开仓库地址（选填）。填了侧边栏底部会出现「GitHub 开源」按钮（移动端在「更多」页），
   * 留 null 则整块不渲染。指向别人的仓库前先确认自己有权这么链。
   */
  repoUrl: "https://github.com/xxc2007/GeoHot" as string | null,
  /** 页脚的一行小字（选填）。 */
  footerNote: "基于开源的热点聚合框架搭建",
  /**
   * 中国大陆网站的 ICP 备案号（选填），填了就显示在页脚并链接到工信部备案系统。
   * TODO（站长）：备案号只能由主办者本人申请后填写，这里留空字符串，页面就不显示，不要编造。
   */
  icp: "" as string | null,
  /** 结构化数据里的网站运营者（搜索引擎用）。 */
  organization: {
    name: "GEOHOT",
    /**
     * 创始人（选填）：{ name, url, description }。
     * 站长本人愿意署名时把 name 换成真名、url 换成他本人的主页；
     * 没有真名之前就用编辑部，不要替站点编一个人名（这段会进 schema.org 的 founder）。
     */
    founder: { name: "地理热点编辑部" } as null | { name: string; url?: string; description?: string },
  },
  /** 抓取信源时报上的名字（User-Agent 里用），不要冒用别的站。 */
  crawlerName: "GEOHOTBot",
} as const;

/**
 * 分享卡片模板版本。网页把值拼到 og:image 的 `?v=` 上，改版时旧 CDN 缓存会因 URL 变化自动失效；
 * API 的 OG_TEMPLATE_VERSION 直接读它，保证两边永远一致。
 */
export const SHARE_CARD_VERSION = "og-2026-12-27.4";

/**
 * 英文界面（/en 前缀页）的站点文案。品牌仍叫 GEOHOT；上面的中文导出一律不动。
 * description 是如实概括，五个事实一个不少：盯守信源、按空间显著性两次打分、同一事件多方报道
 * 并成一个事件、标题与摘要保持中文、每天早上出一份日报——英文页不给读者"内容也是英文"的错觉。
 * 长度以 seo.ts 的 160 字符截断为上限写的，别超过。
 */
export const SITE_EN = {
  homeTitle: "GEOHOT — Geography news worth watching",
  description:
    "GEOHOT: watched geographic sources, events scored twice by spatial salience, multiple reports merged into one, and daily briefs. The English edition reads the same public record as the Chinese site.",
  tagline: "Geography news worth watching",
} as const;

/** 关于页的文案。数字（信源数、收录数、精选数、日报期数）来自站内实时统计，不用写在这里。 */
export const ABOUT = {
  kicker: `关于 ${SITE.name}`,
  /** 大标题：第一行正常颜色，第二行强调色。 */
  headline: ["关于这片土地的消息每天都有，", "有依据、值得写的，只有几条。"] as [string, string],
  /** 标题下面的一段话。{sources} 会换成实时的信源数。 */
  lead: `${SITE.name} 替你盯着 {sources} 个地理信源：抓取、归并、打分、精选，按空间显著性决定谁能进当天的日报，每天早上 8 点出一份日报。免费，不用注册。`,
  /** 信源河动画下面的四个环节（栏目标题固定在页面里：采集 / 收录 / 精选 / 成刊）。 */
  steps: {
    collect: "台站与卫星机构报的地震、台风、洪水，统计与区划部门给的人口和边界数字，地理学期刊的研究，做区域研究和野外考察的人写的长文；最快的源 30 分钟看一次，多数源每一到四小时看一次。",
    store: "抓到的都存下来，同一场地震、同一份数据的多家报道并成一个事件；只计入热度的账号也算在内。热度看的是有几家独立来源在写同一件事，48 小时的窗口、24 小时降一半，热点榜由此算出。",
    /* 这里只描述站点真正执行的关口（预筛 + 两次独立打分 + 门槛），不宣称是谁或什么在执行打分：
       换成人工策划、换成真实模型，这几句都仍然成立。别在这里加「AI 自动生成」一类说法。 */
    select: "先看是不是地理的事、有没有实在信息；过了再按空间显著性打两次分（0-100），两次之和过门槛才入选——影响尺度大、多家独立报道、有数据或图件影像支撑的才排得靠前。这套标准和把它挡在外面的规则（旅游软文、研学招生、景区通稿）都是编辑部写定的。",
    publish: "每天 08:00 出当天的日报，周一出周报，每月 1 日出月报；条目按热度排，每条都留着原文地址，方便你回去核对。想第一时间收到，用 RSS、API 或 MCP 订阅就好。",
  },
  /**
   * 作者块（选填），null 就不显示。
   * avatarSourceId：一个 X 账号信源的 id，头像取它的（选填）。
   * 联系渠道走反馈页与 contactEmail（QQ 邮箱）；没有二维码卡片，字段不再保留。
   * TODO（站长）：下面的自我介绍按编辑部写的，如果改成个人署名，记得和页面里“做这个站的人”的说法对齐。
   */
  maker: {
    name: "熊鑫晨",
    greeting: [
      "这里每天收一遍地理相关的动静：哪家台站发了数据，哪条河的走向有了新说法，哪份规划落到哪一片地方。",
      "能被写进来的，得说清发生在哪儿、影响多大、是谁先报的，最好还有图、有数。原文都在每条下面留着，重要数字请回原文看一眼。",
    ],
    avatarSourceId: null as string | null,
  } as null | {
    name: string;
    greeting: string[];
    avatarSourceId?: string | null;
  },
  /** 页面底部的版权与下架说明（结尾会接“反馈页”的链接）。 */
  copyright: `${SITE.name} 是聚合摘要和阅读索引，原文版权归各台站、机构、期刊和媒体所有。如果你是来源方，希望更正、下架或调整展示方式，可以通过`,
} as const;

/** “地理日报”这类说法：行业词和名词之间，英文词加空格，中文词不加。 */
export function withSubject(noun: string): string {
  return /[A-Za-z0-9]$/.test(SITE.subject) ? `${SITE.subject} ${noun}` : `${SITE.subject}${noun}`;
}

/**
 * 主题页（`/topics`）的文案。三个分组名与各自那句说明**不在这里**——它们跟着词表走
 * （`industry/topics.json` 的 `groups`，经 `/api/site/topics` 发到页面上）。
 * `lead` 里的 `{groups}` 由页面按分组名拼出来，`{count}` 是主题数（实时数出来的）。
 */
export const TOPICS_PAGE = {
  metaTitle: "主题",
  metaDescription: "按区域与机构、自然与人文领域、内容与题材聚合的地理主题页：青藏高原、环太平洋火山地震带、东部沿海城市群，中国地震台网、USGS、中国气象局、NOAA、NASA、哥白尼计划等发布主体。",
  heading: `按主题看${SITE.subject}`,
  lead: "按{groups}浏览 {count} 个主题，持续汇集近期焦点与精选。",
} as const;
