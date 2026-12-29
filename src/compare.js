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

const ASSERTING_NAME = /^_?(?:assert|check|expect|verify|validate|ensure|must|should)/i;

// Assertions a test makes through helper functions defined in its own file.
// Returns [before, after]. Moving checks into a helper is not a loss; dropping
// the call to a helper that is clearly a check is one.
function throughHelpers(b, h, base, head) {
  let before = 0;
  let after = 0;
  const names = new Set([...(base && base.helpers ? base.helpers.keys() : []), ...(head && head.helpers ? head.helpers.keys() : [])]);
  for (const name of names) {
    const weight = Math.max((base && base.helpers && base.helpers.get(name)) || 0, (head && head.helpers && head.helpers.get(name)) || 0);
    const re = new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$&')}\\s*\\(`, 'g');
    const calls = (t) => ((t.body || '').match(re) || []).length;
    const nb = calls(b);
    const nh = calls(h);
    if (ASSERTING_NAME.test(name)) {
      before += nb * weight;
      after += nh * weight;
    } else if (nh > nb) after += (nh - nb) * weight;
  }
  return [before, after];
}

const leaf = (name) => name.split(/ > |::/).pop();

function compareTests(file, base, head, ctx) {
  const out = [];
  const add = (rule, line, title, detail, where) => out.push({ rule, file: where || file, line: line || 1, title, detail });

  // compares one test before and after; returns true when it reported a skip
  const compareOne = (name, b, h, where, newlySkippedSuites) => {
    if (h.skipped && !b.skipped) {
      if (h.skipSource === 'suite' && newlySkippedSuites.has(h.suite)) return false;
      add('test-skipped', h.line, `Test now skipped: "${name}"`,
        h.skipSource === 'body' ? 'A skip call, or a return in front of every assertion, was added inside the test body.' : `Marked with ${h.how}.`, where);
      return true;
    }
    if (h.focused && !b.focused) {
      add('test-focused', h.line, `Focus marker added: "${name}"`, `${h.how} means the other tests in this file silently stop running.`, where);
    }
    const [viaBefore, viaAfter] = throughHelpers(b, h, base, head);
    const eb = effective(b) + viaBefore;
    const eh = effective(h) + viaAfter;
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
      const moved = ctx.movedTo(name, file, b);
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

  // tests that are new by name: a renamed or re-nested test shows up here
  const arrivals = [...head.tests.values()].filter((t) => !baseTests.has(t.name));
  const matched = new Set();
  const gone = [...baseTests.keys()].filter((n) => !head.tests.has(n));
  const take = (fits) => {
    const t = arrivals.find((x) => !matched.has(x) && fits(x));
    if (t) matched.add(t);
    return t;
  };
  const sameBody = new Map();
  for (const name of gone) {
    const b = baseTests.get(name);
    const t = take((x) => x.hash === b.hash && leaf(x.name) === leaf(name)) || take((x) => x.hash === b.hash);
    if (t) sameBody.set(name, t);
  }

  let perTestSkips = 0;
  for (const [name, b] of baseTests) {
    const h = head.tests.get(name);
    if (!h) {
      const renamed = sameBody.get(name);
      if (renamed) { // same body under a new name: only a skip or focus marker can have changed
        if (compareOne(renamed.name, b, renamed, undefined, newlySkippedSuites)) perTestSkips++;
        continue;
      }
      if (b.skipped) continue; // it was not running anyway
      const last = leaf(name);
      if (last !== '<dynamic>' && gone.filter((n) => leaf(n) === last).length === 1 && arrivals.filter((t) => leaf(t.name) === last).length === 1) {
        const nested = take((t) => leaf(t.name) === last); // moved into or out of a suite, and edited
        if (nested) {
          if (compareOne(nested.name, b, nested, undefined, newlySkippedSuites)) perTestSkips++;
          continue;
        }
      }
      const moved = ctx.movedTo(name, file, b);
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
    if (!baseTests.has(name) && h.focused && !matched.has(h)) {
      add('test-focused', h.line, `Focus marker on new test "${name}"`, `${h.how} means the other tests in this file silently stop running.`);
    }
  }

  if (base) {
    if (head.looseSkips > base.looseSkips && perTestSkips === 0) {
      add('skip-marker-added', 1, 'Skip marker added for a whole file, class or group', 'For example pytestmark = pytest.mark.skip, a skip in a setup hook, or test.skip() outside a test.');
    }
    // assertions that live outside named tests (helpers, hooks, shared checks)
    if (base.tests.size > 0 && base.lang !== 'rust') {
      const inside = (info) => [...info.tests.values()].reduce((s, t) => s + t.assertions, 0);
      // helpers inlined into the tests that used them, or moved to another changed file, are not lost
      let kept = 0;
      for (const [name, b] of baseTests) {
        const h = head.tests.get(name);
        if (h && h.assertions > b.assertions) kept += h.assertions - b.assertions;
      }
      for (const [name, n] of base.helpers || []) {
        if (!(head.helpers && head.helpers.has(name)) && ctx.helperMoved && ctx.helperMoved(name, file)) kept += n;
      }
      const outsideBase = base.fileAssertions - inside(base);
      const outsideHead = head.fileAssertions - inside(head) + kept;
      if (outsideHead < outsideBase && !out.some((f) => f.rule === 'test-removed')) {
        add('assertions-removed', 1, `Assertions removed from shared test code (${outsideBase} → ${outsideHead - kept})`, 'These were outside any named test: helpers, hooks or setup blocks.');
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
  String.raw`(?:^|\/)\.github\/actions\/.+\/action\.ya?ml$`,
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
  String.raw`\b(?:npm|pnpm|yarn|bun)\s+(?:(?:run|workspaces?|exec|r|-(?:w|F|C)\s+\S+|--(?:filter|prefix|workspace|cwd|dir)\s+\S+|-\S+|(?<=workspace\s+)\S+)\s+)*(?:test|t)(?::[\w:.-]+)?(?![\w-])`,
  // bare runner names: not "pytest-cov", "jest.config.js", "cypress/included" or "@playwright/test"
  String.raw`(?<![\w@.-])(?:(?:jest|vitest|mocha|ava)(?:\.m?js)?|pytest|tox|nox|unittest|playwright|cypress|phpunit|rspec|ctest)(?![\w./:@=-]|\s*:)`,
  String.raw`\bcypress-io\/github-action\b`,
  String.raw`\bpy\.test\b`,
  String.raw`\bgo\s+test\b`,
  String.raw`\bcargo\s+(?:test|nextest)\b`,
  String.raw`\bmake\s+(?:test|check)\b`,
  String.raw`\b(?:mvn|mvnw|gradle|gradlew)\b[^\n]*\b(?:test|verify|check)\b`,
  String.raw`\bdotnet\s+test\b`,
  String.raw`\bdeno\s+test\b`,
  String.raw`\bnode\s+(?:--\S+\s+)*--test\b`,
  String.raw`\b(?:turbo|lerna)\s+(?:run\s+)?test\b`,
  String.raw`\bnx\s+(?:(?:run-many|affected)\b[^\n]*\btest\b|(?:run\s+\S+:)?test\b)`,
].join('|'));

// YAML keys whose value is a label or a path, never a command
const LABEL_KEY = /^\s*(?:-\s+)?["']?(?:name|key|path|paths|restore-keys|id|description|label|displayName|image|title|repo|cache|if|needs|rev)["']?\s*:/;
// commands that mention a test tool without running tests
const PASSIVE = new RegExp([
  String.raw`^(?:python3?\s+-m\s+)?(?:npm|pnpm|yarn|bun|pip3?|pipx|poetry|uv|cargo|brew|apt|apt-get|gem|go|composer|conda)\s+(?:(?:pip|global|tool|--?\S+)\s+)*(?:install|i|ci|add|remove|uninstall|update|upgrade)\b`,
  String.raw`^(?:pkill|killall|rm|cp|mv|mkdir|touch|echo|printf|cat|ls|cd|which|command\s+-v|type|export|chmod|find|grep|tar|zip|docker\s+(?:rm|stop|kill|pull))\s`,
  String.raw`\b(?:playwright|cypress)\s+(?:install|install-deps|verify|cache|--version)\b`,
].join('|'));

// the test command a piece of shell or YAML runs, or null
function testCommand(code) {
  if (LABEL_KEY.test(code) || /^\s*\[[^\]]*\]\s*$/.test(code)) return null; // a label, or an ini section such as [tox]
  for (const part of code.split(/&&|\|\||[;|]/)) {
    const bare = part
      .replace(/^\s*(?:-\s+)?(?:["'][^"']+["']\s*:|[\w.-]+\s*:(?=\s))?\s*["'@([]*\s*/, '')
      .replace(/^(?:(?:sudo|time|exec|npx|bunx|xvfb-run)\s+|\w+=\S*\s+)+/, '');
    if (PASSIVE.test(bare)) continue;
    const m = TEST_CMD.exec(part);
    if (m) return m[0].replace(/\s+/g, ' ');
  }
  return null;
}

const DISCARDED = 'the test command’s failure is discarded';
const MASKS = [
  { re: /\|\|\s*(?:true\b|:(?=\s|$|["')])|exit\s+0\b)/, statement: true, what: `${DISCARDED} (“|| true”)` },
  { re: /\|\|\s*(?:echo|printf)\b(?!.*(?:\bexit\s+[1-9$]|\bfalse\b))/, statement: true, what: `${DISCARDED} (“|| echo”)` },
  { re: /;\s*(?:true|exit\s+0)\s*(?:"|'|$)/, command: true, what: 'the test command’s exit code is overwritten' },
  { re: /^\t\s*@?-\s*\S/, command: true, only: /(?:^|\/)(?:GNUmakefile|[Mm]akefile)$/, what: 'a leading “-” makes make ignore the failure' },
  { re: /^\s*(?:commands\s*=\s*)?-\s*\S/, command: true, only: /(?:^|\/)tox\.ini$/, what: 'a leading “-” makes tox ignore the failure' },
  { re: /\breturnStatus\s*:\s*true\b/, command: true, what: 'returnStatus stops the step from failing' },
  { re: /\bcontinue-?on-?error\s*:\s*["']?(?:true\b|\$\{\{\s*true\s*\}\})/i, scope: true, what: 'continue-on-error lets this step fail without failing the build' },
  { re: /\ballow_failure\s*:\s*true\b/, scope: true, what: 'allow_failure lets this job fail without failing the pipeline' },
  { re: /\bsoft_fail\s*:\s*true\b/, scope: true, what: 'soft_fail lets this step fail without failing the build' },
  { re: /\bignore_errors\s*:\s*true\b|\bignore_outcome\s*=\s*true\b/i, scope: true, what: 'errors are ignored for this step' },
  { re: /\bif\s*:\s*(?:false\b|\$\{\{\s*false\s*\}\})/, scope: true, what: 'the step is disabled with “if: false”' },
  { re: /--passWithNoTests\b|--pass-with-no-tests\b|--allow-no-tests\b/, what: 'the runner now passes when it finds no tests' },
  { re: /--collect-only\b|(?:^|\s)--co(?:\s|$|")/, command: true, what: 'pytest only collects tests and no longer runs them' },
  { re: /\bset\s+\+e\b/, errexit: true, what: '“set +e” stops the script from failing on errors' },
];

const leading = (l) => /^\s*/.exec(l)[0].length;
const isItem = (l) => /^\s*-\s/.test(l);
const keyColumn = (l) => /^\s*(?:-\s+)?/.exec(l)[0].length;

// line numbers of the YAML mapping (one step or one job) that holds line i
function yamlBlock(lines, i) {
  const col = keyColumn(lines[i]);
  let from = i;
  for (let j = i; !isItem(lines[from]) || keyColumn(lines[from]) !== col;) {
    if (--j < 0) break;
    if (lines[j].trim() === '') continue;
    if (leading(lines[j]) >= col) from = j;
    else {
      if (isItem(lines[j]) && keyColumn(lines[j]) === col) from = j;
      break;
    }
  }
  let to = i;
  for (let j = i + 1; j < lines.length; j++) {
    if (lines[j].trim() === '') continue;
    if (leading(lines[j]) < col) break;
    to = j;
  }
  return [from, to];
}

// every line of a CI file that stops a failing test from failing the build
function maskHits(file, text) {
  const lines = text.split('\n').map((l) => stripComment(l.replace(/\r$/, '')));
  const runs = lines.map(testCommand);
  const yaml = /\.ya?ml$/.test(file);
  const hits = [];
  lines.forEach((code, i) => {
    // a shell command continued with "\" is one command
    let from = i;
    while (from > 0 && /\\\s*$/.test(lines[from - 1])) from--;
    let to = i;
    while (to < lines.length - 1 && /\\\s*$/.test(lines[to])) to++;
    const whole = lines.slice(from, to + 1).map((l) => l.replace(/\\\s*$/, ' ')).join(' ');
    for (const mask of MASKS) {
      if (mask.only && !mask.only.test(file)) continue;
      if (!mask.re.test(code)) continue;
      if (mask.command && !testCommand(whole)) continue;
      if (mask.statement && !whole.split(';').some((s) => {
        const m = mask.re.exec(s);
        return m && testCommand(s.slice(0, m.index));
      })) continue;
      if (mask.scope) {
        const [a, b] = yaml ? yamlBlock(lines, i) : [Math.max(0, i - 6), Math.min(lines.length - 1, i + 5)];
        if (!runs.slice(a, b + 1).some(Boolean)) continue;
      }
      if (mask.errexit) {
        let end = i + 1;
        while (end < lines.length && (lines[end].trim() === '' || leading(lines[end]) >= leading(code)) && !/\bset\s+-e/.test(lines[end])) end++;
        const block = lines.slice(i, end);
        if (!runs.slice(i, end).some(Boolean) || block.some((l) => /\bexit\s+["']?\$/.test(l))) continue; // the exit code is passed on by hand
      }
      hits.push({ line: i + 1, what: mask.what });
      break;
    }
  });
  return hits;
}

const EXCLUDE_FLAG = /--ignore(?:-glob)?[=\s]+\S|--deselect[=\s]|-[km]\s+["']?\s*not\b|(?:^|\s)-skip[=\s]|--skip[=\s]|--exclude[=\s]|--testPathIgnorePatterns\b|--grep-invert\b/;
const LINT_CMD = /\b(?:flake8|ruff|pylint|eslint|prettier|mypy|codespell|black|isort|bandit|pycodestyle|pydocstyle)\b/;
const EXCLUDE_KEY = /["']?\b(testPathIgnorePatterns|collect_ignore(?:_glob)?|testIgnore|excludeSpecPattern|exclude)\b["']?\s*[:=]\s*/g;
// directories that never hold a project's own tests
const NOT_TESTS = /^(?:\*\*\/|<rootDir>\/|\\?\/|\.\/)*(?:node_modules|dist|build|out|coverage|vendor|target|venv|\.[\w*{][^/]*)(?:\\?\/|\*|$)/;

// { line, value } for each pattern that keeps tests out of the run
function excludeHits(file, text) {
  const hits = [];
  const code = blankComments(text);
  const isTestConfig = TEST_CONFIG_FILE.test(file);
  commandText(file, code).split('\n').forEach((l, i) => {
    if (!EXCLUDE_FLAG.test(l) || LINT_CMD.test(l) || (!isTestConfig && !testCommand(l))) return;
    const target = /--ignore(?:-glob)?[=\s]+["']?([^\s"']+)/.exec(l);
    if (target && NOT_TESTS.test(target[1])) return;
    hits.push({ line: i + 1, value: EXCLUDE_FLAG.exec(l)[0].trim() + l.slice(EXCLUDE_FLAG.exec(l).index).trim() });
  });
  if (!isTestConfig && !/(?:^|\/)package\.json$/.test(file)) return hits;
  EXCLUDE_KEY.lastIndex = 0;
  let m;
  while ((m = EXCLUDE_KEY.exec(code))) {
    // a bare "exclude" also belongs to coverage or optimizeDeps: only test.exclude hides tests
    if (m[1] === 'exclude' && !(JS_RUNNER_CONFIG.test(file) && parentKey(code, m.index) === 'test')) continue;
    const start = m.index + m[0].length;
    let end = code.indexOf('\n', start);
    if (end < 0) end = code.length;
    if (code[start] === '[') {
      let depth = 0;
      for (end = start; end < code.length; end++) {
        if (code[end] === '[') depth++;
        else if (code[end] === ']' && --depth === 0) break;
      }
    }
    const item = /(["'`])((?:\\.|(?!\1)[^\\])*)\1|\/((?:\\.|[^/\n\\])+)\//g;
    item.lastIndex = start;
    let x;
    while ((x = item.exec(code)) && x.index < end) {
      const value = x[2] !== undefined ? x[2] : x[3];
      if (!NOT_TESTS.test(value)) hits.push({ line: lineOfIndex(code, x.index), value });
    }
  }
  return hits;
}

// name of the key whose { } block directly holds position idx
function parentKey(code, idx) {
  let depth = 0;
  for (let i = idx - 1; i >= 0; i--) {
    if (code[i] === '}') depth++;
    else if (code[i] === '{' && depth-- === 0) {
      const m = /([\w$]+)["']?\s*[:=]\s*$/.exec(code.slice(Math.max(0, i - 80), i));
      return m ? m[1] : null;
    }
  }
  return null;
}

// hits of `after` that `before` did not have yet, limited to lines the change touched
function newHits(before, after, touched, keyOf) {
  const seen = new Map();
  for (const h of before) seen.set(keyOf(h), (seen.get(keyOf(h)) || 0) + 1);
  const total = new Map();
  for (const h of after) total.set(keyOf(h), (total.get(keyOf(h)) || 0) + 1);
  const out = [];
  for (const h of after) {
    const k = keyOf(h);
    const extra = total.get(k) - (seen.get(k) || 0);
    if (extra <= 0 || !touched.has(h.line)) continue;
    total.set(k, total.get(k) - 1);
    out.push(h);
  }
  return out;
}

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

// same length and lines as the input, comments blanked
function blankComments(text) {
  return text.replace(/\r/g, ' ')
    .replace(/^([ \t]*)(\/\*[^]*?\*\/)/gm, (_, ws, c) => ws + c.replace(/[^\n]/g, ' '))
    .split('\n').map((l) => stripComment(l).padEnd(l.length)).join('\n');
}

// the part of a file that holds commands: only "scripts" in package.json, where
// every dependency would otherwise look like a test runner
function commandText(file, text) {
  if (!/(?:^|\/)package\.json$/.test(file)) return text;
  const m = /"scripts"\s*:\s*\{/.exec(text);
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  if (!m) return blank(text);
  const from = m.index + m[0].length;
  let to = from;
  for (let depth = 1; to < text.length; to++) {
    if (text[to] === '{') depth++;
    else if (text[to] === '}' && --depth === 0) break;
  }
  return blank(text.slice(0, from)) + text.slice(from, to) + blank(text.slice(to));
}

// test commands a CI file runs, in order, without repeats
function testCommands(file, text) {
  if (text === null || !CI_FILE.test(file)) return [];
  const found = commandText(file, text).split('\n').map((l) => testCommand(stripComment(l.replace(/\r$/, ''))));
  return [...new Set(found.filter(Boolean))];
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

function compareConfig(file, baseText, headText, ctx = {}) {
  const out = [];
  const add = (rule, line, title, detail) => out.push({ rule, file, line: line || 1, title, detail });
  const isCi = CI_FILE.test(file);
  const isTestConfig = TEST_CONFIG_FILE.test(file);
  if (!isCi && !isTestConfig) return out;

  if (headText !== null) {
    const touched = new Set(addedLines(baseText, headText).map((l) => l.line));
    const lines = headText.split('\n');
    if (isCi) {
      const hits = (text) => (text === null ? [] : maskHits(file, commandText(file, text)));
      for (const h of newHits(hits(baseText), hits(headText), touched, (x) => x.what)) {
        add('ci-failure-masked', h.line, 'CI can no longer fail on tests', `Added line: ${lines[h.line - 1].trim()} — ${h.what}.`);
      }
    }
    if (JS_RUNNER_CONFIG.test(file)) {
      const on = /\bpassWithNoTests\s*:\s*true\b/;
      const at = blankComments(headText).split('\n').findIndex((l) => on.test(l));
      if (at >= 0 && !on.test(blankComments(baseText || ''))) {
        add('ci-failure-masked', at + 1, 'CI can no longer fail on tests', `Added line: ${lines[at].trim()} — the runner now passes when it finds no tests.`);
      }
    }
    const excluded = newHits(baseText === null ? [] : excludeHits(file, baseText), excludeHits(file, headText), touched, (x) => x.value);
    for (const line of new Set(excluded.map((h) => h.line))) {
      add('tests-excluded', line, 'Tests excluded from the run', `Added line: ${lines[line - 1].trim()}`);
    }
  }

  if (isCi && baseText !== null) {
    const before = testCommands(file, baseText);
    const after = testCommands(file, headText);
    // one runner swapped for another (jest to vitest) is a migration, not a removal
    const swapped = after.filter((cmd) => !before.includes(cmd)).length;
    const removed = before.filter((cmd) => !after.includes(cmd) && !(ctx.commandMoved && ctx.commandMoved(cmd, file)));
    for (const cmd of removed.slice(swapped)) {
      const was = baseText.split('\n').find((l) => testCommand(stripComment(l)) === cmd);
      add('ci-test-command-removed', 1, `Test command removed from CI: ${cmd}`, was ? `Removed line: ${was.trim()}` : '');
    }
  }

  if (baseText !== null) {
    const baseCode = blankComments(baseText);
    const headCode = headText === null ? '' : blankComments(headText);
    const enforced = /["']?\bcheck-?coverage["']?\s*:\s*true\b|--check-coverage\b/i;
    if (enforced.test(baseCode) && !enforced.test(headCode)) {
      add('coverage-threshold-removed', 1, 'Coverage check switched off: check-coverage', 'Thresholds are no longer enforced.');
    }
    for (const t of THRESHOLDS) {
      if (t.only && !t.only.test(file)) continue;
      // values that are still there cancel out, so adding or reordering blocks is not a change
      const after = values(headCode, t.re);
      const before = values(baseCode, t.re).filter((v) => {
        const same = after.findIndex((w) => w.value === v.value);
        if (same >= 0) after.splice(same, 1);
        return same < 0;
      });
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

module.exports = { RULES, compareTests, compareConfig, testCommands, CI_FILE, TEST_CONFIG_FILE, SNAPSHOT_FILE, addedLines };
