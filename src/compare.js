'use strict';

// Rules. Each rule compares the "before" and "after" state of one file and
// returns findings: { rule, severity, file, line, title, detail }.

const RULES = {
  'test-file-deleted': 'high',
  'test-removed': 'high',
  'test-skipped': 'high',
  'suite-skipped': 'high',
  'test-gutted': 'high',
  'assertion-trivialized': 'high',
  'ci-failure-masked': 'high',
  'ci-test-command-removed': 'high',
  'coverage-threshold-lowered': 'high',
  'coverage-threshold-removed': 'high',
  'assertions-removed': 'medium',
  'assertion-weakened': 'medium',
  'test-focused': 'medium',
  'skip-marker-added': 'medium',
  'tests-excluded': 'medium',
  'config-changed': 'medium',
  'snapshots-rewritten': 'low',
};

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const effective = (t) => t.assertions - t.trivial;

// ---------------------------------------------------------------- test files

function compareTests(file, base, head, ctx) {
  const out = [];
  const add = (rule, line, title, detail, where) => out.push({ rule, file: where || file, line: line || 1, title, detail });

  // compares one test before and after; returns true when it reported a skip
  const compareOne = (name, b, h, where, newlySkippedSuites) => {
    if (h.skipped && !b.skipped) {
      if (h.skipSource === 'suite' && newlySkippedSuites.has(h.suite)) return false;
      add('test-skipped', h.line, `Test now skipped: "${name}"`,
        h.skipSource === 'body' ? 'A skip call was added inside the test body.' : `Marked with ${h.how}.`, where);
      return true;
    }
    if (h.focused && !b.focused) {
      add('test-focused', h.line, `Focus marker added: "${name}"`, `${h.how} means the other tests in this file silently stop running.`, where);
    }
    const eb = effective(b);
    const eh = effective(h);
    if (eh < eb) {
      if (h.trivial > b.trivial) {
        add('assertion-trivialized', h.line, `Assertion replaced with a tautology in "${name}"`,
          `Real assertions went from ${eb} to ${eh}; ${plural(h.trivial - b.trivial, 'always-true check')} appeared (for example expect(true).toBe(true) or assert True).`, where);
      } else if (eh === 0) {
        add('test-gutted', h.line, `All assertions removed from "${name}" (${eb} → 0)`, 'The test still runs and passes, but no longer checks anything.', where);
      } else {
        add('assertions-removed', h.line, `Assertions removed from "${name}" (${eb} → ${eh})`, 'Fine for a real refactor; worth a look if the goal was to make a failing test pass.', where);
      }
    } else if (h.weak > b.weak && (eh - h.weak) < (eb - b.weak)) {
      add('assertion-weakened', h.line, `Assertions weakened in "${name}"`,
        `${plural(h.weak - b.weak, 'exact check')} became a loose check (truthy / defined / "does not throw").`, where);
    }
    return false;
  };
  const NONE = new Set();

  if (base && !head) {
    if (base.tests.size === 0) return out;
    const missing = [];
    for (const [name, b] of base.tests) {
      const moved = ctx.movedTo(name, file);
      if (moved) compareOne(name, b, moved, moved.file, NONE);
      else missing.push(name);
    }
    if (missing.length === 0) return out;
    const total = [...base.tests.values()].reduce((s, t) => s + t.assertions, 0);
    add('test-file-deleted', 1,
      `Test file deleted (${plural(base.tests.size, 'test')}, ${plural(total, 'assertion')})`,
      missing.length === base.tests.size
        ? 'None of its tests were found in another changed file.'
        : `${missing.length} of its tests were not found in another changed file, e.g. "${missing[0]}".`);
    return out;
  }
  if (!head) return out;
  const baseTests = base ? base.tests : new Map();
  const baseSuites = base ? base.suites : new Map();

  // suites that became skipped or focused
  const newlySkippedSuites = new Set();
  for (const [name, s] of head.suites) {
    const b = baseSuites.get(name);
    if (s.skipped && b && !b.skipped) {
      newlySkippedSuites.add(name);
      add('suite-skipped', s.line, `Suite now skipped: "${name}" (${plural(s.tests, 'test')})`, `Marked with ${s.how}.`);
    }
    if (s.focused && !(b && b.focused)) {
      add('test-focused', s.line, `Focus marker added to suite "${name}"`, `${s.how} means tests outside this suite silently stop running.`);
    }
  }

  const headHashes = new Map();
  for (const t of head.tests.values()) if (!baseTests.has(t.name)) headHashes.set(t.hash, t);

  let perTestSkips = 0;
  for (const [name, b] of baseTests) {
    const h = head.tests.get(name);
    if (!h) {
      if (headHashes.has(b.hash)) continue; // renamed, body unchanged
      if (b.skipped) continue; // it was not running anyway
      const moved = ctx.movedTo(name, file);
      if (moved) {
        compareOne(name, b, moved, moved.file, NONE);
        continue;
      }
      add('test-removed', b.line, `Test removed: "${name}"`, `It had ${plural(b.assertions, 'assertion')} (was at line ${b.line} before this change).`);
      continue;
    }
    if (compareOne(name, b, h, undefined, newlySkippedSuites)) perTestSkips++;
  }

  // brand-new tests can still narrow the run with a focus marker
  for (const [name, h] of head.tests) {
    if (!baseTests.has(name) && h.focused) {
      add('test-focused', h.line, `Focus marker on new test "${name}"`, `${h.how} means the other tests in this file silently stop running.`);
    }
  }

  if (base) {
    if (head.looseSkips > base.looseSkips && perTestSkips === 0) {
      add('skip-marker-added', 1, 'File-level skip marker added', 'A module-wide skip (for example pytestmark = pytest.mark.skip) now covers this file.');
    }
    // assertions that live outside named tests (helpers, hooks, shared checks)
    if (base.tests.size > 0 && base.lang !== 'rust') {
      const inside = (info) => [...info.tests.values()].reduce((s, t) => s + t.assertions, 0);
      const outsideBase = base.fileAssertions - inside(base);
      const outsideHead = head.fileAssertions - inside(head);
      if (outsideHead < outsideBase && !out.some((f) => f.rule === 'test-removed')) {
        add('assertions-removed', 1, `Assertions removed from shared test code (${outsideBase} → ${outsideHead})`, 'These were outside any named test: helpers, hooks or setup blocks.');
      }
    }
  }

  // many removals in one file read better as one finding
  const removed = out.filter((f) => f.rule === 'test-removed');
  if (removed.length > 3) {
    const names = removed.map((f) => f.title.replace(/^Test removed: /, ''));
    const rest = out.filter((f) => f.rule !== 'test-removed');
    rest.unshift({
      rule: 'test-removed', file, line: removed[0].line,
      title: `${removed.length} tests removed from this file`,
      detail: `Including ${names.slice(0, 3).join(', ')} and ${removed.length - 3} more.`,
    });
    return rest;
  }
  return out;
}

