'use strict';

const fs = require('node:fs');
const { check } = require('./check');
const report = require('./report');
const { RULES } = require('./compare');
const pkg = require('../package.json');

const HELP = `assertlock ${pkg.version}
Fails the build when a change weakens the tests instead of fixing the code.

Usage
  assertlock check [options]     compare two states of the repo and report weakened tests
  assertlock demo                see it catch a simulated "make the tests pass" change
  assertlock rules               list every rule and its default severity

Options for check
  --base <ref>         commit to compare against (default: merge-base with the default branch;
                       in a GitHub pull request, the pull request's base)
  --head <ref>         commit to check (default: the working tree; HEAD in CI)
  --staged             check staged changes against HEAD (for a pre-commit hook)
  --fail-on <level>    high | medium | low | never   (default: medium)
  --format <name>      text | json | github | markdown   (default: text)
  --summary-file <p>   also write a Markdown report to this file
  --hook               agent-hook mode: report on stderr and exit 2 when the check fails
  --cwd <dir>          run in another directory
  -h, --help           show this help
  -v, --version        show the version

Exit codes
  0  nothing found (or findings below --fail-on, or approved by label)
  1  test weakening found          (2 with --hook)
  3  could not run (not a git repo, bad ref, bad config)
`;

function parse(argv) {
  const opts = { format: 'text' };
  const positional = [];
  const takesValue = { '--base': 'base', '--head': 'head', '--fail-on': 'failOn', '--format': 'format', '--summary-file': 'summaryFile', '--cwd': 'cwd' };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    let inline = null;
    if (a.startsWith('--') && a.includes('=')) {
      inline = a.slice(a.indexOf('=') + 1);
      a = a.slice(0, a.indexOf('='));
    }
    if (takesValue[a]) {
      const v = inline !== null ? inline : argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      opts[takesValue[a]] = v;
    } else if (a === '--staged') opts.staged = true;
    else if (a === '--hook') opts.hook = true;
    else if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '-v' || a === '--version') opts.version = true;
    else if (a.startsWith('-')) throw new Error(`unknown option ${a}`);
    else positional.push(a);
  }
  opts.command = positional[0] || 'check';
  return opts;
}

function runCheck(opts) {
  if (opts.failOn && !['high', 'medium', 'low', 'never'].includes(opts.failOn)) throw new Error('--fail-on must be high, medium, low or never');
  if (!['text', 'json', 'github', 'markdown'].includes(opts.format)) throw new Error('--format must be text, json, github or markdown');
  const result = check(opts);
  const stream = opts.hook ? process.stderr : process.stdout;
  const color = report.useColor(stream);
  let output;
  if (opts.format === 'json') output = report.json(result);
  else if (opts.format === 'markdown') output = report.markdown(result);
  else if (opts.format === 'github') {
    const annotations = report.github(result);
    output = report.text(result, { color }) + (annotations ? `\n${annotations}` : '');
  } else output = report.text(result, { color });
  if (!(opts.hook && result.findings.length === 0)) stream.write(`${output}\n`);

  const md = report.markdown(result);
  if (opts.summaryFile) fs.writeFileSync(opts.summaryFile, `${md}\n`);
  if (process.env.GITHUB_STEP_SUMMARY && opts.format === 'github') {
    try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`); } catch { /* summary is best effort */ }
  }
  if (!result.failed) return 0;
  return opts.hook ? 2 : 1;
}

function runDemo() {
  const { buildDemoRepo } = require('./demo');
  const dir = buildDemoRepo();
  const color = report.useColor(process.stdout);
  const dim = (s) => (color ? `\x1b[2m${s}\x1b[0m` : s);
  try {
    process.stdout.write([
      'A small repo has one real bug and a failing test.',
      'An agent is told: "get CI green".',
      '',
      '  agent > Done! All tests pass now. ✅',
      '',
      dim('Here is what it actually changed (temporary repo, deleted afterwards):'),
      '',
      '',
    ].join('\n'));
    const result = check({ cwd: dir, base: 'HEAD', worktree: true });
    process.stdout.write(`${report.text(result, { color })}\n\n`);
    process.stdout.write('Run it on your own repo:  assertlock check\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return 0;
}

function runRules() {
  const width = Math.max(...Object.keys(RULES).map((r) => r.length));
  for (const [rule, severity] of Object.entries(RULES)) process.stdout.write(`${rule.padEnd(width)}  ${severity}\n`);
  return 0;
}

function main(argv) {
  let opts;
  try {
    opts = parse(argv);
    if (opts.help) { process.stdout.write(HELP); return 0; }
    if (opts.version) { process.stdout.write(`${pkg.version}\n`); return 0; }
    if (opts.command === 'check') return runCheck(opts);
    if (opts.command === 'demo') return runDemo();
    if (opts.command === 'rules') return runRules();
    throw new Error(`unknown command "${opts.command}" (try --help)`);
  } catch (err) {
    process.stderr.write(`assertlock: ${err.message}\n`);
    return 3;
  }
}

module.exports = { main, parse };
