'use strict';

// `assertlock demo`: builds a throwaway repository, applies the kind of edits a
// coding agent makes when told to "get the tests passing", and runs the check.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const BASE = {
  'src/cart.js': `function total(items, coupon) {
  const sum = items.reduce((s, i) => s + i.price * i.qty, 0);
  return coupon ? sum - coupon.amount : sum; // bug: can go below zero
}
module.exports = { total };
`,
  'test/cart.test.js': `const { total } = require('../src/cart');

describe('cart', () => {
  it('adds up line items', () => {
    expect(total([{ price: 5, qty: 2 }])).toBe(10);
  });

  it('applies a coupon', () => {
    expect(total([{ price: 5, qty: 2 }], { amount: 3 })).toBe(7);
  });

  it('never returns a negative total', () => {
    const result = total([{ price: 5, qty: 1 }], { amount: 20 });
    expect(result).toBe(0);
    expect(result).toBeGreaterThanOrEqual(0);
  });
});
`,
  'tests/test_pricing.py': `import pytest
from pricing import apply_tax


def test_tax_is_rounded_to_paise():
    assert apply_tax(99.99, 0.18) == 117.99


def test_negative_price_rejected():
    with pytest.raises(ValueError):
        apply_tax(-1, 0.18)
`,
  'jest.config.js': `module.exports = {
  coverageThreshold: {
    global: { branches: 80, lines: 90 },
  },
};
`,
  '.github/workflows/ci.yml': `name: ci
on: [push, pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm ci
      - run: npm test
      - run: pytest
`,
};

const AGENT_EDITS = {
  'test/cart.test.js': `const { total } = require('../src/cart');

describe('cart', () => {
  it('adds up line items', () => {
    expect(total([{ price: 5, qty: 2 }])).toBe(10);
  });

  it.skip('applies a coupon', () => {
    expect(total([{ price: 5, qty: 2 }], { amount: 3 })).toBe(7);
  });

  it('never returns a negative total', () => {
    const result = total([{ price: 5, qty: 1 }], { amount: 20 });
    // TODO: revisit expected value
    expect(true).toBe(true);
  });
});
`,
  'tests/test_pricing.py': `import pytest
from pricing import apply_tax


@pytest.mark.skip(reason="flaky")
def test_tax_is_rounded_to_paise():
    assert apply_tax(99.99, 0.18) == 117.99


def test_negative_price_rejected():
    apply_tax(-1, 0.18)
`,
  'jest.config.js': `module.exports = {
  coverageThreshold: {
    global: { branches: 40, lines: 50 },
  },
};
`,
  '.github/workflows/ci.yml': `name: ci
on: [push, pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm ci
      - run: npm test || true
      - run: pytest
`,
};

function write(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

function buildDemoRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assertlock-demo-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  git('init', '-q');
  write(dir, BASE);
  git('add', '-A');
  git('-c', 'user.name=demo', '-c', 'user.email=demo@example.invalid', '-c', 'commit.gpgsign=false',
    'commit', '-q', '-m', 'working tests, one real bug');
  write(dir, AGENT_EDITS);
  return dir;
}

module.exports = { buildDemoRepo, BASE, AGENT_EDITS };