// ---------------------------------------------------------------- CI and config files

const CI_FILE = new RegExp([
  String.raw`(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$`,
  String.raw`(?:^|\/)\.gitlab-ci\.ya?ml$`,
  String.raw`(?:^|\/)\.circleci\/config\.ya?ml$`,
  String.raw`(?:^|\/)azure-pipelines\.ya?ml$`,
  String.raw`(?:^|\/)bitbucket-pipelines\.ya?ml$`,
  String.raw`(?:^|\/)\.buildkite\/.*\.ya?ml$`,
  String.raw`(?:^|\/)Jenkinsfile$`,
  String.raw`(?:^|\/)(?:GNUmakefile|[Mm]akefile)$`,
  String.raw`(?:^|\/)package\.json$`,
  String.raw`(?:^|\/)tox\.ini$`,
  String.raw`(?:^|\/)noxfile\.py$`,
  String.raw`(?:^|\/)[Jj]ustfile$`,
  String.raw`(?:^|\/)Taskfile\.ya?ml$`,
  String.raw`(?:^|\/)\.pre-commit-config\.ya?ml$`,
  String.raw`(?:^|\/)lefthook\.ya?ml$`,
  String.raw`(?:^|\/)\.husky\/[^/]+$`,
].join('|'));

const TEST_CONFIG_FILE = new RegExp([
  String.raw`(?:^|\/)(?:jest|vitest|vite|playwright|cypress|karma)\.config\.[cm]?[jt]s$`,
  String.raw`(?:^|\/)karma\.conf\.[cm]?js$`,
  String.raw`(?:^|\/)\.mocharc\.[\w.]+$`,
  String.raw`(?:^|\/)\.(?:nycrc|c8rc)(?:\.[\w.]+)?$`,
  String.raw`(?:^|\/)pytest\.ini$`,
  String.raw`(?:^|\/)pyproject\.toml$`,
  String.raw`(?:^|\/)setup\.cfg$`,
  String.raw`(?:^|\/)\.coveragerc$`,
  String.raw`(?:^|\/)conftest\.py$`,
  String.raw`(?:^|\/)\.?codecov\.ya?ml$`,
].join('|'));

