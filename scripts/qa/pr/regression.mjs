// Compares consecutive independent reviews finding by finding.

/**
 * @param {object[]} reports  review sidecars in review order
 * @param {object|null} repo  adds whether the file behind a finding changed between two reviews
 */
export function regressionReport(reports, repo = null) {
  const ids = [...new Set(reports.flatMap((r) => r.findings.map((f) => f.id)))];
  const rows = ids.map((id) => {
    const rounds = reports.map((r) => r.findings.find((f) => f.id === id) ?? null);
    const first = rounds.findIndex(Boolean);
    const now = rounds.at(-1);
    const before = reports.length > 1 ? rounds.at(-2) : null;
    const flags = [];
    let status;
    if (!now) status = 'missing';
    else if (first === reports.length - 1) status = 'new';
    else if (now.disposition === 'resolved') status = 'resolved';
    else status = rounds.slice(first, -1).some((f) => f?.disposition === 'resolved') ? 'regressed' : now.disposition === 'disputed' ? 'disputed' : 'still-open';
    if (now && before) {
      if (now.file !== before.file || now.claim !== before.claim) flags.push('identity changed');
      if (now.source !== before.source) flags.push('source changed');
      if (now.severity !== before.severity) flags.push(`severity ${before.severity} to ${now.severity}`);
      if (repo && now.disposition === 'resolved' && before.disposition !== 'resolved'
        && repo.blob(reports.at(-2).head, now.file) === repo.blob(reports.at(-1).head, now.file)) flags.push('resolved, but its file did not change');
    }
    return { id, claim: (now ?? before ?? rounds[first]).claim, severity: (now ?? before ?? rounds[first]).severity, first_round: first + 1, dispositions: rounds.map((f) => f?.disposition ?? null), status, flags };
  });
  const totals = {};
  for (const { status } of rows) totals[status] = (totals[status] ?? 0) + 1;
  return {
    rounds: reports.map((r) => ({ base: r.base, head: r.head, outcome: r.outcome })),
    totals, rows,
    needs_attention: rows.filter((r) => ['missing', 'regressed', 'disputed'].includes(r.status) || r.flags.some((f) => !f.startsWith('source'))).map((r) => r.id),
  };
}

const cell = (value) => String(value ?? '–').replaceAll('|', '\\|').replaceAll(/\s+/g, ' ');

export function regressionMarkdown({ rounds, rows, totals }) {
  const row = (cells) => `| ${cells.map(cell).join(' | ')} |`;
  return [
    '# Finding regression report', '', 'Private. Do not publish.', '',
    ...rounds.map((r, i) => `- Round ${i + 1}: \`${r.head}\`, ${r.outcome}`), '',
    `Totals: ${Object.entries(totals).map(([k, n]) => `${n} ${k}`).join(', ') || 'no findings'}.`, '',
    row(['Finding', 'Severity', ...rounds.map((_, i) => `Round ${i + 1}`), 'Status', 'Note']),
    row(['---', '---', ...rounds.map(() => '---'), '---', '---']),
    ...rows.map((r) => row([r.id, r.severity, ...r.dispositions, r.status, r.flags.join('; ')])), '',
  ].join('\n');
}
