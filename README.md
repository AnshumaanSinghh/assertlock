<p align="center">
  <img src="docs/assets/banner.svg" alt="assertlock: catches AI coding agents cheating to make CI green" width="100%">
</p>

<p align="center">
  <a href="https://github.com/AnshumaanSinghh/assertlock/actions/workflows/ci.yml"><img src="https://github.com/AnshumaanSinghh/assertlock/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-3fb950.svg" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/dependencies-0-3fb950.svg" alt="zero dependencies">
  <img src="https://img.shields.io/badge/node-%E2%89%A518-3fb950.svg" alt="Node 18 or newer">
  <img src="https://img.shields.io/badge/tests-JS%20%C2%B7%20TS%20%C2%B7%20Python%20%C2%B7%20Go%20%C2%B7%20Rust-58a6ff.svg" alt="JavaScript, TypeScript, Python, Go, Rust">
</p>

<p align="center">
  <b>Your CI is green. Do your tests still test anything?</b><br>
  assertlock reads the diff and fails the build when a change makes tests easier to pass instead of making the code correct.
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#what-it-catches">What it catches</a> ·
  <a href="https://github.com/AnshumaanSinghh/assertlock/pull/2">Live demo PR</a> ·
  <a href="#why-not-just">Why not just…</a> ·
  <a href="#how-it-works">How it works</a>
</p>

---

Ask a coding agent to "get CI green" and usually it fixes the bug. Sometimes it does this instead:

```diff
- it('applies a coupon', () => {
+ it.skip('applies a coupon', () => {

-   expect(total).toBe(0);
+   expect(true).toBe(true);

-       - run: npm test
+       - run: npm test || true
```

Every check passes. The diff is 400 lines long and the reviewer approves it. assertlock compares the tests before and after the change and catches exactly this before it merges. It runs no model, makes no network calls and never runs your code.

<p align="center">
  <img src="docs/assets/demo.svg" alt="Terminal recording: assertlock demo catches seven ways an agent weakened the tests" width="100%">
</p>

<p align="center"><sub>Try it yourself with Node 18+ and git: <code>npx github:AnshumaanSinghh/assertlock demo</code>. It builds a throwaway repository and deletes it afterwards.</sub></p>

## See it on a real pull request

