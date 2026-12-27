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

export const ACCOUNT_PREF_KEYS = ["theme", "timelineOrder"] as const;
export type AccountPrefKey = (typeof ACCOUNT_PREF_KEYS)[number];
