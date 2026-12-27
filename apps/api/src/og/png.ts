// Minimal streaming PNG writer for tall posters.
// A 1080×30 000 RGB image is ~97 MB raw; holding that plus sharp's canvas in the API process (MemoryMax
// 320 MB in production) is not safe. Each tile is decoded to raw RGB one at a time and fed through a
// single zlib deflate stream that emits IDAT chunks incrementally, so peak memory stays at one tile.
import { crc32, createDeflate } from "node:zlib";
import { once } from "node:events";

function pngChunk(type: string, data: Buffer): Buffer {
  const out = Buffer.allocUnsafe(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)) >>> 0, 8 + data.length);
  return out;
}

export interface PngStreamOptions {
  /** zlib level (0-9); 6 balances CPU and size for text-heavy posters. */
  level?: number;
}

/**
 * Encode an 8-bit RGB PNG of width×height from an async stream of raw RGB row blocks (top to bottom).
 * Every block must contain a whole number of rows; the total must equal height. Filter type 0 is used on
 * each row (the standard choice for rendered UI/text images; zlib still finds the repetition in flat areas).
 */
export async function encodePngFromRgb(
  width: number,
  height: number,
  rows: AsyncIterable<Buffer>,
  options: PngStreamOptions = {},
): Promise<Buffer> {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) throw new Error("invalid PNG dimensions");
  if (width > 0x7fffffff || height > 0x7fffffff) throw new Error("PNG dimensions exceed the format limit");
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter method
  ihdr[12] = 0; // interlace

  const deflate = createDeflate({ level: options.level ?? 6 });
  const idat: Buffer[] = [];
  let pending: Buffer[] = [];
  let pendingBytes = 0;
  const flush = () => {
    if (pendingBytes === 0) return;
    const data = pending.length === 1 ? pending[0]! : Buffer.concat(pending, pendingBytes);
    idat.push(pngChunk("IDAT", data));
    pending = [];
    pendingBytes = 0;
  };
  deflate.on("data", (chunk: Buffer) => {
    pending.push(chunk);
    pendingBytes += chunk.length;
    if (pendingBytes >= 262144) flush();
  });
  const finished = new Promise<void>((resolve, reject) => {
    deflate.on("end", () => resolve());
    deflate.on("error", reject);
  });

  const rowBytes = width * 3;
  let rowCount = 0;
  for await (const block of rows) {
    if (block.length % rowBytes !== 0) throw new Error("RGB row block is not a whole number of rows");
    const count = block.length / rowBytes;
    if (rowCount + count > height) throw new Error("more rows than the declared PNG height");
    // Prefix every row with filter byte 0 in one buffer, so the deflate stream gets one write per tile.
    const filtered = Buffer.allocUnsafe(count * (rowBytes + 1));
    for (let y = 0; y < count; y++) {
      filtered[y * (rowBytes + 1)] = 0;
      block.copy(filtered, y * (rowBytes + 1) + 1, y * rowBytes, (y + 1) * rowBytes);
    }
    if (!deflate.write(filtered)) await once(deflate, "drain");
    rowCount += count;
  }
  if (rowCount !== height) throw new Error(`PNG rows ${rowCount} do not match declared height ${height}`);
  deflate.end();
  await finished;
  flush();
  return Buffer.concat([signature, pngChunk("IHDR", ihdr), ...idat, pngChunk("IEND", Buffer.alloc(0))]);
}

/** Width and height from a PNG's IHDR, without decoding the image. */
export function pngSize(png: Buffer): { width: number; height: number } | null {
  if (png.length < 24 || png.readUInt32BE(0) !== 0x89504e47 || png.readUInt32BE(4) !== 0x0d0a1a0a) return null;
  if (png.toString("ascii", 12, 16) !== "IHDR") return null;
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}
