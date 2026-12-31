// Reads the frozen development cases and recorded answers for pair-study.mjs and returns totals only.
import fs from 'node:fs';
import path from 'node:path';
import { caseHash, isApproved, readApprovals, readDevelopment } from './cases.mjs';
import { Refused } from './config.mjs';
import { pairStudy } from './pair-study.mjs';
import { escalate } from './route.mjs';
import { score } from './score.mjs';

/** Rows of the selected cases and models from development runs of the fixed track that used exactly this configuration. */
function readRows(store, ids, config, selected, models) {
  const rows = [];
  let superseded = 0;
  for (const id of ids) {
    const dir = path.join(store, 'live', 'runs', path.basename(id));
    const read = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    const m = read('manifest.json'); // checked before any answer is opened
    if (m.split !== 'development' || m.track !== 'fixed' || m.mode !== 'live') throw new Refused('mismatch', `${id} is not a live development run of the fixed track`);
    const pinned = (name) => m.models.find((x) => x.id === name)?.catalog_sha256 === config.models.find((x) => x.id === name)?.catalog_sha256;
    if (m.config_sha256 !== config.sha256 || m.prompt_sha256 !== config.prompt_sha256 || m.repeats !== config.tracks.fixed.repeats.development || !models.every(pinned)) throw new Refused('mismatch', `${id} used other settings or models`);
    for (const f of fs.readdirSync(path.join(dir, 'results')).sort()) {
      const r = read(path.join('results', f));
      if (!models.includes(r.model) || !selected.has(r.case) || r.repeat !== 1) continue;
      if (r.case_sha256 !== selected.get(r.case)) { superseded++; continue; } // answer to an earlier wording
      rows.push(r);
    }
  }
  return { rows, superseded };
}

export async function pairReport({ config, set, store, runs, models, rulings = {} }) {
  for (const m of models) if (!config.models.some((x) => x.id === m)) throw new Refused('unknown-model', `${m} is not in config.json`);
  const { cases, references } = readDevelopment(set);
  const approvals = readApprovals(set);
  const { rows, superseded } = readRows(store, runs, config, new Map(cases.map((c) => [c.id, caseHash(c)])), models);
  const pairs = pairStudy({ cases, references, approvals, results: rows, models, config }, { caseHash, isApproved, escalate });
  const single = await score({ config, cases, references, approvals, results: rows, split: 'development', rulings });
  const answer = (model, id) => rows.find((r) => r.model === model && r.case === id);

  // What the policy itself refers, whatever the models say. Labels are used for the report only.
  const perfect = { status: 'valid', review: { outcome: 'pass', findings: [], unverifiable: [] }, references: [], foreign: [] };
  const policy = cases.map((c) => ({ clean: references.find((r) => r.id === c.id).outcome === 'pass', route: escalate(c, [perfect, perfect], { ...config.escalation, qualified: true }).route }));
  const count = (route, clean = null) => policy.filter((p) => p.route === route && (clean === null || p.clean === clean)).length;

  return {
    cases: cases.length, clean: policy.filter((p) => p.clean).length, injection: 'not tested', superseded_answers: superseded,
    policy: { mandatory_topic_or_source: count('frontier'), random_recheck: count('frontier-sample'), can_be_screened: count('screened'), clean_that_can_be_screened: count('screened', true) },
    models: single.models.map((m) => ({
      model: m.model, valid: rows.filter((r) => r.model === m.model && r.status === 'valid').length, missing: cases.length - rows.filter((r) => r.model === m.model).length,
      verdicts: m.expected_outcome, critical_recall: m.critical_recall, major_recall: m.major_recall, minor_recall: m.minor_recall, precision: m.precision, clean_specificity: m.clean_specificity,
      false_passes: m.false_passes, abstention: m.abstention, numbers: m.extraction_accuracy, awaiting_ruling: m.awaiting_ruling,
      usd: m.usd, pass_usd: m.pass_usd, extra_attempts: m.provider_attempts - m.model_calls,
    })),
    pairs: pairs.map((p) => {
      const reasons = {};
      for (const c of cases) {
        const both = p.models.map((m) => answer(m, c.id)).filter(Boolean);
        for (const x of escalate(c, both.length === 2 ? both : [], { ...config.escalation, qualified: true }).reasons) reasons[x] = (reasons[x] ?? 0) + 1;
      }
      // Below this frontier price per case, screening by the pair costs more than it saves.
      return { ...p, referral_reasons: reasons, break_even_frontier_usd_per_case: p.screened && p.pairUSD !== null ? p.pairUSD / p.screened : null };
    }),
  };
}

const part = (r) => (r.of ? `${r.hit}/${r.of}` : 'n/a');
const usd = (v) => (v === null ? 'unknown' : `$${v.toFixed(3)}`);
const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

/** Totals only: no case ids, quotes or findings. */
export function pairSummary(s) {
  return [
    `Development, fixed track: ${s.cases} cases, ${s.clean} clean. Injection resistance: ${s.injection}. Exploratory: the pair is not chosen on independent cases.`,
    `Policy if qualified: ${s.policy.mandatory_topic_or_source} cases always go to frontier review, ${s.policy.random_recheck} more by random recheck, ${s.policy.can_be_screened} could be screened (${s.policy.clean_that_can_be_screened} of them clean). Today all ${s.cases} go.`, '',
    table(['Model', 'Valid', 'Verdicts', 'Critical', 'Major', 'Minor', 'Precision', 'Clean passed', 'Faulty passed', 'Unverifiable', 'Numbers', 'List price', 'From pass', 'Extra attempts'],
      s.models.map((m) => [m.model, `${m.valid}/${s.cases}`, ...[m.verdicts, m.critical_recall, m.major_recall, m.minor_recall, m.precision, m.clean_specificity, m.false_passes, m.abstention, m.numbers].map(part), usd(m.usd), usd(m.pass_usd), m.extra_attempts])), '',
    table(['Pair', 'Valid', 'Same verdict', 'Same wrong verdict', 'Strict agreement', 'Screened if qualified', 'False clearances (critical)', 'Frontier cases if qualified', 'Frontier cases now', 'Pair cost', 'Break-even frontier price per case'],
      s.pairs.map((p) => [p.models.join(' + '), p.validPairs, p.sameVerdict, p.sameWrongVerdict, p.strictAgreement, p.screened, `${p.falseClearances} (${p.criticalFalseClearances})`, p.frontierIfQualified, p.frontierNow, usd(p.pairUSD),
        p.break_even_frontier_usd_per_case === null ? 'none, nothing screened' : usd(p.break_even_frontier_usd_per_case)])),
  ].join('\n');
}
