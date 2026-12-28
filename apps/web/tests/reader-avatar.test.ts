// ReaderAvatar renders an uploaded avatar reference as an image under the site's base path and
// keeps the built-in SVG mark for built-in values or invalid/unknown references.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

test("ReaderAvatar shows uploaded images and falls back to the built-in mark", async () => {
  const server = await createServer({
    configFile: false,
    root: path.resolve(import.meta.dirname, ".."),
    server: { middlewareMode: true },
    appType: "custom",
  });
  try {
    const mod = await server.ssrLoadModule("/app/components/ui/ReaderAvatar.tsx");
    const ReaderAvatar = mod.ReaderAvatar as ComponentType<{ value: string | null | undefined; name: string; className?: string }>;
    const file = "cccccccccccccccccccccccccccccccc.webp";
    const uploaded = renderToStaticMarkup(createElement(ReaderAvatar, { value: "img:" + file, name: "阿樵", className: "size-9" }));
    assert.match(uploaded, /<img /);
    assert.ok(uploaded.includes("/api/site/avatars/" + file), "uploaded avatar points at the public image route");
    assert.match(uploaded, /aria-label="阿樵"/);
    assert.match(uploaded, /class="size-full object-cover"/);
    const builtin = renderToStaticMarkup(createElement(ReaderAvatar, { value: "star:amber", name: "阿樵", className: "size-9" }));
    assert.match(builtin, /<svg /);
    assert.doesNotMatch(builtin, /<img /);
    const invalid = renderToStaticMarkup(createElement(ReaderAvatar, { value: "img:not-valid", name: "阿樵" }));
    assert.match(invalid, /<svg /);
    assert.doesNotMatch(invalid, /<img /);
  } finally {
    await server.close();
  }
});