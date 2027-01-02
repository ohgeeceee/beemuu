/* Guard: the release workflow must publish the curated release notes.
 *
 * The build job hands tauri-action a generic body, because the notes file for
 * the tag cannot be read there. `publish-release` is the only place the
 * release page can get its real notes, and it silently shipped the generic
 * body for every release up to v6.0.0 — the file existed, nothing applied it.
 * This guard fails if that wiring is ever dropped or made conditional on
 * nothing.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "../../..");
const WORKFLOW = path.join(ROOT, ".github", "workflows", "release.yml");

function publishStep() {
  const yaml = fs.readFileSync(WORKFLOW, "utf8");
  /* The publish job is the only job that un-drafts the release. */
  const index = yaml.indexOf("gh release edit");
  assert.notEqual(index, -1, "release.yml must un-draft the release somewhere");
  return yaml.slice(Math.max(0, index - 2000));
}

test("the release workflow actually publishes", () => {
  assert.match(publishStep(), /--draft=false/, "the release must leave draft state");
});

test("the release workflow applies the tag's curated notes", () => {
  const step = publishStep();
  assert.match(step, /NOTES="RELEASE_NOTES_\$\{RELEASE_TAG\}\.md"/, "the notes path must be derived from the tag");
  assert.match(step, /--notes-file "\$NOTES"/, "the notes file must be passed to gh release edit");
  assert.match(step, /-f "\$NOTES" *\]/, "the notes file must be applied only when it exists in the tagged tree");
});

test("a missing notes file is announced, not silently published", () => {
  const step = publishStep();
  assert.match(step, /::warning title=Release notes::/, "publishing without notes must warn");
});

test("the current version ships curated release notes", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const notes = fs.readdirSync(ROOT).filter((name) => name === `RELEASE_NOTES_v${pkg.version}.md`);
  assert.equal(notes.length, 1, `expected RELEASE_NOTES_v${pkg.version}.md for v${pkg.version}, found ${notes.length}`);
});
