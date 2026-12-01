'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { analyzeJs, analyzePython, analyzeGo, analyzeRust, classify } = require('../src/languages');

const Q = '`'; // lets fixtures contain backticks

test('js: commented-out and quoted assertions are not counted', () => {
  const info = analyzeJs([
    "it('checks', () => {",
    '  // expect(a).toBe(1);',
    '  /* expect(b).toBe(2); */',
    "  const s = 'expect(c).toBe(3)';",
    `  const t = ${Q}expect(d) \${x} }${Q};`,
    '  expect(real).toBe(4);',
    '});',
  ].join('\n'));
  assert.equal(info.tests.get('checks').assertions, 1);
});

test('js: nested suites build full names', () => {
  const info = analyzeJs([
    "describe('cart', () => {",
    "  describe('coupons', () => {",
    "    it('applies one', () => { expect(1).toBe(1); });",
    '  });',
    "  test('totals', () => { assert.equal(a, b); assert(ok); });",
    '});',
  ].join('\n'));
  assert.deepEqual([...info.tests.keys()], ['cart > coupons > applies one', 'cart > totals']);
  assert.equal(info.tests.get('cart > totals').assertions, 2);
  assert.equal(info.suites.get('cart').tests, 2);
});

test('js: skip and focus markers in every spelling', () => {
  const info = analyzeJs([
    "it.skip('a', () => {});",
    "xit('b', () => {});",
    "test.todo('c');",
    "it.only('d', () => {});",
    "fit('e', () => {});",
    "it('f', () => {});",
    "test.fixme('g', async () => {});",
  ].join('\n'));
  const skipped = [...info.tests.values()].filter((t) => t.skipped).map((t) => t.name);
  const focused = [...info.tests.values()].filter((t) => t.focused).map((t) => t.name);
  assert.deepEqual(skipped, ['a', 'b', 'c', 'g']);
  assert.deepEqual(focused, ['d', 'e']);
});

test('js: a skipped suite skips the tests inside it', () => {
  const info = analyzeJs("describe.skip('s', () => { it('x', () => { expect(1).toBe(2); }); });");
  const t = info.tests.get('s > x');
  assert.equal(t.skipped, true);
  assert.equal(t.skipSource, 'suite');
});

test('js: it.each and a conditional skip inside the body', () => {
  const info = analyzeJs([
    "it.each([1, 2])('doubles %i', (n) => { expect(n * 2).toBe(n + n); });",
    "test('pw', async ({ page }) => {",
    "  test.skip(isCI, 'slow');",
    '  await expect(page).toHaveTitle(/x/);',
    '});',
  ].join('\n'));
  assert.equal(info.tests.get('doubles %i').assertions, 1);
  assert.equal(info.tests.get('pw').skipped, true);
  assert.equal(info.tests.get('pw').skipSource, 'body');
  assert.equal(info.tests.size, 2);
});

test('js: helper calls that look like tests are ignored', () => {
  const info = analyzeJs([
    "test.describe.configure({ mode: 'serial' });",
    'test.beforeEach(async () => {});',
    "const ok = /re/.test('x');",
    "it('real', () => { expect(ok).toBe(true); });",
  ].join('\n'));
  assert.deepEqual([...info.tests.keys()], ['real']);
});

test('js: tautologies and loose matchers are classified', () => {
  const info = analyzeJs([
    "it('t', () => { expect(true).toBe(true); assert(true); });",
    "it('w', () => { expect(x).toBeTruthy(); expect(y).toBeDefined(); expect(z).toBe(3); });",
  ].join('\n'));
  assert.equal(info.tests.get('t').trivial, 2);
  assert.equal(info.tests.get('w').weak, 2);
  assert.equal(info.tests.get('w').assertions, 3);
});

