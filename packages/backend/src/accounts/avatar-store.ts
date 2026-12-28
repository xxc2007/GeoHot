// Server-side storage and image validation for uploaded reader avatars.
// Files live under config.dataDir/avatars (production: /opt/geohot/app/.data/avatars; excluded from
// code snapshots, included in the .data backup) and are served only through the public avatar route.
// Every upload is decoded from magic bytes, re-encoded by sharp as a 512x512 WebP (auto-oriented,
// metadata stripped), and given a new random name so caches see a new URL on every replacement.
import { randomBytes } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { AVATAR_IMAGE_FILE_PATTERN } from "@aihot/contracts/account";
import { config } from "../config.ts";
import { sql } from "../db.ts";

export const AVATAR_MAX_SOURCE_BYTES = 2 * 1024 * 1024;
export const AVATAR_SIZE = 512;
export const AVATAR_MAX_INPUT_PIXELS = 20_000_000;
export const AVATAR_WEBP_QUALITY = 84;

export type AvatarImageFormat = "png" | "jpeg" | "webp";

export function isValidAvatarFileName(name: string): boolean {
  return typeof name === "string" && AVATAR_IMAGE_FILE_PATTERN.test(name);
}

export function avatarDir(): string {
  return path.join(config.dataDir, "avatars");
}

export function avatarFilePath(name: string): string | null {
  return isValidAvatarFileName(name) ? path.join(avatarDir(), name) : null;
}

/** Identify the input strictly by its file header; declared MIME types and SVG are never trusted. */
export function sniffAvatarImage(data: Buffer): AvatarImageFormat | null {
  if (!Buffer.isBuffer(data) || data.length < 12) return null;
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "jpeg";
  if (data.subarray(0, 4).toString("latin1") === "RIFF" && data.subarray(8, 12).toString("latin1") === "WEBP") return "webp";
  return null;
}

export async function processAvatarImage(data: Buffer): Promise<{ buffer: Buffer; width: number; height: number }> {
  const { data: output, info } = await sharp(data, {
    failOn: "error",
    limitInputPixels: AVATAR_MAX_INPUT_PIXELS,
    animated: false,
    sequentialRead: true,
  })
    .rotate()
    .resize(AVATAR_SIZE, AVATAR_SIZE, { fit: "cover", position: "centre" })
    .webp({ quality: AVATAR_WEBP_QUALITY, effort: 4 })
    .toBuffer({ resolveWithObject: true });
  return { buffer: output, width: info.width, height: info.height };
}

/** Write a new file under a random unguessable name (wx refuses to overwrite an existing file). */
export async function writeAvatarFile(buffer: Buffer): Promise<string> {
  const dir = avatarDir();
  await mkdir(dir, { recursive: true, mode: 0o750 });
  for (let attempt = 0; attempt < 5; attempt++) {
    const name = `${randomBytes(16).toString("hex")}.webp`;
    try {
      await writeFile(path.join(dir, name), buffer, { flag: "wx", mode: 0o640 });
      return name;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw new Error("avatar file name allocation failed");
}

export async function removeAvatarFile(name: string): Promise<void> {
  const file = avatarFilePath(name);
  if (!file) return;
  try {
    await unlink(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export async function readAvatarFile(name: string): Promise<Buffer | null> {
  const file = avatarFilePath(name);
  if (!file) return null;
  try {
    return await readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** The account that owns a stored avatar file, or null when no row references it. */
export async function findAvatarOwner(name: string): Promise<string | null> {
  if (!isValidAvatarFileName(name)) return null;
  const [row] = await sql<{ account_id: string }[]>`
    SELECT account_id::text AS account_id FROM reader_avatars WHERE file_name = ${name}`;
  return row?.account_id ?? null;
}
