// Bump this when the PDF/DOCX layout, fonts or labels change: it is part of every cache key/ETag,
// so old files become unreachable and are swept by the cache's LRU without any explicit purge.
export const EXPORT_TEMPLATE_VERSION = "export-2026-12-28.1";

export const EXPORT_MIME = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
} as const;

export const EXPORT_EXT = { pdf: "pdf", docx: "docx" } as const;