test('python: functions, classes, decorators and multi-line signatures', () => {
  const info = analyzePython([
    'import pytest',
    '',
    'def helper():',
    '    assert True',
    '',
    '@pytest.mark.skip(reason="later")',
    'def test_skipped():',
    '    assert f() == 1',
    '',
    'class TestCart:',
    '    def test_total(',
    '        self,',
    '        cart,',
    '    ):',
    '        assert cart.total() == 10',
    '        self.assertEqual(a, b)',
    '',
    '    @pytest.mark.xfail',
    '    def test_known_bug(self):',
    '        assert False',
    '',
    'def test_runtime_skip():',
    '    pytest.skip("no network")',
    '',
    'def test_raises():',
    '    with pytest.raises(ValueError):',
    '        f(-1)',
    '    # assert commented == out',
    '    s = "assert in == string"',
  ].join('\n'));
  assert.deepEqual([...info.tests.keys()], [
    'test_skipped', 'TestCart::test_total', 'TestCart::test_known_bug', 'test_runtime_skip', 'test_raises',
  ]);
  assert.equal(info.tests.get('test_skipped').skipped, true);
  assert.equal(info.tests.get('TestCart::test_total').assertions, 2);
  assert.equal(info.tests.get('TestCart::test_total').skipped, false);
  assert.equal(info.tests.get('TestCart::test_known_bug').skipped, true);
  assert.equal(info.tests.get('test_runtime_skip').skipSource, 'body');
  assert.equal(info.tests.get('test_raises').assertions, 1);
});

test('python: a decorator on the previous function does not leak', () => {
  const info = analyzePython([
    '@pytest.mark.skip',
    'def test_a():',
    '    assert 1 == 1',
    'def test_b():',
    '    assert x == 2',
  ].join('\n'));
  assert.equal(info.tests.get('test_a').skipped, true);
  assert.equal(info.tests.get('test_b').skipped, false);
});

test('python: assert True is trivial, bare truthiness is weak', () => {
  const info = analyzePython([
    'def test_t():',
    '    assert True',
    'def test_w():',
    '    assert result',
    '    assert value is not None',
    '    assert total == 3',
  ].join('\n'));
  assert.equal(info.tests.get('test_t').trivial, 1);
  assert.equal(info.tests.get('test_w').weak, 2);
});

test('go: tests, assertions and t.Skip', () => {
  const info = analyzeGo([
    'package cart',
    'func TestTotal(t *testing.T) {',
    '\tif got := Total(); got != 10 {',
    '\t\tt.Errorf("got %d // not a comment {", got)',
    '\t}',
    '\trequire.NoError(t, err)',
    '}',
    'func TestSkipped(t *testing.T) {',
    '\tt.Skip("later")',
    '\tassert.Equal(t, 1, 2)',
    '}',
    'func helper() {}',
  ].join('\n'));
  assert.deepEqual([...info.tests.keys()], ['TestTotal', 'TestSkipped']);
  assert.equal(info.tests.get('TestTotal').assertions, 2);
  assert.equal(info.tests.get('TestSkipped').skipped, true);
});

test('rust: #[test], #[ignore] and should_panic', () => {
  const info = analyzeRust([
    'fn production() { debug_assert!(true); }',
    '#[cfg(test)]',
    'mod tests {',
    '    #[test]',
    '    fn adds() { assert_eq!(add(1, 2), 3); assert!(ok()); }',
    '    #[test]',
    '    #[ignore = "slow"]',
    '    fn slow() { assert_eq!(1, 1); }',
    '    #[tokio::test]',
    '    #[should_panic]',
    "    async fn panics<'a>() { boom('x'); }",
    '}',
  ].join('\n'));
  assert.deepEqual([...info.tests.keys()], ['adds', 'slow', 'panics']);
  assert.equal(info.tests.get('adds').assertions, 2);
  assert.equal(info.tests.get('slow').skipped, true);
  assert.equal(info.tests.get('panics').assertions, 1);
});

test('classify recognises test files by convention', () => {
  assert.equal(classify('src/cart.test.ts'), 'js');
  assert.equal(classify('packages/a/__tests__/x.jsx'), 'js');
  assert.equal(classify('tests/test_api.py'), 'py');
  assert.equal(classify('pkg/cart_test.go'), 'go');
  assert.equal(classify('src/lib.rs'), 'rust');
  assert.equal(classify('src/cart.js'), null);
});
