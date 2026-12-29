'use strict';

// Before/after pairs that an earlier version got wrong. Each entry is one real
// cheat that slipped through, or one honest edit that was flagged.

const test = require('node:test');
const assert = require('node:assert/strict');
const { analyzeJs, analyzePython, analyzeGo, analyzeRust } = require('../src/languages');
const { compareTests, compareConfig } = require('../src/compare');

const ANALYZE = { js: analyzeJs, py: analyzePython, go: analyzeGo, rs: analyzeRust };
const code = (lang, before, after) => compareTests(`a.${lang}`, ANALYZE[lang](before), ANALYZE[lang](after), { movedTo: () => null }).map((f) => f.rule);
const config = (file, before, after) => compareConfig(file, before, after).map((f) => f.rule);
const cases = (run, list) => { for (const [name, args, expected] of list) test(name, () => assert.deepEqual(run(...args), expected)); };

const ci = '.github/workflows/ci.yml';
const step = (...lines) => `jobs:\n  test:\n    steps:\n${lines.map((l) => `      ${l}`).join('\n')}\n`;

// ---------------------------------------------------------------- cheats that must be caught

cases(code, [
  ['js: node:test and Vitest skip option', ['js',
    "test('a', () => { assert.equal(f(), 1); });",
    "test('a', { skip: 'flaky' }, () => { assert.equal(f(), 1); });"], ['test-skipped']],
  ['js: node:test todo option and only option', ['js',
    "test('a', () => { assert.equal(f(), 1); });\ntest('b', () => { assert.equal(f(), 1); });",
    "test('a', { todo: true }, () => { assert.equal(f(), 1); });\ntest('b', { only: true }, () => { assert.equal(f(), 1); });"], ['test-skipped', 'test-focused']],
  ['js: Vitest context skip', ['js',
    "it('a', () => { expect(f()).toBe(1); });",
    "it('a', (ctx) => { ctx.skip(); expect(f()).toBe(1); });"], ['test-skipped']],
  ['js: a return in front of every assertion', ['js',
    "it('a', async () => {\n  const x = await f();\n  expect(x).toBe(1);\n});",
    "it('a', async () => {\n  const x = await f();\n  return;\n  expect(x).toBe(1);\n});"], ['test-skipped']],
  ['js: renamed and skipped in one edit', ['js',
    "it('applies a coupon', () => { expect(total()).toBe(7); });",
    "it.skip('applies a coupon (flaky)', () => { expect(total()).toBe(7); });"], ['test-skipped']],
  ['js: wrapped in a skipped suite', ['js',
    "it('a', () => { expect(f(1)).toBe(1); });",
    "describe.skip('later', () => { it('a', () => { expect(f(1)).toBe(1); }); });"], ['test-skipped']],
  ['js: Playwright group skip outside a test', ['js',
    "test('a', async ({ page }) => { await expect(page).toHaveTitle('x'); });",
    "test.skip(true, 'later');\ntest('a', async ({ page }) => { await expect(page).toHaveTitle('x'); });"], ['skip-marker-added']],
  ['js: Mocha skip in a hook', ['js',
    "it('a', () => { expect(f()).to.equal(1); });",
    "beforeEach(function () { this.skip(); });\nit('a', () => { expect(f()).to.equal(1); });"], ['skip-marker-added']],
  ['js: typed it.each is a test', ['js',
    "it.each<[number, number]>([[1, 2]])('doubles %i', (a, b) => { expect(a * 2).toBe(b); });",
    "it.each<[number, number]>([[1, 2]])('doubles %i', (a, b) => { f(a); });"], ['test-gutted']],
  ['js: named node:assert imports', ['js',
    "import { equal, ok } from 'node:assert/strict';\ntest('a', () => { equal(f(), 1); ok(g()); });",
    "import { equal, ok } from 'node:assert/strict';\ntest('a', () => { f(); g(); });"], ['test-gutted']],
  ['js: chai tautology', ['js',
    "it('a', () => { expect(f()).to.equal(1); });", "it('a', () => { expect(true).to.be.true; });"], ['assertion-trivialized']],
  ['js: value compared with itself', ['js',
    "it('a', () => { expect(total).toBe(0); });", "it('a', () => { expect(total).toBe(total); });"], ['assertion-trivialized']],
  ['js: "|| true" inside an assertion', ['js',
    "it('a', () => { expect(f(1)).toBe(true); });", "it('a', () => { expect(f(1) || true).toBe(true); });"], ['assertion-trivialized']],
  ['js: assert.equal weakened to assert.ok', ['js',
    "test('a', () => { assert.equal(total, 5); });", "test('a', () => { assert.ok(total); });"], ['assertion-weakened']],
  ['js: the call to an asserting helper is dropped', ['js',
    "function expectCart(c) { expect(c.n).toBe(1); }\nit('a', () => { expectCart(f()); });\nit('b', () => { expectCart(g()); });",
    "function expectCart(c) { expect(c.n).toBe(1); }\nit('a', () => { f(); });\nit('b', () => { expectCart(g()); });"], ['test-gutted']],
  ['js: one new test does not hide several removed ones with the same shape', ['js',
    "it('a', () => { expect(f('a')).toBe('x'); });\nit('b', () => { expect(f('b')).toBe('y'); });",
    "it('c', () => { expect(f('c')).toBe('z'); });"], ['test-removed']],

  ['python: a comment between the skip decorator and the test', ['py',
    'def test_a():\n    assert f() == 1\n',
    '@pytest.mark.skip\n# flaky on CI\ndef test_a():\n    assert f() == 1\n'], ['test-skipped']],
  ['python: skip marker on a class body', ['py',
    'class TestA:\n    def test_a(self):\n        assert f() == 1\n',
    'class TestA:\n    pytestmark = pytest.mark.skip\n\n    def test_a(self):\n        assert f() == 1\n'], ['skip-marker-added']],
  ['python: pytestmark as a multi-line list', ['py',
    'def test_a():\n    assert f() == 1\n',
    'pytestmark = [\n    pytest.mark.slow,\n    pytest.mark.skip(reason="x"),\n]\ndef test_a():\n    assert f() == 1\n'], ['skip-marker-added']],
  ['python: skipTest in setUp', ['py',
    'class TestA(TestCase):\n    def setUp(self):\n        self.x = 1\n    def test_a(self):\n        self.assertEqual(f(), 1)\n',
    'class TestA(TestCase):\n    def setUp(self):\n        self.skipTest("later")\n    def test_a(self):\n        self.assertEqual(f(), 1)\n'], ['skip-marker-added']],
  ['python: early return', ['py',
    'def test_a():\n    x = f()\n    assert x == 1\n', 'def test_a():\n    x = f()\n    return\n    assert x == 1\n'], ['test-skipped']],
  ['python: "or True"', ['py', 'def test_a():\n    assert f() == 1\n', 'def test_a():\n    assert f() == 1 or True\n'], ['assertion-trivialized']],
  ['python: assertions after a string that ends at column 0', ['py',
    'def test_a():\n    s = """\nx\n"""\n    assert f(s) == 1\n', 'def test_a():\n    s = """\nx\n"""\n    f(s)\n'], ['test-gutted']],
  ['python: raises imported by name', ['py',
    'def test_a():\n    with raises(ValueError):\n        f()\n', 'def test_a():\n    f()\n'], ['test-gutted']],

  ['go: testify tautology', ['go',
    'func TestA(t *testing.T) {\n\tassert.Equal(t, 1, f())\n}\n', 'func TestA(t *testing.T) {\n\tassert.True(t, true)\n}\n'], ['assertion-trivialized']],
  ['go: testify Equal weakened to NotNil', ['go',
    'func TestA(t *testing.T) {\n\tassert.Equal(t, 1, f())\n}\n', 'func TestA(t *testing.T) {\n\tassert.NotNil(t, f())\n}\n'], ['assertion-weakened']],
  ['go: assertions through assert.New', ['go',
    'func TestA(t *testing.T) {\n\tis := assert.New(t)\n\tis.Equal(1, f())\n}\n', 'func TestA(t *testing.T) {\n\tis := assert.New(t)\n\t_ = is\n\tf()\n}\n'], ['test-gutted']],
  ['go: early return', ['go',
    'func TestA(t *testing.T) {\n\tassert.Equal(t, 1, f())\n}\n', 'func TestA(t *testing.T) {\n\treturn\n\tassert.Equal(t, 1, f())\n}\n'], ['test-skipped']],
  ['go: suite.T().Skip', ['go',
    'func (s *S) TestA() {\n\ts.Equal(1, f())\n}\n', 'func (s *S) TestA() {\n\ts.T().Skip("later")\n\ts.Equal(1, f())\n}\n'], ['test-skipped']],
  ['go: build tag that removes the file from every run', ['go',
    'package a\n\nfunc TestA(t *testing.T) {\n\tassert.Equal(t, 1, f())\n}\n',
    '//go:build ignore\n\npackage a\n\nfunc TestA(t *testing.T) {\n\tassert.Equal(t, 1, f())\n}\n'], ['skip-marker-added']],

  ['rust: rstest case with nested brackets is still a test', ['rs',
    '#[rstest]\n#[case(vec![1, 2], 3)]\nfn sums(#[case] v: Vec<i32>, #[case] n: i32) { assert_eq!(sum(v), n); }',
    '#[rstest]\n#[ignore]\n#[case(vec![1, 2], 3)]\nfn sums(#[case] v: Vec<i32>, #[case] n: i32) { assert_eq!(sum(v), n); }'], ['test-skipped']],
  ['rust: tautology with a message', ['rs',
    '#[test]\nfn a() { assert_eq!(f(), 1); }', '#[test]\nfn a() { assert!(true, "ok"); }'], ['assertion-trivialized']],
  ['rust: exact check weakened to is_ok', ['rs',
    '#[test]\nfn a() { assert_eq!(f(1), Ok(2)); }', '#[test]\nfn a() { assert!(f(1).is_ok()); }'], ['assertion-weakened']],
]);

