# Contribution templates

Two complete, CI-validated starting points:

- `plugin/` — a plugin submission: `plugin.json`, a module with `activate(context)`, one capture, and `contribution.json`.
- `data/` — a data submission: the payload plus the capture it was derived from.

Copy the directory that matches your contribution, then:

1. Replace `id`, `version`, `submittedBy` and `sourceCommit` in `contribution.json`.
2. Replace the capture and payload files with your own evidence.
3. Recompute every `sha256` (`sha256sum <file>` on Linux/macOS, `certutil -hashfile <file> SHA256` on Windows, or `node -e "console.log(require('crypto').createHash('sha256').update(require('fs').readFileSync(process.argv[1])).digest('hex'))" <file>`).
4. Run the validator from the repository root:

```bash
node scripts/validate-contribution.cjs path/to/your/submission
```

The contract is documented in [`docs/contributions.md`](../../docs/contributions.md).
