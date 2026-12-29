// Open-access PDF metadata for frontier paper items.
//
// One rule: an item only gets a PDF link when a direct PDF URL was actually fetched and confirmed to
// be a PDF (content-type application/pdf, or an octet-stream download whose bytes start with %PDF-).
// There is no paywall bypass, no metadata-only trust, and no reader-time call to external APIs:
// resolution happens in the worker/backfill and the result is cached in article_paper_pdfs.
//
// Sources, in the order a resolver tries them:
//   · arXiv (deterministic PDF URL from the arXiv id)
//   · publisher OA patterns we can derive from the article URL/DOI (Copernicus, Frontiers, PLOS)
//   · landing-page citation_pdf_url for OA journals/preprints (Pensoft/ARPHA, EarthArXiv, HAL,
//     OJS journals, Chinese geography journals on their own sites)
//   · Unpaywall by DOI (free, email required, 100k/day) — the main cross-publisher OA index
//   · Semantic Scholar openAccessPdf as fallback when Unpaywall has no record or no working direct link
//   · Crossref title lookup only to turn a ScienceDirect PII into a DOI first
import { SITE } from "@aihot/industry/site";

export type PaperPdfStatus = "available" | "none" | "error";

export type PaperPdfReason =
  | "not_paper"
  | "closed_access"
  | "no_oa_location"
  | "no_direct_pdf"
  | "landing_unreachable"
  | "missing_email"
  | "bad_email"
  | "rate_limited"
  | "timeout"
  | "network"
  | "http_error"
  | "server_error"
  | "internal";

export type PaperPdfSource = "arxiv" | "copernicus" | "frontiers" | "plos" | "publisher" | "pensoft" | "eartharxiv" | "hal" | "europe_pmc" | "pmc" | "unpaywall" | "semantic_scholar";

export interface PaperIdentity {
  kind: "doi" | "arxiv" | "pmcid" | "landing" | "pii";
  doi: string | null;
  arxivId: string | null;
  pmcid: string | null;
  /** Landing page to read citation_pdf_url / citation_doi from (OA journal, repository, Chinese journal). */
  landingUrl: string | null;
  /** ScienceDirect PII, turned into a DOI via Crossref title lookup. */
  pii: string | null;
  /** A direct PDF URL already implied by the article URL (Frontiers/PLOS/Copernicus host forms). */
  pdfHint: string | null;
}

export interface PaperPdfInput {
  articleId: string;
  url: string;
  title?: string | null;
  originalTitle?: string | null;
}

export interface PaperPdfResolution {
  status: PaperPdfStatus;
  reason: PaperPdfReason | null;
  doi: string | null;
  arxivId: string | null;
  pmcid: string | null;
  pdfUrl: string | null;
  source: PaperPdfSource | null;
  license: string | null;
  hostType: string | null;
  verifiedBy: "http_pdf" | null;
  error: string | null;
}

export interface PaperPdfDeps {
  fetch?: typeof fetch;
  /** Contact email for Unpaywall / Crossref polite pools; defaults to PAPER_PDF_EMAIL or SITE.contactEmail. */
  email?: string | null;
  timeoutMs?: number;
  paceUnpaywall?: () => Promise<void>;
  paceS2?: () => Promise<void>;
  paceCrossref?: () => Promise<void>;
}

const USER_AGENT = "GEOHOTBot/1.0 (paper PDF link check; +https://xxc2007.me/geohot/)";
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_LANDING_BYTES = 600_000;
const DOI_SHAPE = /^10\.\d{4,9}\/\S+$/;
const ARXIV_NEW = /^\d{4}\.\d{4,5}$/;
const ARXIV_OLD = /^[a-z-]+(?:\.[A-Z]{2})?\/\d{7}$/;

/** Host membership with a dot boundary: "evilwiley.com" never matches "wiley.com". */
function hostMatches(host: string, domain: string): boolean {
  const h = host.toLowerCase();
  const d = domain.toLowerCase();
  return h === d || h.endsWith("." + d);
}

export function defaultPaperPdfEmail(): string | null {
  const configured = process.env.PAPER_PDF_EMAIL?.trim();
  if (configured) return configured;
  return SITE.contactEmail ?? null;
}

export function normalizeDoi(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let value = raw.trim();
  if (!value) return null;
  try {
    value = decodeURIComponent(value);
  } catch {
    /* keep the raw spelling when it is not percent-encoded */
  }
  value = value.replace(/[?#].*$/, "").replace(/\/+$/, "");
  value = value.replace(/\/(?:full|abstract|pdf|epub|meta|reference|references)$/i, "");
  value = value.replace(/\.(?:pdf|full|html)$/i, "");
  value = value.replace(/[.,;:)\]}]+$/, "");
  return DOI_SHAPE.test(value) ? value : null;
}

export function normalizeArxivId(raw: string): string | null {
  let value = raw.trim().replace(/^arXiv:/i, "").replace(/\.pdf$/i, "").replace(/\/+$/, "");
  value = value.replace(/v\d+$/i, "");
  if (ARXIV_NEW.test(value) || ARXIV_OLD.test(value)) return value;
  return null;
}

function identity(kind: PaperIdentity["kind"], patch: Partial<PaperIdentity> = {}): PaperIdentity {
  return { kind, doi: null, arxivId: null, pmcid: null, landingUrl: null, pii: null, pdfHint: null, ...patch };
}

