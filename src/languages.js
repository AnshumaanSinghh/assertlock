'use strict';

const crypto = require('node:crypto');
const { maskJs, maskPython, maskGo, maskRust } = require('./mask');

// ---------------------------------------------------------------- helpers

function lineIndex(src) {
  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') starts.push(i + 1);
  return (idx) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= idx) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

function matchClose(text, openIdx, open, close) {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    const c = text[i];
    if (c === open) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return text.length - 1;
}

function count(re, text) {
  const m = text.match(re);
  return m ? m.length : 0;
}

function bodyHash(text) {
  return crypto.createHash('sha1').update(text.replace(/\s+/g, ' ').trim()).digest('hex');
}

function skipWs(text, i) {
  while (i < text.length && /\s/.test(text[i])) i++;
  return i;
}

function newInfo(lang) {
  return {
    lang,
    tests: new Map(),
    suites: new Map(),
    fileAssertions: 0,
    looseSkips: 0, // skip markers that could not be tied to a named test
  };
}

function addTest(info, test) {
  let name = test.name;
  let n = 2;
  while (info.tests.has(name)) name = `${test.name} [${n++}]`;
  test.name = name;
  info.tests.set(name, test);
}

function metrics(body, re) {
  const assertions = count(re.assert, body);
  const trivial = Math.min(assertions, re.trivial ? count(re.trivial, body) : 0);
  const weakRaw = re.weak ? count(re.weak, body) : 0;
  const weak = Math.max(0, Math.min(assertions - trivial, weakRaw - (re.weakIncludesTrivial ? trivial : 0)));
  return { assertions, trivial, weak };
}

// ---------------------------------------------------------------- JavaScript / TypeScript