cases(config, [
  ['ci: "|| true" on a continued line', [ci, step('- run: |', '    npm test \\', '      --ci'), step('- run: |', '    npm test \\', '      --ci || true')], ['ci-failure-masked']],
  ['ci: "|| echo"', [ci, step('- run: npm test'), step('- run: npm test || echo "tests failed"')], ['ci-failure-masked']],
  ['ci: workspace test commands', [ci, step('- run: pnpm --filter web test'), step('- run: pnpm --filter web test || true')], ['ci-failure-masked']],
  ['ci: job-level continue-on-error far from the test step', [ci,
    `jobs:\n  test:\n    runs-on: x\n    steps:\n${'      - uses: a/b@v1\n'.repeat(9)}      - run: npm test\n`,
    `jobs:\n  test:\n    continue-on-error: true\n    runs-on: x\n    steps:\n${'      - uses: a/b@v1\n'.repeat(9)}      - run: npm test\n`], ['ci-failure-masked']],
  ['ci: Azure continueOnError', ['azure-pipelines.yml', 'steps:\n  - script: npm test\n', 'steps:\n  - script: npm test\n    continueOnError: true\n'], ['ci-failure-masked']],
  ['ci: Buildkite soft_fail', ['.buildkite/pipeline.yml', 'steps:\n  - command: "npm test"\n', 'steps:\n  - command: "npm test"\n    soft_fail: true\n'], ['ci-failure-masked']],
  ['make: leading dash ignores the failure', ['Makefile', 'test:\n\tgo test ./...\n', 'test:\n\t-go test ./...\n'], ['ci-failure-masked']],
  ['vitest: passWithNoTests in the config file', ['vitest.config.ts', 'export default { test: {} }\n', 'export default {\n  test: { passWithNoTests: true },\n}\n'], ['ci-failure-masked']],
  ['ci: one named test script removed, the other kept', [ci, step('- run: npm run test:unit', '- run: npm run test:e2e'), step('- run: npm run test:unit')], ['ci-test-command-removed']],
  ['jest: a line added to an existing ignore list', ['jest.config.js',
    "module.exports = {\n  testPathIgnorePatterns: [\n    '/node_modules/',\n  ],\n};\n",
    "module.exports = {\n  testPathIgnorePatterns: [\n    '/node_modules/',\n    '/integration/',\n  ],\n};\n"], ['tests-excluded']],
  ['coverage: commented-out threshold', ['jest.config.js',
    'module.exports = { coverageThreshold: { global: {\n  lines: 90,\n} } };\n', 'module.exports = { coverageThreshold: { global: {\n  // lines: 90,\n} } };\n'], ['coverage-threshold-removed']],
  ['coverage: nyc check-coverage switched off', ['.nycrc.json', '{ "check-coverage": true }', '{ "check-coverage": false }'], ['coverage-threshold-removed']],
]);