function doiIdentity(doi: string | null, patch: Partial<PaperIdentity> = {}): PaperIdentity | null {
  if (!doi) return null;
  return identity("doi", { doi, ...patch });
}

function copernicusPdfFromDoi(doi: string): string | null {
  if (!/^10\.5194\//i.test(doi)) return null;
  const suffix = doi.slice("10.5194/".length).toLowerCase();
  const preprint = suffix.match(/^egusphere-(\d{4})-(\d+)$/);
  if (preprint) {
    return `https://egusphere.copernicus.org/preprints/${preprint[1]}/${suffix}/${suffix}.pdf`;
  }
  const article = suffix.match(/^([a-z-]+)-(\d+)-(\d+)-(\d{4})$/);
  if (article) {
    return `https://${article[1]}.copernicus.org/articles/${article[2]}/${article[3]}/${article[4]}/${suffix}.pdf`;
  }
  return null;
}

function copernicusIdentity(host: string, path: string, rawUrl: string): PaperIdentity | null {
  if (host === "egusphere.copernicus.org") {
    const m = path.match(/^\/preprints\/(\d{4})\/(egusphere-\d{4}-\d+)(?:\/(?:[^/]*\.pdf)?)?/i);
    if (!m) return null;
    const doi = `10.5194/${m[2]!.toLowerCase()}`;
    const pdfHint = /\.pdf$/i.test(path) ? rawUrl : `https://egusphere.copernicus.org/preprints/${m[1]}/${m[2]!.toLowerCase()}/${m[2]!.toLowerCase()}.pdf`;
    return doiIdentity(doi, { pdfHint });
  }
  if (!hostMatches(host, "copernicus.org")) return null;
  const journal = host.slice(0, -".copernicus.org".length);
  const article = path.match(/^\/articles\/(\d+)\/(\d+)\/(\d{4})(?:\/(?:[^/]*-)?(?:(\d+)\/)?)?/i);
  const file = path.match(/^\/articles\/(\d+)\/(\d+)\/(\d{4})\/([a-z-]+)-\d+-\d+-\d{4}\.pdf$/i);
  if (file && file[4]!.toLowerCase() === journal.toLowerCase()) {
    const doi = `10.5194/${file[4]!.toLowerCase()}-${file[1]}-${file[2]}-${file[3]}`;
    return doiIdentity(doi, { pdfHint: rawUrl });
  }
  if (article) {
    const doi = `10.5194/${journal.toLowerCase()}-${article[1]}-${article[2]}-${article[3]}`;
    return doiIdentity(doi, {
      pdfHint: `https://${host}/articles/${article[1]}/${article[2]}/${article[3]}/${doi.slice("10.5194/".length)}.pdf`,
    });
  }
  return null;
}

/**
 * Recognise an academic paper URL and pull its identifier(s) out of the URL itself.
 * Returns null for news, magazines, university stories and other non-paper material.
 */
export function parsePaperIdentity(rawUrl: string): PaperIdentity | null {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const path = u.pathname;

  // arXiv: /abs/<id> or /pdf/<id>(.pdf)
  if (hostMatches(host, "arxiv.org")) {
    const m = path.match(/^\/(?:abs|pdf)\/(.+)$/i);
    if (m) {
      const id = normalizeArxivId(m[1]!);
      if (id) return identity("arxiv", { arxivId: id });
    }
    return null;
  }

  // PMC / Europe PMC article pages
  if (host === "pmc.ncbi.nlm.nih.gov" || host === "ncbi.nlm.nih.gov" || host === "europepmc.org") {
    const m = path.match(/\/pmc\/articles\/(PMC\d+)|\/articles\/(PMC\d+)|\/article\/PMC\/(PMC\d+)/i);
    const pmcid = m?.[1] ?? m?.[2] ?? m?.[3];
    if (pmcid) return identity("pmcid", { pmcid: pmcid.toUpperCase() });
    return null;
  }

  // bioRxiv / medRxiv: DOI lives in the path (10.1101/...)
  if (hostMatches(host, "biorxiv.org") || hostMatches(host, "medrxiv.org")) {
    const m = path.match(/^\/content\/(10\.1101\/[^/?#]+)/i);
    if (!m) return null;
    const doi = normalizeDoi(m[1]!.replace(/\.(?:full|abstract|pdf)$/i, "").replace(/v\d+$/i, ""));
    return doiIdentity(doi);
  }

  // doi.org resolver links
  if (host === "doi.org" || host === "dx.doi.org") {
    const doi = normalizeDoi(path.replace(/^\/+/, ""));
    return doiIdentity(doi);
  }

  // Copernicus journals and EGUsphere preprints (all OA)
  const copernicus = copernicusIdentity(host, path, rawUrl);
  if (copernicus) return copernicus;

  // Frontiers: /articles/10.3389/... or /journals/<slug>/articles/10.3389/.../full
  if (hostMatches(host, "frontiersin.org")) {
    const m = path.match(/^(\/journals\/[^/]+)?\/articles\/(10\.3389\/[^/?#]+)/i);
    if (!m) return null;
    const doi = normalizeDoi(m[2]);
    if (!doi) return null;
    const slug = m[1] ?? "";
    const pdfHint = slug
      ? `https://www.frontiersin.org${slug}/articles/${doi}/pdf`
      : `https://www.frontiersin.org/articles/${doi}/pdf`;
    return doiIdentity(doi, { pdfHint });
  }

  // Nature portfolio: research articles are sXXXXX-YYY-ZZZZZ-W; news (d41586-...) is not a paper
  if (hostMatches(host, "nature.com")) {
    const m = path.match(/^\/articles\/(s\d{5}-\d{3}-\d{5}-[A-Za-z0-9]+)/);
    if (m) return doiIdentity(`10.1038/${m[1]}`);
    return null;
  }

  // Wiley Online Library (AGU, ESA, RMetS, RGS-IBG, etc. all live on subdomains)
  if (hostMatches(host, "onlinelibrary.wiley.com")) {
    const m = path.match(/^\/doi\/(?:(?:full|abs|pdf|pdfdirect|epdf|epub|reader)\/)?(10\.\d{4,9}\/.+)$/i);
    return doiIdentity(normalizeDoi(m?.[1]));
  }

  // Springer Link
  if (host === "link.springer.com") {
    const m = path.match(/^\/(?:article|chapter)\/(10\.\d{4,9}\/.+)$/i);
    return doiIdentity(normalizeDoi(m?.[1]));
  }

  // SAGE, Taylor & Francis, PNAS, ACS, Science, OUP, Cambridge, Cell, BMJ: /doi/(abs|full|pdf)?/10.x
  if (/(^|\.)(sagepub\.com|tandfonline\.com|pnas\.org|pubs\.acs\.org|science\.org|academic\.oup\.com|cambridge\.org|cell\.com|bmj\.com)$/.test(host)) {
    const m = path.match(/\/doi\/(?:(?:abs|full|pdf|pdfdirect|epdf|epub|reader)\/)?(10\.\d{4,9}\/.+)$/i);
    return doiIdentity(normalizeDoi(m?.[1]));
  }

  // PLOS: /<journal>/article?id=10.1371/journal.xxxx
  if (host === "journals.plos.org") {
    const journal = path.match(/^\/([a-z]+)\/article/)?.[1];
    const doi = normalizeDoi(u.searchParams.get("id"));
    if (journal && doi) {
      return doiIdentity(doi, { pdfHint: `https://journals.plos.org/${journal}/article/file?id=${encodeURIComponent(doi)}&type=printable` });
    }
    return doiIdentity(doi);
  }

  // ScienceDirect: PII only; a DOI is found later through Crossref by title
  if (hostMatches(host, "sciencedirect.com")) {
    const m = path.match(/\/science\/article\/(?:abs\/)?pii\/([A-Za-z0-9]+)/i);
    if (m) return identity("pii", { pii: m[1]!.toUpperCase() });
    return null;
  }

  // Pensoft / ARPHA journals (BDJ, Nature Conservation, One Ecosystem, JBGS...): landing page has citation_pdf_url
  if ((hostMatches(host, "pensoft.net") || hostMatches(host, "arphahub.com")) && /^\/article\/\d+\/?$/.test(path)) {
    return identity("landing", { landingUrl: rawUrl });
  }

  // EarthArXiv preprints (OSF-hosted landing page)
  if (host === "eartharxiv.org" && /^\/repository\/view\/\d+\/?$/.test(path)) {
    return identity("landing", { landingUrl: rawUrl });
  }

  // HAL open archive
  if (host === "hal.science" || host === "hal.archives-ouvertes.fr") {
    if (/^\/hal-\d+(?:v\d+)?(?:\/|$)/i.test(path)) return identity("landing", { landingUrl: rawUrl });
    return null;
  }

  // OJS journals: /article/view/<id>
  if (/^\/article\/view\/\d+/.test(path)) {
    return identity("landing", { landingUrl: rawUrl });
  }

  // Chinese journals hosted on their own sites: /CN/10.xxxx/yyyy
  const cn = path.match(/\/CN\/(10\.\d{4,9}\/.+)$/i);
  if (cn && (hostMatches(host, "cn") || hostMatches(host, "edu.cn"))) {
    const doi = normalizeDoi(cn[1]);
    if (doi) return doiIdentity(doi, { landingUrl: rawUrl });
  }

  return null;
}

function decodeHtmlAttr(value: string): string {
  // Numeric references first, named references last: an input of "&amp;#x2f;" (a literal "&#x2f;"
  // in HTML) must stay "&#x2f;" and never be decoded twice into "/".
  return value
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

export function parseLandingMeta(html: string, baseUrl: string): { pdfUrls: string[]; doi: string | null } {
  const pdfUrls: string[] = [];
  let doi: string | null = null;
  const resolve = (value: string): string | null => {
    try {
      const u = new URL(value.trim(), baseUrl);
      return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
    } catch {
      return null;
    }
  };
  const addPdf = (raw: string) => {
    const abs = resolve(raw);
    if (abs && !pdfUrls.includes(abs)) pdfUrls.push(abs);
  };

  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const attrs = new Map<string, string>();
    const re = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(tag))) {
      attrs.set(m[1]!.toLowerCase(), decodeHtmlAttr(m[2] ?? m[3] ?? m[4] ?? ""));
    }
    const name = (attrs.get("name") ?? attrs.get("property") ?? "").toLowerCase();
    const content = attrs.get("content") ?? "";
    if (!content) continue;
    if (name === "citation_pdf_url") addPdf(content);
    else if (name === "citation_doi" && !doi) doi = normalizeDoi(content);
  }
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    if (!/rel\s*=\s*["']?alternate/i.test(tag) || !/type\s*=\s*["']?application\/pdf/i.test(tag)) continue;
    const href = /href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(tag);
    if (href) addPdf(decodeHtmlAttr(href[1] ?? href[2] ?? href[3] ?? ""));
  }
  return { pdfUrls, doi };
}

interface PdfCandidate {
  url: string;
  source: PaperPdfSource;
  license: string | null;
  hostType: string | null;
}

function dedupeCandidates(list: PdfCandidate[]): PdfCandidate[] {
  const seen = new Set<string>();
  const out: PdfCandidate[] = [];
  for (const c of list) {
    if (!/^https?:\/\//i.test(c.url)) continue;
    if (seen.has(c.url)) continue;
    seen.add(c.url);
    out.push(c);
  }
  return out;
}

function sourceForLanding(url: string): PaperPdfSource {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (hostMatches(host, "pensoft.net") || hostMatches(host, "arphahub.com")) return "pensoft";
    if (hostMatches(host, "eartharxiv.org")) return "eartharxiv";
    if (hostMatches(host, "hal.science") || hostMatches(host, "archives-ouvertes.fr")) return "hal";
  } catch {
    /* fall through */
  }
  return "publisher";
}

function sourceForPdfHint(id: PaperIdentity): PaperPdfSource {
  if (id.kind === "arxiv") return "arxiv";
  if (id.kind === "doi" && id.doi) {
    if (/^10\.5194\//i.test(id.doi)) return "copernicus";
    if (/^10\.3389\//i.test(id.doi)) return "frontiers";
    if (/^10\.1371\//i.test(id.doi)) return "plos";
  }
  if (id.landingUrl) return sourceForLanding(id.landingUrl);
  if (id.pdfHint) {
    try {
      const host = new URL(id.pdfHint).hostname.toLowerCase();
      if (hostMatches(host, "frontiersin.org")) return "frontiers";
      if (hostMatches(host, "copernicus.org")) return "copernicus";
      if (hostMatches(host, "plos.org")) return "plos";
    } catch {
      /* fall through */
    }
  }
  return "publisher";
}

export function deterministicCandidates(id: PaperIdentity): PdfCandidate[] {
  const list: PdfCandidate[] = [];
  const push = (url: string | null | undefined, source: PaperPdfSource, license: string | null = null, hostType: string | null = null) => {
    if (url) list.push({ url, source, license, hostType });
  };
  if (id.pdfHint) push(id.pdfHint, sourceForPdfHint(id));
  if (id.kind === "arxiv" && id.arxivId) push(`https://arxiv.org/pdf/${id.arxivId}`, "arxiv");
  if (id.kind === "pmcid" && id.pmcid) {
    push(`https://europepmc.org/articles/${id.pmcid}?pdf=render`, "europe_pmc");
    push(`https://pmc.ncbi.nlm.nih.gov/articles/${id.pmcid}/pdf/`, "pmc");
  }
  if (id.kind === "doi" && id.doi) {
    if (/^10\.5194\//i.test(id.doi)) push(copernicusPdfFromDoi(id.doi), "copernicus");
    if (/^10\.3389\//i.test(id.doi) && !id.pdfHint) push(`https://www.frontiersin.org/articles/${id.doi}/pdf`, "frontiers");
  }
  return dedupeCandidates(list);
}

function isPdfContentType(ct: string): boolean {
  return /\bapplication\/pdf\b/i.test(ct);
}

function isOctetStream(ct: string): boolean {
  return /\boctet-stream\b/i.test(ct) || ct === "";
}

function startOfPdf(bytes: Uint8Array): boolean {
  return bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
}

async function cancelQuietly(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    /* already closed */
  }
}

async function readPrefixBytes(res: Response, max: number): Promise<Uint8Array> {
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < max) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.byteLength) {
        chunks.push(value);
        total += value.byteLength;
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* already closed */
    }
  }
  const out = new Uint8Array(Math.min(total, max));
  let offset = 0;
  for (const chunk of chunks) {
    if (offset >= out.length) break;
    const take = Math.min(chunk.byteLength, out.length - offset);
    out.set(chunk.subarray(0, take), offset);
    offset += take;
  }
  return out;
}

async function readTextPrefix(res: Response, max: number): Promise<string> {
  const bytes = await readPrefixBytes(res, max);
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

function isTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { name?: string; message?: string; code?: string };
  return e.name === "TimeoutError" || e.name === "AbortError" || /timeout|timed out|aborted/i.test(e.message ?? "") || e.code === "UND_ERR_HEADERS_TIMEOUT" || e.code === "UND_ERR_BODY_TIMEOUT";
}

export interface PdfProbeResult {
  ok: boolean;
  finalUrl: string | null;
  contentType: string;
  status: number | null;
  reason: "timeout" | "network" | "rate_limited" | "http_error" | "server_error" | "not_pdf" | null;
  transient: boolean;
}

/**
 * Fetch a candidate URL and confirm it really is a PDF. Reads at most a few KB (Range + stream
 * cancel) so validating a 50 MB paper never downloads it.
 */
export async function probePdfUrl(url: string, deps: PaperPdfDeps = {}): Promise<PdfProbeResult> {
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const attempt = async (useRange: boolean): Promise<{ res: Response } | { failed: PdfProbeResult }> => {
    const headers: Record<string, string> = { "user-agent": USER_AGENT, accept: "application/pdf,*/*;q=0.8" };
    if (useRange) headers.range = "bytes=0-2047";
    try {
      const res = await fetchImpl(url, { redirect: "follow", headers, signal: AbortSignal.timeout(timeoutMs) });
      return { res };
    } catch (error) {
      const timeout = isTimeoutError(error);
      return { failed: { ok: false, finalUrl: null, contentType: "", status: null, reason: timeout ? "timeout" : "network", transient: true } };
    }
  };

  for (let pass = 0; pass < 2; pass++) {
    const got = await attempt(pass === 0);
    if ("failed" in got) return got.failed;
    const res = got.res;
    const ct = (res.headers.get("content-type") ?? "").toLowerCase();
    const finalUrl = res.url || url;
    if (res.status === 416 && pass === 0) {
      await cancelQuietly(res);
      continue;
    }
    if (res.status === 200 || res.status === 206) {
      if (isPdfContentType(ct)) {
        await cancelQuietly(res);
        return { ok: true, finalUrl, contentType: ct, status: res.status, reason: null, transient: false };
      }
      const prefix = await readPrefixBytes(res, 16);
      if (startOfPdf(prefix) && isOctetStream(ct)) {
        return { ok: true, finalUrl, contentType: ct, status: res.status, reason: null, transient: false };
      }
      const reason: PdfProbeResult["reason"] = ct.includes("text/html") ? "not_pdf" : startOfPdf(prefix) ? "not_pdf" : "not_pdf";
      return { ok: false, finalUrl, contentType: ct, status: res.status, reason, transient: false };
    }
    await cancelQuietly(res);
    if (res.status === 429) return { ok: false, finalUrl, contentType: ct, status: res.status, reason: "rate_limited", transient: true };
    if (res.status >= 500) return { ok: false, finalUrl, contentType: ct, status: res.status, reason: "server_error", transient: true };
    return { ok: false, finalUrl, contentType: ct, status: res.status, reason: "http_error", transient: false };
  }
  return { ok: false, finalUrl: null, contentType: "", status: 416, reason: "http_error", transient: false };
}

interface CandidateOutcome {
  ok: boolean;
  link: { url: string; source: PaperPdfSource; license: string | null; hostType: string | null } | null;
  transient: boolean;
  reason: PaperPdfReason | null;
  tried: number;
}

// Subscription publishers whose PDF endpoints routinely block datacenter/bot requests or are
// unreachable from this site's network. A failed probe there is cached as "no verified PDF" (30-day
// recheck) instead of turning into repeated retry errors.
const PUBLISHER_WALL_HOSTS = [
  "nature.com", "link.springer.com", "springer.com", "onlinelibrary.wiley.com", "wiley.com",
  "pnas.org", "sciencedirect.com", "tandfonline.com", "sagepub.com", "pubs.acs.org", "science.org",
  "academic.oup.com", "cambridge.org", "cell.com", "bmj.com",
];

function isWalledPublisherHost(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return PUBLISHER_WALL_HOSTS.some((h) => host === h || host.endsWith("." + h));
  } catch {
    return false;
  }
}

async function tryCandidates(candidates: PdfCandidate[], deps: PaperPdfDeps): Promise<CandidateOutcome> {
  let tried = 0;
  let transientFailure = false;
  let transientReason: PaperPdfReason | null = null;
  let lastReason: PaperPdfReason | null = null;
  for (const cand of candidates) {
    tried += 1;
    const probe = await probePdfUrl(cand.url, deps);
    if (probe.ok) {
      // Keep the stable candidate URL: some publishers (e.g. Pensoft) redirect to an expiring signed
      // URL, while Frontiers' /articles/.../pdf redirect is stable but the candidate works just as well.
      return { ok: true, link: { url: cand.url, source: cand.source, license: cand.license, hostType: cand.hostType }, transient: false, reason: null, tried };
    }
    if (probe.transient && !isWalledPublisherHost(cand.url)) {
      transientFailure = true;
      transientReason = probe.reason === "timeout" ? "timeout" : probe.reason === "rate_limited" ? "rate_limited" : "network";
    } else {
      lastReason = probe.reason === "not_pdf" || probe.transient ? "no_direct_pdf" : "http_error";
    }
  }
  if (tried === 0) return { ok: false, link: null, transient: false, reason: null, tried: 0 };
  if (transientFailure) return { ok: false, link: null, transient: true, reason: transientReason ?? "network", tried };
  return { ok: false, link: null, transient: false, reason: lastReason ?? "no_direct_pdf", tried };
}

interface UnpaywallLocation {
  url_for_pdf?: string | null;
  url_for_landing_page?: string | null;
  url?: string | null;
  license?: string | null;
  host_type?: string | null;
  version?: string | null;
}
interface UnpaywallPayload {
  is_oa?: boolean;
  oa_status?: string | null;
  best_oa_location?: UnpaywallLocation | null;
  oa_locations?: UnpaywallLocation[] | null;
}
type UnpaywallResult =
  | { kind: "found"; isOa: boolean; payload: UnpaywallPayload }
  | { kind: "not_found" }
  | { kind: "error"; reason: PaperPdfReason };

async function lookupUnpaywall(doi: string, deps: PaperPdfDeps): Promise<UnpaywallResult> {
  const email = (deps.email ?? defaultPaperPdfEmail())?.trim();
  if (!email) return { kind: "error", reason: "missing_email" };
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  await deps.paceUnpaywall?.();
  try {
    const res = await fetchImpl(`https://api.unpaywall.org/v2/${encodeURIComponent(doi)}?email=${encodeURIComponent(email)}`, {
      headers: { "user-agent": USER_AGENT, accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 404) {
      await cancelQuietly(res);
      return { kind: "not_found" };
    }
    if (res.status === 422) {
      await cancelQuietly(res);
      return { kind: "error", reason: "bad_email" };
    }
    if (res.status === 429) {
      await cancelQuietly(res);
      return { kind: "error", reason: "rate_limited" };
    }
    if (!res.ok) {
      await cancelQuietly(res);
      return { kind: "error", reason: res.status >= 500 ? "server_error" : "http_error" };
    }
    const payload = (await res.json()) as UnpaywallPayload;
    return { kind: "found", isOa: payload.is_oa === true, payload };
  } catch (error) {
    return { kind: "error", reason: isTimeoutError(error) ? "timeout" : "network" };
  }
}

function unpaywallPdfCandidates(payload: UnpaywallPayload): PdfCandidate[] {
  const list: PdfCandidate[] = [];
  const add = (loc: UnpaywallLocation | null | undefined) => {
    if (!loc) return;
    const pdf = typeof loc.url_for_pdf === "string" ? loc.url_for_pdf.trim() : "";
    if (!pdf) return;
    list.push({ url: pdf, source: "unpaywall", license: loc.license ?? null, hostType: loc.host_type ?? null });
  };
  add(payload.best_oa_location);
  for (const loc of payload.oa_locations ?? []) add(loc);
  return dedupeCandidates(list);
}

function unpaywallLandingUrls(payload: UnpaywallPayload): Array<{ url: string; license: string | null }> {
  const out: Array<{ url: string; license: string | null }> = [];
  const seen = new Set<string>();
  const add = (loc: UnpaywallLocation | null | undefined) => {
    if (!loc) return;
    const url = typeof loc.url_for_landing_page === "string" ? loc.url_for_landing_page.trim() : typeof loc.url === "string" ? loc.url.trim() : "";
    if (!/^https?:\/\//i.test(url) || seen.has(url)) return;
    seen.add(url);
    out.push({ url, license: loc.license ?? null });
  };
  add(payload.best_oa_location);
  for (const loc of payload.oa_locations ?? []) add(loc);
  return out.slice(0, 2);
}

type S2Result = { kind: "found"; pdfUrl: string | null; license: string | null } | { kind: "not_found" } | { kind: "error"; reason: PaperPdfReason };

async function lookupSemanticScholar(doi: string, deps: PaperPdfDeps): Promise<S2Result> {
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  await deps.paceS2?.();
  try {
    const res = await fetchImpl(`https://api.semanticscholar.org/graph/v1/paper/DOI:${encodeURIComponent(doi)}?fields=openAccessPdf,externalIds`, {
      headers: { "user-agent": USER_AGENT, accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 404) {
      await cancelQuietly(res);
      return { kind: "not_found" };
    }
    if (res.status === 429) {
      await cancelQuietly(res);
      return { kind: "error", reason: "rate_limited" };
    }
    if (!res.ok) {
      await cancelQuietly(res);
      return { kind: "error", reason: res.status >= 500 ? "server_error" : "http_error" };
    }
    const body = (await res.json()) as { openAccessPdf?: { url?: string | null; license?: string | null } | null };
    const pdfUrl = typeof body.openAccessPdf?.url === "string" ? body.openAccessPdf.url.trim() : "";
    return { kind: "found", pdfUrl: pdfUrl || null, license: body.openAccessPdf?.license ?? null };
  } catch (error) {
    return { kind: "error", reason: isTimeoutError(error) ? "timeout" : "network" };
  }
}

function normalizeTitle(value: string): string {
  return value.toLowerCase().normalize("NFKD").replace(/[^a-z0-9\u4e00-\u9fff]+/g, " ").trim();
}

export function titlesMatch(a: string, b: string): boolean {
  const na = normalizeTitle(a);
  const nb = normalizeTitle(b);
  if (!na || !nb) return false;
  if (na === nb || na.includes(nb) || nb.includes(na)) return true;
  const wa = new Set(na.split(" ").filter((w) => w.length >= 3));
  const wb = new Set(nb.split(" ").filter((w) => w.length >= 3));
  if (wa.size === 0 || wb.size === 0) return false;
  let hit = 0;
  for (const w of wa) if (wb.has(w)) hit += 1;
  return hit / Math.min(wa.size, wb.size) >= 0.7;
}

type CrossrefResult = { kind: "found"; doi: string } | { kind: "not_found" } | { kind: "error"; reason: PaperPdfReason };

async function lookupDoiByTitle(title: string, deps: PaperPdfDeps): Promise<CrossrefResult> {
  if (!title || title.trim().length < 12) return { kind: "not_found" };
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const email = (deps.email ?? defaultPaperPdfEmail())?.trim();
  await deps.paceCrossref?.();
  try {
    const url = `https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(title)}&rows=1&select=DOI,title`;
    const res = await fetchImpl(url, {
      headers: { "user-agent": `${USER_AGENT}${email ? ` mailto:${email}` : ""}`, accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 404) {
      await cancelQuietly(res);
      return { kind: "not_found" };
    }
    if (!res.ok) {
      await cancelQuietly(res);
      return { kind: "error", reason: res.status === 429 ? "rate_limited" : res.status >= 500 ? "server_error" : "http_error" };
    }
    const body = (await res.json()) as { message?: { items?: Array<{ DOI?: string; title?: string[] }> } };
    const item = body.message?.items?.[0];
    const doi = normalizeDoi(item?.DOI);
    const foundTitle = Array.isArray(item?.title) ? item!.title[0] ?? "" : "";
    if (doi && !titlesMatch(title, foundTitle)) return { kind: "not_found" };
    return doi ? { kind: "found", doi } : { kind: "not_found" };
  } catch (error) {
    return { kind: "error", reason: isTimeoutError(error) ? "timeout" : "network" };
  }
}

type LandingResult =
  | { kind: "ok"; pdfUrls: string[]; doi: string | null }
  | { kind: "none"; reason: PaperPdfReason }
  | { kind: "error"; reason: PaperPdfReason };

async function fetchLanding(landingUrl: string, deps: PaperPdfDeps): Promise<LandingResult> {
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  try {
    const res = await fetchImpl(landingUrl, {
      redirect: "follow",
      headers: { "user-agent": USER_AGENT, accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404 || res.status === 410 || res.status === 451) {
      await cancelQuietly(res);
      return { kind: "none", reason: "landing_unreachable" };
    }
    if (!res.ok) {
      await cancelQuietly(res);
      return { kind: "error", reason: res.status === 429 ? "rate_limited" : res.status >= 500 ? "server_error" : "http_error" };
    }
    const ct = (res.headers.get("content-type") ?? "").toLowerCase();
    if (isPdfContentType(ct)) {
      await cancelQuietly(res);
      return { kind: "ok", pdfUrls: [res.url || landingUrl], doi: null };
    }
    const html = await readTextPrefix(res, MAX_LANDING_BYTES);
    return { kind: "ok", ...parseLandingMeta(html, res.url || landingUrl) };
  } catch (error) {
    return { kind: "error", reason: isTimeoutError(error) ? "timeout" : "network" };
  }
}

function blankResolution(ids: { doi: string | null; arxivId: string | null; pmcid: string | null }): PaperPdfResolution {
  return { status: "none", reason: null, doi: ids.doi, arxivId: ids.arxivId, pmcid: ids.pmcid, pdfUrl: null, source: null, license: null, hostType: null, verifiedBy: null, error: null };
}

function makeError(base: PaperPdfResolution, reason: PaperPdfReason, message?: string): PaperPdfResolution {
  return { ...base, status: "error", reason, error: message ?? reason };
}

function availableResolution(base: PaperPdfResolution, link: { url: string; source: PaperPdfSource; license: string | null; hostType: string | null }): PaperPdfResolution {
  return { ...base, status: "available", reason: null, pdfUrl: link.url, source: link.source, license: link.license, hostType: link.hostType, verifiedBy: "http_pdf", error: null };
}

/** Resolve one item's open-access PDF. Never throws: unexpected failures become status=error. */
export async function resolvePaperPdf(input: PaperPdfInput, deps: PaperPdfDeps = {}): Promise<PaperPdfResolution> {
  const id = parsePaperIdentity(input.url);
  const base = blankResolution({ doi: id?.doi ?? null, arxivId: id?.arxivId ?? null, pmcid: id?.pmcid ?? null });
  if (!id) return { ...base, reason: "not_paper" };

  // Track why resolution ended without a link:
  //   · errors: transient failures (timeout/network/rate limit/5xx) worth retrying later
  //   · definitiveNone: something was actually fetched and definitively was not a usable PDF, or the
  //     publisher/Unpaywall answered that there is no open-access copy
  const errors: PaperPdfReason[] = [];
  let definitiveNone = false;

  try {
    // 1. Deterministic OA publisher patterns (arXiv, Copernicus, Frontiers, PLOS).
    const deterministic = deterministicCandidates(id);
    if (deterministic.length) {
      const outcome = await tryCandidates(deterministic, deps);
      if (outcome.ok && outcome.link) return availableResolution(base, outcome.link);
      if (outcome.tried > 0) {
        if (outcome.transient) errors.push(outcome.reason ?? "network");
        else definitiveNone = true;
      }
    }

    // 2. Landing pages that carry citation_pdf_url (Pensoft/ARPHA, EarthArXiv, HAL, OJS, Chinese journals).
    let doi = id.doi;
    if (id.landingUrl) {
      const meta = await fetchLanding(id.landingUrl, deps);
      if (meta.kind === "ok") {
        if (!doi && meta.doi) {
          doi = normalizeDoi(meta.doi);
          base.doi = doi;
        }
        const candidates = dedupeCandidates(meta.pdfUrls.map((url) => ({ url, source: sourceForLanding(url), license: null, hostType: null })));
        if (candidates.length) {
          const outcome = await tryCandidates(candidates, deps);
          if (outcome.ok && outcome.link) return availableResolution(base, outcome.link);
          if (outcome.transient) errors.push(outcome.reason ?? "network");
          else definitiveNone = true;
        } else {
          definitiveNone = true;
        }
      } else if (meta.kind === "none") {
        definitiveNone = true;
      } else {
        errors.push(meta.reason);
      }
    }

    // 3. ScienceDirect PII → DOI through Crossref by title.
    if (id.kind === "pii" && id.pii) {
      const title = (input.originalTitle ?? input.title ?? "").trim();
      const found = await lookupDoiByTitle(title, deps);
      if (found.kind === "found") {
        doi = found.doi;
        base.doi = doi;
      } else if (found.kind === "error") {
        errors.push(found.reason);
      } else {
        definitiveNone = true;
      }
    }

    // 4. DOI → Unpaywall, with Semantic Scholar as a fallback.
    if (doi) {
      const up = await lookupUnpaywall(doi, deps);
      if (up.kind === "found") {
        if (!up.isOa) return { ...base, status: "none", reason: "closed_access" };
        let candidates = unpaywallPdfCandidates(up.payload);
        if (!candidates.length) {
          // Some OA records carry only a landing page (e.g. Elsevier); read its citation_pdf_url.
          for (const landing of unpaywallLandingUrls(up.payload)) {
            const meta = await fetchLanding(landing.url, deps);
            if (meta.kind === "ok") {
              const fromMeta = meta.pdfUrls.map((url) => ({
                url,
                source: sourceForLanding(url) === "publisher" ? ("unpaywall" as const) : sourceForLanding(url),
                license: landing.license,
                hostType: null,
              }));
              candidates = candidates.concat(fromMeta);
            } else if (meta.kind === "error") {
              errors.push(meta.reason);
            } else {
              definitiveNone = true;
            }
          }
          candidates = dedupeCandidates(candidates);
        }
        if (candidates.length) {
          const outcome = await tryCandidates(candidates, deps);
          if (outcome.ok && outcome.link) return availableResolution(base, outcome.link);
          // Unpaywall says OA, but no candidate verified as a PDF. Cache as none (30-day recheck)
          // instead of retrying PDF-host failures; a blocked or unreachable link must not keep the
          // article cycling through error backoff for hours.
          definitiveNone = true;
        }

        // Fallback: Semantic Scholar's openAccessPdf when Unpaywall's links did not yield a PDF.
        // If every Unpaywall candidate pointed at a known publisher wall and failed, S2 would only
        // hand back the same walled host; skip that lookup and cache the item as none. S2's own
        // 429/network failures are ignored: it is only a best-effort secondary index.
        const walledOnly = candidates.length > 0 && candidates.every((c) => isWalledPublisherHost(c.url));
        if (!walledOnly) {
          const s2 = await lookupSemanticScholar(doi, deps);
          if (s2.kind === "found" && s2.pdfUrl) {
            const s2Outcome = await tryCandidates([{ url: s2.pdfUrl, source: "semantic_scholar", license: s2.license, hostType: null }], deps);
            if (s2Outcome.ok && s2Outcome.link) return availableResolution(base, s2Outcome.link);
            definitiveNone = true;
          }
        } else {
          definitiveNone = true;
        }
        if (!definitiveNone && errors.length) return makeError(base, errors[0]!);
        return { ...base, status: "none", reason: "no_direct_pdf" };
      }
      if (up.kind === "not_found") {
        const s2 = await lookupSemanticScholar(doi, deps);
        if (s2.kind === "found" && s2.pdfUrl) {
          const s2Outcome = await tryCandidates([{ url: s2.pdfUrl, source: "semantic_scholar", license: s2.license, hostType: null }], deps);
          if (s2Outcome.ok && s2Outcome.link) return availableResolution(base, s2Outcome.link);
          definitiveNone = true;
        }
        // S2 is a best-effort fallback: its 429/network failures do not turn an Unpaywall 404 into
        // a retryable error; the item is cached as no_oa_location and rechecked in 30 days.
        if (definitiveNone) return { ...base, status: "none", reason: "no_direct_pdf" };
        if (errors.length) return makeError(base, errors[0]!);
        return { ...base, status: "none", reason: "no_oa_location" };
      }
      return makeError(base, up.reason);
    }

    // No DOI (landing-only, or PII whose title lookup found nothing): judge from what was tried.
    if (definitiveNone) return { ...base, status: "none", reason: "no_direct_pdf" };
    if (errors.length) return makeError(base, errors[0]!);
    return { ...base, status: "none", reason: "no_direct_pdf" };
  } catch (error) {
    return makeError(base, "internal", error instanceof Error ? error.message : String(error));
  }
}

/** Shared polite pacing for batch jobs. */
export function createPacer(minIntervalMs: number): () => Promise<void> {
  let next = 0;
  return async () => {
    const now = Date.now();
    const wait = Math.max(0, next - now);
    next = Math.max(now, next) + minIntervalMs;
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  };
}
