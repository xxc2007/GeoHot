// Browser-side avatar preparation helpers: file checks and centre-crop geometry (no DOM needed).
import assert from "node:assert/strict";
import { test } from "node:test";
import { AVATAR_SOURCE_MAX_BYTES, AvatarClientError, squareCrop, validateAvatarFile } from "../app/lib/avatar-image.ts";

function codeOf(error: unknown): string | null {
  return error instanceof AvatarClientError ? error.code : null;
}

test("avatar picker accepts PNG/JPEG/WebP up to 2 MB and rejects other types and oversized files", () => {
  for (const type of ["image/png", "image/jpeg", "image/webp"]) {
    assert.doesNotThrow(() => validateAvatarFile({ type, size: 1024 }));
  }
  assert.doesNotThrow(() => validateAvatarFile({ type: "image/png", size: AVATAR_SOURCE_MAX_BYTES }));
  for (const type of ["image/svg+xml", "image/gif", "text/plain", "", undefined]) {
    assert.throws(() => validateAvatarFile({ type, size: 1024 }), (e: unknown) => codeOf(e) === "type");
  }
  assert.throws(() => validateAvatarFile({ type: "image/jpeg", size: AVATAR_SOURCE_MAX_BYTES + 1 }), (e: unknown) => codeOf(e) === "size");
  assert.throws(() => validateAvatarFile({ type: "image/jpeg", size: 0 }), (e: unknown) => codeOf(e) === "type");
  assert.throws(() => validateAvatarFile(null), (e: unknown) => codeOf(e) === "type");
});

test("squareCrop centres the largest square for landscape, portrait, square and odd sizes", () => {
  assert.deepEqual(squareCrop(800, 400), { sx: 200, sy: 0, size: 400 });
  assert.deepEqual(squareCrop(300, 900), { sx: 0, sy: 300, size: 300 });
  assert.deepEqual(squareCrop(500, 500), { sx: 0, sy: 0, size: 500 });
  assert.deepEqual(squareCrop(101, 50), { sx: 25, sy: 0, size: 50 });
  assert.deepEqual(squareCrop(0, 100), { sx: 0, sy: 0, size: 0 });
});