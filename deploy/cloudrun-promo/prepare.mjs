import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";

const SOURCE_DIR = path.resolve(import.meta.dirname, "../../docs/promo");
const PUBLIC_DIR = path.resolve(import.meta.dirname, "public");

const FILES = [
  "index.html",
  "poster.jpg",
  "geohot-promo.mp4",
  "geohot-promo-en.mp4",
  "geohot-promo-nobgm.mp4",
];

function digestFile(filePath) {
  const buf = readFileSync(filePath);
  return {
    size: buf.byteLength,
    sha256: createHash("sha256").update(buf).digest("hex"),
  };
}

rmSync(PUBLIC_DIR, { recursive: true, force: true });
mkdirSync(PUBLIC_DIR, { recursive: true });

let totalBytes = 0;
for (const name of FILES) {
  const src = path.join(SOURCE_DIR, name);
  const dst = path.join(PUBLIC_DIR, name);
  const srcStat = statSync(src);
  if (!srcStat.isFile()) {
    throw new Error(`Expected regular file: ${src}`);
  }
  const before = digestFile(src);
  copyFileSync(src, dst);
  const after = digestFile(dst);
  if (before.size !== after.size || before.sha256 !== after.sha256) {
    throw new Error(
      `Verification failed for ${name}: src=(${before.size}B ${before.sha256}) dst=(${after.size}B ${after.sha256})`,
    );
  }
  totalBytes += after.size;
  console.log(`${name}\t${after.size}B\t${after.sha256.slice(0, 12)}`);
}

console.log(`Total prepared: ${totalBytes}B (${(totalBytes / (1024 * 1024)).toFixed(2)} MiB) -> ${PUBLIC_DIR}`);