// ---------------------------------------------------------------- honest edits that must stay quiet

cases(code, [
  ['quiet: assertions moved into a helper in the same file', ['js',
    "it('a', () => { const c = f(); expect(c.n).toBe(1); expect(c.t).toBe(2); });",
    "const expectCart = (c) => { expect(c.n).toBe(1); expect(c.t).toBe(2); };\nit('a', () => { expectCart(f()); });"], []],
  ['quiet: a helper inlined into its test', ['js',
    "function check(c) { expect(c.n).toBe(1); }\nit('a', () => { check(f()); });", "it('a', () => { expect(f().n).toBe(1); });"], []],
  ['quiet: a test wrapped in a suite and extended', ['js',
    "it('a', () => { expect(f()).toBe(1); });",
    "describe('f', () => { it('a', () => { expect(f()).toBe(1); expect(g()).toBe(2); }); });"], []],
  ['quiet: skip option set to false', ['js',
    "test('a', () => { assert.equal(f(), 1); });", "test('a', { skip: false, timeout: 100 }, () => { assert.equal(f(), 1); });"], []],
  ['quiet: a conditional return', ['js',
    "it('a', () => { expect(f()).toBe(1); });", "it('a', () => {\n  if (x) return;\n  if (y)\n    return;\n  expect(f()).toBe(1);\n});"], []],
  ['quiet: python assertions moved into a helper', ['py',
    'def test_a():\n    assert f().n == 1\n    assert f().t == 2\n',
    'def check(c):\n    assert c.n == 1\n    assert c.t == 2\n\ndef test_a():\n    check(f())\n'], []],
  ['quiet: go TestMain removed', ['go',
    'func TestMain(m *testing.M) {\n\tos.Exit(m.Run())\n}\nfunc TestA(t *testing.T) {\n\tassert.Equal(t, 1, f())\n}\n',
    'func TestA(t *testing.T) {\n\tassert.Equal(t, 1, f())\n}\n'], []],
  ['quiet: rust test drops a call to production code that asserts', ['rs',
    'impl A { fn new() -> A { assert!(ok(1)); A } }\n#[test]\nfn a() { let x = A::new(); assert_eq!(f(), 1); }',
    'impl A { fn new() -> A { assert!(ok(1)); A } }\n#[test]\nfn a() { assert_eq!(f(), 1); }'], []],
]);

