// Shared account shapes and limits between the api and the reader web app. The synced document is
// three collections (stars / read / prefs) made of timestamped entries — see contracts/sync.ts.

export interface ReaderAccount {
  id: string;
  email: string;
}

export interface AccountOptions {
  /** Whether the site can send a login code email right now. */
  mail: boolean;
}

export type AccountPurpose = "login" | "logout-all" | "delete";

export const ACCOUNT_DOC_COLLECTIONS = ["stars", "read", "prefs"] as const;
export type AccountDocCollection = (typeof ACCOUNT_DOC_COLLECTIONS)[number];

export const ACCOUNT_DOC_LIMITS = {
  /** Whole document, UTF-8 bytes of its JSON (well inside the 10 MB body limit). */
  docBytes: 200_000,
  starsEntries: 1500,
  readEntries: 6000,
  prefsEntries: 16,
} as const;

/**
 * Preferences are one-key-at-a-time string values, so the reader's own display name and the built-in
 * avatar travel with the same document as the theme and the timeline order. Two of them are reader
 * identity, not cosmetics: they are shown on the personal space and in the operator's reader list.
 */
export const ACCOUNT_PREF_KEYS = ["theme", "timelineOrder", "nickname", "avatar"] as const;
export type AccountPrefKey = (typeof ACCOUNT_PREF_KEYS)[number];

/** Chooses the reader's own display name: trimmed length 1–24, no control characters. */
export const NICKNAME_MAX = 24;

/** Built-in avatar: one drawn mark plus one palette colour, picked from these fixed lists. Uploaded avatars use an `img:<file>` reference instead. */
export const AVATAR_MARKS = ["ring", "grid", "peak", "wave", "star", "compass", "leaf", "orbit"] as const;
export const AVATAR_COLORS = ["teal", "ink", "amber", "moss", "clay", "slate"] as const;
export type AvatarMark = (typeof AVATAR_MARKS)[number];
export type AvatarColor = (typeof AVATAR_COLORS)[number];
export const DEFAULT_AVATAR = "ring:teal";

/** Uploaded avatar reference: `img:` + the opaque 32-hex file name + `.webp` (never a path). */
export const AVATAR_IMAGE_PREFIX = "img:";
export const AVATAR_IMAGE_FILE_PATTERN = /^[a-f0-9]{32}\.webp$/;

export function uploadedAvatarFile(value: unknown): string | null {
  if (typeof value !== "string" || !value.startsWith(AVATAR_IMAGE_PREFIX)) return null;
  const file = value.slice(AVATAR_IMAGE_PREFIX.length);
  return AVATAR_IMAGE_FILE_PATTERN.test(file) ? file : null;
}

export function isUploadedAvatarValue(value: unknown): value is string {
  return uploadedAvatarFile(value) !== null;
}

export function uploadedAvatarValue(file: string): string {
  return `${AVATAR_IMAGE_PREFIX}${file}`;
}

/** Public API path for an uploaded avatar reference; null for built-in marks and invalid values. */
export function avatarImagePath(value: unknown): string | null {
  const file = uploadedAvatarFile(value);
  return file ? `/api/site/avatars/${file}` : null;
}

export function isNicknameValue(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return trimmed.length >= 1 && trimmed.length <= NICKNAME_MAX && !/[\u0000-\u001f\u007f]/.test(trimmed);
}

/** `mark:color`, both sides from the fixed lists above. */
export function isBuiltInAvatarValue(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 32) return false;
  const parts = value.split(":");
  if (parts.length !== 2) return false;
  return (AVATAR_MARKS as readonly string[]).includes(parts[0]!) && (AVATAR_COLORS as readonly string[]).includes(parts[1]!);
}

export function isAvatarValue(value: unknown): value is string {
  return isUploadedAvatarValue(value) || isBuiltInAvatarValue(value);
}

export function parseAvatar(value: string | null | undefined): { mark: AvatarMark; color: AvatarColor } {
  const text = typeof value === "string" && isBuiltInAvatarValue(value) ? value : DEFAULT_AVATAR;
  const [mark, color] = text.split(":");
  return { mark: mark as AvatarMark, color: color as AvatarColor };
}

export function avatarValue(mark: AvatarMark, color: AvatarColor): string {
  return `${mark}:${color}`;
}
