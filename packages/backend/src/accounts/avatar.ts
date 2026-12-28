// Upload one reader avatar: strict size/magic-byte validation, sharp re-encode (512x512 WebP, no
// metadata), random immutable file name, one active file per account, and per-account update limits.
// The returned reference goes into the account sync document as prefs.avatar = "img:<file>".
import { sql } from "../db.ts";
import { uploadedAvatarValue } from "@aihot/contracts/account";
import { AccountError } from "./service.ts";
import {
  AVATAR_MAX_SOURCE_BYTES,
  processAvatarImage,
  removeAvatarFile,
  sniffAvatarImage,
  writeAvatarFile,
} from "./avatar-store.ts";

export const AVATAR_MIN_INTERVAL_MS = 10_000;
export const AVATAR_MAX_UPDATES_PER_HOUR = 8;

const updateWindows = new Map<string, number[]>();

/** Test helper: forget the in-memory hourly update windows. */
export function resetAvatarRateWindows(): void {
  updateWindows.clear();
}

function admitAvatarWindow(accountId: string, now: number): number | null {
  const list = (updateWindows.get(accountId) ?? []).filter((t) => now - t < 3_600_000);
  if (list.length >= AVATAR_MAX_UPDATES_PER_HOUR) {
    updateWindows.set(accountId, list);
    const oldest = list[0] ?? now;
    return Math.max(1, Math.ceil((3_600_000 - (now - oldest)) / 1000));
  }
  list.push(now);
  updateWindows.set(accountId, list);
  if (updateWindows.size > 5000) {
    for (const [key, times] of updateWindows) {
      if (!times.length || now - times[times.length - 1]! > 3_600_000) updateWindows.delete(key);
    }
  }
  return null;
}

export interface AvatarUploadInput {
  data: Buffer;
  declaredType?: string | null;
}

export interface AvatarUploadResult {
  avatar: string;
  file: string;
  url: string;
  bytes: number;
  width: number;
  height: number;
}

export async function uploadReaderAvatar(accountId: string, input: AvatarUploadInput, now = Date.now()): Promise<AvatarUploadResult> {
  const data = input.data;
  if (!Buffer.isBuffer(data) || data.length === 0) {
    throw new AccountError(400, "avatar_invalid_image", "请选择要上传的图片。");
  }
  if (input.declaredType === "image/svg+xml") {
    throw new AccountError(400, "avatar_invalid_type", "仅支持 PNG、JPG 或 WebP 图片。");
  }
  if (data.length > AVATAR_MAX_SOURCE_BYTES) {
    throw new AccountError(413, "avatar_too_large", "图片大小不能超过 2 MB。");
  }
  if (!sniffAvatarImage(data)) {
    throw new AccountError(400, "avatar_invalid_type", "仅支持 PNG、JPG 或 WebP 图片。");
  }
  let processed: { buffer: Buffer; width: number; height: number };
  try {
    processed = await processAvatarImage(data);
  } catch {
    throw new AccountError(400, "avatar_invalid_image", "图片无法解析，请换一张图片重试。");
  }
  const limited = admitAvatarWindow(accountId, now);
  if (limited !== null) {
    throw new AccountError(429, "avatar_limited", "头像更新太频繁，请稍后再试。", { retryAfter: limited });
  }
  const fileName = await writeAvatarFile(processed.buffer);
  try {
    const oldFile = await sql.begin(async (tx) => {
      const [account] = await tx<{ id: string }[]>`SELECT id FROM reader_accounts WHERE id = ${accountId} FOR UPDATE`;
      if (!account) throw new AccountError(401, "unauthorized", "请先登录账号。");
      const [old] = await tx<{ file_name: string; updated_at: Date }[]>`
        SELECT file_name, updated_at FROM reader_avatars WHERE account_id = ${accountId} FOR UPDATE`;
      if (old) {
        const elapsed = now - new Date(old.updated_at).getTime();
        if (elapsed < AVATAR_MIN_INTERVAL_MS) {
          const retryAfter = Math.max(1, Math.ceil((AVATAR_MIN_INTERVAL_MS - elapsed) / 1000));
          throw new AccountError(429, "avatar_limited", `头像更新太频繁，请 ${retryAfter} 秒后再试。`, { retryAfter });
        }
      }
      await tx`
        INSERT INTO reader_avatars (account_id, file_name, bytes, width, height, updated_at)
        VALUES (${accountId}, ${fileName}, ${processed.buffer.length}, ${processed.width}, ${processed.height}, to_timestamp(${now} / 1000.0))
        ON CONFLICT (account_id) DO UPDATE SET
          file_name = EXCLUDED.file_name,
          bytes = EXCLUDED.bytes,
          width = EXCLUDED.width,
          height = EXCLUDED.height,
          updated_at = EXCLUDED.updated_at`;
      return old?.file_name ?? null;
    });
    if (oldFile) await removeAvatarFile(oldFile).catch(() => {});
  } catch (error) {
    await removeAvatarFile(fileName).catch(() => {});
    throw error;
  }
  return {
    avatar: uploadedAvatarValue(fileName),
    file: fileName,
    url: `/api/site/avatars/${fileName}`,
    bytes: processed.buffer.length,
    width: processed.width,
    height: processed.height,
  };
}
