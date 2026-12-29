# Changelog

## 0.2.0 — 30 December 2026

Fewer missed cheats:

- Skips: `{ skip: true }` and `{ todo: true }` options, `ctx.skip()`, Playwright `test.skip()` outside a test, skips in setup hooks, class-level and multi-line `pytestmark`, `suite.T().Skip()`, `//go:build ignore`, and a bare `return` in front of every assertion.
- A test that is renamed and skipped in the same edit, wrapped in a skipped suite, or whose file is renamed so that no runner finds it.
- Assertions: named `node:assert` imports, `assert.New(t)` in testify, typed `it.each<T>()`, rstest cases with nested brackets, and more tautologies (`expect(x).toBe(x)`, `|| true`, `or True`, `assert.True(t, true)`).
- CI: `|| echo`, `|| true` on continued lines, workspace test commands, job-level `continue-on-error`, `continueOnError`, `soft_fail`, make and tox `-` prefixes, `passWithNoTests` in config files, entries added to an existing ignore list, commented-out coverage thresholds.
- A `.assertlock.json` added by the change being checked is no longer trusted.

Fewer false alarms:

- `continue-on-error` counts only on the step or job that runs tests, not on its neighbours.
- Install, cleanup, step-name and dependency lines that mention a test tool are not test commands.
- Assertions moved into a helper, tests moved into a `describe`, test commands moved to another workflow, and runner migrations are not removals.
- Linter `--ignore` and `--skip` options, coverage excludes and build folders are not excluded tests.
- A stricter coverage block above the global one is not a lowered threshold.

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
