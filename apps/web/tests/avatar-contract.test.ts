// Uploaded avatar references in the shared contract: parsing, validation, URL generation and
// compatibility with the existing built-in mark:colour values.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_AVATAR,
  avatarImagePath,
  isAvatarValue,
  isUploadedAvatarValue,
  parseAvatar,
  uploadedAvatarFile,
  uploadedAvatarValue,
} from "@aihot/contracts/account";

const file = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4.webp";
const ref = `img:${file}`;

test("uploaded avatar references parse, validate and generate their public path", () => {
  assert.equal(uploadedAvatarFile(ref), file);
  assert.equal(uploadedAvatarFile(` ${ref}`), null, "no whitespace allowed");
  assert.equal(uploadedAvatarFile(`img:../${file}`), null, "path traversal rejected");
  assert.equal(uploadedAvatarFile(`img:${file}.png`), null, "only .webp accepted");
  assert.equal(uploadedAvatarFile(`img:${"A".repeat(32)}.webp`), null, "uppercase hex rejected");
  assert.equal(uploadedAvatarFile("star:amber"), null);
  assert.equal(isUploadedAvatarValue(ref), true);
  assert.equal(isUploadedAvatarValue("ring:teal"), false);
  assert.equal(uploadedAvatarValue(file), ref);
  assert.equal(avatarImagePath(ref), `/api/site/avatars/${file}`);
  assert.equal(avatarImagePath("star:amber"), null);
  assert.equal(avatarImagePath(`img:../${file}`), null);
  assert.equal(isAvatarValue(ref), true, "uploaded refs are valid avatar preference values");
  assert.equal(isAvatarValue("star:amber"), true);
  assert.equal(isAvatarValue("unicorn:pink"), false);
});

test("uploaded avatar refs fall back to the built-in default when a mark is requested", () => {
  assert.deepEqual(parseAvatar(ref), parseAvatar(DEFAULT_AVATAR));
  assert.deepEqual(parseAvatar("star:amber"), { mark: "star", color: "amber" });
});