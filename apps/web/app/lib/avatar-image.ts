// Browser-side avatar preparation: validate the picked file, centre-crop it to a square, scale
// to 512px and encode WebP in the browser before upload. The server repeats every check and
// re-encodes again; this only keeps uploads small and gives the reader an immediate preview.
export const AVATAR_SOURCE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export const AVATAR_SOURCE_MAX_BYTES = 2 * 1024 * 1024;
export const AVATAR_OUTPUT_SIZE = 512;

export type AvatarClientErrorCode = "type" | "size" | "decode" | "encode";

export class AvatarClientError extends Error {
  readonly code: AvatarClientErrorCode;
  constructor(code: AvatarClientErrorCode, message: string) {
    super(message);
    this.name = "AvatarClientError";
    this.code = code;
  }
}

export function validateAvatarFile(file: { type?: string; size?: number } | null | undefined): void {
  if (!file || typeof file.type !== "string" || !(AVATAR_SOURCE_TYPES as readonly string[]).includes(file.type)) {
    throw new AvatarClientError("type", "unsupported avatar type");
  }
  if (typeof file.size !== "number" || file.size <= 0) throw new AvatarClientError("type", "empty avatar file");
  if (file.size > AVATAR_SOURCE_MAX_BYTES) throw new AvatarClientError("size", "avatar too large");
}

/** Centre-crop coordinates (source pixels) for the largest square inside a width x height image. */
export function squareCrop(width: number, height: number): { sx: number; sy: number; size: number } {
  const safeW = Math.max(0, Math.floor(width));
  const safeH = Math.max(0, Math.floor(height));
  const size = Math.min(safeW, safeH);
  if (!size) return { sx: 0, sy: 0, size: 0 };
  return { sx: Math.floor((safeW - size) / 2), sy: Math.floor((safeH - size) / 2), size };
}

interface DecodedImage {
  source: CanvasImageSource;
  width: number;
  height: number;
  close?: () => void;
}

async function decodeImageFile(file: File): Promise<DecodedImage> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    } catch {
      // Fall through to <img> decoding below.
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    if (typeof img.decode === "function") await img.decode();
    else {
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error("decode failed"));
      });
    }
    if (!img.naturalWidth || !img.naturalHeight) throw new Error("empty image");
    return { source: img, width: img.naturalWidth, height: img.naturalHeight };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function prepareAvatarImage(file: File): Promise<Blob> {
  validateAvatarFile(file);
  let decoded: DecodedImage;
  try {
    decoded = await decodeImageFile(file);
  } catch {
    throw new AvatarClientError("decode", "cannot decode avatar image");
  }
  try {
    const crop = squareCrop(decoded.width, decoded.height);
    if (!crop.size) throw new AvatarClientError("decode", "empty avatar image");
    const canvas = document.createElement("canvas");
    canvas.width = AVATAR_OUTPUT_SIZE;
    canvas.height = AVATAR_OUTPUT_SIZE;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new AvatarClientError("encode", "canvas unavailable");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(decoded.source, crop.sx, crop.sy, crop.size, crop.size, 0, 0, AVATAR_OUTPUT_SIZE, AVATAR_OUTPUT_SIZE);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.88));
    if (!blob || blob.size === 0) throw new AvatarClientError("encode", "avatar encode failed");
    return blob;
  } catch (error) {
    if (error instanceof AvatarClientError) throw error;
    throw new AvatarClientError("encode", "avatar encode failed");
  } finally {
    decoded.close?.();
  }
}