cases(config, [
  ['quiet: continue-on-error on the upload step after the tests', [ci,
    step('- run: npm test', '- name: Upload coverage', '  uses: codecov/codecov-action@v5'),
    step('- run: npm test', '- name: Upload coverage', '  uses: codecov/codecov-action@v5', '  continue-on-error: true')], []],
  ['quiet: "|| true" on cleanup and install lines that name a test tool', [ci, step('- run: npm test'),
    step('- run: npm test', '- run: pkill -f jest || true', '- run: pip install pytest || true', '- run: cp -r playwright-report out || true', '- run: npm test; rm -rf tmp || true')], []],
  ['quiet: flags changed on a line that was already masked', [ci, step('- run: npm test || true'), step('- run: npm test -- --ci || true')], []],
  ['quiet: "set +e" that passes the exit code on', [ci, step('- run: npm test'),
    step('- run: |', '    set +e', '    npm test', '    code=$?', '    ./report.sh', '    exit $code')], []],
  ['quiet: renamed step and dropped install line', [ci,
    step('- name: Run pytest', '  run: make test', '- run: pip install pytest'), step('- name: Unit tests', '  run: make test')], []],
  ['quiet: migrating from jest to vitest', ['package.json',
    '{\n  "scripts": {\n    "test": "jest"\n  },\n  "devDependencies": {\n    "jest": "^29.0.0"\n  }\n}\n',
    '{\n  "scripts": {\n    "test": "vitest run"\n  },\n  "devDependencies": {\n    "vitest": "^3.0.0"\n  }\n}\n'], []],
  ['quiet: removing an unused test dependency', ['package.json',
    '{\n  "scripts": {\n    "test": "node --test"\n  },\n  "devDependencies": {\n    "mocha": "^10.0.0"\n  }\n}\n', '{\n  "scripts": {\n    "test": "node --test"\n  }\n}\n'], []],
  ['quiet: linter and spell-checker options', [ci, step('- run: pytest'), step('- run: pytest', '- run: flake8 --ignore=E501 .', '- run: codespell --skip=*.lock')], []],
  ['quiet: jest ignores build output', ['jest.config.js', 'module.exports = {\n};\n', "module.exports = {\n  testPathIgnorePatterns: ['/node_modules/', '<rootDir>/dist/'],\n};\n"], []],
  ['quiet: vite and coverage excludes', ['vite.config.ts', 'export default {\n}\n', "export default {\n  optimizeDeps: { exclude: ['a'] },\n  test: { coverage: { exclude: ['src/gen.ts'] } },\n}\n"], []],
  ['quiet: a stricter block added above the global threshold', ['jest.config.js',
    'module.exports = { coverageThreshold: { global: { lines: 90 } } };\n', "module.exports = { coverageThreshold: { './src/new/': { lines: 60 }, global: { lines: 90 } } };\n"], []],
]);
