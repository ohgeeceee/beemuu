# BeeEmUu v6.1.0 — Trust and Evidence

Released 2026-12-04.

This release is about what a plugin is allowed to do, what changed in an update
before you accept it, and whether a contribution's evidence is real.

## Read-only plugin session

A marketplace plugin now reaches the vehicle only through a session created for
that run:

- **Consent is re-derived from the installed package**, not from what the plugin
  frame claims about itself. A frame that overstates its capabilities is refused.
- **Revocation takes effect immediately.** Withdrawing a capability refuses the
  next call by name; the audit view says why.
- **Live data only reaches the workers that asked for it**, and stops the moment
  the run is stopped.
- **Stop is idempotent and complete** — every subscription is released and the
  frame is removed.
- **Vehicle writes are never granted.** `clear-dtc`, `coding-write`, `ecu-write`,
  `flash-ecu`, `filesystem`, `network` and `ui` are not carried by this path at
  all.

Two integration bugs were fixed in the process: the capability name mismatch
that made a correctly-declared frame unreadable before it reached the bridge, and
a host adapter that handed a listener function an array, which silently turned
every live-data subscription into `host_unavailable`.

## Publisher and permission review

An update no longer arrives as "Installed version X — this will replace it". It
arrives with a change list:

- a **renamed publisher** — both names shown, before you confirm;
- a **newly requested capability** — named, with its grant or refusal reason;
- **official status dropped** — the package is now community-maintained;
- a **downgrade**, or the **same version with different bytes**;
- a **moved download host**.

Removed capabilities and the version move are reported without blocking. A
package whose id does not match the installed plugin is refused outright, and
"update all" skips it instead of installing it.

## Evidence-backed contributions

Contributions to the plugin or data programme now ship a `contribution.json`:
the commit they were built from, the command that reproduces them, and the
capture files backing the claim — each with a digest the validator re-checks.
Unknown keys, a path that escapes the submission, a stale digest, a
`plugin.json` that disagrees with the record and a capability the app does not
define are all refused. The templates in `templates/contribution/` are
themselves validated in CI, so they cannot drift.

## Release pages now carry their notes

Every release up to and including v6.0.0 published a boilerplate body while its
curated `RELEASE_NOTES_*.md` sat unused in the repository. The publish job now
applies the notes file for the tag, and warns loudly if it is missing. This page
is the first that proves it.

## Under the hood

- `plugin_session.js` — grants, audit trail, live-data tokens, revocation, stop.
- `marketplace_trust.js` — pure diff model over installed vs incoming package;
  names capabilities without classifying them, so one table decides what is
  grantable.
- `scripts/validate-contribution.cjs` — contribution contract enforcement, with
  `templates/contribution/{plugin,data}` as validated fixtures.
- `.gitattributes` pins line endings for digest-verified fixtures, so a Windows
  checkout hashes the same bytes CI does.

## Verification

- JS suite: 1314 tests, 1313 pass, 1 known Windows-only skip.
- 11 vertical plugin-session tests against the real host and frame bridge, plus a
  real-Chromium iframe pass covering consented read, revocation, stop cleanup and
  an undeclared method.
- 17 trust-model tests and two consent tests in the real jsdom UI.
- 17 contribution-validator tests; both shipped templates validate in CI.
- Chrome/theme audit clean: no surface falls through to user-agent styling.

## Known limits

- Per-plugin **author signatures** are still unimplemented: a package's trust
  runs through the signed registry and its archive digest, not a key the author
  holds. A legitimately renamed publisher and an impostor look the same to the
  review.
- The plugin session is read-only by design; there is no vehicle write path.
- Adapter health probing and the real-car bench pass (updates 2 and 3) remain
  open — no unverified profile coverage has been promoted.

⚠️ Modifying vehicle electronics carries inherent risks. Always use a battery
maintainer before flashing or deep coding.
