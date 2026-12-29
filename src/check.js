'use strict';

const fs = require('node:fs');
const { Git } = require('./git');
const { classify, analyze } = require('./languages');
const { RULES, compareTests, compareConfig, testCommands, SNAPSHOT_FILE } = require('./compare');

const CONFIG_FILE = '.assertlock.json';
const DEFAULT_IGNORE = ['**/node_modules/**', '**/vendor/**', '**/dist/**', '**/build/**', '**/.venv/**', '**/target/**'];
const SEVERITY_ORDER = { low: 1, medium: 2, high: 3 };
const PY_COLLECTED = /(?:^|\/)(?:test[^/]*|[^/]*_test)\.py$/;
const IGNORE_MARK = 'assertlock-ignore';

function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i += 1; }
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

function readEvent() {
  try {
    if (process.env.GITHUB_EVENT_PATH) return JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  } catch { /* not in GitHub Actions */ }
  return null;
}

function resolveRange(git, opts) {
  const inCi = Boolean(process.env.GITHUB_ACTIONS || process.env.CI);
  let head;
  if (opts.staged) head = { type: 'index', label: 'staged changes' };
  else if (opts.head) {
    if (!git.resolve(opts.head)) throw new Error(`cannot resolve --head ${opts.head}`);
    head = { type: 'ref', ref: opts.head, label: opts.head };
  } else if (inCi && !opts.worktree) head = { type: 'ref', ref: 'HEAD', label: 'HEAD' };
  else head = { type: 'worktree', label: 'working tree' };

  if (!git.resolve('HEAD')) throw new Error('this repository has no commits yet');

  if (opts.base) {
    const sha = git.resolve(opts.base);
    if (!sha) throw new Error(`cannot resolve --base ${opts.base} (in CI, check out with fetch-depth: 0)`);
    return { base: sha, head };
  }
  if (opts.staged) return { base: git.resolve('HEAD'), head };

  const event = readEvent();
  if (event && event.pull_request && head.type === 'ref' && head.ref === 'HEAD') {
    const parents = git.parents('HEAD');
    if (parents.length === 2) return { base: parents[0], head }; // refs/pull/N/merge checkout
    const sha = event.pull_request.base && git.resolve(event.pull_request.base.sha);
    if (sha) return { base: git.mergeBase(sha, 'HEAD') || sha, head };
    throw new Error('the pull request base commit is not available; use actions/checkout with fetch-depth: 0');
  }
  if (event && event.before && !/^0+$/.test(event.before) && git.resolve(event.before)) {
    return { base: git.resolve(event.before), head };
  }
  const def = git.defaultBranch();
  if (def) {
    const mb = git.mergeBase(def, 'HEAD');
    if (mb) {
      const headSha = git.resolve('HEAD');
      if (mb !== headSha || head.type !== 'ref') return { base: mb, head };
    }
  }
  if (head.type === 'ref') {
    const parents = git.parents(head.ref);
    if (parents.length === 0) throw new Error('nothing to compare against; pass --base <ref>');
    return { base: parents[0], head };
  }
  return { base: git.resolve('HEAD'), head };
}

function loadConfig(git, base, head) {
  const defaults = { failOn: 'medium', ignore: [], testFiles: [], rules: {}, inlineIgnore: true };
  let source = 'defaults';
  const raw = git.readBase(base, CONFIG_FILE);
  if (raw !== null) source = 'base';
  else if (git.readHead(head, CONFIG_FILE) !== null) source = 'new'; // added by this change: not trusted yet
  if (raw === null) return { ...defaults, source };
  try {
    return { ...defaults, ...JSON.parse(raw), source };
  } catch (err) {
    throw new Error(`${CONFIG_FILE} is not valid JSON: ${err.message}`);
  }
}