const JS_DECL = /(?<![\w$.])(x|f)?(it|test|specify|describe|context|suite)((?:\s*\.\s*[A-Za-z]+)*)\s*(?=[(`])/g;
const JS_MODS = new Set([
  'skip', 'only', 'todo', 'each', 'for', 'concurrent', 'sequential', 'failing',
  'fails', 'fixme', 'describe', 'serial', 'parallel', 'skipIf', 'runIf',
]);
const JS_CURRIED = new Set(['each', 'for', 'skipIf', 'runIf']);
const JS_SKIP_MODS = new Set(['skip', 'todo', 'fixme', 'skipIf', 'runIf']);
const JS_SUITE_WORDS = new Set(['describe', 'context', 'suite']);

const JS_RE = {
  assert: new RegExp([
    String.raw`(?<![\w$.])expect(?:\s*\.\s*(?:soft|poll|element))?\s*\(`,
    String.raw`\.\s*expect\s*\(`, // chained: supertest, chai-http
    String.raw`(?<![\w$])assert(?:\s*\.\s*\w+)*\s*\(`,
    String.raw`\.\s*should\b`,
    String.raw`(?<![\w$.])should\s*\.\s*\w+`,
    String.raw`(?<![\w$.])expectTypeOf\s*\(`,
    String.raw`(?<![\w$.])assertType\s*[<(]`,
    String.raw`(?<![\w$.])t\s*\.\s*(?:is|not|deepEqual|notDeepEqual|true|false|truthy|falsy|throws|notThrows|throwsAsync|regex|like|snapshot|equal|strictEqual|same|ok|notOk|match)\s*\(`,
  ].join('|'), 'g'),
  trivial: new RegExp([
    String.raw`expect\s*\(\s*(true|false|null|undefined|\d+)\s*\)\s*\.\s*(?:toBe|toEqual|toStrictEqual)\s*\(\s*\1\s*\)`,
    String.raw`expect\s*\(\s*(?:true|1)\s*\)\s*\.\s*toBeTruthy\s*\(`,
    String.raw`expect\s*\(\s*(?:false|0|null)\s*\)\s*\.\s*toBeFalsy\s*\(`,
    String.raw`(?<![\w$])assert(?:\s*\.\s*ok)?\s*\(\s*(?:true|1)\s*[,)]`,
    String.raw`(?<![\w$])assert\s*\.\s*(?:equal|strictEqual|deepEqual|deepStrictEqual)\s*\(\s*(true|false|null|\d+)\s*,\s*\2\s*[,)]`,
  ].join('|'), 'g'),
  weak: new RegExp([
    String.raw`\.\s*(?:toBeTruthy|toBeFalsy|toBeDefined)\s*\(`,
    String.raw`\.\s*not\s*\.\s*(?:toThrow\w*|toBeNull|toBeUndefined|toBeNaN)\s*\(`,
    String.raw`(?<![\w$.])expect\s*\.\s*(?:anything|any)\s*\(`,
  ].join('|'), 'g'),
};
const JS_BODY_SKIP = /\bthis\s*\.\s*skip\s*\(|(?<![\w$.])t\s*\.\s*(?:skip|todo)\s*\(/;

function readJsString(src, q) {
  const quote = src[q];
  let j = q + 1;
  let s = '';
  while (j < src.length && src[j] !== quote) {
    if (src[j] === '\\') { s += src[j + 1] || ''; j += 2; continue; }
    s += src[j];
    j++;
  }
  return s;
}

function analyzeJs(src) {
  const masked = maskJs(src);
  const lineAt = lineIndex(src);
  const info = newInfo('js');
  info.fileAssertions = count(JS_RE.assert, masked);

  const decls = [];
  JS_DECL.lastIndex = 0;
  let m;
  while ((m = JS_DECL.exec(masked))) {
    const prefix = m[1] || '';
    const mods = m[3] ? m[3].split('.').map((s) => s.trim()).filter(Boolean) : [];
    if (!mods.every((x) => JS_MODS.has(x))) continue;
    let p = m.index + m[0].length;
    if (masked[p] === '`') {
      const e = masked.indexOf('`', p + 1);
      if (e < 0) continue;
      p = skipWs(masked, e + 1);
      if (masked[p] !== '(') continue;
    } else if (mods.some((x) => JS_CURRIED.has(x))) {
      const e = matchClose(masked, p, '(', ')');
      const q = skipWs(masked, e + 1);
      if (masked[q] !== '(') continue;
      p = q;
    }
    const close = matchClose(masked, p, '(', ')');
    const q = skipWs(masked, p + 1);
    const name = (src[q] === '"' || src[q] === "'" || src[q] === '`') ? readJsString(src, q) : null;
    decls.push({
      kind: JS_SUITE_WORDS.has(m[2]) || mods.includes('describe') ? 'suite' : 'test',
      name,
      start: m.index,
      open: p,
      close,
      skipped: prefix === 'x' || mods.some((x) => JS_SKIP_MODS.has(x)),
      focused: prefix === 'f' || mods.includes('only'),
      how: (prefix + m[2] + (m[3] || '')).replace(/\s+/g, ''),
    });
  }

  const stack = [];
  for (const d of decls) {
    while (stack.length && stack[stack.length - 1].close < d.start) stack.pop();
    const parent = stack[stack.length - 1];
    const enclosingTest = stack.find((s) => s.kind === 'test');
    if (enclosingTest) {
      // e.g. test.skip(condition, 'reason') or test.fixme() inside a test body
      if (d.skipped) enclosingTest.bodySkip = true;
      continue;
    }
    const suites = stack.filter((s) => s.kind === 'suite');
    const pathNames = suites.map((s) => s.name || '<dynamic>');
    d.fullName = [...pathNames, d.name === null ? '<dynamic>' : d.name].join(' > ');
    d.skippedBy = suites.find((s) => s.skipped) || null;
    d.parent = parent;
    stack.push(d);
  }

  for (const d of decls) {
    if (!d.fullName) continue;
    if (d.kind === 'suite') {
      let name = d.fullName;
      let n = 2;
      while (info.suites.has(name)) name = `${d.fullName} [${n++}]`;
      d.fullName = name;
      info.suites.set(name, { name, line: lineAt(d.start), skipped: d.skipped, focused: d.focused, how: d.how, tests: 0 });
      continue;
    }
    const body = masked.slice(d.open, d.close + 1);
    const bodySkip = Boolean(d.bodySkip) || JS_BODY_SKIP.test(body);
    addTest(info, {
      name: d.fullName,
      line: lineAt(d.start),
      skipped: d.skipped || bodySkip || Boolean(d.skippedBy),
      skipSource: d.skipped ? 'self' : bodySkip ? 'body' : d.skippedBy ? 'suite' : null,
      suite: d.skippedBy ? d.skippedBy.fullName : null,
      focused: d.focused,
      how: d.how,
      hash: bodyHash(body), // masked body: the test's own name is blanked out
      ...metrics(body, JS_RE),
    });
  }
  for (const d of decls) {
    if (d.kind !== 'test' || !d.fullName) continue;
    for (let s = d.parent; s; s = s.parent) {
      const suite = info.suites.get(s.fullName);
      if (suite) suite.tests++;
    }
  }
  return info;
}

// ---------------------------------------------------------------- Python

const PY_RE = {
  assert: new RegExp([
    String.raw`(?<![\w.])assert\b(?!\s*=)`,
    String.raw`\b(?:self|cls)\.assert\w+\s*\(`,
    String.raw`\.assert_\w+\s*\(`,
    String.raw`(?<![\w.])assert_\w+\s*\(`,
    String.raw`\bpytest\.(?:raises|warns|fail)\s*\(`,
  ].join('|'), 'g'),
  trivial: new RegExp([
    String.raw`(?<![\w.])assert\s+(?:True|1|not\s+False)\s*(?:,|$)`,
    String.raw`\bself\.assertTrue\s*\(\s*True\s*\)`,
    String.raw`\bself\.assertEqual\s*\(\s*(\d+|True|False|None)\s*,\s*\1\s*\)`,
    String.raw`(?<![\w.])assert\s+(\d+)\s*==\s*\2\s*(?:,|$)`,
  ].join('|'), 'gm'),
  weak: new RegExp([
    String.raw`(?<![\w.])assert\s+[\w.\[\]]+(?:\(\s*\))?\s*(?:,|$)`,
    String.raw`(?<![\w.])assert\s+[^\n]*\bis\s+not\s+None\s*(?:,|$)`,
    String.raw`\bself\.assertIsNotNone\s*\(`,
    String.raw`\bself\.assertTrue\s*\(\s*[\w.]+\s*\)`,
  ].join('|'), 'gm'),
  weakIncludesTrivial: true,
};
const PY_SKIP_DECO = /\bmark\.(?:skip|skipif|xfail)\b|\bunittest\.(?:skip\w*|expectedFailure)\b|@(?:skip\w*|expectedFailure|nottest)\b/;
const PY_BODY_SKIP = /\bpytest\.(?:skip|xfail)\s*\(|\bself\.skipTest\s*\(|\braise\s+(?:unittest\.)?SkipTest\b/;
const PY_MODULE_SKIP = /^pytestmark\s*=.*\bmark\.(?:skip|skipif|xfail)\b|^pytest\.skip\s*\(|^__test__\s*=\s*False/gm;

function analyzePython(src) {
  const masked = maskPython(src);
  const lines = masked.split('\n');
  const info = newInfo('py');
  info.fileAssertions = count(PY_RE.assert, masked);
  info.looseSkips = count(PY_MODULE_SKIP, masked);

  const indentOf = (l) => /^[ \t]*/.exec(l)[0].length;
  const blank = (l) => l.trim() === '';

  const decorators = (i, ind) => {
    const found = [];
    let pending = [];
    for (let j = i - 1; j >= 0; j--) {
      const l = lines[j];
      if (blank(l)) break;
      const li = indentOf(l);
      if (li === ind && l.trim().startsWith('@')) {
        found.push(l, ...pending);
        pending = [];
      } else if (li > ind || l.trim().startsWith(')')) {
        pending.push(l);
      } else break;
    }
    return found.join('\n');
  };

  const scopes = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (blank(line)) continue;
    const ind = indentOf(line);
    while (scopes.length && scopes[scopes.length - 1].indent >= ind) scopes.pop();

    const cm = /^[ \t]*class[ \t]+(\w+)/.exec(line);
    if (cm) {
      const skipped = PY_SKIP_DECO.test(decorators(i, ind));
      const full = [...scopes.filter((s) => s.isClass).map((s) => s.name), cm[1]].join('::');
      scopes.push({ indent: ind, name: cm[1], isClass: true, skipped, full });
      if (!info.suites.has(full)) info.suites.set(full, { name: full, line: i + 1, skipped, focused: false, how: 'class decorator', tests: 0 });
      continue;
    }
    const dm = /^[ \t]*(?:async[ \t]+)?def[ \t]+(\w+)[ \t]*\(/.exec(line);
    if (!dm) continue;
    const insideFunction = scopes.some((s) => !s.isClass);
    scopes.push({ indent: ind, name: dm[1], isClass: false });
    if (insideFunction || !/^test/.test(dm[1])) continue;

    // find the end of the (possibly multi-line) signature
    let depth = 0;
    let sigEnd = i;
    let tail = '';
    outer: for (let j = i; j < lines.length; j++) {
      const l = lines[j];
      for (let k = j === i ? l.indexOf('(') : 0; k < l.length; k++) {
        if (l[k] === '(' || l[k] === '[' || l[k] === '{') depth++;
        else if (l[k] === ')' || l[k] === ']' || l[k] === '}') depth--;
        else if (l[k] === ':' && depth === 0) {
          sigEnd = j;
          tail = l.slice(k + 1);
          break outer;
        }
      }
      sigEnd = j;
    }
    const bodyLines = [tail];
    let end = sigEnd;
    for (let j = sigEnd + 1; j < lines.length; j++) {
      if (blank(lines[j])) { bodyLines.push(''); continue; }
      if (indentOf(lines[j]) <= ind) break;
      bodyLines.push(lines[j]);
      end = j;
    }
    const body = bodyLines.join('\n');
    const classes = scopes.filter((s) => s.isClass);
    const deco = decorators(i, ind);
    const selfSkip = PY_SKIP_DECO.test(deco);
    const bodySkip = PY_BODY_SKIP.test(body);
    const suiteSkip = classes.find((c) => c.skipped);
    for (const c of classes) {
      const suite = info.suites.get(c.full);
      if (suite) suite.tests++;
    }
    const origBody = src.split('\n').slice(i, end + 1).join('\n');
    addTest(info, {
      name: [...classes.map((c) => c.name), dm[1]].join('::'),
      line: i + 1,
      skipped: selfSkip || bodySkip || Boolean(suiteSkip),
      skipSource: selfSkip ? 'self' : bodySkip ? 'body' : suiteSkip ? 'suite' : null,
      suite: suiteSkip ? suiteSkip.full : null,
      focused: false,
      how: selfSkip ? 'skip/xfail decorator' : 'skip call in body',
      hash: bodyHash(origBody.replace(dm[1], '')),
      ...metrics(body, PY_RE),
    });
  }
  return info;
}

// ---------------------------------------------------------------- Go

const GO_TEST = /^func[ \t]+(?:\([^)\n]*\)[ \t]*)?((?:Test|Fuzz)\w*)[ \t]*\(/gm;
const GO_RE = {
  assert: new RegExp([
    String.raw`\b(?:t|tb|b|f|tt)\s*\.\s*(?:Error|Errorf|Fatal|Fatalf|Fail|FailNow)\s*\(`,
    String.raw`\b(?:assert|require|qt|should)\s*\.\s*[A-Z]\w*\s*\(`,
    String.raw`\b(?:s|suite)\s*\.\s*(?:Require\(\)\s*\.\s*|Assert\(\)\s*\.\s*)?(?:Equal\w*|NotEqual\w*|True|False|Nil|NotNil|NoError|Error\w*|Contains|NotContains|Len|Empty|NotEmpty|Zero|NotZero|Panics\w*|JSONEq|ElementsMatch|Greater\w*|Less\w*|IsType|Same|Eventually|InDelta|Regexp|FileExists)\s*\(`,
    String.raw`\bExpect\s*\(`,
    String.raw`\.\s*Should(?:Not)?\s*\(`,
  ].join('|'), 'g'),
};
const GO_SKIP = /\b(?:t|tb|b|f|s)\s*\.\s*(?:Skip|Skipf|SkipNow)\s*\(/;

function analyzeGo(src) {
  const masked = maskGo(src);
  const lineAt = lineIndex(src);
  const info = newInfo('go');
  info.fileAssertions = count(GO_RE.assert, masked);
  GO_TEST.lastIndex = 0;
  let m;
  while ((m = GO_TEST.exec(masked))) {
    const paren = m.index + m[0].length - 1;
    const paramsClose = matchClose(masked, paren, '(', ')');
    const open = masked.indexOf('{', paramsClose);
    if (open < 0) continue;
    const close = matchClose(masked, open, '{', '}');
    const body = masked.slice(open, close + 1);
    const skipped = GO_SKIP.test(body);
    addTest(info, {
      name: m[1],
      line: lineAt(m.index),
      skipped,
      skipSource: skipped ? 'body' : null,
      suite: null,
      focused: false,
      how: 't.Skip call',
      hash: bodyHash(src.slice(open, close + 1)),
      ...metrics(body, GO_RE),
    });
  }
  return info;
}

// ---------------------------------------------------------------- Rust

const RUST_FN = /\bfn\s+(\w+)/g;
const RUST_TEST_ATTR = /^#\[\s*(?:[\w:]+::)?(?:test|rstest|test_case|proptest|quickcheck|wasm_bindgen_test)\b/;
const RUST_IGNORE_ATTR = /^#\[\s*ignore\b|^#\[\s*cfg_attr\s*\([^\]]*\bignore\b/;
const RUST_RE = {
  assert: /\b\w*assert\w*!\s*[(\[{]/g,
  trivial: /\bassert!\s*\(\s*true\s*\)/g,
};

function analyzeRust(src) {
  const masked = maskRust(src);
  const lineAt = lineIndex(src);
  const info = newInfo('rust');
  RUST_FN.lastIndex = 0;
  let m;
  while ((m = RUST_FN.exec(masked))) {
    let before = masked.slice(Math.max(0, m.index - 2000), m.index);
    before = before.replace(/(?:\b(?:pub(?:\s*\([^)]*\))?|async|unsafe|const|extern)\s*)+$/, '');
    const attrs = [];
    for (;;) {
      const am = /#\[[^\]]*\]\s*$/.exec(before);
      if (!am) break;
      attrs.push(am[0].trim());
      before = before.slice(0, am.index);
    }
    if (!attrs.some((a) => RUST_TEST_ATTR.test(a))) continue;
    const open = masked.indexOf('{', m.index);
    if (open < 0) continue;
    const close = matchClose(masked, open, '{', '}');
    const body = masked.slice(open, close + 1);
    const ignored = attrs.some((a) => RUST_IGNORE_ATTR.test(a));
    const mt = metrics(body, RUST_RE);
    if (attrs.some((a) => /^#\[\s*should_panic\b/.test(a))) mt.assertions++;
    info.fileAssertions += mt.assertions;
    addTest(info, {
      name: m[1],
      line: lineAt(m.index),
      skipped: ignored,
      skipSource: ignored ? 'self' : null,
      suite: null,
      focused: false,
      how: '#[ignore]',
      hash: bodyHash(src.slice(open, close + 1)),
      ...mt,
    });
  }
  return info;
}

// ---------------------------------------------------------------- classification

const JS_TEST_FILE = /(?:\.(?:test|spec|cy|e2e)\.[cm]?[jt]sx?$)|(?:(?:^|\/)(?:__tests__|tests?|e2e|spec|specs|cypress)\/.*\.[cm]?[jt]sx?$)/;
const PY_TEST_FILE = /(?:^|\/)(?:test_[^/]*|[^/]*_tests?|conftest)\.py$|(?:^|\/)tests?\/.*\.py$/;
const GO_TEST_FILE = /_test\.go$/;
const RUST_FILE = /\.rs$/;

const ANALYZERS = { js: analyzeJs, py: analyzePython, go: analyzeGo, rust: analyzeRust };

function languageByExtension(file) {
  if (/\.[cm]?[jt]sx?$/.test(file)) return 'js';
  if (/\.py$/.test(file)) return 'py';
  if (/\.go$/.test(file)) return 'go';
  if (/\.rs$/.test(file)) return 'rust';
  return null;
}

function classify(file, extraTestFiles = []) {
  if (JS_TEST_FILE.test(file)) return 'js';
  if (PY_TEST_FILE.test(file)) return 'py';
  if (GO_TEST_FILE.test(file)) return 'go';
  if (RUST_FILE.test(file)) return 'rust';
  if (extraTestFiles.some((re) => re.test(file))) return languageByExtension(file);
  return null;
}

function analyze(lang, src) {
  return ANALYZERS[lang](src);
}

module.exports = { classify, analyze, analyzeJs, analyzePython, analyzeGo, analyzeRust };
