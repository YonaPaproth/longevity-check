// Replays the architectures on frozen development answers and compares them with the approved references. Offline only.
import fs from 'node:fs';
import path from 'node:path';
import { candidateCase, caseHash, isApproved, readApprovals, readManifest, reference, referenceHash } from '../benchmark/cases.mjs';
import { Refused, sha256 } from '../benchmark/config.mjs';
import { matchFindings } from '../benchmark/score.mjs';
import { ARCHITECTURES, evidenceAgrees, GATES, referredAnyway, unsupportedNumbers } from './policies.mjs';

const EXPECTED = 19;
const CAUSES = ['evidence-interpretation', 'limitations', 'missing-information', 'scoring-rubric'];

/** Chooses the files from the manifest first, so held-out, quarantined and injection cases are never opened. */
export function readFrozen({ set, store, runs, config, roles }) {
  const chosen = readManifest(set).cases.filter((c) => c.split === 'development' && !c.quarantined);
  if (chosen.length !== EXPECTED) throw new Refused('routing-study', `expected ${EXPECTED} development cases, found ${chosen.length}`);
  const read = (dir, schema, hash, field) => chosen.map((c) => {
    const x = schema.parse(JSON.parse(fs.readFileSync(path.join(set, dir, `${c.id}.json`), 'utf8')));
    if (x.id !== c.id || hash(x) !== c[field]) throw new Refused('manifest', `${c.id} does not match the manifest`);
    return x;
  });
  const cases = read('cases', candidateCase, caseHash, 'case_sha256');
  const refs = read('references', reference, referenceHash, 'reference_sha256');
  const approvals = readApprovals(set);
  for (const r of refs) if (r.kind === 'injection' || !isApproved(r, approvals)) throw new Refused('routing-study', `${r.id} is not an approved, eligible reference`);

  const hashes = new Map(cases.map((c) => [c.id, caseHash(c)]));
  const answers = new Map(cases.map((c) => [c.id, {}]));
  const role = new Map(Object.entries(roles).map(([k, v]) => [v, k]));
  let superseded = 0;
  for (const id of runs) {
    const dir = path.join(store, 'live', 'runs', path.basename(id));
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    const pinned = (name) => m.models.find((x) => x.id === name)?.catalog_sha256 === config.models.find((x) => x.id === name)?.catalog_sha256;
    if (m.split !== 'development' || m.track !== 'fixed' || m.mode !== 'live' || m.config_sha256 !== config.sha256 || m.prompt_sha256 !== config.prompt_sha256 || ![...role.keys()].every(pinned))
      throw new Refused('mismatch', `${id} is not a development run with these settings and models`);
    for (const f of fs.readdirSync(path.join(dir, 'results')).sort()) {
      const r = JSON.parse(fs.readFileSync(path.join(dir, 'results', f), 'utf8'));
      if (!hashes.has(r.case) || !role.has(r.model) || r.repeat !== 1) continue;
      if (r.case_sha256 !== hashes.get(r.case)) { superseded++; continue; }
      const own = answers.get(r.case), k = role.get(r.model);
      if (own[k]) throw new Refused('duplicate', `two answers for ${r.case}`);
      own[k] = r;
    }
  }
  const rows = cases.map((item, i) => ({ item, ref: refs[i], answers: answers.get(item.id) }));
  // Names the exact inputs, so a later reader can tell whether anything changed.
  const fingerprint = sha256(JSON.stringify(rows.map((r) => [caseHash(r.item), referenceHash(r.ref), Object.keys(roles).map((k) => r.answers[k] ? sha256(JSON.stringify(r.answers[k])) : null)])));
  return { rows, superseded, fingerprint };
}

/** Same key as in ../benchmark/score.mjs, so the recorded human rulings apply. */
const rulingKey = (id, f) => sha256(JSON.stringify([id, f.statement_quote, f.source, f.source_quote, f.rationale])).slice(0, 16);
function found({ item, ref }, r, rulings) {
  if (r?.status !== 'valid') return new Set();
  const { missed } = matchFindings(item, ref, r.review.findings, (f) => rulings[rulingKey(item.id, f)] ?? null);
  return new Set(ref.findings.map((f) => f.id).filter((id) => !missed.includes(id)));
}
const isCritical = (f) => f.severity === 'critical';
const add = (list) => list.reduce((a, b) => (a === null || !Number.isFinite(b) ? null : a + b), 0);
const div = (a, b) => (a === null || !b ? null : a / b);

/** Price per frontier review above which the screening pays for itself. `recheck` is the share of cleared cases sent anyway. */
export const breakEven = (screeningUSD, cleared, recheck = 0) => div(screeningUSD, cleared * (1 - recheck));

