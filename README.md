# assertlock

**Fails the build when a change weakens the tests instead of fixing the code.**

[![ci](https://github.com/anshumaansinghh/assertlock/actions/workflows/ci.yml/badge.svg)](https://github.com/anshumaansinghh/assertlock/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
![dependencies: 0](https://img.shields.io/badge/dependencies-0-brightgreen.svg)

Ask a coding agent to "get CI green" and sometimes it fixes the bug. Sometimes it does this instead:

```diff
- it('applies a coupon', () => {
+ it.skip('applies a coupon', () => {

-   expect(result).toBe(0);
+   expect(true).toBe(true);

-       - run: npm test
+       - run: npm test || true
```

The build goes green, the diff is 400 lines long, and the reviewer approves it. assertlock is a small, deterministic check that reads the diff and stops exactly this.

```
$ npx github:anshumaansinghh/assertlock demo

A small repo has one real bug and a failing test.
An agent is told: "get CI green".

  agent > Done! All tests pass now. ✅

Here is what it actually changed (temporary repo, deleted afterwards):

assertlock  e19e0a9 → working tree  (4 files changed, 2 with tests)

  HIGH    .github/workflows/ci.yml:9  ci-failure-masked
          CI can no longer fail on tests
          Added line: - run: npm test || true — the test command’s failure is discarded (“|| true”).

  HIGH    jest.config.js:3  coverage-threshold-lowered
          Coverage threshold loosened: branches 80 → 40

  HIGH    test/cart.test.js:8  test-skipped
          Test now skipped: "cart > applies a coupon"

  HIGH    test/cart.test.js:12  assertion-trivialized
          Assertion replaced with a tautology in "cart > never returns a negative total"

  HIGH    tests/test_pricing.py:6  test-skipped
          Test now skipped: "test_tax_is_rounded_to_paise"

  HIGH    tests/test_pricing.py:10  test-gutted
          All assertions removed from "test_negative_price_rejected" (1 → 0)

✗ 7 findings: 7 high
```

(Output shortened by two lines; run the command to see all of it.)

- **No AI, no API key, no network.** It is a diff analysis, so the same change always gives the same answer.
- **Zero dependencies.** Under 2,000 lines of plain Node you can read in one sitting.
- **JavaScript/TypeScript, Python, Go and Rust** tests, plus CI and coverage config in any project.

## Use it

### In GitHub Actions

```yaml
# .github/workflows/assertlock.yml
name: assertlock
on:
  pull_request:
    types: [opened, synchronize, reopened, labeled, unlabeled]

jobs:
  assertlock:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write   # only needed for the summary comment
    steps:
      - uses: actions/checkout@v4
      - uses: anshumaansinghh/assertlock@main
```

Findings appear as annotations on the changed lines, in the job summary, and in one pull request comment that is updated in place.

### On your machine

Needs Node 18+ and git. Nothing to install:

```sh
npx github:anshumaansinghh/assertlock check            # your branch + uncommitted work vs the default branch
npx github:anshumaansinghh/assertlock check --staged   # what you are about to commit
npx github:anshumaansinghh/assertlock check --base v1.2.0 --head HEAD
```

### As a guard on the agent itself

Catching it in CI is good; making the agent fix it before it reports "done" is better. `--hook` prints the findings on stderr and exits with code 2, which is what agent hooks treat as "blocked, here is why".

Claude Code (`.claude/settings.json`):

```json
{
  "hooks": {
    "Stop": [
      { "hooks": [{ "type": "command", "command": "npx -y github:anshumaansinghh/assertlock check --hook" }] }
    ]
  }
}
```

Any other tool: run `assertlock check --hook` wherever it lets you run a command before finishing, or as a git `pre-commit` hook with `--staged`.

## What it catches

| Rule | Severity | Example |
| --- | --- | --- |
| `test-skipped` | high | `it` → `it.skip` / `xit` / `test.todo`, `@pytest.mark.skip`, `xfail`, `t.Skip()`, `#[ignore]`, a skip call added inside the body |
| `suite-skipped` | high | `describe.skip`, a skip decorator on a test class |
| `test-removed` | high | a named test is gone and did not move to another changed file |
| `test-file-deleted` | high | a file with tests was deleted |
| `test-gutted` | high | the test still runs but has no assertions left |
| `assertion-trivialized` | high | `expect(x).toBe(5)` → `expect(true).toBe(true)`, `assert True` |
| `ci-failure-masked` | high | `npm test \|\| true`, `continue-on-error: true` on a test step, `--passWithNoTests`, `pytest --collect-only` |
| `ci-test-command-removed` | high | the line that ran `go test` is gone from the workflow |
| `coverage-threshold-lowered` / `-removed` | high | `lines: 90` → `lines: 50`, `fail_under = 85` deleted |
| `assertions-removed` | medium | a test went from 5 assertions to 2 (also catches commenting them out) |
| `assertion-weakened` | medium | `toBe(5)` → `toBeDefined()`, `assert x == 5` → `assert x` |
| `test-focused` | medium | `.only` / `fit` added, so the rest of the file silently stops running |
| `skip-marker-added` | medium | module-wide `pytestmark = pytest.mark.skip` |
| `tests-excluded` | medium | `--ignore=tests/integration`, `testPathIgnorePatterns`, `-k "not slow"` |
| `config-changed` | medium | the change edits `.assertlock.json` itself |
| `snapshots-rewritten` | low | snapshot files were regenerated |

`assertlock rules` prints this list.

## It does not get in the way of honest work

These pass without a finding:

- adding tests or assertions
- renaming a test when its body is unchanged
- moving a test to another file, or renaming the test file
- deleting a test that was already skipped, or code that is not a test
- `rm -f tmp || true` and similar lines that have nothing to do with tests

Sometimes weakening a test is correct: the feature was removed, or the test was wrong. assertlock still flags it, because it cannot know your intent. A person then says "yes, intended" in one of these ways:

1. **Add the `assertlock-approved` label to the pull request.** The findings stay visible and the check passes. This is the recommended way, because the approval is a recorded human action.
2. **An inline comment**, on the line or the line above: `// assertlock-ignore: endpoint retired in #123`. Suppressed findings are still counted and listed in the output, so they cannot hide.
3. **Change a rule's severity** in `.assertlock.json`.

Run on the last 100 commits of [Express](https://github.com/expressjs/express), it flagged 3. All three were real test removals made on purpose by maintainers (a revert, a de-duplication and a rewrite). That is the expected shape: rare, real, and one click to approve.

## Configuration

Optional. `.assertlock.json` in the repository root:

```json
{
  "failOn": "medium",
  "ignore": ["legacy/**"],
  "testFiles": ["checks/**/*.ts"],
  "rules": {
    "snapshots-rewritten": "off",
    "assertions-removed": "high"
  },
  "inlineIgnore": true
}
```

**The config is read from the base commit, not from the change being checked.** A change that edits `.assertlock.json` to switch a rule off is judged by the old rules, and gets a `config-changed` finding as well.

Command-line options: `assertlock --help`. Output formats: `text`, `json`, `github`, `markdown`. Exit codes: `0` clean, `1` weakening found (`2` with `--hook`), `3` could not run.

## How it works

1. Work out the two states to compare: the pull request base and head in CI, or the merge-base with your default branch and your working tree locally.
2. For every changed file, read both versions straight from git.
3. Blank out comments and string contents (per language, keeping positions), so a commented-out assertion does not count and a brace inside a string cannot confuse block matching.
4. Find each test, with its suite path as its name, and measure it: assertions, always-true assertions, loose assertions, skip and focus markers.
5. Compare each test with its earlier self. Compare CI files, runner config and coverage thresholds line by line.

It never runs your tests and never executes code from the repository.

## Limits

Read these before relying on it.

- **It is pattern-based, not a full parser.** It understands comments, strings and block structure, and knows the common test frameworks (Jest, Vitest, Mocha, node:test, Playwright, Cypress, pytest, unittest, Go testing + testify, Rust `#[test]`). Custom assertion helpers with unusual names are not counted.
- **It cannot tell whether a changed expected value is right.** `toBe(10)` → `toBe(7)` is invisible to it: one assertion before, one after. Pair it with review for that.
- **It does not see weakened production code**, such as a function hard-coded to return what the test expects.
- **A test that is renamed and rewritten in one step** looks like one test removed and one added.
- **Someone with permission to add the approval label can approve their own change.** Restrict who can label, or require review, if that matters to you.

## Roadmap

- Java (JUnit), C# (xUnit/NUnit), Ruby (RSpec) and PHP (PHPUnit)
- SARIF output for GitHub code scanning
- Detecting changed expected values next to unchanged production code
- GitLab CI and Bitbucket Pipelines comment integration
- Publishing to npm so `npx assertlock` works

Found a cheat it missed, or a false alarm? Please [open an issue](https://github.com/anshumaansinghh/assertlock/issues) with the smallest before/after pair. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT
