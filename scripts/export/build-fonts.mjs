// Build the OFL subsets in assets/export-fonts from the full Noto Serif SC OTFs.
//
// The PDF exporter embeds these files with pdfkit; the servers have NO system CJK fonts, so the
// repository is the only source of glyphs. Two coverage tiers keep the bundle bounded:
//   · noto-serif-sc-400.otf — Regular covers the full GBK two-byte area (so rare place/person/species
//     characters such as 喆 / 蠵 never become tofu in body copy), ~6.7 MB;
//   · noto-serif-sc-600.otf / -700.otf — SemiBold/Bold cover GB2312 + punctuation/symbols + every
//     non-ASCII character the exporter's own templates print (headlines fall back to Regular for a
//     character missing here), ~2.4 MB each.
//
// Usage (build machine; sources are cached in os.tmpdir() and hash-checked):
//   EXPORT_FONT_SRC_DIR=<dir with NotoSerifSC-{Regular,SemiBold,Bold}.otf> node scripts/export/build-fonts.mjs
// Without EXPORT_FONT_SRC_DIR the three OTFs are downloaded from notofonts/noto-cjk (raw.githubusercontent.com).
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import subsetFont from "subset-font";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const OUT_DIR = path.join(ROOT, "assets", "export-fonts");
const SRC_DIR = process.env.EXPORT_FONT_SRC_DIR || path.join(tmpdir(), "geohot-export-fonts-src");
const SOURCES = {
  Regular: { file: "NotoSerifSC-Regular.otf", sha256: "e8f396decc1f0963a016a989c3d8852e863d1350996f573860a80767c83a1cd3" },
  SemiBold: { file: "NotoSerifSC-SemiBold.otf", sha256: "517d9736136b3b4e9aea742a7e1acda1922aea91a4425bd8db79281934055bf5" },
  Bold: { file: "NotoSerifSC-Bold.otf", sha256: "24693d48bdb9152f0a06b02af625638a1097abd6de4010ebba027f6e82710527" },
};
const BASE_URL = "https://raw.githubusercontent.com/notofonts/noto-cjk/main/Serif/SubsetOTF/SC/";
const LICENSE_URL = "https://raw.githubusercontent.com/notofonts/noto-cjk/main/Serif/LICENSE";

const rangeChars = (a, b, into) => { for (let cp = a; cp <= b; cp++) into.add(String.fromCodePoint(cp)); };
const PUNCT = "—…·「」『』《》〈〉（）【】〔〕％‰℃°±×÷≈≤≥→←↑↓㎡㎞・⁻²¹–①②③④⑤⑥⑦⑧⑨⑩　　 ";
const RARE = "喆蠵鲲鳌鑫淼焱垚犇骉羴猋";
const templateChars = () => {
  const chars = new Set();
  const dir = path.join(ROOT, "packages", "backend", "src", "export");
  if (existsSync(dir)) for (const f of readdirSync(dir)) if (f.endsWith(".ts")) for (const ch of readFileSync(path.join(dir, f), "utf8")) if (ch.codePointAt(0) > 0x7f) chars.add(ch);
  return chars;
};
function charset(kind) {
  const chars = new Set();
  // ASCII printable, Latin-1, punctuation, superscripts/subscripts, currency, letterlike, arrows, math,
  // CJK punctuation, fullwidth forms — the ranges an article can carry in addition to Hanzi.
  rangeChars(0x20, 0x7e, chars);
  rangeChars(0xa0, 0xff, chars);
  rangeChars(0x2000, 0x206f, chars);
  rangeChars(0x2070, 0x209f, chars);
  rangeChars(0x20a0, 0x20bf, chars);
  rangeChars(0x2100, 0x214f, chars);
  rangeChars(0x2190, 0x21ff, chars);
  rangeChars(0x2200, 0x22ff, chars);
  rangeChars(0x3000, 0x303f, chars);
  rangeChars(0xff00, 0xffef, chars);
  const dec = new TextDecoder("gb18030", { fatal: false });
  const add = (lead, trail) => {
    const s = dec.decode(new Uint8Array([lead, trail]));
    if (s && s.length === 1 && s !== "\uFFFD") chars.add(s);
  };
  if (kind === "gbk") {
    for (let lead = 0x81; lead <= 0xfe; lead++) for (let trail = 0x40; trail <= 0xfe; trail++) if (trail !== 0x7f) add(lead, trail);
  } else {
    for (let lead = 0xa1; lead <= 0xf7; lead++) for (let trail = 0xa1; trail <= 0xfe; trail++) add(lead, trail);
  }
  for (const ch of PUNCT + RARE) chars.add(ch);
  for (const ch of templateChars()) chars.add(ch);
  return [...chars].join("");
}

async function ensureSource(name) {
  const { file, sha256 } = SOURCES[name];
  const fromEnv = process.env.EXPORT_FONT_SRC_DIR ? path.join(process.env.EXPORT_FONT_SRC_DIR, file) : null;
  const cached = path.join(SRC_DIR, file);
  let p = fromEnv && existsSync(fromEnv) ? fromEnv : cached;
  if (!existsSync(p)) {
    mkdirSync(SRC_DIR, { recursive: true });
    console.log("downloading", file);
    const res = await fetch(BASE_URL + file);
    if (!res.ok) throw new Error("download failed " + file + " HTTP " + res.status);
    writeFileSync(cached, Buffer.from(await res.arrayBuffer()));
    p = cached;
  }
  const digest = createHash("sha256").update(readFileSync(p)).digest("hex");
  if (digest !== sha256) throw new Error("sha256 mismatch for " + p + ": " + digest);
  return p;
}

mkdirSync(OUT_DIR, { recursive: true });
const fullGbk = charset("gbk");
const reduced = charset("gb2312");
console.log("charsets:", "gbk", [...fullGbk].length, "gb2312+", [...reduced].length);
const plan = [
  ["Regular", "noto-serif-sc-400.otf", fullGbk],
  ["SemiBold", "noto-serif-sc-600.otf", reduced],
  ["Bold", "noto-serif-sc-700.otf", reduced],
];
for (const [weight, outName, text] of plan) {
  const src = await ensureSource(weight);
  // noLayoutClosure/noHinting: HarfBuzz's layout-closure blows up on the Bold/SemiBold CFF tables at this
  // charset size; CJK text needs no GSUB/GPOS shaping, and PDF renderers supply their own hinting.
  const out = await subsetFont(readFileSync(src), text, { noLayoutClosure: true, noHinting: true });
  const dest = path.join(OUT_DIR, outName);
  writeFileSync(dest, out);
  console.log(outName, (out.length / 1048576).toFixed(2), "MB");
}
const licRes = await fetch(LICENSE_URL);
if (licRes.ok) writeFileSync(path.join(OUT_DIR, "LICENSE"), await licRes.text());
else {
  const local = path.join(SRC_DIR, "LICENSE");
  if (existsSync(local)) writeFileSync(path.join(OUT_DIR, "LICENSE"), readFileSync(local));
  else console.warn("LICENSE not written (download failed " + licRes.status + ")");
}