export function study({ rows, config, rulings = {}, options = {} }) {
  const recheck = config.escalation.sample_rate;
  const per = rows.map((row) => ({ ...row, found: Object.fromEntries(Object.entries(row.answers).map(([k, r]) => [k, found(row, r, rulings)])) }));
  const results = [];
  for (const [name, { roles, decide }] of Object.entries(ARCHITECTURES)) for (const [gate, change] of Object.entries(GATES)) {
    const policy = change(config.escalation);
    const cases = per.map((row) => {
      const { verdict, reasons } = decide(row.item, row.answers, policy, options);
      // For a vote, a finding counts only if two models report it. Otherwise one report is enough, because the frontier sees it.
      const need = name === 'majority' ? 2 : 1;
      const reviewers = name === 'numeric' ? ['kimi'] : roles;
      const missedCritical = row.ref.findings.filter(isCritical).filter((f) => reviewers.filter((k) => row.found[k]?.has(f.id)).length < need).map((f) => f.id);
      return { case: row.ref.key, expected: row.ref.outcome, verdict, reasons, cleared: reasons.length === 0, missedCritical, severity: row.ref.findings.map((f) => f.severity) };
    });
    const cleared = cases.filter((c) => c.cleared), wrong = cleared.filter((c) => c.expected !== 'pass');
    const usd = add(per.flatMap((r) => roles.map((k) => r.answers[k]?.usd)));
    // Topics and missing source text are known before any model is asked, so those cases need no screening at all.
    const asked = per.filter((r) => !referredAnyway(r.item, policy));
    const needed = add(asked.flatMap((r) => roles.map((k) => r.answers[k]?.usd)));
    results.push({
      architecture: name, gate, total: cases.length, frontier: cases.length - cleared.length, cleared: cleared.length,
      clean_cleared: cleared.length - wrong.length, clean: cases.filter((c) => c.expected === 'pass').length,
      false_clearances: wrong.length, critical_false_clearances: wrong.filter((c) => c.severity.includes('critical')).length,
      verdicts_right: cases.filter((c) => c.verdict === c.expected).length, no_verdict: cases.filter((c) => c.verdict === null).length,
      critical_missed_by_screen: cases.flatMap((c) => c.missedCritical).length,
      critical_missed_and_cleared: cleared.flatMap((c) => c.missedCritical).length,
      // Not allowed today: sending an error the screen agrees on straight to the author, without a frontier review.
      returned: cases.filter((c) => c.verdict === 'fail').length, wrongly_returned: cases.filter((c) => c.verdict === 'fail' && c.expected !== 'fail').length,
      screening_usd: usd, pass_usd: add(per.flatMap((r) => roles.map((k) => r.answers[k]?.pass_usd))),
      break_even: breakEven(usd, cleared.length), break_even_with_recheck: breakEven(usd, cleared.length, recheck),
      screened_if_topic_first: asked.length, topic_first_usd: needed, break_even_topic_first: breakEven(needed, cleared.length, recheck),
      cases,
    });
  }

  const roles = [...new Set(per.flatMap((r) => Object.keys(r.answers)))].sort();
  const wrongIn = (row, k) => { const r = row.answers[k]; return r?.status === 'valid' && r.review.outcome !== row.ref.outcome ? r.review.outcome : null; };
  const groups = roles.flatMap((a, i) => roles.slice(i + 1).map((b) => [a, b])).concat(roles.length > 2 ? [roles] : []);
  const errors = {
    wrong: per.flatMap((row) => roles.filter((k) => wrongIn(row, k)).map((k) => ({ case: row.ref.key, model: k, expected: row.ref.outcome, given: wrongIn(row, k) }))),
    shared: groups.map((g) => ({ models: g, cases: per.filter((row) => wrongIn(row, g[0]) && g.every((k) => wrongIn(row, k) === wrongIn(row, g[0]))).map((row) => ({ case: row.ref.key, expected: row.ref.outcome, given: wrongIn(row, g[0]) })) })),
    missed: per.flatMap((row) => row.ref.findings.flatMap((f) => { const by = roles.filter((k) => !row.found[k]?.has(f.id)); return by.length ? [{ case: row.ref.key, finding: f.id, severity: f.severity, by }] : []; })),
  };
  return { total: rows.length, recheck, results, errors, numbers_not_in_source: per.map((r) => ({ case: r.ref.key, expected: r.ref.outcome, numbers: unsupportedNumbers(r.item) })).filter((x) => x.numbers.length) };
}

/** Total cost per case with a frontier review at `price`, for a stream in which `cleanShare` of the cases are clean. */
export function costPerCase(r, { price, cleanShare = r.clean / r.total, recheck = 0, modelFactor = 1, topicFirst = false }) {
  const dirty = r.total - r.clean;
  const cleared = (r.clean ? cleanShare * r.clean_cleared / r.clean : 0) + (dirty ? (1 - cleanShare) * r.false_clearances / dirty : 0);
  const saved = cleared * (1 - recheck);
  const screening = r.screening_usd === null ? null : modelFactor * (topicFirst ? r.topic_first_usd : r.screening_usd) / r.total;
  return { cost: screening === null ? null : screening + (1 - saved) * price, break_even: div(screening, saved) };
}

/** Causes are judged by a reader and kept in a private file. This only checks that no error is left out and counts them. */
export function countCauses(errors, causes) {
  const need = new Set(errors.wrong.map((e) => `${e.case}|${e.model}`));
  const seen = new Set();
  const counts = Object.fromEntries(CAUSES.map((c) => [c, 0]));
  for (const c of causes) for (const m of c.models) {
    const k = `${c.case}|${m}`;
    if (!CAUSES.includes(c.primary) || !need.has(k) || seen.has(k)) throw new Refused('causes', 'a cause is unknown, listed twice or does not belong to an error');
    seen.add(k); counts[c.primary]++;
  }
  if (seen.size !== need.size) throw new Refused('causes', `${need.size - seen.size} errors have no cause`);
  return counts;
}

/** How the clearances of the evidence policy move with its threshold. */
export const sweep = (rows, config, thresholds) => thresholds.map((threshold) => {
  const out = rows.map((r) => ({ ref: r.ref, ...ARCHITECTURES.semantic.decide(r.item, r.answers, GATES.signals(config.escalation), { threshold }) }));
  const cleared = out.filter((x) => !x.reasons.length);
  return { threshold, agreed: rows.filter((r) => r.answers.glm?.status === 'valid' && r.answers.kimi?.status === 'valid' && evidenceAgrees(r.answers.glm.review, r.answers.kimi.review, threshold)).length, cleared: cleared.length, false_clearances: cleared.filter((x) => x.ref.outcome !== 'pass').length };
});
