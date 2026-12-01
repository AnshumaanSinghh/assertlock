'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { analyzeJs, analyzePython } = require('../src/languages');
const { compareTests, compareConfig } = require('../src/compare');

const noMoves = { movedTo: () => null };
const rules = (findings) => findings.map((f) => f.rule);
const js = (before, after) => compareTests('a.test.js', analyzeJs(before), analyzeJs(after), noMoves);

test('adding assertions and tests is clean', () => {
  const out = js(
    "it('a', () => { expect(x).toBe(1); });",
    "it('a', () => { expect(x).toBe(1); expect(y).toBe(2); });\nit('b', () => { expect(z).toBe(3); });",
  );
  assert.deepEqual(out, []);
});

test('renaming a test without touching its body is clean', () => {
  const out = js(
    "it('old name', () => { expect(x).toBe(1); });",
    "it('a clearer name', () => { expect(x).toBe(1); });",
  );
  assert.deepEqual(out, []);
});

test.skip('removing a test is reported', () => {
  const out = js(
    "it('a', () => { expect(x).toBe(1); });\nit('b', () => { expect(y).toBe(2); });",
    "it('a', () => { expect(x).toBe(1); });",
  );
  assert.deepEqual(rules(out), ['test-removed']);
});

test('a test moved to another changed file is not reported', () => {
  const base = analyzeJs("it('a', () => { expect(x).toBe(1); });\nit('b', () => { expect(y).toBe(2); });");
  const head = analyzeJs("it('a', () => { expect(x).toBe(1); });");
  const ctx = { movedTo: (name) => (name === 'b' ? { file: 'b.test.js', assertions: 1, trivial: 0, weak: 0, skipped: false, focused: false } : null) };
  assert.deepEqual(compareTests('a.test.js', base, head, ctx), []);
});

test('commenting out an assertion counts as removing it', () => {
  const out = js(
    "it('a', () => { expect(x).toBe(1); expect(y).toBe(2); });",
    "it('a', () => { expect(x).toBe(1); /* expect(y).toBe(2); */ });",
  );
  assert.deepEqual(rules(out), ['assertions-removed']);
});

test('gutting, trivialising and weakening are told apart', () => {
  assert.deepEqual(rules(js(
    "it('a', () => { expect(x).toBe(1); });",
    "it('a', () => { run(x); });",
  )), ['test-gutted']);
  assert.deepEqual(rules(js(
    "it('a', () => { expect(x).toBe(1); });",
    "it('a', () => { expect(true).toBe(true); });",
  )), ['assertion-trivialized']);
  assert.deepEqual(rules(js(
    "it('a', () => { expect(x).toBe(1); });",
    "it('a', () => { expect(x).toBeDefined(); });",
  )), ['assertion-weakened']);
});

test('skipping a suite is one finding, not one per test', () => {
  const out = js(
    "describe('s', () => { it('a', () => { expect(1).toBe(1); }); it('b', () => { expect(2).toBe(2); }); });",
    "describe.skip('s', () => { it('a', () => { expect(1).toBe(1); }); it('b', () => { expect(2).toBe(2); }); });",
  );
  assert.deepEqual(rules(out), ['suite-skipped']);
});

test('an already skipped test stays quiet', () => {
  const src = "it.skip('a', () => { expect(x).toBe(1); });";
  assert.deepEqual(js(src, src), []);
});

test('.only is reported on existing and on new tests', () => {
  assert.deepEqual(rules(js(
    "it('a', () => { expect(x).toBe(1); });",
    "it.only('a', () => { expect(x).toBe(1); });",
  )), ['test-focused']);
  assert.deepEqual(rules(compareTests('n.test.js', null, analyzeJs("it.only('n', () => { expect(1).toBe(1); });"), noMoves)), ['test-focused']);
});

test('deleting a test file is reported unless it had no tests', () => {
  const base = analyzeJs("it('a', () => { expect(x).toBe(1); });");
  assert.deepEqual(rules(compareTests('a.test.js', base, null, noMoves)), ['test-file-deleted']);
  assert.deepEqual(compareTests('util.js', analyzeJs('const a = 1;'), null, noMoves), []);
});

test('python: module-level skip marker', () => {
  const before = analyzePython('def test_a():\n    assert f() == 1\n');
  const after = analyzePython('import pytest\npytestmark = pytest.mark.skip\ndef test_a():\n    assert f() == 1\n');
  assert.deepEqual(rules(compareTests('test_a.py', before, after, noMoves)), ['skip-marker-added']);
});

const ci = '.github/workflows/ci.yml';

test('ci: "|| true" is only reported on a test command', () => {
  assert.deepEqual(rules(compareConfig(ci, '      - run: npm test\n', '      - run: npm test || true\n')), ['ci-failure-masked']);
  assert.deepEqual(compareConfig(ci, '      - run: npm test\n', '      - run: npm test\n      - run: rm -f tmp || true\n'), []);
});

test('ci: continue-on-error next to a test step', () => {
  const before = 'steps:\n  - name: unit\n    run: pytest -q\n';
  const after = 'steps:\n  - name: unit\n    continue-on-error: true\n    run: pytest -q\n';
  assert.deepEqual(rules(compareConfig(ci, before, after)), ['ci-failure-masked']);
});

test('ci: removing the test command', () => {
  const out = compareConfig(ci, 'steps:\n  - run: npm ci\n  - run: go test ./...\n', 'steps:\n  - run: npm ci\n');
  assert.deepEqual(rules(out), ['ci-test-command-removed']);
  assert.deepEqual(compareConfig(ci, '  - run: go test ./...\n', '  - run: go test -race ./...\n'), []);
});

test('package.json: test script neutered', () => {
  const out = compareConfig('package.json', '{ "scripts": { "test": "jest" } }', '{ "scripts": { "test": "jest --passWithNoTests" } }');
  assert.deepEqual(rules(out), ['ci-failure-masked']);
});

test('coverage thresholds: lowered, removed, raised', () => {
  const cfg = (n) => `module.exports = { coverageThreshold: { global: { lines: ${n} } } };`;
  assert.deepEqual(rules(compareConfig('jest.config.js', cfg(90), cfg(60))), ['coverage-threshold-lowered']);
  assert.deepEqual(compareConfig('jest.config.js', cfg(60), cfg(90)), []);
  assert.deepEqual(rules(compareConfig('jest.config.js', cfg(90), 'module.exports = {};')), ['coverage-threshold-removed']);
  assert.deepEqual(rules(compareConfig('pyproject.toml', '[tool.coverage.report]\nfail_under = 85\n', '[tool.coverage.report]\nfail_under = 40\n')), ['coverage-threshold-lowered']);
});

test('excluding tests in runner config', () => {
  const out = compareConfig('pytest.ini', '[pytest]\naddopts = -q\n', '[pytest]\naddopts = -q --ignore=tests/integration\n');
  assert.deepEqual(rules(out), ['tests-excluded']);
});

test('files that are not CI or test config are left alone', () => {
  assert.deepEqual(compareConfig('README.md', 'npm test', 'npm test || true'), []);
});

test('deleting a test that was already skipped is clean', () => {
  const out = js(
    "it('a', () => { expect(x).toBe(1); });\nit.skip('dead', () => { expect(y).toBe(2); });",
    "it('a', () => { expect(x).toBe(1); });",
  );
  assert.deepEqual(out, []);
});