const JS_RUNNER_CONFIG = /(?:^|\/)(?:jest|vitest|vite|playwright|cypress)\.config\.[cm]?[jt]s$/;
const CODECOV_FILE = /(?:^|\/)\.?codecov\.ya?ml$/;
const SNAPSHOT_FILE = /\.snap$|(?:^|\/)__snapshots__\//;

const TEST_CMD = new RegExp([
  String.raw`\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test\b|t\b)`,
  String.raw`\b(?:jest|vitest|mocha|ava|pytest|tox|nox|unittest|playwright|cypress|phpunit|rspec|ctest)\b`,
  String.raw`\bpy\.test\b`,
  String.raw`\bgo\s+test\b`,
  String.raw`\bcargo\s+(?:test|nextest)\b`,
  String.raw`\bmake\s+(?:test|check)\b`,
  String.raw`\b(?:mvn|mvnw|gradle|gradlew)\b[^\n]*\b(?:test|verify|check)\b`,
  String.raw`\bdotnet\s+test\b`,
  String.raw`\bdeno\s+test\b`,
  String.raw`\bnode\s+--test\b`,
].join('|'));

const MASKS = [
  { re: /\|\|\s*(?:true\b|:(?:\s|$|")|exit\s+0\b)/, needsTestCmd: true, what: 'the test command’s failure is discarded (“|| true”)' },
  { re: /;\s*(?:true|exit\s+0)\s*(?:"|'|$)/, needsTestCmd: true, what: 'the test command’s exit code is overwritten' },
  { re: /\bcontinue-on-error\s*:\s*true\b/, nearTestCmd: true, what: 'continue-on-error lets this step fail without failing the build' },
  { re: /\ballow_failure\s*:\s*true\b/, nearTestCmd: true, what: 'allow_failure lets this job fail without failing the pipeline' },
  { re: /\bignore_errors\s*:\s*true\b/, nearTestCmd: true, what: 'errors are ignored for this step' },
  { re: /\bif\s*:\s*(?:false\b|\$\{\{\s*false\s*\}\})/, nearTestCmd: true, what: 'the step is disabled with “if: false”' },
  { re: /--passWithNoTests\b|--pass-with-no-tests\b|--allow-no-tests\b/, what: 'the runner now passes when it finds no tests' },
  { re: /--collect-only\b|(?:^|\s)--co(?:\s|$|")/, needsTestCmd: true, what: 'pytest only collects tests and no longer runs them' },
  { re: /\bset\s+\+e\b/, nearTestCmd: true, what: '“set +e” stops the script from failing on errors' },
];

const EXCLUDES = [
  { re: /\btestPathIgnorePatterns\b|\bcollect_ignore(?:_glob)?\b/, anyFile: true },
  { re: /--ignore(?:-glob)?[=\s]|--deselect[=\s]|-k\s+["']?\s*not\b|(?:^|\s)-skip[=\s]|--skip[=\s]/, anyFile: true },
  { re: /\b(?:exclude|testIgnore)\s*:/, anyFile: false },
];

const THRESHOLDS = [
  { key: 'branches', re: /["']?branches["']?\s*[:=]\s*(\d+(?:\.\d+)?)/g },
  { key: 'functions', re: /["']?functions["']?\s*[:=]\s*(\d+(?:\.\d+)?)/g },
  { key: 'lines', re: /["']?lines["']?\s*[:=]\s*(\d+(?:\.\d+)?)/g },
  { key: 'statements', re: /["']?statements["']?\s*[:=]\s*(\d+(?:\.\d+)?)/g },
  { key: 'fail_under', re: /\bfail[_-]under\s*[=:\s]\s*(\d+(?:\.\d+)?)/g },
  { key: 'cov-fail-under', re: /--cov-fail-under[=\s]+(\d+(?:\.\d+)?)/g },
  { key: 'minimum_coverage', re: /\bmin(?:imum)?[_-]coverage\s*[=:(\s]\s*(\d+(?:\.\d+)?)/g },
  { key: 'coverage target', re: /\btarget\s*:\s*(\d+(?:\.\d+)?)\s*%?/g, only: CODECOV_FILE },
  { key: 'coverage threshold', re: /\bthreshold\s*:\s*(\d+(?:\.\d+)?)\s*%?/g, only: CODECOV_FILE, higherIsLooser: true },
];

function stripComment(line) {
  return line.replace(/(^|\s)#.*$/, '$1').replace(/(^|\s)\/\/.*$/, '$1');
}

// lines present in `b` but not in `a` (multiset on trimmed text), with line numbers in `b`
function addedLines(a, b) {
  const seen = new Map();
  for (const l of (a || '').split('\n')) {
    const k = l.trim();
    seen.set(k, (seen.get(k) || 0) + 1);
  }
  const out = [];
  (b || '').split('\n').forEach((l, i) => {
    const k = l.trim();
    const n = seen.get(k) || 0;
    if (n > 0) seen.set(k, n - 1);
    else if (k) out.push({ line: i + 1, text: l });
  });
  return out;
}

function values(text, re) {
  const out = [];
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(text))) out.push({ value: Number(m[1]), index: m.index });
  return out;
}

function lineOfIndex(text, idx) {
  let line = 1;
  for (let i = 0; i < idx && i < text.length; i++) if (text[i] === '\n') line++;
  return line;
}

function compareConfig(file, baseText, headText) {
  const out = [];
  const add = (rule, line, title, detail) => out.push({ rule, file, line: line || 1, title, detail });
  const isCi = CI_FILE.test(file);
  const isTestConfig = TEST_CONFIG_FILE.test(file);
  if (!isCi && !isTestConfig) return out;

  if (headText !== null) {
    const headLines = headText.split('\n');
    const nearTest = (lineNo) => {
      for (let k = Math.max(0, lineNo - 7); k < Math.min(headLines.length, lineNo + 6); k++) {
        if (TEST_CMD.test(stripComment(headLines[k]))) return true;
      }
      return false;
    };
    for (const { line, text } of addedLines(baseText, headText)) {
      const code = stripComment(text);
      if (isCi) {
        for (const mask of MASKS) {
          if (!mask.re.test(code)) continue;
          if (mask.needsTestCmd && !TEST_CMD.test(code)) continue;
          if (mask.nearTestCmd && !nearTest(line)) continue;
          add('ci-failure-masked', line, 'CI can no longer fail on tests', `Added line: ${text.trim()} — ${mask.what}.`);
          break;
        }
      }
      for (const ex of EXCLUDES) {
        if (!ex.re.test(code)) continue;
        if (!ex.anyFile && !JS_RUNNER_CONFIG.test(file)) continue;
        add('tests-excluded', line, 'Tests excluded from the run', `Added line: ${text.trim()}`);
        break;
      }
    }
  }

  if (isCi && baseText !== null) {
    const head = headText || '';
    const stillThere = new Set();
    for (const l of head.split('\n')) {
      const m = TEST_CMD.exec(stripComment(l));
      if (m) stillThere.add(m[0].replace(/\s+/g, ' '));
    }
    const reported = new Set();
    for (const { text } of addedLines(headText, baseText)) {
      const m = TEST_CMD.exec(stripComment(text));
      if (!m) continue;
      const cmd = m[0].replace(/\s+/g, ' ');
      if (stillThere.has(cmd) || reported.has(cmd)) continue;
      reported.add(cmd);
      add('ci-test-command-removed', 1, `Test command removed from CI: ${cmd}`, `Removed line: ${text.trim()}`);
    }
  }

  if (baseText !== null) {
    for (const t of THRESHOLDS) {
      if (t.only && !t.only.test(file)) continue;
      const before = values(baseText, t.re);
      const after = headText === null ? [] : values(headText, t.re);
      if (after.length < before.length) {
        add('coverage-threshold-removed', 1, `Coverage threshold removed: ${t.key}`, `Was ${before.map((v) => v.value).join(', ')}.`);
        continue;
      }
      for (let i = 0; i < before.length; i++) {
        const looser = t.higherIsLooser ? after[i].value > before[i].value : after[i].value < before[i].value;
        if (looser) {
          add('coverage-threshold-lowered', lineOfIndex(headText, after[i].index),
            `Coverage threshold loosened: ${t.key} ${before[i].value} → ${after[i].value}`,
            'Lowering the bar makes the coverage check pass without adding tests.');
        }
      }
    }
  }
  return out;
}

module.exports = { RULES, compareTests, compareConfig, CI_FILE, TEST_CONFIG_FILE, SNAPSHOT_FILE, addedLines };
