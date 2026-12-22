"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..", "..");
const html = fs.readFileSync(path.join(ROOT, "src", "index.html"), "utf8");
const css = fs.readFileSync(path.join(ROOT, "src", "css", "app.css"), "utf8");

test("index.html includes semantic landmarks and service-bay ARIA region", () => {
  assert.match(html, /<header\b/);
  assert.match(html, /<nav\b[^>]*aria-label=/);
  assert.match(html, /<main\b/);
  assert.match(html, /id="service-bay-summary"[^>]*aria-labelledby="service-bay-heading"/);
  assert.match(html, /id="service-bay-body"[^>]*aria-live="polite"/);
});

test("index.html has no duplicate element IDs", () => {
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  const seen = new Set();
  const dupes = [];
  for (const id of ids) {
    if (seen.has(id)) dupes.push(id);
    seen.add(id);
  }
  assert.deepEqual(dupes, [], `Duplicate IDs found: ${dupes.join(", ")}`);
});

test("app.css defines narrow-screen media queries and light/dark focus-visible outlines", () => {
  assert.match(css, /@media\s*\(\s*max-width:\s*768px\s*\)/);
  assert.match(css, /@media\s*\(\s*max-width:\s*480px\s*\)/);
  assert.match(css, /button:focus-visible/);
  assert.match(css, /body\[data-theme="dark"\]\s+button:focus-visible/);
  assert.match(css, /body\[data-theme="dark"\]\s+textarea:focus-visible/);
  assert.match(css, /\.service-bay-body/);
});
