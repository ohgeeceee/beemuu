# Contribution templates and validation

Update 10 of the approved sequence is *evidence-backed contributions*: a data
or plugin submission has to be reproducible and traceable, not a claim in a PR
description. This document is the contract a submission is checked against.

## The contract

Every submission is a directory containing `contribution.json`:

```json
{
  "schema": 1,
  "kind": "plugin",
  "id": "dtc-explainer",
  "version": "2.0.0",
  "submittedBy": "github-handle",
  "sourceCommit": "<full 40-character sha the work was built from>",
  "reproduce": {
    "command": "node scripts/validate-contribution.cjs templates/contribution/plugin",
    "tool": "node 24",
    "notes": "optional"
  },
  "captures": [
    { "path": "captures/scan.json", "sha256": "<64 hex>", "chassis": "F30", "note": "optional" }
  ]
}
```

| Field | Rule | Why |
|---|---|---|
| `schema` | must be `1` | a future format gets its own number |
| `kind` | `plugin` or `data` | decides which payload is required |
| `id` | lowercase slug | matches the package/profile id |
| `version` | `X.Y.Z`, plugin submissions only | an update has to be comparable |
| `submittedBy` | non-empty | who is accountable for the claim |
| `sourceCommit` | full 40-character sha | the exact tree a reviewer reproduces |
| `reproduce.command` | non-empty | how to reproduce it, not a promise that it can be |
| `captures[]` | at least one; file must exist inside the submission and hash to `sha256` | the evidence, not a description of the evidence |
| `payload` | data submissions: `{path, sha256}` with a matching digest | the artefact being contributed |

Anything else is refused. Unknown keys are refused on purpose: a submission
that carries keys the reviewer does not inspect is a submission that can hide
something in them.

## Running the check

```bash
node scripts/validate-contribution.cjs exports/my-contribution
# contribution OK: dtc-explainer@2.0.0 (plugin, 3 captures verified)
```

The same command runs in CI against the templates in this repository, so a
template that stops validating fails the build rather than ageing quietly.

## What the validator checks that a human should not have to

- **Traceability.** Every capture is re-hashed from disk. A capture edited after
  the record was written is refused with the digest it actually has.
- **Containment.** `captures[].path` and `payload.path` must resolve inside the
  submission directory; `../` is refused.
- **Agreement.** For a plugin, `plugin.json` must carry the same id and version
  as the contribution record.
- **Vocabulary.** Declared capabilities are checked against
  `src/js/plugin_capabilities.js` — the same list the app enforces. A submission
  cannot be validated against a list the runtime does not use.

## What it deliberately does not do

- It does not run the plugin. Running untrusted code is the sandboxed runner's
  job, after consent, inside the app.
- It does not judge whether a capture is *correct*, only that it is the file the
  record describes. Correctness is the reviewer's call, and for vehicle data it
  needs the real-car evidence programme (`docs/evidence/`).
- It does not sign anything. Trust in a published package still runs through
  the signed registry and the archive digest (`docs/plugin-trust.md`).

## Templates

- `templates/contribution/plugin/` — a complete, valid plugin submission with an
  empty capability list, its entry point, a capture and a `contribution.json`.
- `templates/contribution/data/` — a complete, valid data submission with a
  payload and the capture it was derived from.

Copy the one that matches the contribution, replace the ids, version, commit,
capture files and digests, then run the validator. The fixed `sourceCommit` in
each template is an example value that keeps the shipped template valid; replace
it with the commit your work is based on.

## Review flow

1. The submission validates locally.
2. The PR uses the contribution section of the pull-request template and names
   the vehicle (chassis, engine, year) or the tooling for a plugin.
3. CI validates the submission directory.
4. A reviewer reproduces it with the recorded command before the registry or
   the community data set accepts it. Publishing to the live registry stays a
   separate, manual step.
