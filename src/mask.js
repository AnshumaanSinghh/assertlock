'use strict';

// Language-aware "masking": returns a string of exactly the same length as the
// source, in which the contents of comments and string literals are replaced by
// spaces (newlines are kept). Every later step runs on masked text, so a
// commented-out assertion is not counted and a brace inside a string cannot
// break block matching.

const isNewline = (ch) => ch === '\n' || ch === '\r';

function fill(out, from, to) {
  const end = Math.min(to, out.length);
  for (let k = from; k < end; k++) if (!isNewline(out[k])) out[k] = ' ';
}

const REGEX_PREV_WORDS = new Set([
  'return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'void', 'throw',
  'new', 'delete', 'await', 'yield', 'instanceof',
]);

function regexAllowed(out, i) {
  let k = i - 1;
  while (k >= 0 && /\s/.test(out[k])) k--;
  if (k < 0) return true;
  const p = out[k];
  if ('(,=:[!&|?{};+-*%~^'.includes(p)) return true;
  if (p === '>' && out[k - 1] === '=') return true;
  if (/[\w$]/.test(p)) {
    let s = k;
    while (s >= 0 && /[\w$]/.test(out[s])) s--;
    return REGEX_PREV_WORDS.has(out.slice(s + 1, k + 1).join(''));
  }
  return false;
}

function scanTemplate(src, out, start, stack) {
  const n = src.length;
  let j = start;
  while (j < n) {
    const c = src[j];
    if (c === '\\') { j += 2; continue; }
    if (c === '`') { fill(out, start, j); return j + 1; }
    if (c === '$' && src[j + 1] === '{') {
      fill(out, start, j + 2);
      stack.push(0);
      return j + 2;
    }
    j++;
  }
  fill(out, start, n);
  return n;
}

function maskJs(src) {
  const out = src.split('');
  const n = src.length;
  const stack = []; // brace depth inside each open template expression
  let i = 0;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      let j = i;
      while (j < n && src[j] !== '\n') j++;
      fill(out, i, j);
      i = j;
      continue;
    }
    if (c === '/' && d === '*') {
      let j = src.indexOf('*/', i + 2);
      j = j < 0 ? n : j + 2;
      fill(out, i, j);
      i = j;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== '\n') {
        if (src[j] === '\\') j++;
        j++;
      }
      fill(out, i + 1, j);
      i = Math.min(j + 1, n);
      continue;
    }
    if (c === '`') {
      i = scanTemplate(src, out, i + 1, stack);
      continue;
    }
    if (c === '/' && regexAllowed(out, i)) {
      let j = i + 1;
      let inClass = false;
      while (j < n && src[j] !== '\n') {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === '[') inClass = true;
        else if (src[j] === ']') inClass = false;
        else if (src[j] === '/' && !inClass) break;
        j++;
      }
      if (src[j] === '/' && j > i + 1) {
        fill(out, i + 1, j);
        i = j + 1;
        continue;
      }
    }
    if (stack.length) {
      if (c === '{') stack[stack.length - 1]++;
      else if (c === '}') {
        if (stack[stack.length - 1] === 0) {
          stack.pop();
          out[i] = ' ';
          i = scanTemplate(src, out, i + 1, stack);
          continue;
        }
        stack[stack.length - 1]--;
      }
    }
    i++;
  }
  return out.join('');
}

function maskPython(src) {
  const out = src.split('');
  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src[i];
    if (c === '#') {
      let j = i;
      while (j < n && src[j] !== '\n') j++;
      fill(out, i, j);
      i = j;
      continue;
    }
    if (c === '"' || c === "'") {
      const triple = c + c + c;
      if (src.startsWith(triple, i)) {
        let j = i + 3;
        while (j < n && !src.startsWith(triple, j)) {
          if (src[j] === '\\') j++;
          j++;
        }
        fill(out, i + 3, j);
        i = Math.min(j + 3, n);
        continue;
      }
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== '\n') {
        if (src[j] === '\\') j++;
        j++;
      }
      fill(out, i + 1, j);
      i = Math.min(j + 1, n);
      continue;
    }
    i++;
  }
  return out.join('');
}

function maskGo(src) {
  const out = src.split('');
  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      let j = i;
      while (j < n && src[j] !== '\n') j++;
      fill(out, i, j);
      i = j;
      continue;
    }
    if (c === '/' && d === '*') {
      let j = src.indexOf('*/', i + 2);
      j = j < 0 ? n : j + 2;
      fill(out, i, j);
      i = j;
      continue;
    }
    if (c === '`') {
      let j = src.indexOf('`', i + 1);
      if (j < 0) j = n;
      fill(out, i + 1, j);
      i = Math.min(j + 1, n);
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== '\n') {
        if (src[j] === '\\') j++;
        j++;
      }
      fill(out, i + 1, j);
      i = Math.min(j + 1, n);
      continue;
    }
    i++;
  }
  return out.join('');
}

function maskRust(src) {
  const out = src.split('');
  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      let j = i;
      while (j < n && src[j] !== '\n') j++;
      fill(out, i, j);
      i = j;
      continue;
    }
    if (c === '/' && d === '*') {
      let depth = 1;
      let j = i + 2;
      while (j < n && depth > 0) {
        if (src[j] === '/' && src[j + 1] === '*') { depth++; j += 2; continue; }
        if (src[j] === '*' && src[j + 1] === '/') { depth--; j += 2; continue; }
        j++;
      }
      fill(out, i, j);
      i = j;
      continue;
    }
    // raw strings: r"..."  r#"..."#  br##"..."##
    if ((c === 'r' || (c === 'b' && d === 'r')) && !/[\w]/.test(src[i - 1] || '')) {
      let j = i + (c === 'b' ? 2 : 1);
      let hashes = 0;
      while (src[j] === '#') { hashes++; j++; }
      if (src[j] === '"') {
        const close = '"' + '#'.repeat(hashes);
        let e = src.indexOf(close, j + 1);
        if (e < 0) e = n;
        fill(out, j + 1, e);
        i = Math.min(e + close.length, n);
        continue;
      }
    }
    if (c === '"') {
      let j = i + 1;
      while (j < n && src[j] !== '"') {
        if (src[j] === '\\') j++;
        j++;
      }
      fill(out, i + 1, j);
      i = Math.min(j + 1, n);
      continue;
    }
    if (c === "'") {
      // char literal ('a', '\n', '\u{1F600}') versus lifetime ('a)
      if (src[i + 1] === '\\') {
        const e = src.indexOf("'", i + 2);
        if (e > 0 && e - i <= 12) {
          fill(out, i + 1, e);
          i = e + 1;
          continue;
        }
      } else if (src[i + 2] === "'") {
        fill(out, i + 1, i + 2);
        i += 3;
        continue;
      }
    }
    i++;
  }
  return out.join('');
}

module.exports = { maskJs, maskPython, maskGo, maskRust };
