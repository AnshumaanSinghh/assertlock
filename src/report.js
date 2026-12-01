'use strict';

const DOCS = 'https://github.com/anshumaansinghh/assertlock#what-it-catches';

function palette(enabled) {
  const wrap = (code) => (s) => (enabled ? `\x1b[${code}m${s}\x1b[0m` : String(s));
  return { red: wrap('31'), yellow: wrap('33'), green: wrap('32'), dim: wrap('2'), bold: wrap('1'), cyan: wrap('36') };
}

function useColor(stream) {
  if (process.env.NO_COLOR) return false;
  if (process.env.FORCE_COLOR) return true;
  return Boolean(stream && stream.isTTY);
}

function counts(findings) {
  const c = { high: 0, medium: 0, low: 0 };
  for (const f of findings) c[f.severity]++;
  return c;
}

function countsLine(findings) {
  const c = counts(findings);
  return ['high', 'medium', 'low'].filter((s) => c[s]).map((s) => `${c[s]} ${s}`).join(', ');
}

function text(result, { color = false } = {}) {
  const p = palette(color);
  const lines = [];
  const scope = `${result.base.slice(0, 7)} → ${result.headLabel}`;
  const stats = `${result.filesChanged} file${result.filesChanged === 1 ? '' : 's'} changed, ${result.testFiles} with tests`;
  for (const w of result.warnings) lines.push(p.yellow(`warning: ${w}`));

  if (result.findings.length === 0) {
    lines.push(`${p.green('✓')} ${p.bold('assertlock')}: no test weakening found ${p.dim(`(${scope}; ${stats})`)}`);
    if (result.suppressed.length) lines.push(p.dim(`  ${result.suppressed.length} finding(s) suppressed by an inline assertlock-ignore comment`));
    return lines.join('\n');
  }

  lines.push(`${p.bold('assertlock')}  ${p.dim(`${scope}  (${stats})`)}`, '');
  const paint = { high: p.red, medium: p.yellow, low: p.cyan };
  for (const f of result.findings) {
    lines.push(`  ${paint[f.severity](f.severity.toUpperCase().padEnd(6))}  ${p.bold(`${f.file}:${f.line}`)}  ${p.dim(f.rule)}`);
    lines.push(`          ${f.title}`);
    if (f.detail) lines.push(`          ${p.dim(f.detail)}`);
    lines.push('');
  }
  const n = result.findings.length;
  const mark = result.failed ? p.red('✗') : p.yellow('!');
  lines.push(`${mark} ${n} finding${n === 1 ? '' : 's'}: ${countsLine(result.findings)}`);
  if (result.suppressed.length) {
    lines.push(p.dim(`  plus ${result.suppressed.length} suppressed by an inline assertlock-ignore comment:`));
    for (const f of result.suppressed) lines.push(p.dim(`    ${f.file}:${f.line}  ${f.title}`));
  }
  if (result.approvedBy) lines.push(p.green(`  Approved by a human with the "${result.approvedBy}" label, so this run passes.`));
  else if (result.failed) lines.push(p.dim('  These changes make tests easier to pass instead of making the code correct. A human should look.'));
  else lines.push(p.dim(`  Below the --fail-on ${result.failOn} level, so this run passes.`));
  lines.push(p.dim(`  ${DOCS}`));
  return lines.join('\n');
}

function json(result) {
  return JSON.stringify({
    base: result.base,
    head: result.headLabel,
    filesChanged: result.filesChanged,
    testFiles: result.testFiles,
    failed: result.failed,
    approvedBy: result.approvedBy,
    counts: counts(result.findings),
    findings: result.findings,
    suppressed: result.suppressed,
    warnings: result.warnings,
  }, null, 2);
}

const escData = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escProp = (s) => escData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

function github(result) {
  const level = { high: 'error', medium: 'warning', low: 'notice' };
  return result.findings.map((f) => {
    const lvl = result.approvedBy ? 'notice' : level[f.severity];
    return `::${lvl} file=${escProp(f.file)},line=${f.line},title=${escProp(`assertlock: ${f.rule}`)}::${escData(`${f.title}. ${f.detail || ''}`)}`;
  }).join('\n');
}

const mdCell = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');

function markdown(result) {
  const lines = ['<!-- assertlock -->'];
  if (result.findings.length === 0) {
    lines.push('### ✅ assertlock: no test weakening found', '', `Checked ${result.filesChanged} changed file(s), ${result.testFiles} with tests.`);
    return lines.join('\n');
  }
  const n = result.findings.length;
  const icon = result.failed ? '❌' : '⚠️';
  lines.push(`### ${icon} assertlock: ${n} change${n === 1 ? '' : 's'} that weaken${n === 1 ? 's' : ''} the tests (${countsLine(result.findings)})`, '');
  lines.push('These edits make the build easier to pass instead of making the code correct.', '');
  lines.push('| Severity | Where | What changed |', '| --- | --- | --- |');
  for (const f of result.findings) {
    lines.push(`| **${f.severity}** | \`${mdCell(f.file)}:${f.line}\` | ${mdCell(f.title)}<br><sub>${mdCell(f.detail || '')} · \`${f.rule}\`</sub> |`);
  }
  lines.push('');
  if (result.suppressed.length) lines.push(`${result.suppressed.length} more finding(s) were suppressed by an inline \`assertlock-ignore\` comment.`, '');
  if (result.approvedBy) lines.push(`Approved with the \`${result.approvedBy}\` label, so the check passes.`);
  else if (result.failed) lines.push('If these changes are intended, a maintainer can add the `assertlock-approved` label to this pull request.');
  lines.push('', `<sub>[What each rule means](${DOCS})</sub>`);
  return lines.join('\n');
}

module.exports = { text, json, github, markdown, useColor };
