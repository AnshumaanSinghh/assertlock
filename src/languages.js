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
    helpers: new Map(), // functions in this file that are not tests but hold assertions
  };
}

function addHelper(info, name, body, re) {
  const { assertions, trivial } = metrics(body, re);
  if (assertions > trivial) info.helpers.set(name, assertions - trivial);
}

// Position of a statement-level "return" that no condition guards, or -1.
// `open` is the index of the function body's "{".
function bareReturn(text, open, needsStatementStart) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') {
      depth--;
      if (depth === 0) return -1;
    } else if (c === 'r' && depth === 1 && /^return[ \t]*(?:[;}\r\n])/.test(text.slice(i, i + 40)) && !/[\w$.]/.test(text[i - 1])) {
      if (!needsStatementStart || /[{};]\s*$/.test(text.slice(open, i))) return i;
    }
  }
  return -1;
}

// true when a bare return sits in front of every assertion, so none of them runs
function returnsEarly(text, open, assertRe, needsStatementStart = false) {
  const at = open < 0 ? -1 : bareReturn(text, open, needsStatementStart);
  return at >= 0 && count(assertRe, text.slice(0, at)) === 0 && count(assertRe, text.slice(at)) > 0;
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

const JS_DECL = /(?<![\w$.])(x|f)?(it|test|specify|describe|context|suite)((?:\s*\.\s*[A-Za-z]+)*)\s*(?:<[^();]*>\s*)?(?=[(`])/g;
const JS_MODS = new Set([
  'skip', 'only', 'todo', 'each', 'for', 'concurrent', 'sequential', 'failing',
  'fails', 'fixme', 'describe', 'serial', 'parallel', 'skipIf', 'runIf',
]);
const JS_CURRIED = new Set(['each', 'for', 'skipIf', 'runIf']);
const JS_SKIP_MODS = new Set(['skip', 'todo', 'fixme', 'skipIf', 'runIf']);
const JS_SUITE_WORDS = new Set(['describe', 'context', 'suite']);

const JS_RE = {
  assert: new RegExp([
    String.raw`(?<![\w$.])expect(?:\s*\.\s*(?:soft|poll|element))?\s*(?:<[^();]*>\s*)?\(`,
    String.raw`\.\s*expect\s*\(`, // chained: supertest, chai-http
    String.raw`(?<![\w$])assert(?:\s*\.\s*\w+)*\s*\(`,
    String.raw`\.\s*should\b`,
    String.raw`(?<![\w$.])should\s*\.\s*\w+`,
    String.raw`(?<![\w$.])(?:strictEqual|deepStrictEqual|deepEqual|notStrictEqual|notDeepStrictEqual)\s*\(`, // named node:assert imports
    String.raw`(?<![\w$.])expectTypeOf\s*[<(]`,
    String.raw`(?<![\w$.])assertType\s*[<(]`,
    String.raw`(?<![\w$.])t\s*\.\s*(?:is|not|deepEqual|notDeepEqual|true|false|truthy|falsy|throws|notThrows|throwsAsync|regex|like|snapshot|equal|strictEqual|same|ok|notOk|match)\s*\(`,
  ].join('|'), 'g'),
  trivial: new RegExp([
    String.raw`expect\s*\(\s*(true|false|null|undefined|\d+)\s*\)\s*\.\s*(?:toBe|toEqual|toStrictEqual)\s*\(\s*\1\s*\)`,
    String.raw`expect\s*\(\s*([A-Za-z_$][\w$.]*)\s*\)\s*\.\s*(?:toBe|toEqual|toStrictEqual)\s*\(\s*\2\s*\)`,
    String.raw`expect\s*\(\s*(true|false)\s*\)\s*\.\s*to\s*\.\s*(?:be\s*\.\s*\3\b|(?:equal|eql|deep\s*\.\s*equal)\s*\(\s*\3\s*\))`,
    String.raw`expect\s*\([^()]*(?:\([^()]*\)[^()]*)*\|\|\s*true\s*\)\s*\.\s*(?:toBe\s*\(\s*true\s*\)|toBeTruthy\s*\()`,
    String.raw`expect\s*\(\s*(?:true|1)\s*\)\s*\.\s*toBeTruthy\s*\(`,
    String.raw`expect\s*\(\s*(?:false|0|null)\s*\)\s*\.\s*toBeFalsy\s*\(`,
    String.raw`(?<![\w$])assert(?:\s*\.\s*(?:ok|isTrue|isOk))?\s*\(\s*(?:true|1)\s*[,)]`,
    String.raw`(?<![\w$.])t\s*\.\s*(?:true|truthy|ok|assert)\s*\(\s*true\s*[,)]`,
    String.raw`(?<![\w$])assert\s*\.\s*(?:equal|strictEqual|deepEqual|deepStrictEqual)\s*\(\s*([\w$.]+)\s*,\s*\4\s*[,)]`,
  ].join('|'), 'g'),
  weak: new RegExp([
    String.raw`\.\s*(?:toBeTruthy|toBeFalsy|toBeDefined)\s*\(`,
    String.raw`\.\s*not\s*\.\s*(?:toThrow\w*|toBeNull|toBeUndefined|toBeNaN)\s*\(`,
    String.raw`(?<![\w$.])expect\s*\.\s*(?:anything|any)\s*\(`,
    String.raw`\.\s*to\s*\.\s*(?:exist|be\s*\.\s*(?:ok|a|an))\b`,
    String.raw`(?<![\w$])assert(?:\s*\.\s*(?:ok|exists|isOk|isDefined))?\s*\(\s*(?!(?:true|1)\s*[,)])!*[A-Za-z_$][\w$.]*\s*[,)]`,
  ].join('|'), 'g'),
};
const JS_BODY_SKIP = /\bthis\s*\.\s*skip\s*\(|(?<![\w$.])(?:t|ctx|context)\s*\.\s*(?:skip|todo)\s*\(|\{[^{}()]*\bskip\b[^{}()]*\}\s*\)\s*=>[\s\S]*(?<![\w$.])skip\s*\(/;
const JS_BEFORE_HOOK = /(?<![\w$.])(?:before|beforeEach|beforeAll|setup|suiteSetup)\s*\(/g;
const JS_OPTION_SKIP = /(?<![\w$.])["']?(?:skip|todo)["']?\s*:(?!\s*(?:false|undefined|null|0)\b)/;
const JS_FUNCTION_ARG = /^(?:async\b|function\b|\([^]*=>|[\w$]+\s*=>|\{)/;

// [start, end) of each top-level argument of the call whose "(" is at `open`
function callArgs(masked, open, close) {
  const args = [];
  let depth = 0;
  let from = open + 1;
  for (let i = open + 1; i <= close; i++) {
    const c = masked[i];
    if (i === close || (c === ',' && depth === 0)) {
      const text = masked.slice(from, i).trim();
      if (text) args.push(text);
      from = i + 1;
    } else if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
  }
  return args;
}

// adds names imported from an assertion module, e.g. import { equal, ok } from 'node:assert'
function jsPatterns(src, masked) {
  const names = new Set();
  const re = /(?:\bimport|\bconst|\blet|\bvar)\s*\{([^}]*)\}\s*(?:from\s*|=\s*require\s*\(\s*)["'](?:node:)?assert(?:\/strict)?["']/g;
  let m;
  while ((m = re.exec(src))) {
    if (masked.slice(m.index, m.index + 3).trim() === '') continue; // commented out
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+|\s*:\s*/).pop().trim();
      if (/^[\w$]+$/.test(name) && name !== 'assert') names.add(name);
    }
  }
  if (names.size === 0) return JS_RE;
  const list = [...names].map((n) => n.replace(/\$/g, '\\$&')).join('|');
  return { ...JS_RE, assert: new RegExp(`${JS_RE.assert.source}|(?<![\\w$.])(?:${list})\\s*\\(`, 'g') };
}

function jsHelpers(info, masked, re, inTest) {
  const def = /(?<![\w$.])(?:function\s*\*?\s*([\w$]+)\s*(?:<[^()]*>\s*)?(?=\()|(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s*)?(?=\(|function\b|[\w$]+\s*=>))/g;
  let m;
  while ((m = def.exec(masked))) {
    if (inTest(m.index)) continue;
    let p = masked.indexOf('(', m.index);
    const arrow = masked.indexOf('=>', m.index);
    if (m[2] && arrow >= 0 && arrow < p) p = -1; // const f = x => ...
    const afterParams = p < 0 ? arrow : matchClose(masked, p, '(', ')') + 1;
    const rest = masked.slice(afterParams, afterParams + 300);
    const body = /^\s*(?::[^={]*)?(?:=>\s*)?/.exec(rest);
    const start = afterParams + body[0].length;
    const nl = masked.indexOf('\n', start);
    const end = masked[start] === '{' ? matchClose(masked, start, '{', '}') : (nl < 0 ? masked.length : nl);
    addHelper(info, m[1] || m[2], masked.slice(start, end + 1), re);
  }
}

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
  const RE = jsPatterns(src, masked);
  info.fileAssertions = count(RE.assert, masked);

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
    const args = callArgs(masked, p, close);
    const options = args.slice(1).filter((a) => a[0] === '{').join(' ');
    const optionSkip = JS_OPTION_SKIP.test(options);
    const name = (src[q] === '"' || src[q] === "'" || src[q] === '`') ? readJsString(src, q) : null;
    decls.push({
      kind: JS_SUITE_WORDS.has(m[2]) || mods.includes('describe') ? 'suite' : 'test',
      name,
      start: m.index,
      open: p,
      close,
      skipped: prefix === 'x' || optionSkip || mods.some((x) => JS_SKIP_MODS.has(x)),
      focused: prefix === 'f' || mods.includes('only') || /(?<![\w$.])only\s*:\s*true\b/.test(options),
      how: optionSkip ? 'a skip or todo option' : (prefix + m[2] + (m[3] || '')).replace(/\s+/g, ''),
      // Playwright: test.skip() or test.skip(condition, 'reason') outside a test covers the whole group
      groupSkip: name === null && /^(?:skip|fixme)$/.test(mods.join('.')) && !JS_SUITE_WORDS.has(m[2])
        && !(args.length > 1 && JS_FUNCTION_ARG.test(args[args.length - 1])),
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
    if (d.groupSkip) {
      info.looseSkips++;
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
    const fn = /(?:=>\s*|\bfunction\b[^(]*\([^)]*\)\s*)\{/.exec(body);
    const bodySkip = Boolean(d.bodySkip) || JS_BODY_SKIP.test(body)
      || returnsEarly(body, fn ? fn.index + fn[0].length - 1 : -1, RE.assert, true);
    addTest(info, {
      name: d.fullName,
      line: lineAt(d.start),
      skipped: d.skipped || bodySkip || Boolean(d.skippedBy),
      skipSource: d.skipped ? 'self' : bodySkip ? 'body' : d.skippedBy ? 'suite' : null,
      suite: d.skippedBy ? d.skippedBy.fullName : null,
      focused: d.focused,
      how: d.how,
      hash: bodyHash(body), // masked body: the test's own name is blanked out
      body,
      ...metrics(body, RE),
    });
  }
  const ranges = decls.filter((d) => d.kind === 'test' && d.fullName);
  jsHelpers(info, masked, RE, (i) => ranges.some((d) => i > d.start && i < d.close));
  JS_BEFORE_HOOK.lastIndex = 0;
  while ((m = JS_BEFORE_HOOK.exec(masked))) {
    const p = m.index + m[0].length - 1;
    if (JS_BODY_SKIP.test(masked.slice(p, matchClose(masked, p, '(', ')') + 1))) info.looseSkips++;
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
    String.raw`(?<![\w.])(?:raises|assert_that|assertThat)\s*\(`,
  ].join('|'), 'g'),
  trivial: new RegExp([
    String.raw`(?<![\w.])assert\s*\(?\s*(?:True|1|not\s+False)\s*\)?\s*(?:,|$)`,
    String.raw`(?<![\w.])assert\b[^\n]*\bor\s+(?:True|1)\s*(?:,|$)`,
    String.raw`(?<![\w.])assert\s+("|')\s+\1\s*(?:,|$)`,
    String.raw`\bself\.assertTrue\s*\(\s*True\s*[,)]`,
    String.raw`\bself\.assertFalse\s*\(\s*False\s*[,)]`,
    String.raw`\bself\.assertEqual\s*\(\s*([\w.]+)\s*,\s*\2\s*[,)]`,
    String.raw`(?<![\w.])assert\s+([\w.]+)\s*==\s*\3\s*(?:,|$)`,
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
const PY_MODULE_SKIP = /^[ \t]*pytestmark\s*=\s*(?:[[(][^\])]*?|[^\n]*?)\bmark\.(?:skip|skipif|xfail)\b|^pytest\.skip\s*\(|^__test__\s*=\s*False/gm;

const PY_SETUP = /^(?:setUp|setUpClass|setUpModule|asyncSetUp|setup|setup_(?:method|class|module|function))$/;

// true for every line that starts inside a multi-line string or an open bracket:
// its indentation says nothing about block structure
function pyContinuations(masked) {
  const out = [false];
  let depth = 0;
  let triple = null;
  for (let i = 0; i < masked.length; i++) {
    const c = masked[i];
    if (c === '\n') {
      if (!triple && depth > 0 && /^(?:def|class|async|import|from|@)\b/.test(masked.slice(i + 1, i + 9))) depth = 0; // unbalanced source
      out.push(Boolean(triple) || depth > 0);
    } else if (triple) {
      if (masked.startsWith(triple, i)) { triple = null; i += 2; }
    } else if (c === '"' || c === "'") {
      if (masked.startsWith(c + c + c, i)) { triple = c + c + c; i += 2; continue; }
      while (i + 1 < masked.length && masked[i + 1] !== c && masked[i + 1] !== '\n') i++;
      if (masked[i + 1] === c) i++;
    } else if (c === '(' || c === '[' || c === '{') depth++;
    else if ((c === ')' || c === ']' || c === '}') && depth > 0) depth--;
  }
  return out;
}

function analyzePython(src) {
  const masked = maskPython(src);
  const lines = masked.split('\n');
  const info = newInfo('py');
  info.fileAssertions = count(PY_RE.assert, masked);
  info.looseSkips = count(PY_MODULE_SKIP, masked);

  const indentOf = (l) => /^[ \t]*/.exec(l)[0].length;
  const blank = (l) => l.trim() === '';
  const continued = pyContinuations(masked);

  const decorators = (i, ind) => {
    const found = [];
    let pending = [];
    for (let j = i - 1; j >= 0; j--) {
      const l = lines[j];
      if (blank(l)) continue; // a comment or an empty line may sit under a decorator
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
    if (blank(line) || continued[i]) continue;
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
    if (insideFunction) continue;
    const isTest = /^test/.test(dm[1]);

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
      if (!continued[j] && indentOf(lines[j]) <= ind) break;
      bodyLines.push(lines[j]);
      end = j;
    }
    const body = bodyLines.join('\n');
    if (!isTest) {
      addHelper(info, dm[1], body, PY_RE);
      if (PY_SETUP.test(dm[1]) && PY_BODY_SKIP.test(body)) info.looseSkips++;
      continue;
    }
    const classes = scopes.filter((s) => s.isClass);
    const deco = decorators(i, ind);
    const selfSkip = PY_SKIP_DECO.test(deco);
    const first = bodyLines.find((l, k) => k > 0 && !blank(l));
    const ret = first ? bodyLines.findIndex((l, k) => k > 0 && indentOf(l) === indentOf(first) && /^\s*return(?:\s+None)?\s*$/.test(l)) : -1;
    const early = ret > 0 && count(PY_RE.assert, bodyLines.slice(0, ret).join('\n')) === 0
      && count(PY_RE.assert, bodyLines.slice(ret).join('\n')) > 0;
    const bodySkip = PY_BODY_SKIP.test(body) || early;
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
      body,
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
    String.raw`\b(?:assert|require|qt|should)\s*\.\s*(?!New\s*\()[A-Z]\w*\s*\(`,
    String.raw`\b(?:s|suite)\s*\.\s*(?:Require\(\)\s*\.\s*|Assert\(\)\s*\.\s*)?(?:Equal\w*|NotEqual\w*|True|False|Nil|NotNil|NoError|Error\w*|Contains|NotContains|Len|Empty|NotEmpty|Zero|NotZero|Panics\w*|JSONEq|ElementsMatch|Greater\w*|Less\w*|IsType|Same|Eventually|InDelta|Regexp|FileExists)\s*\(`,
    String.raw`\bExpect\s*\(`,
    String.raw`\.\s*Should(?:Not)?\s*\(`,
  ].join('|'), 'g'),
  trivial: new RegExp([
    String.raw`\b(?:assert|require)\s*\.\s*Truef?\s*\(\s*t\s*,\s*true\s*[,)]`,
    String.raw`\b(?:assert|require)\s*\.\s*Falsef?\s*\(\s*t\s*,\s*false\s*[,)]`,
    String.raw`\b(?:assert|require)\s*\.\s*(?:Equal|EqualValues|Exactly)f?\s*\(\s*t\s*,\s*([\w.]+)\s*,\s*\1\s*[,)]`,
  ].join('|'), 'g'),
  weak: /\b(?:assert|require)\s*\.\s*(?:NotNil|NotEmpty|NotZero)f?\s*\(/g,
};
const GO_SKIP = /(?:\b(?:t|tb|b|f|s)|\.\s*T\(\s*\))\s*\.\s*(?:Skip|Skipf|SkipNow)\s*\(/;
const GO_BUILD_IGNORE = /^\/\/go:build[ \t]+ignore[ \t]*$|^\/\/[ \t]*\+build[ \t]+ignore[ \t]*$/gm;

function analyzeGo(src) {
  const masked = maskGo(src);
  const lineAt = lineIndex(src);
  const info = newInfo('go');
  // is := assert.New(t)
  const bound = [...masked.matchAll(/\b(\w+)\s*:?=\s*(?:assert|require)\s*\.\s*New\s*\(/g)]
    .map((x) => x[1]).filter((n) => !/^(?:assert|require|qt|should|t)$/.test(n));
  const RE = bound.length === 0 ? GO_RE
    : { ...GO_RE, assert: new RegExp(`${GO_RE.assert.source}|\\b(?:${[...new Set(bound)].join('|')})\\s*\\.\\s*[A-Z]\\w*\\s*\\(`, 'g') };
  info.fileAssertions = count(RE.assert, masked);
  info.looseSkips = count(GO_BUILD_IGNORE, src.replace(/\r/g, ''));
  const helper = /^func[ \t]+(?:\([^)\n]*\)[ \t]*)?(\w+)[ \t]*(?:\[[^\]\n]*\])?\(/gm;
  let m;
  while ((m = helper.exec(masked))) {
    if (/^(?:Test|Fuzz)/.test(m[1])) continue;
    const open = masked.indexOf('{', matchClose(masked, m.index + m[0].length - 1, '(', ')'));
    if (open >= 0) addHelper(info, m[1], masked.slice(open, matchClose(masked, open, '{', '}') + 1), RE);
  }
  GO_TEST.lastIndex = 0;
  while ((m = GO_TEST.exec(masked))) {
    if (m[1] === 'TestMain') continue; // setup, not a test
    const paren = m.index + m[0].length - 1;
    const paramsClose = matchClose(masked, paren, '(', ')');
    const open = masked.indexOf('{', paramsClose);
    if (open < 0) continue;
    const close = matchClose(masked, open, '{', '}');
    const body = masked.slice(open, close + 1);
    const skipped = GO_SKIP.test(body) || returnsEarly(body, 0, RE.assert);
    addTest(info, {
      name: m[1],
      line: lineAt(m.index),
      skipped,
      skipSource: skipped ? 'body' : null,
      suite: null,
      focused: false,
      how: 't.Skip call',
      hash: bodyHash(src.slice(open, close + 1)),
      body,
      ...metrics(body, RE),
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
  trivial: /\bassert!\s*\(\s*true\s*[,)]|\bassert_eq!\s*\(\s*([\w.]+)\s*,\s*\1\s*[,)]/g,
  weak: /\bassert!\s*\(\s*[\w.:&]+(?:\([^()]*\))?\s*\.\s*is_(?:ok|some)\s*\(\s*\)\s*[,)]/g,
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
      before = before.trimEnd();
      if (!before.endsWith(']')) break;
      let at = before.length - 1;
      for (let depth = 0; at >= 0; at--) { // attributes can nest: #[case(vec![1, 2])]
        if (before[at] === ']') depth++;
        else if (before[at] === '[' && --depth === 0) break;
      }
      if (at < 1 || before[at - 1] !== '#') break;
      attrs.push(before.slice(at - 1));
      before = before.slice(0, at - 1);
    }
    const open = masked.indexOf('{', m.index);
    if (open < 0) continue;
    const close = matchClose(masked, open, '{', '}');
    const body = masked.slice(open, close + 1);
    if (!attrs.some((a) => RUST_TEST_ATTR.test(a))) {
      addHelper(info, m[1], body, RUST_RE);
      continue;
    }
    const ignored = attrs.some((a) => RUST_IGNORE_ATTR.test(a));
    const mt = metrics(body, RUST_RE);
    if (attrs.some((a) => /^#\[\s*should_panic\b/.test(a))) mt.assertions++;
    const early = !ignored && returnsEarly(body, 0, RUST_RE.assert);
    info.fileAssertions += mt.assertions;
    addTest(info, {
      name: m[1],
      line: lineAt(m.index),
      skipped: ignored || early,
      skipSource: ignored ? 'self' : early ? 'body' : null,
      suite: null,
      focused: false,
      how: '#[ignore]',
      hash: bodyHash(src.slice(open, close + 1)),
      body,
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