function check(opts = {}) {
  const git = new Git(opts.cwd || process.cwd());
  const { base, head } = resolveRange(git, opts);
  const config = loadConfig(git, base, head);
  const ignore = [...DEFAULT_IGNORE, ...config.ignore].map(globToRegExp);
  const extraTests = config.testFiles.map(globToRegExp);
  const warnings = [];
  if (config.source === 'new') warnings.push(`${CONFIG_FILE} is new in this change, so it is not used yet; it applies once it is in the base commit`);

  const ignored = (file) => ignore.some((re) => re.test(file));
  const changes = git.changes(base, head).map((c) => {
    // renaming a test to a name or place where no runner looks for it deletes it
    const from = c.oldPath && classify(c.oldPath, extraTests);
    const hidden = from && from !== 'rust'
      && (ignored(c.path) || !classify(c.path, extraTests) || (from === 'py' && PY_COLLECTED.test(c.oldPath) && !PY_COLLECTED.test(c.path)));
    return hidden && !ignored(c.oldPath) ? { status: 'D', oldPath: null, path: c.oldPath } : c;
  }).filter((c) => !ignored(c.path));
  const entries = [];
  for (const ch of changes) {
    const basePath = ch.oldPath || ch.path;
    const entry = {
      file: ch.path,
      status: ch.status,
      baseText: ch.status === 'A' ? null : git.readBase(base, basePath),
      headText: ch.status === 'D' ? null : git.readHead(head, ch.path),
      lang: classify(ch.path, extraTests) || classify(basePath, extraTests),
      baseInfo: null,
      headInfo: null,
    };
    if (entry.status !== 'D' && entry.headText === null && entry.baseText !== null) {
      warnings.push(`could not read ${ch.path} (too large, or not a regular file); it was not checked`);
      continue;
    }
    if (entry.lang) {
      try {
        if (entry.baseText !== null) entry.baseInfo = analyze(entry.lang, entry.baseText);
        if (entry.headText !== null) entry.headInfo = analyze(entry.lang, entry.headText);
      } catch (err) {
        warnings.push(`could not analyse ${ch.path}: ${err.message}`);
        entry.lang = null;
      }
    }
    entries.push(entry);
  }

  // tests that appear in a changed file where they did not exist before (moves between files)
  const arrivals = new Map();
  for (const e of entries) {
    if (!e.headInfo) continue;
    for (const [name, t] of e.headInfo.tests) {
      if (e.baseInfo && e.baseInfo.tests.has(name)) continue;
      if (!arrivals.has(name)) arrivals.set(name, []);
      arrivals.get(name).push({ ...t, file: e.file });
    }
  }
  const all = [...arrivals.values()].flat();
  const ctx = {
    movedTo: (name, fromFile, test) => (arrivals.get(name) || []).find((t) => t.file !== fromFile)
      || (test && test.assertions > 0 && all.find((t) => t.file !== fromFile && t.hash === test.hash)) || null,
    helperMoved: (name, fromFile) => entries.some((e) => e.file !== fromFile && e.headInfo && e.headInfo.helpers.has(name)
      && !(e.baseInfo && e.baseInfo.helpers.has(name))),
    commandMoved: (cmd, fromFile) => entries.some((e) => e.file !== fromFile && ((testCommands(e.file, e.headText).includes(cmd)
      && !testCommands(e.file, e.baseText).includes(cmd))
      // tox.ini can move into pyproject.toml
      || (/(?:^|\/)tox\.ini$/.test(fromFile) && /(?:^|\/)pyproject\.toml$/.test(e.file)
        && /^\[tool\.tox/m.test(e.headText || '') && !/^\[tool\.tox/m.test(e.baseText || '')))),
  };

  let findings = [];
  let testFiles = 0;
  const snapshots = [];
  for (const e of entries) {
    if (e.lang && (e.baseInfo || e.headInfo)) {
      if ((e.baseInfo && e.baseInfo.tests.size) || (e.headInfo && e.headInfo.tests.size)) testFiles++;
      findings.push(...compareTests(e.file, e.baseInfo, e.headInfo, ctx));
    }
    findings.push(...compareConfig(e.file, e.baseText, e.headText, ctx));
    if (SNAPSHOT_FILE.test(e.file) && e.status === 'M') snapshots.push(e.file);
    if (e.file === CONFIG_FILE && e.status !== 'A' && config.source === 'base') {
      findings.push({ rule: 'config-changed', file: e.file, line: 1, title: 'assertlock’s own config changed in this diff', detail: 'The version from the base commit was used for this run, so a change cannot switch off its own check.' });
    }
  }
  if (snapshots.length) {
    findings.push({
      rule: 'snapshots-rewritten', file: snapshots[0], line: 1,
      title: `${snapshots.length} snapshot file${snapshots.length === 1 ? '' : 's'} rewritten`,
      detail: 'Updating snapshots makes snapshot tests pass by definition. Check the new output is intended.',
    });
  }

  // severity, rule overrides, inline ignores
  const suppressed = [];
  const byFile = new Map(entries.map((e) => [e.file, e]));
  findings = findings.filter((f) => {
    const override = config.rules[f.rule];
    if (override === 'off') return false;
    f.severity = SEVERITY_ORDER[override] ? override : RULES[f.rule];
    if (config.inlineIgnore !== false) {
      const e = byFile.get(f.file);
      const lines = e && e.headText ? e.headText.split('\n') : [];
      const near = [lines[f.line - 1], lines[f.line - 2]].filter(Boolean);
      if (near.some((l) => l.includes(IGNORE_MARK))) {
        suppressed.push(f);
        return false;
      }
    }
    return true;
  });
  findings.sort((a, b) => SEVERITY_ORDER[b.severity] - SEVERITY_ORDER[a.severity]
    || a.file.localeCompare(b.file) || a.line - b.line);

  const failOn = opts.failOn || config.failOn || 'medium';
  const threshold = failOn === 'never' ? Infinity : (SEVERITY_ORDER[failOn] || 2);
  const failing = findings.filter((f) => SEVERITY_ORDER[f.severity] >= threshold);

  let approvedBy = null;
  const event = readEvent();
  const label = opts.overrideLabel || process.env.ASSERTLOCK_OVERRIDE_LABEL || 'assertlock-approved';
  if (event && event.pull_request && Array.isArray(event.pull_request.labels)
    && event.pull_request.labels.some((l) => l.name === label)) approvedBy = label;

  return {
    base,
    headLabel: head.label,
    filesChanged: changes.length,
    testFiles,
    findings,
    suppressed,
    warnings,
    failOn,
    approvedBy,
    failed: failing.length > 0 && !approvedBy,
  };
}

module.exports = { check, globToRegExp, CONFIG_FILE };
