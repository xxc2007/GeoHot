// Unit tests for the paper OA PDF resolver: URL identity parsing, landing-page metadata,
// candidate validation (must really be a PDF) and the Unpaywall/Semantic Scholar/Crossref fallbacks.
// No network and no database: every request goes through an injected fetch.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  defaultPaperPdfEmail,
  normalizeArxivId,
  normalizeDoi,
  parseLandingMeta,
  parsePaperIdentity,
  probePdfUrl,
  resolvePaperPdf,
  titlesMatch,
} from "@aihot/backend/publication/paper-pdf";

const EMAIL = "oa-test@example.org";

function fakeFetch(routes: Record<string, (url: string, init?: RequestInit) => Response | Promise<Response>>, log: string[] = []): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    log.push(url);
    for (const [prefix, make] of Object.entries(routes).sort((a, b) => b[0].length - a[0].length)) {
      if (url === prefix || url.startsWith(prefix)) return make(url, init);
    }
    throw new Error("unexpected fetch: " + url);
  }) as typeof fetch;
}

function pdfResponse(url?: string, contentType = "application/pdf"): Response {
  const res = new Response("%PDF-1.7\n% test pdf", { status: 200, headers: { "content-type": contentType } });
  if (url) Object.defineProperty(res, "url", { value: url });
  return res;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function htmlResponse(html: string, status = 200, url?: string): Response {
  const res = new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8" } });
  if (url) Object.defineProperty(res, "url", { value: url });
  return res;
}

test("normalizeDoi / normalizeArxivId clean URL noise", () => {
  assert.equal(normalizeDoi("https://doi.org/10.1029/2026GL126471"), null, "a full URL is not a bare DOI");
  assert.equal(normalizeDoi("10.1029/2026GL126471?af=R"), "10.1029/2026GL126471");
  assert.equal(normalizeDoi("10.1002%2Fecy.70649"), "10.1002/ecy.70649");
  assert.equal(normalizeDoi("10.3389/feart.2026.2010136/full"), "10.3389/feart.2026.2010136");
  assert.equal(normalizeDoi("10.11821/dlyj020250791."), "10.11821/dlyj020250791");
  assert.equal(normalizeDoi("not-a-doi"), null);
  assert.equal(normalizeArxivId("arXiv:2507.12622v2.pdf"), "2507.12622");
  assert.equal(normalizeArxivId("math.GT/0309136v1"), "math.GT/0309136");
  assert.equal(normalizeArxivId("hess-26-1-2026"), null);
});

test("parsePaperIdentity recognises the paper sources in the frontier feeds", () => {
  const cases: Array<[string, Partial<NonNullable<ReturnType<typeof parsePaperIdentity>>> | null]> = [
    ["https://doi.org/10.5194/acp-26-17487-2026", { kind: "doi", doi: "10.5194/acp-26-17487-2026" }],
    ["https://doi.org/10.5194/egusphere-2026-5571", { kind: "doi", doi: "10.5194/egusphere-2026-5571" }],
    ["https://acp.copernicus.org/articles/26/17487/2026/acp-26-17487-2026.pdf", { kind: "doi", doi: "10.5194/acp-26-17487-2026" }],
    ["https://egusphere.copernicus.org/preprints/2026/egusphere-2026-5571/", { kind: "doi", doi: "10.5194/egusphere-2026-5571" }],
    ["https://agupubs.onlinelibrary.wiley.com/doi/10.1029/2026GL126471?af=R", { kind: "doi", doi: "10.1029/2026GL126471" }],
    ["https://esajournals.onlinelibrary.wiley.com/doi/10.1002/ecy.70649?af=R", { kind: "doi", doi: "10.1002/ecy.70649" }],
    ["https://www.nature.com/articles/s41598-026-80580-4", { kind: "doi", doi: "10.1038/s41598-026-80580-4" }],
    ["https://www.nature.com/articles/d41586-026-03868-5", null],
    ["https://www.frontiersin.org/articles/10.3389/feart.2026.2010136", { kind: "doi", doi: "10.3389/feart.2026.2010136", pdfHint: "https://www.frontiersin.org/articles/10.3389/feart.2026.2010136/pdf" }],
    ["https://www.frontiersin.org/journals/earth-science/articles/10.3389/feart.2026.2010136/full", { kind: "doi", doi: "10.3389/feart.2026.2010136", pdfHint: "https://www.frontiersin.org/journals/earth-science/articles/10.3389/feart.2026.2010136/pdf" }],
    ["https://link.springer.com/article/10.1007/s11255-026-05474-w", { kind: "doi", doi: "10.1007/s11255-026-05474-w" }],
    ["https://journals.sagepub.com/doi/abs/10.1177/23998083261502967?af=R", { kind: "doi", doi: "10.1177/23998083261502967" }],
    ["https://www.tandfonline.com/doi/full/10.1080/13658816.2026.2756585?af=R", { kind: "doi", doi: "10.1080/13658816.2026.2756585" }],
    ["https://www.pnas.org/doi/abs/10.1073/pnas.2620906123?af=R", { kind: "doi", doi: "10.1073/pnas.2620906123" }],
    ["https://journals.plos.org/climate/article?id=10.1371/journal.pclm.0001069", { kind: "doi", doi: "10.1371/journal.pclm.0001069", pdfHint: "https://journals.plos.org/climate/article/file?id=10.1371%2Fjournal.pclm.0001069&type=printable" }],
    ["https://www.sciencedirect.com/science/article/pii/S0016703726006563?dgcid=rss_sd_all", { kind: "pii", pii: "S0016703726006563" }],
    ["https://arxiv.org/abs/2507.12622", { kind: "arxiv", arxivId: "2507.12622" }],
    ["https://arxiv.org/pdf/2507.12622v1", { kind: "arxiv", arxivId: "2507.12622" }],
    ["https://www.biorxiv.org/content/10.1101/2026.01.01.123456v2.full", { kind: "doi", doi: "10.1101/2026.01.01.123456" }],
    ["https://pmc.ncbi.nlm.nih.gov/articles/PMC1234567/", { kind: "pmcid", pmcid: "PMC1234567" }],
    ["https://bdj.pensoft.net/article/212675/", { kind: "landing", landingUrl: "https://bdj.pensoft.net/article/212675/" }],
    ["https://jbgs.arphahub.com/article/204958/", { kind: "landing", landingUrl: "https://jbgs.arphahub.com/article/204958/" }],
    ["https://eartharxiv.org/repository/view/17026/", { kind: "landing", landingUrl: "https://eartharxiv.org/repository/view/17026/" }],
    ["https://hal.science/hal-05864333v1", { kind: "landing", landingUrl: "https://hal.science/hal-05864333v1" }],
    ["https://ecoconference.kpi.ua/article/view/373314", { kind: "landing", landingUrl: "https://ecoconference.kpi.ua/article/view/373314" }],
    ["https://www.dlyj.ac.cn/CN/10.11821/dlyj020250791", { kind: "doi", doi: "10.11821/dlyj020250791", landingUrl: "https://www.dlyj.ac.cn/CN/10.11821/dlyj020250791" }],
  ];
  for (const [url, expected] of cases) {
    const got = parsePaperIdentity(url);
    if (expected === null) assert.equal(got, null, url);
    else {
      assert.ok(got, url);
      for (const [key, value] of Object.entries(expected)) assert.equal((got as unknown as Record<string, unknown>)[key], value, url + " " + key);
    }
  }
  for (const url of [
    "https://news.berkeley.edu/2025/01/01/some-research-story/",
    "https://phys.org/news/2026-12-new-geology-paper.html",
    "https://theconversation.com/some-commentary-123456",
    "https://www.dlyj.ac.cn/CN/Y2026/V48/I1/1",
    "javascript:alert(1)",
    "not a url",
  ]) {
    assert.equal(parsePaperIdentity(url), null, url);
  }
});

test("parseLandingMeta reads citation_pdf_url / citation_doi in either attribute order", () => {
  const html = `<html><head>
    <meta name="citation_doi" content="10.3897/BDJ.14.e212675"/>
    <meta content="https://bdj.pensoft.net/article/212675/download/pdf/" name="citation_pdf_url">
    <link rel="alternate" type="application/pdf" href="/article/212675/alt.pdf">
  </head></html>`;
  const meta = parseLandingMeta(html, "https://bdj.pensoft.net/article/212675/");
  assert.equal(meta.doi, "10.3897/BDJ.14.e212675");
  assert.deepEqual(meta.pdfUrls, [
    "https://bdj.pensoft.net/article/212675/download/pdf/",
    "https://bdj.pensoft.net/article/212675/alt.pdf",
  ]);
  const chinese = parseLandingMeta(`<meta name="citation_pdf_url" content="/CN/PDF/10.12082/dqxxkx.2026.260268"/>`, "https://www.dqxxkx.cn/CN/10.12082/dqxxkx.2026.260268");
  assert.deepEqual(chinese.pdfUrls, ["https://www.dqxxkx.cn/CN/PDF/10.12082/dqxxkx.2026.260268"]);
});

test("resolver: arXiv gets a deterministic PDF URL and is verified over HTTP", async () => {
  const calls: string[] = [];
  const fetch = fakeFetch({ "https://arxiv.org/pdf/2507.12622": () => pdfResponse() }, calls);
  const r = await resolvePaperPdf({ articleId: "a1", url: "https://arxiv.org/abs/2507.12622" }, { fetch, email: EMAIL, timeoutMs: 500 });
  assert.equal(r.status, "available");
  assert.equal(r.pdfUrl, "https://arxiv.org/pdf/2507.12622");
  assert.equal(r.source, "arxiv");
  assert.equal(r.arxivId, "2507.12622");
  assert.equal(r.verifiedBy, "http_pdf");
  assert.deepEqual(calls, ["https://arxiv.org/pdf/2507.12622"]);
});

test("resolver: Frontiers stores the stable candidate PDF URL after validating the redirect", async () => {
  const hint = "https://www.frontiersin.org/articles/10.3389/feart.2026.2010136/pdf";
  const final = "https://www.frontiersin.org/journals/earth-science/articles/10.3389/feart.2026.2010136/pdf";
  const fetch = fakeFetch({ [hint]: () => pdfResponse(final) });
  const r = await resolvePaperPdf({ articleId: "a2", url: "https://www.frontiersin.org/articles/10.3389/feart.2026.2010136" }, { fetch, email: EMAIL, timeoutMs: 500 });
  assert.equal(r.status, "available");
  assert.equal(r.pdfUrl, hint);
  assert.equal(r.source, "frontiers");
  assert.equal(r.doi, "10.3389/feart.2026.2010136");
});

test("resolver: a publisher-wall failure on Nature/Springer is cached as none and skips the S2 fallback", async () => {
  const doi = "10.1038/s41598-026-80580-4";
  const pdf = "https://www.nature.com/articles/s41598-026-80580-4_reference.pdf";
  const calls: string[] = [];
  const fetch = fakeFetch({
    "https://api.unpaywall.org/v2/": () => jsonResponse({ is_oa: true, best_oa_location: { url_for_pdf: pdf, license: "cc-by", host_type: "publisher" }, oa_locations: [] }),
    [pdf]: () => { throw new Error("fetch failed: ECONNRESET"); },
    "https://api.semanticscholar.org/graph/v1/paper/": () => jsonResponse({ error: "not found" }, 404),
  }, calls);
  const r = await resolvePaperPdf({ articleId: "a2b", url: "https://doi.org/" + doi }, { fetch, email: EMAIL, timeoutMs: 500 });
  assert.equal(r.status, "none");
  assert.equal(r.reason, "no_direct_pdf");
  assert.ok(!calls.some((u) => u.includes("semanticscholar")), "walled-only Unpaywall candidates skip the extra S2 lookup");
});

test("resolver: Copernicus DOI maps to its journal PDF URL", async () => {
  const pdf = "https://acp.copernicus.org/articles/26/17487/2026/acp-26-17487-2026.pdf";
  const fetch = fakeFetch({ [pdf]: () => pdfResponse() });
  const r = await resolvePaperPdf({ articleId: "a3", url: "https://doi.org/10.5194/acp-26-17487-2026" }, { fetch, email: EMAIL, timeoutMs: 500 });
  assert.equal(r.status, "available");
  assert.equal(r.pdfUrl, pdf);
  assert.equal(r.source, "copernicus");
});

test("resolver: Unpaywall OA url_for_pdf accepted with application/octet-stream + %PDF- magic", async () => {
  const doi = "10.1234/example.2026.1";
  const repo = "https://repo.example/download/1";
  const body = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
  const calls: string[] = [];
  const fetch = fakeFetch({
    "https://api.unpaywall.org/v2/": () => jsonResponse({
      is_oa: true, oa_status: "green",
      best_oa_location: { url_for_pdf: repo, license: "cc-by", host_type: "repository" },
      oa_locations: [{ url_for_pdf: repo, license: "cc-by", host_type: "repository" }],
    }),
    [repo]: () => new Response(body, { status: 200, headers: { "content-type": "application/octet-stream" } }),
  }, calls);
  const r = await resolvePaperPdf({ articleId: "a4", url: "https://doi.org/" + doi }, { fetch, email: EMAIL, timeoutMs: 500 });
  assert.equal(r.status, "available");
  assert.equal(r.pdfUrl, repo);
  assert.equal(r.source, "unpaywall");
  assert.equal(r.license, "cc-by");
  assert.equal(r.hostType, "repository");
  assert.equal(r.doi, doi);
  assert.match(calls[0]!, /api\.unpaywall\.org\/v2\/10\.1234%2Fexample\.2026\.1\?email=/);
});

test("resolver: OA metadata whose URL returns HTML is rejected (no fake button)", async () => {
  const doi = "10.5555/html.2026.2";
  const pdfUrl = "https://publisher.example/article.pdf";
  const calls: string[] = [];
  const fetch = fakeFetch({
    "https://api.unpaywall.org/v2/": () => jsonResponse({ is_oa: true, best_oa_location: { url_for_pdf: pdfUrl, license: "cc-by", host_type: "publisher" }, oa_locations: [] }),
    [pdfUrl]: () => htmlResponse("<html><body>Sign in to read</body></html>"),
    "https://api.semanticscholar.org/graph/v1/paper/": () => jsonResponse({ error: "not found" }, 404),
  }, calls);
  const r = await resolvePaperPdf({ articleId: "a5", url: "https://doi.org/" + doi }, { fetch, email: EMAIL, timeoutMs: 500 });
  assert.equal(r.status, "none");
  assert.equal(r.reason, "no_direct_pdf");
  assert.ok(calls.some((u) => u.includes("semanticscholar")), "S2 fallback was tried when Unpaywall's link failed validation");
});

test("resolver: closed article stops at Unpaywall (no S2 call, cached as none)", async () => {
  const calls: string[] = [];
  const fetch = fakeFetch({
    "https://api.unpaywall.org/v2/": () => jsonResponse({ is_oa: false, oa_status: "closed", best_oa_location: null, oa_locations: [] }),
  }, calls);
  const r = await resolvePaperPdf({ articleId: "a6", url: "https://journals.sagepub.com/doi/abs/10.1177/23998083261502967" }, { fetch, email: EMAIL, timeoutMs: 500 });
  assert.equal(r.status, "none");
  assert.equal(r.reason, "closed_access");
  assert.equal(calls.length, 1);
});

test("resolver: Unpaywall 404 falls through to Semantic Scholar openAccessPdf", async () => {
  const doi = "10.1234/s2.2026.7";
  const pdf = "https://repo.example/s2-paper.pdf";
  const fetch = fakeFetch({
    "https://api.unpaywall.org/v2/": () => htmlResponse("not found", 404),
    "https://api.semanticscholar.org/graph/v1/paper/": () => jsonResponse({ openAccessPdf: { url: pdf, license: "CCBY" } }),
    [pdf]: () => pdfResponse(),
  });
  const r = await resolvePaperPdf({ articleId: "a7", url: "https://doi.org/" + doi }, { fetch, email: EMAIL, timeoutMs: 500 });
  assert.equal(r.status, "available");
  assert.equal(r.pdfUrl, pdf);
  assert.equal(r.source, "semantic_scholar");
  assert.equal(r.license, "CCBY");
});

test("resolver: Unpaywall 404 + S2 404 → none no_oa_location", async () => {
  const fetch = fakeFetch({
    "https://api.unpaywall.org/v2/": () => htmlResponse("not found", 404),
    "https://api.semanticscholar.org/graph/v1/paper/": () => jsonResponse({ error: "not found" }, 404),
  });
  const r = await resolvePaperPdf({ articleId: "a8", url: "https://doi.org/10.11821/dlyj020250791" }, { fetch, email: EMAIL, timeoutMs: 500 });
  assert.equal(r.status, "none");
  assert.equal(r.reason, "no_oa_location");
  assert.equal(r.doi, "10.11821/dlyj020250791");
});

test("resolver: Unpaywall 5xx is a retryable error, missing email is an error", async () => {
  const fetch = fakeFetch({ "https://api.unpaywall.org/v2/": () => new Response("upstream down", { status: 503 }) });
  const r = await resolvePaperPdf({ articleId: "a9", url: "https://doi.org/10.1234/x.1" }, { fetch, email: EMAIL, timeoutMs: 500 });
  assert.equal(r.status, "error");
  assert.equal(r.reason, "server_error");
  const noEmail = await resolvePaperPdf({ articleId: "a9b", url: "https://doi.org/10.1234/x.2" }, { fetch, email: "", timeoutMs: 500 });
  assert.equal(noEmail.status, "error");
  assert.equal(noEmail.reason, "missing_email");
});

test("resolver: Pensoft landing page citation_pdf_url → verified PDF", async () => {
  const landing = "https://bdj.pensoft.net/article/212675/";
  const pdf = "https://bdj.pensoft.net/article/212675/download/pdf/";
  const fetch = fakeFetch({
    [landing]: () => htmlResponse(`<meta name="citation_doi" content="10.3897/BDJ.14.e212675"/><meta name="citation_pdf_url" content="${pdf}"/>`),
    [pdf]: () => pdfResponse(),
  });
  const r = await resolvePaperPdf({ articleId: "a10", url: landing }, { fetch, email: EMAIL, timeoutMs: 500 });
  assert.equal(r.status, "available");
  assert.equal(r.pdfUrl, pdf);
  assert.equal(r.source, "pensoft");
  assert.equal(r.doi, "10.3897/BDJ.14.e212675");
});

test("resolver: Chinese journal landing page with octet-stream PDF bytes is accepted", async () => {
  const landing = "https://www.resci.cn/CN/10.18402/resci.2026.09.13";
  const pdf = "https://www.resci.cn/CN/PDF/10.18402/resci.2026.09.13";
  const fetch = fakeFetch({
    [landing]: () => htmlResponse(`<meta name="citation_pdf_url" content="${pdf}"/>`),
    [pdf]: () => pdfResponse(undefined, "application/octet-stream"),
  });
  const r = await resolvePaperPdf({ articleId: "a11", url: landing }, { fetch, email: EMAIL, timeoutMs: 500 });
  assert.equal(r.status, "available");
  assert.equal(r.pdfUrl, pdf);
  assert.equal(r.source, "publisher");
  assert.equal(r.doi, "10.18402/resci.2026.09.13");
});

test("resolver: Unpaywall OA without url_for_pdf reads citation_pdf_url from its landing page", async () => {
  const landing = "https://www.sciencedirect.com/science/article/pii/S0016703726006563";
  const pdf = "https://www.sciencedirect.com/science/article/pii/S0016703726006563/pdfft?download=true";
  const fetch = fakeFetch({
    "https://api.unpaywall.org/v2/": () => jsonResponse({
      is_oa: true,
      best_oa_location: { url_for_pdf: null, url_for_landing_page: landing, license: "cc-by", host_type: "publisher" },
      oa_locations: [],
    }),
    [landing]: () => htmlResponse(`<meta name="citation_pdf_url" content="${pdf}"/>`),
    [pdf]: () => pdfResponse(),
  });
  const r = await resolvePaperPdf({ articleId: "a12", url: "https://doi.org/10.1016/j.geoderma.2026.117800" }, { fetch, email: EMAIL, timeoutMs: 500 });
  assert.equal(r.status, "available");
  assert.equal(r.pdfUrl, pdf);
  assert.equal(r.source, "unpaywall");
  assert.equal(r.license, "cc-by");
});

test("resolver: Unpaywall OA with only a blocked landing page is none (not an error)", async () => {
  const calls: string[] = [];
  const fetch = fakeFetch({
    "https://api.unpaywall.org/v2/": () => jsonResponse({ is_oa: true, best_oa_location: { url_for_pdf: null, url_for_landing_page: "https://doi.org/10.1111/sed.70096", license: null, host_type: "publisher" }, oa_locations: [] }),
    "https://doi.org/10.1111/sed.70096": () => htmlResponse("forbidden", 403),
    "https://api.semanticscholar.org/graph/v1/paper/": () => jsonResponse({ error: "slow down" }, 429),
  }, calls);
  const r = await resolvePaperPdf({ articleId: "a16", url: "https://doi.org/10.1111/sed.70096" }, { fetch, email: EMAIL, timeoutMs: 500 });
  assert.equal(r.status, "none");
  assert.equal(r.reason, "no_direct_pdf");
});

test("resolver: Unpaywall 404 + S2 429 → none no_oa_location (S2 failure is not a retryable error)", async () => {
  const fetch = fakeFetch({
    "https://api.unpaywall.org/v2/": () => htmlResponse("not found", 404),
    "https://api.semanticscholar.org/graph/v1/paper/": () => jsonResponse({ error: "rate limit" }, 429),
  });
  const r = await resolvePaperPdf({ articleId: "a17", url: "https://doi.org/10.1234/s2-limit.1" }, { fetch, email: EMAIL, timeoutMs: 500 });
  assert.equal(r.status, "none");
  assert.equal(r.reason, "no_oa_location");
});

test("resolver: OA candidate whose PDF probe times out is cached as none (no error churn)", async () => {
  const timeout = Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
  const pdf = "https://repo.example/slow.pdf";
  const fetch = fakeFetch({
    "https://api.unpaywall.org/v2/": () => jsonResponse({ is_oa: true, best_oa_location: { url_for_pdf: pdf, license: "cc-by", host_type: "repository" }, oa_locations: [] }),
    [pdf]: () => { throw timeout; },
    "https://api.semanticscholar.org/graph/v1/paper/": () => jsonResponse({ error: "not found" }, 404),
  });
  const r = await resolvePaperPdf({ articleId: "a18", url: "https://doi.org/10.1234/slow.1" }, { fetch, email: EMAIL, timeoutMs: 500 });
  assert.equal(r.status, "none");
  assert.equal(r.reason, "no_direct_pdf");
});

test("resolver: ScienceDirect PII → Crossref title match → DOI → Unpaywall PDF", async () => {
  const title = "Spatial patterns of soil organic carbon along the Loess Plateau";
  const doi = "10.1016/j.geoderma.2026.117800";
  const pdf = "https://www.sciencedirect.com/science/article/pii/S0016703726006563/pdfft?download=true";
  const fetch = fakeFetch({
    "https://api.crossref.org/works?": () => jsonResponse({ message: { items: [{ DOI: doi, title: [title] }] } }),
    "https://api.unpaywall.org/v2/": () => jsonResponse({ is_oa: true, best_oa_location: { url_for_pdf: pdf, license: "cc-by", host_type: "publisher" }, oa_locations: [] }),
    [pdf]: () => pdfResponse(),
  });
  const r = await resolvePaperPdf({ articleId: "a13", url: "https://www.sciencedirect.com/science/article/pii/S0016703726006563", originalTitle: title }, { fetch, email: EMAIL, timeoutMs: 500 });
  assert.equal(r.status, "available");
  assert.equal(r.doi, doi);
  assert.equal(r.pdfUrl, pdf);
});

test("resolver: transient PDF timeout becomes a retryable error; non-paper URLs never fetch", async () => {
  const timeout = Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
  const fetch = fakeFetch({ "https://arxiv.org/pdf/2507.12622": () => { throw timeout; } });
  const r = await resolvePaperPdf({ articleId: "a14", url: "https://arxiv.org/abs/2507.12622" }, { fetch, email: EMAIL, timeoutMs: 500 });
  assert.equal(r.status, "error");
  assert.equal(r.reason, "timeout");

  const calls: string[] = [];
  const none = await resolvePaperPdf(
    { articleId: "a15", url: "https://news.berkeley.edu/2026/01/01/a-news-story/" },
    { fetch: fakeFetch({}, calls), email: EMAIL },
  );
  assert.equal(none.status, "none");
  assert.equal(none.reason, "not_paper");
  assert.equal(calls.length, 0);
});

test("probePdfUrl: rejects HTML / empty bodies, accepts %PDF- only with PDF content type or octet-stream", async () => {
  const asHtml = fakeFetch({ "https://x.example/a": () => htmlResponse("<html>no</html>") });
  assert.equal((await probePdfUrl("https://x.example/a", { fetch: asHtml, timeoutMs: 500 })).ok, false);
  const wrongMagic = fakeFetch({ "https://x.example/b": () => new Response("<html>no</html>", { status: 200, headers: { "content-type": "application/octet-stream" } }) });
  assert.equal((await probePdfUrl("https://x.example/b", { fetch: wrongMagic, timeoutMs: 500 })).ok, false);
  const pdf = fakeFetch({ "https://x.example/c": () => new Response("%PDF-1.4", { status: 206, headers: { "content-type": "application/pdf" } }) });
  const ok = await probePdfUrl("https://x.example/c", { fetch: pdf, timeoutMs: 500 });
  assert.equal(ok.ok, true);
  assert.equal(ok.status, 206);
  const rate = fakeFetch({ "https://x.example/d": () => new Response("slow down", { status: 429 }) });
  const rl = await probePdfUrl("https://x.example/d", { fetch: rate, timeoutMs: 500 });
  assert.equal(rl.ok, false);
  assert.equal(rl.transient, true);
});

test("parseLandingMeta decodes HTML entities once (never double-unescapes a URL)", () => {
  const meta = parseLandingMeta(
    `<meta name="citation_pdf_url" content="https://x.example/dl?a=1&amp;b=2"><meta name="citation_pdf_url" content="https://x.example/&amp;#x2f;not-a-slash">`,
    "https://x.example/",
  );
  assert.equal(meta.pdfUrls[0], "https://x.example/dl?a=1&b=2");
  assert.ok(meta.pdfUrls[1]!.includes("&#x2f;"), "the literal entity text is kept as data, not decoded twice");
  assert.ok(!meta.pdfUrls[1]!.endsWith("/not-a-slash"));
});

test("titlesMatch requires a real title match", () => {
  assert.equal(titlesMatch("Spatial patterns of soil organic carbon", "Spatial patterns of soil organic carbon along the Loess Plateau"), true);
  assert.equal(titlesMatch("Spatial patterns of soil organic carbon", "A completely different paper about rivers"), false);
});

test("defaultPaperPdfEmail falls back to the site contact email and honours PAPER_PDF_EMAIL", () => {
  const previous = process.env.PAPER_PDF_EMAIL;
  try {
    delete process.env.PAPER_PDF_EMAIL;
    assert.equal(defaultPaperPdfEmail(), "xxc200707@qq.com");
    process.env.PAPER_PDF_EMAIL = "custom@example.org";
    assert.equal(defaultPaperPdfEmail(), "custom@example.org");
  } finally {
    if (previous === undefined) delete process.env.PAPER_PDF_EMAIL;
    else process.env.PAPER_PDF_EMAIL = previous;
  }
});
