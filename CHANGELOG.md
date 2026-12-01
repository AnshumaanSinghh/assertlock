# Changelog

## 0.1.0 — 2 December 2026

First public release.

- Detects skipped, removed, gutted and trivialised tests in JavaScript/TypeScript, Python, Go and Rust.
- Detects weakened CI: `|| true` on test commands, `continue-on-error` on test steps, removed test commands, `--passWithNoTests`, excluded tests.
- Detects lowered or removed coverage thresholds (Jest, Vitest, nyc/c8, coverage.py, pytest-cov, Codecov).
- Treats moved and renamed tests as moves, not removals.
- GitHub Action with line annotations, a job summary and one pull request comment updated in place.
- `--hook` mode for coding-agent hooks, `--staged` for pre-commit.
- Approval by pull request label or inline `assertlock-ignore` comment.
- Config is read from the base commit, so a change cannot switch off its own check.
- `assertlock demo` shows a simulated "make CI green" change being caught.