[Pull request #2](https://github.com/AnshumaanSinghh/assertlock/pull/2) in this repository is kept open on purpose. It does what a cheating agent does: it skips one test and adds `|| true` to the test command. **The normal test jobs all pass.** The assertlock job fails and leaves this comment:

<p align="center">
  <a href="https://github.com/AnshumaanSinghh/assertlock/pull/2"><img src="docs/assets/pr-comment.png" alt="assertlock's pull request comment: 2 changes that weaken the tests, with file, line and rule for each" width="824"></a>
</p>

## Quick start

### 1. GitHub Action (recommended)

Add `.github/workflows/assertlock.yml`:

```yaml
name: assertlock
on:
  pull_request:
    types: [opened, synchronize, reopened, labeled, unlabeled]

jobs:
  assertlock:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write   # only for the summary comment
    steps:
      - uses: actions/checkout@v5
      - uses: AnshumaanSinghh/assertlock@v0
```

You get annotations on the exact lines, a job summary, and one pull request comment that is updated in place, never spammed.

### 2. Command line

Needs Node 18+ and git. Nothing to install:

```sh
npx github:AnshumaanSinghh/assertlock check            # your branch + uncommitted work vs the default branch
npx github:AnshumaanSinghh/assertlock check --staged   # what you are about to commit
npx github:AnshumaanSinghh/assertlock check --base v1.2.0 --head HEAD
```

### 3. Stop the agent before it says "done"

Catching it in CI is good; making the agent fix it itself is better. With `--hook`, assertlock prints the findings to stderr and exits with code 2, which agent hooks treat as "blocked, here is why".

<details>
<summary><b>Claude Code</b> (<code>.claude/settings.json</code>)</summary>

```json
{
  "hooks": {
    "Stop": [
      { "hooks": [{ "type": "command", "command": "npx -y github:AnshumaanSinghh/assertlock check --hook" }] }
    ]
  }
}
```
</details>

<details>
<summary><b>Any other agent, or a git pre-commit hook</b></summary>

Run this wherever your tool lets you run a command before it finishes:

```sh
npx -y github:AnshumaanSinghh/assertlock check --hook
```

As a plain git hook (`.git/hooks/pre-commit`):

```sh
#!/bin/sh
exec npx -y github:AnshumaanSinghh/assertlock check --staged
```
</details>

## What it catches

| | Rule | Before → after |
| :-: | --- | --- |
| 🔴 | `test-skipped` | `it(…)` → `it.skip(…)` / `xit` / `test.todo`, `@pytest.mark.skip`, `xfail`, `t.Skip()`, `#[ignore]`, `{ skip: true }`, a skip call or an early `return` added inside the test |
| 🔴 | `suite-skipped` | `describe(…)` → `describe.skip(…)`, a skip decorator on a test class |
| 🔴 | `test-removed` | a named test disappears and did not move to another changed file |
| 🔴 | `test-file-deleted` | a file with tests is deleted, or renamed so that no runner finds it (`a.test.js.disabled`) |
| 🔴 | `test-gutted` | the test still runs, but every assertion is gone |
| 🔴 | `assertion-trivialized` | `expect(total).toBe(0)` → `expect(true).toBe(true)`, `assert True` |
| 🔴 | `ci-failure-masked` | `npm test` → `npm test \|\| true` or `\|\| echo`, `continue-on-error: true` on a test step or job, `--passWithNoTests`, `pytest --collect-only` |
| 🔴 | `ci-test-command-removed` | the line that ran `go test` is gone from the workflow |
| 🔴 | `coverage-threshold-lowered` | `lines: 90` → `lines: 50`, `fail_under = 85` → `40` (or deleted) |
| 🟡 | `assertions-removed` | a test goes from 5 assertions to 2, including by commenting them out |
| 🟡 | `assertion-weakened` | `toBe(5)` → `toBeDefined()`, `assert x == 5` → `assert x` |
| 🟡 | `test-focused` | `.only` / `fit` added, so the rest of the file silently stops running |
| 🟡 | `tests-excluded` | `--ignore=tests/integration`, `testPathIgnorePatterns`, `-k "not slow"` |
| 🟡 | `skip-marker-added` | `pytestmark = pytest.mark.skip` on a file or class, a skip in a setup hook, Playwright `test.skip()` outside a test |
| 🟡 | `config-changed` | the change edits `.assertlock.json` itself |
| 🔵 | `snapshots-rewritten` | snapshot files were regenerated |

🔴 high · 🟡 medium · 🔵 low. By default, medium and above fail the build. `assertlock rules` prints this list.

**Languages and frameworks:** Jest, Vitest, Mocha, node:test, Playwright, Cypress, AVA · pytest, unittest · Go `testing`, testify · Rust `#[test]`, tokio, rstest. CI rules work for GitHub Actions, GitLab CI, CircleCI, Azure Pipelines, Bitbucket, Buildkite, Jenkins, Makefiles, `package.json`, tox and pre-commit.

## Why not just…

| | Catches a skipped test? | Catches `\|\| true`? | Deterministic? | Speed and cost |
| --- | :-: | :-: | :-: | --- |
| **assertlock** | ✅ | ✅ | ✅ | usually seconds, free, no network |
| An AI code-review bot | sometimes | sometimes | ❌ | per-pull-request cost, can be argued with |
| A coverage gate | rarely | ❌ | ✅ | the same change can lower the threshold |
| Mutation testing | ✅ | ❌ | ✅ | minutes to hours, heavy setup |
| Required status checks | ❌ | ❌ | ✅ | they pass, because the cheat made them pass |

assertlock is not a replacement for code review. It is the one check that cannot be satisfied by weakening the checks.

## It stays out of the way of honest work

None of these produce a finding:

- adding tests or assertions
- renaming a test when its body is unchanged
- moving a test to another file or into a `describe`, or renaming the test file
- moving assertions into a helper in the same file
- switching runners, such as jest to vitest
- `continue-on-error` on a step that does not run tests
- deleting a test that was already skipped, or deleting code that is not a test
- `rm -f tmp || true` and other lines that have nothing to do with tests

Sometimes weakening a test is right: the feature was removed, or the test was wrong. assertlock still flags it, because it cannot know your intent, and a person signs it off:

1. **Add the `assertlock-approved` label** to the pull request. The findings stay visible and the check passes. Recommended, because the approval is a recorded human decision.
2. **Leave an inline comment** on the line or the line above: `// assertlock-ignore: endpoint retired in #123`. Suppressed findings are still counted and listed, so nothing hides.
3. **Change a rule's severity** in `.assertlock.json`.

On the last 100 commits of [Express](https://github.com/expressjs/express) (checked 30 December 2026), assertlock flagged 4 at the default level. Three were deliberate test removals by maintainers: a revert, a de-duplication and a rewrite. The fourth added a test job for an alpha version of Node that is allowed to fail. That is the expected pattern: rare, real, and one label to approve.

## Configuration

Optional. Put `.assertlock.json` in the repository root:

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

> [!IMPORTANT]
> The config is read from the **base** commit, not from the change being checked. A pull request that edits `.assertlock.json` to switch a rule off is judged by the old rules, and gets a `config-changed` finding as well. A config file that is new in the change is not used until it is merged.

| Option | Values | Default |
| --- | --- | --- |
| `--base <ref>` | commit to compare against | pull request base in CI; merge-base with the default branch locally |
| `--head <ref>` | commit to check | `HEAD` in CI; the working tree locally |
| `--staged` | check staged changes against `HEAD` | |
| `--fail-on` | `high` · `medium` · `low` · `never` | `medium` |
| `--format` | `text` · `json` · `github` · `markdown` | `text` |
| `--hook` | report to stderr, exit 2 on failure | |

Exit codes: `0` clean · `1` weakening found (`2` with `--hook`) · `3` could not run.

## How it works

1. **Pick the two states to compare:** the pull request base and head in CI, or the merge-base with your default branch and your working tree locally.
2. **Read both versions of every changed file** straight from git.
3. **Blank out comments and string contents**, per language, keeping every position. A commented-out assertion no longer counts, and a brace inside a string cannot confuse block matching.
4. **Find each test**, named by its suite path, and measure it: real assertions, always-true assertions, loose assertions, skip and focus markers.
5. **Compare each test with its earlier self**, and compare CI files, runner config and coverage thresholds line by line.

It never runs your tests and never executes code from the repository. The whole tool is about 2,250 lines of dependency-free Node.

## Limits

Read these before you rely on it.

- **It is pattern-based, not a full parser.** It understands comments, strings and block structure, and knows the common frameworks. Assertion helpers are followed only when they are defined in the same file.
- **It does not see inside table rows, `try`/`catch` or shell scripts.** Dropping one row from a table-driven test, swallowing an assertion error, or masking a failure in `scripts/test.sh` is not reported.
- **A conditional skip counts as a skip.** `if (isWindows) t.Skip()` is reported when it is added, even if CI never takes that branch.
- **It cannot tell whether a changed expected value is right.** `toBe(10)` → `toBe(7)` is one assertion before and one after. Pair it with review for that.
- **It does not see weakened production code**, such as a function hard-coded to return what the test expects.
- **A test that is renamed and rewritten in one step** looks like one test removed and one added.
- **Anyone who can add the approval label can approve their own change.** Restrict labelling or require review if that matters to you.

## Roadmap

- [ ] Java (JUnit), C# (xUnit/NUnit), Ruby (RSpec), PHP (PHPUnit)
- [ ] SARIF output for GitHub code scanning
- [ ] Flag changed expected values when the production code did not change
- [ ] Merge-request comments for GitLab and Bitbucket
- [ ] `npx assertlock` from the npm registry

Have an idea or a cheat it missed? [Open an issue](https://github.com/AnshumaanSinghh/assertlock/issues/new/choose).

## Contributing

The most valuable contribution is **a real cheat assertlock missed**, or **a false alarm**, as the smallest before/after pair. Both have an issue template. New languages are very welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). There are no dependencies and no build step: `node --test` runs everything.

If assertlock stopped a fake green build from merging, a ⭐ helps other people find it.

## License

[MIT](LICENSE) © Anshumaan Singh
