# Community call — N52 / N54 / N62 bench reports (December 2026)

Drafted 2026-11-29 for the Dec 21 – Jan 4 holiday-pause beat in
`docs/product_calendar.md`. **Posting is the maintainer's action** —
pick the platform version below, tweak the bracketed parts, post, and
then update this file's "Posted to" list so the calendar gate
("at least the call posted") can be marked done honestly.

Posted to:

- [ ] _[platform + link + date]_

---

## What we are asking for (the short version)

We need real-car bench runs on three engine families over the holidays:

- **N52** (E9x 323i/325i/328i/330i, E60 523i/525i/530i, E83 X3, E85/E86 Z4)
- **N54** (E8x/E9x 135i/335i, E60 535i, E89 Z4 35i)
- **N62** (E70 X5 4.8i, E60 545i, E65 750i)

Fifteen minutes per car: connect, read the cold gauges, idle ten
minutes, read the warm gauges, send us the numbers. Every passing
report permanently removes `[needs verification]` markers from the
shipped engine profiles — your car's firmware version gets named in
the evidence record.

## Version A: BimmerPost / BimmerFest / SpoolStreet

```
[Title] BeeEmUu holiday bench call — 15 minutes with your E9x/E70 helps retire unverified gauges

Hey everyone,

BeeEmUu (open-source BMW diagnostics — Tauri app, K+DCAN cable, no ISTA)
ships live-data profiles for the N52, N54 and N62. A handful of PIDs
still carry an explicit [needs verification] marker — oil temp (0x5C),
fuel rate (0x5E / 0x62) and engine runtime (0x5F) — because they have
never been confirmed on a real car.

If you have one of these cars and a K+DCAN cable, the bench run is:

  1. Key on, engine off — read the cold gauges (2 minutes)
  2. Idle ~10 minutes — read the warm gauges
  3. Post the numbers back here (template in the harness doc)

The full recipe with expected values per PID:
  N52/N54: https://github.com/ohgeeceee/beemuu/blob/main/docs/validation/n5x-real-car.md
  N62:     https://github.com/ohgeeceee/beemuu/blob/main/docs/validation/n62-real-car.md

What happens with your report: it becomes an evidence record in the
repo (docs/evidence/) with your chassis, DME firmware and adapter
named; a passing report flips the markers off in the next release.
A failing report is just as valuable — an NRC ("this PID isn't
supported") is proof too, and it keeps the marker on with evidence
instead of silence.

No account needed beyond replying here; if you'd rather PR the evidence
pack directly, the format is documented in docs/evidence/README.md.

Thanks — and happy holidays.
[signature]
```

## Version B: GitHub-friendly (Discussions / Reddit r/BmwTech)

Same content, markdown links inline:

```markdown
**Holiday bench call: N52 / N54 / N62 real-car validation**

BeeEmUu ships live-data profiles for these engines; a few PIDs still
carry an explicit `[needs verification]` marker (oil temp `0x5C`,
fuel rate `0x5E`/`0x62`, engine runtime `0x5F`) because they have never
been confirmed on a real car.

With a K+DCAN cable and 15 minutes: key-on cold readings, ten-minute
idle, warm readings. Recipes with expected values:
[N52/N54 harness](https://github.com/ohgeeceee/beemuu/blob/main/docs/validation/n5x-real-car.md)
· [N62 harness](https://github.com/ohgeeceee/beemuu/blob/main/docs/validation/n62-real-car.md)

Reports become evidence records (`docs/evidence/`) naming your chassis,
firmware and adapter; a passing report flips the markers off in the next
release. Failing reports (an NRC, an implausible value) are equally
useful — they keep the marker on *with evidence*. Reply here, or PR the
evidence pack directly (format: `docs/evidence/README.md`).
```

## Where reports land

- Forum thread replies → the maintainer transcribes them into an
  evidence pack PR.
- Direct PRs → a `docs/evidence/<family>.json` pack (OBD bench PIDs use
  the CAN-era record shape; UDS DIDs use `<family>.uds.json` per
  `docs/evidence/schema-uds.json`) plus the ledger flip per
  `docs/evidence/README.md` § Coverage ledger.
- GitHub Issues are **disabled** on this repo (since 2026-10-19) — the
  harness docs' report templates route here instead.
