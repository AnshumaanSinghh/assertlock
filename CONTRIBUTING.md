# Contributing

Thanks for helping. The most useful contributions, in order:

1. **A cheat assertlock missed.** Open an issue with the smallest before/after pair that shows it. If you have a public pull request where an agent did it, link it.
2. **A false alarm.** Same thing: the smallest before/after pair that was flagged and should not have been.
3. **A new language or test framework.** See below.

## Setup

There is nothing to install: no dependencies, no build step.

```sh
git clone https://github.com/anshumaansinghh/assertlock
cd assertlock
node --test                 # run the tests
node bin/assertlock.js demo # see it work
```

Node 18 or newer.

## How the code is laid out

| File | Job |
| --- | --- |
| `src/mask.js` | Blanks out comments and string contents per language, keeping every character position. Everything else runs on masked text. |
| `src/languages.js` | Finds tests in a file and measures each one: assertions, tautologies, loose checks, skip and focus markers. |
| `src/compare.js` | The rules. Compares before and after for test files, CI files and runner config. |
| `src/check.js` | Works out which two states to compare, reads files from git, applies config and ignores. |
| `src/report.js` | Terminal, JSON, GitHub annotation and Markdown output. |

## Adding a language

1. Add a `mask<Lang>` function in `src/mask.js` (comments and strings).
2. Add an `analyze<Lang>` function in `src/languages.js` that returns the same shape as the others.
3. Register the file pattern in `classify`.
4. Add cases to `test/languages.test.js`.

## Rules for changes

- **Every bug fix or new detection comes with a test.** A before/after pair in `test/compare.test.js` is usually enough.
- **No runtime dependencies.** The tool installs in a second and is easy to audit; that matters for something that gates merges.
- **No network calls and no model calls.** Results must be the same every run.
- Prefer missing a cheat to raising a false alarm on ordinary refactors. A noisy gate gets switched off.

Pull requests to this repository are checked by assertlock itself.
