'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

class Git {
  constructor(cwd) {
    this.cwd = cwd;
    const root = this.try(['rev-parse', '--show-toplevel']);
    if (!root) throw new Error('not inside a git repository');
    this.root = root;
    this.cwd = root;
  }

  run(args) {
    return execFileSync('git', args, {
      cwd: this.cwd,
      encoding: 'utf8',
      maxBuffer: 512 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }

  try(args) {
    try {
      return this.run(args).trim();
    } catch {
      return null;
    }
  }

  resolve(ref) {
    return this.try(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  }

  parents(ref) {
    const line = this.try(['rev-list', '--parents', '-n', '1', ref]);
    return line ? line.split(/\s+/).slice(1) : [];
  }

  mergeBase(a, b) {
    return this.try(['merge-base', a, b]);
  }

  defaultBranch() {
    const sym = this.try(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
    const candidates = [];
    if (sym) candidates.push(sym.replace('refs/remotes/', ''));
    candidates.push('origin/main', 'origin/master', 'main', 'master');
    return candidates.find((c) => this.resolve(c)) || null;
  }

  // head: { type: 'worktree' } | { type: 'index' } | { type: 'ref', ref }
  changes(base, head) {
    const args = ['diff', '--name-status', '-M', '-z'];
    if (head.type === 'index') args.push('--cached', base);
    else if (head.type === 'ref') args.push(base, head.ref);
    else args.push(base);
    const parts = this.run(args).split('\0');
    const out = [];
    for (let i = 0; i < parts.length; i++) {
      const status = parts[i];
      if (!status) continue;
      const code = status[0];
      if (code === 'R' || code === 'C') {
        out.push({ status: code === 'R' ? 'R' : 'A', oldPath: code === 'R' ? parts[i + 1] : null, path: parts[i + 2] });
        i += 2;
      } else {
        out.push({ status: code, oldPath: null, path: parts[i + 1] });
        i += 1;
      }
    }
    if (head.type === 'worktree') {
      const untracked = this.run(['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean);
      for (const p of untracked) out.push({ status: 'A', oldPath: null, path: p });
    }
    return out;
  }

  show(spec) {
    try {
      return this.run(['show', spec]);
    } catch {
      return null;
    }
  }

  readBase(base, file) {
    return this.show(`${base}:${file}`);
  }

  readHead(head, file) {
    if (head.type === 'ref') return this.show(`${head.ref}:${file}`);
    if (head.type === 'index') return this.show(`:${file}`);
    try {
      const full = path.join(this.root, file);
      if (fs.statSync(full).size > 2 * 1024 * 1024) return null;
      return fs.readFileSync(full, 'utf8');
    } catch {
      return null;
    }
  }
}

module.exports = { Git };
