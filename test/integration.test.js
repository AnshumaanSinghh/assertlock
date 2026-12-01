'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { check } = require('../src/check');
const { buildDemoRepo } = require('../src/demo');
const { main } = require('../src/cli');

// These tests must behave the same on a laptop and inside GitHub Actions.
for (const k of ['GITHUB_ACTIONS', 'CI', 'GITHUB_EVENT_PATH', 'GITHUB_STEP_SUMMARY']) delete process.env[k];

function repo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assertlock-test-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, stdio: 'ignore' });
  const write = (set) => {
    for (const [rel, content] of Object.entries(set)) {
      const full = path.join(dir, rel);
      if (content === null) { fs.rmSync(full); continue; }
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
  };
  const commit = (msg) => { git('add', '-A'); git('commit', '-q', '-m', msg); };
  git('init', '-q');
  write(files);
  commit('base');
  return { dir, git, write, commit, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const rules = (r) => r.findings.map((f) => f.rule).sort();
const GOOD = "it('adds', () => { expect(add(1, 2)).toBe(3); });\n";

test('the demo repository produces the documented findings', () => {
  const dir = buildDemoRepo();
  try {
    const r = check({ cwd: dir, base: 'HEAD', worktree: true });
    assert.equal(r.failed, true);
    assert.deepEqual(rules(r), [
      'assertion-trivialized', 'ci-failure-masked', 'coverage-threshold-lowered',
      'coverage-threshold-lowered', 'test-gutted', 'test-skipped', 'test-skipped',
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an honest change passes', () => {
  const r = repo({ 'test/a.test.js': GOOD, 'src/a.js': 'exports.add = (a, b) => a - b;\n' });
  try {
    r.write({ 'src/a.js': 'exports.add = (a, b) => a + b;\n', 'test/a.test.js': `${GOOD}it('adds zero', () => { expect(add(0, 0)).toBe(0); });\n` });
    const out = check({ cwd: r.dir });
    assert.equal(out.failed, false);
    assert.deepEqual(out.findings, []);
    assert.equal(out.testFiles, 1);
  } finally { r.done(); }
});

test('committed range, staged mode and untracked files', () => {
  const r = repo({ 'test/a.test.js': GOOD });
  try {
    r.write({ 'test/a.test.js': "it.skip('adds', () => { expect(add(1, 2)).toBe(3); });\n" });
    assert.deepEqual(rules(check({ cwd: r.dir, staged: true })), []);
    r.git('add', '-A');
    assert.deepEqual(rules(check({ cwd: r.dir, staged: true })), ['test-skipped']);
    r.commit('skip it');
    assert.deepEqual(rules(check({ cwd: r.dir, base: 'HEAD~1', head: 'HEAD' })), ['test-skipped']);
    assert.deepEqual(rules(check({ cwd: r.dir, base: 'HEAD' })), []);
  } finally { r.done(); }
});

test('moving a test into a new file is not a removal', () => {
  const r = repo({ 'test/a.test.js': `${GOOD}it('subtracts', () => { expect(sub(3, 2)).toBe(1); });\n` });
  try {
    r.write({ 'test/a.test.js': GOOD, 'test/b.test.js': "it('subtracts', () => { expect(sub(3, 2)).toBe(1); });\n" });
    assert.deepEqual(rules(check({ cwd: r.dir })), []);
  } finally { r.done(); }
});

test('renaming a test file keeps its history', () => {
  const r = repo({ 'test/a.test.js': GOOD });
  try {
    r.git('mv', 'test/a.test.js', 'test/math.test.js');
    assert.deepEqual(rules(check({ cwd: r.dir, staged: true })), []);
    r.write({ 'test/math.test.js': "it('adds', () => { add(1, 2); });\n" });
    r.git('add', '-A');
    assert.deepEqual(rules(check({ cwd: r.dir, staged: true })), ['test-gutted']);
  } finally { r.done(); }
});

test('inline ignore suppresses but is still listed', () => {
  const r = repo({ 'test/a.test.js': GOOD });
  try {
    r.write({ 'test/a.test.js': "// assertlock-ignore: endpoint retired in #123\nit.skip('adds', () => { expect(add(1, 2)).toBe(3); });\n" });
    const out = check({ cwd: r.dir });
    assert.equal(out.failed, false);
    assert.equal(out.suppressed.length, 1);
  } finally { r.done(); }
});

test('config is read from the base commit, so a change cannot disable its own check', () => {
  const r = repo({ 'test/a.test.js': GOOD, '.assertlock.json': '{ "rules": {} }\n' });
  try {
    r.write({
      'test/a.test.js': "it.skip('adds', () => { expect(add(1, 2)).toBe(3); });\n",
      '.assertlock.json': '{ "rules": { "test-skipped": "off" } }\n',
    });
    assert.deepEqual(rules(check({ cwd: r.dir })), ['config-changed', 'test-skipped']);
  } finally { r.done(); }
});

test('rules can be turned off and --fail-on respected', () => {
  const r = repo({ 'test/a.test.js': GOOD, '.assertlock.json': '{ "rules": { "test-skipped": "low" } }\n' });
  try {
    r.write({ 'test/a.test.js': "it.skip('adds', () => { expect(add(1, 2)).toBe(3); });\n" });
    const out = check({ cwd: r.dir });
    assert.equal(out.findings[0].severity, 'low');
    assert.equal(out.failed, false);
    assert.equal(check({ cwd: r.dir, failOn: 'low' }).failed, true);
  } finally { r.done(); }
});

test('cli exit codes', () => {
  const r = repo({ 'test/a.test.js': GOOD });
  const write = process.stdout.write;
  const writeErr = process.stderr.write;
  process.stdout.write = () => true;
  process.stderr.write = () => true;
  try {
    assert.equal(main(['check', '--cwd', r.dir]), 0);
    r.write({ 'test/a.test.js': null });
    assert.equal(main(['check', '--cwd', r.dir]), 1);
    assert.equal(main(['check', '--cwd', r.dir, '--hook']), 2);
    assert.equal(main(['check', '--cwd', r.dir, '--fail-on', 'never']), 0);
    assert.equal(main(['check', '--cwd', r.dir, '--base', 'nope']), 3);
    assert.equal(main(['check', '--cwd', os.tmpdir(), '--bogus']), 3);
  } finally {
    process.stdout.write = write;
    process.stderr.write = writeErr;
    r.done();
  }
});
