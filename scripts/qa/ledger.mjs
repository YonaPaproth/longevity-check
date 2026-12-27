// Durable, append-only review ledger. It records what people and tools did; it starts nothing.
//
// Everything reported by `view()` is derived from the events, so there is no separate state to get out of step. Each
// line carries the hash of the line before it, which makes edits and deletions in the middle visible. The independent
// result and the human decision are separate fields, each tied to one commit. A dispatcher (#9) would call these methods;
// this file must not grow one.
import fs from 'node:fs';
import path from 'node:path';
import { sha256 } from './evidence.mjs';
import { add, budgetApproved, NOTHING, spend } from './policy.mjs';
import { overBudget, report, sha } from './review.mjs';
import { checkSidecar, isAuthor } from './sidecar.mjs';

/** A refused request. Nothing was written. */
export class Refused extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const requireThat = (ok, code, message) => { if (!ok) throw new Refused(code, message); };
const slim = (findings) => findings.map(({ id, claim, file, source, category, severity, disposition }) => ({ id, claim, file, source, category, severity, disposition }));
const open = (findings) => findings.filter((f) => f.disposition !== 'resolved');

export class Ledger {
  constructor(dir, policy, { repo = null, now = () => Date.now() } = {}) {
    Object.assign(this, { dir, policy, repo, now, file: path.join(dir, 'ledger.jsonl') });
  }

  events() {
    if (!fs.existsSync(this.file)) return [];
    let previous = '';
    return fs.readFileSync(this.file, 'utf8').split('\n').filter(Boolean).map((line, i) => {
      const event = JSON.parse(line);
      if (event.previous !== sha256(previous)) throw new Error(`ledger line ${i + 1} does not follow line ${i}: the file was edited`);
      previous = line;
      return event;
    });
  }

  /** Runs `decide(events)` under an exclusive lock and appends the events it returns. All or nothing. */
  #transact(decide) {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const lock = path.join(this.dir, 'ledger.lock');
    let handle;
    try { handle = fs.openSync(lock, 'wx'); } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      throw new Refused('locked', `another process holds ${lock}; delete it only if that process is dead`);
    }
    try {
      const events = this.events();
      const added = decide(events);
      let previous = events.length ? fs.readFileSync(this.file, 'utf8').split('\n').filter(Boolean).at(-1) : '';
      let text = '';
      for (const event of added) {
        previous = JSON.stringify({ at: new Date(this.now()).toISOString(), ...event, previous: sha256(previous) });
        text += `${previous}\n`;
      }
      if (text) fs.appendFileSync(this.file, text, { mode: 0o600 });
    } finally {
      fs.closeSync(handle);
      fs.unlinkSync(lock);
    }
  }

  #reduce(events) {
    const prs = new Map();
    for (const e of events) {
      if (e.type === 'authorized') { prs.set(e.pr, { pr: e.pr, issue: e.issue, packets: [], runs: [], decisions: [], corrections: 0 }); continue; }
      const p = prs.get(e.pr);
      if (e.type === 'packet') { p.packets.push(e); if (e.correction) p.corrections += 1; }
      if (e.type === 'started') p.runs.push({ ...e, started_at: e.at });
      if (e.type === 'recorded' || e.type === 'failed') Object.assign(p.runs.find((r) => r.run === e.run), e);
      if (e.type === 'decision') p.decisions.push(e);
    }
    for (const p of prs.values()) {
      p.packet = p.packets.at(-1) ?? null;
      p.run = p.runs.findLast((r) => r.packet_id === p.packet?.packet_id) ?? null;
      p.openRun = p.runs.find((r) => r.type === 'started') ?? null;
      p.reviews = p.runs.filter((r) => r.type === 'recorded');
      p.spent = p.runs.reduce((sum, r) => add(sum, r.actual ?? r.reserve), NOTHING); // an open run counts in full
    }
    return prs;
  }

  #pr(events, pr) {
    const p = this.#reduce(events).get(pr);
    requireThat(p, 'unauthorized', `PR ${pr} was not authorized for review`);
    return p;
  }

  #spentOnIssue(events, issue) {
    return [...this.#reduce(events).values()].filter((p) => p.issue === issue).reduce((sum, p) => add(sum, p.spent), NOTHING);
  }

  #owner(actor) {
    requireThat(actor === this.policy.owner, 'unauthorized', `"${actor}" may not do this; only ${this.policy.owner} can`);
  }

  authorize({ actor, issue, pr }) {
    this.#owner(actor);
    requireThat(this.policy.enabled, 'disabled', 'the kill switch in policy.json is off');
    this.#transact((events) => {
      requireThat(!this.#reduce(events).has(pr), 'duplicate', `PR ${pr} is already authorized`);
      return [{ type: 'authorized', actor, issue, pr }];
    });
  }

  /** Last recorded review plus what the next packet needs to reuse it. */
  previous(pr) {
    const p = this.#pr(this.events(), pr);
    const last = p.reviews.at(-1);
    if (!last) return null;
    const packet = p.packets.find((k) => k.packet_id === last.packet_id);
    // Keys of claims carried over from an older review stay valid, their evidence is looked up in every review.
    const evidence = new Map();
    for (const r of p.reviews) {
      const byClaim = Map.groupBy(this.report(r.report).evidence, (e) => e.claim);
      for (const [claim, entries] of byClaim) evidence.set(claim, entries);
    }
    const report = this.report(last.report);
    return { report: { ...report, evidence: [...evidence.values()].flat() }, claimKeys: packet.claim_keys, policy_sha256: packet.policy_sha256 };
  }

  report(hash) {
    const text = fs.readFileSync(path.join(this.dir, 'reviews', `${hash}.json`), 'utf8');
    if (sha256(text) !== hash) throw new Error(`stored review ${hash} was changed`);
    return JSON.parse(text);
  }

  /** All reviews in order, beginning with the earlier review a pull request started from. */
  history(pr) {
    const { prior_report: prior, reviews } = this.view(pr);
    return [prior, ...reviews.map((r) => r.report)].filter(Boolean).map((hash) => this.report(hash));
  }

  nextRound(pr) { return this.#pr(this.events(), pr).reviews.length + 1; }

  /**
   * Reads a review of the published dossier, made before this pull request existed. Its findings become the starting
   * point of round one. The first fix of them is not one of the counted corrections.
   */
  static priorReview(text, policy) {
    const parsed = report.safeParse(JSON.parse(text));
    requireThat(parsed.success, 'rejected', 'the earlier review does not match the sidecar schema');
    requireThat(!isAuthor(parsed.data.reviewer, policy.author), 'rejected', 'the earlier review was written by the author');
    return { text, report: parsed.data, claimKeys: {}, policy_sha256: null }; // nothing is carried over from it
  }

  /** Makes a packet the current one. Whether it carries a correction is measured, not declared. */
  register({ packet, claimKeys }, prior = null) {
    const { pr, issue, base, head, round, packet_id } = packet;
    let result = 'registered';
    this.#transact((events) => {
      const p = this.#pr(events, pr);
      requireThat(p.issue === issue, 'rejected', `PR ${pr} was authorized for issue ${p.issue}`);
      requireThat(packet.policy_sha256 === this.policy.sha256, 'stale', 'the packet was built under another policy');
      if (p.packet?.packet_id === packet_id) { result = 'unchanged'; return []; }
      requireThat(!p.openRun, 'busy', `review ${p.openRun?.run} of PR ${pr} is still open; record or fail it first`);
      requireThat(round === p.reviews.length + 1, 'stale', `this is a round ${round} packet, round ${p.reviews.length + 1} is next`);
      const last = p.reviews.at(-1);
      requireThat(!prior || !last, 'rejected', 'an earlier review can only be used before the first review of this PR');
      requireThat(last || !p.packet?.prior_report || sha256(prior?.text ?? '') === p.packet.prior_report, 'open-findings',
        'this pull request started from an earlier review; pass the same one again');
      let correction = false;
      if (last && open(last.findings).length) {
        // Include files the previous packet had: reverting one to its base content takes it out of the diff.
        const own = new Set([...packet.files.source.map((f) => f.file), ...p.packets.find((k) => k.packet_id === last.packet_id).source_files]);
        const changed = [...own].some((f) => this.repo.blob(last.head, f) !== this.repo.blob(head, f));
        const counted = p.packets.some((k) => k.correction && k.round === round);
        correction = changed && !counted;
        requireThat(!correction || p.corrections < this.policy.max_corrections, 'correction-limit',
          `${p.corrections} corrections were already reviewed; open findings go to ${this.policy.owner}`);
      }
      return [{
        type: 'packet', pr, packet_id, base, head, round, correction, policy_sha256: packet.policy_sha256,
        required: packet.claims.map((c) => c.id), carried: packet.carried_from_previous_review,
        source_files: packet.files.source.map((f) => f.file), claim_keys: claimKeys,
        ...(prior ? { prior_report: this.#keep(prior.text), prior: slim(prior.report.findings) } : {}),
      }];
    });
    return result;
  }

  /**
   * Reserves budget and a slot before a review starts. `dry-run` uses fixtures and `manual` means a person takes the
   * packet to the reviewer. `api` would be a paid call; it needs an approved budget, and nothing here can make one.
   */
  start({ pr, packetId, mode, reserve, currentHead, retry = false }) {
    requireThat(this.policy.enabled, 'disabled', 'the kill switch in policy.json is off');
    requireThat(['dry-run', 'manual', 'api'].includes(mode), 'rejected', `unknown mode "${mode}"`);
    requireThat(mode !== 'api' || budgetApproved(this.policy), 'budget-not-approved', `paid calls need a budget approved by ${this.policy.owner} in policy.json`);
    requireThat(spend.safeParse(reserve).success, 'rejected', 'the reservation must bound input, cached, output, cents and seconds');
    let run;
    this.#transact((events) => {
      const p = this.#pr(events, pr);
      requireThat(p.packet?.packet_id === packetId, 'stale', 'this is not the current packet');
      requireThat(currentHead === p.packet.head, 'stale', `the pull request has moved to ${currentHead}`);
      const attempts = p.runs.filter((r) => r.packet_id === packetId);
      requireThat(!attempts.length || (retry && attempts.at(-1).type === 'failed'), 'duplicate', 'this packet was already sent for review');
      requireThat(!p.runs.some((r) => r.overrun?.length), 'budget-exhausted', 'an earlier review went over its reservation, so the limits are not being enforced');
      const active = [...this.#reduce(events).values()].filter((x) => x.openRun && this.now() - Date.parse(x.openRun.started_at) < this.policy.lease_hours * 3_600_000);
      requireThat(active.length < this.policy.max_active_reviews, 'busy', `${active.length} reviews are already running`);
      for (const [name, limits, spent] of [['PR', this.policy.budget.per_pr, p.spent], ['issue', this.policy.budget.per_issue, this.#spentOnIssue(events, p.issue)]]) {
        const over = overBudget(limits, spent, reserve);
        requireThat(!over.length, 'budget-exhausted', `the ${name} budget does not cover this run: ${over.map((k) => `${k} ${spent[k]} spent + ${reserve[k]} > ${limits[k]}`).join(', ')}`);
      }
      run = `${pr}-${p.runs.length + 1}`;
      return [{ type: 'started', pr, run, packet_id: packetId, head: p.packet.head, mode, reserve }];
    });
    return run;
  }

  #expected(p) {
    const last = p.reviews.at(-1);
    return { base: p.packet.base, head: p.packet.head, author: this.policy.author, required: p.packet.required, known: p.packet.carried, prior: last?.findings ?? p.packet.prior ?? [] };
  }

  /**
   * Settles an open run with the returned review. Anything but a valid, current review fails the run.
   * Unknown usage is charged at the full reservation.
   */
  record({ pr, text, currentHead, actual = null }) {
    requireThat(actual === null || spend.safeParse(actual).success, 'rejected', 'usage must give input, cached, output, cents and seconds');
    let result;
    this.#transact((events) => {
      const p = this.#pr(events, pr);
      requireThat(p.openRun, 'duplicate', `PR ${pr} has no open review to record`);
      const { run, reserve } = p.openRun;
      result = checkSidecar(text, this.#expected(p), { currentHead, repo: this.repo });
      const settled = { pr, run, actual: actual ?? reserve, usage_known: actual !== null, overrun: actual ? overBudget(reserve, NOTHING, actual) : [] };
      // Keep whatever came back, also when it does not count: a stale review can still hold a real finding.
      const hash = result.status === 'missing' ? null : this.#keep(text);
      if (result.status !== 'valid') return [{ type: 'failed', ...settled, reason: result.status, report: hash, errors: result.errors }];
      const { report: r } = result;
      return [{
        type: 'recorded', ...settled, report: hash, base: r.base, head: r.head, reviewer: r.reviewer, model: r.model, model_version: r.modelVersion,
        reported: result.reported, outcome: result.outcome, gaps: result.gaps, warnings: result.warnings,
        findings: slim(r.findings),
      }];
    });
    return result;
  }

  #keep(text) {
    const hash = sha256(text);
    const file = path.join(this.dir, 'reviews', `${hash}.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    if (!fs.existsSync(file)) fs.writeFileSync(file, text, { flag: 'wx', mode: 0o600 });
    return hash;
  }

  /** Ends an open run without a review, for example after a timeout. */
  fail({ pr, reason, actual = null }) {
    requireThat(['timeout', 'missing', 'cancelled'].includes(reason), 'rejected', `unknown reason "${reason}"`);
    requireThat(actual === null || spend.safeParse(actual).success, 'rejected', 'usage must give input, cached, output, cents and seconds');
    this.#transact((events) => {
      const { openRun } = this.#pr(events, pr);
      requireThat(openRun, 'duplicate', `PR ${pr} has no open review`);
      return [{ type: 'failed', pr, run: openRun.run, actual: actual ?? openRun.reserve, usage_known: actual !== null, overrun: actual ? overBudget(openRun.reserve, NOTHING, actual) : [], reason, errors: [] }];
    });
  }

  /**
   * Records the owner's own decision about one commit. It never changes the independent result. Open findings must be
   * named one by one, so that nobody accepts a finding without seeing it.
   */
  decide({ actor, pr, decision, head, currentHead, findings = [], reference }) {
    this.#owner(actor);
    requireThat(['accept', 'reject'].includes(decision), 'rejected', `unknown decision "${decision}"`);
    requireThat(/^https:\/\/\S+$/.test(reference ?? ''), 'rejected', 'a link to the owner\'s own statement is required');
    requireThat(sha.safeParse(head).success && head === currentHead, 'stale', `the pull request is at ${currentHead}`);
    this.#transact((events) => {
      const p = this.#pr(events, pr);
      requireThat(!p.openRun, 'busy', 'a review is still open; record or fail it first');
      const last = p.reviews.at(-1);
      const undecided = open(last?.findings ?? p.packet?.prior ?? []).map((f) => f.id).sort();
      requireThat(decision === 'reject' || JSON.stringify([...findings].sort()) === JSON.stringify(undecided), 'open-findings',
        undecided.length ? `name exactly the open findings being accepted: ${undecided.join(', ')}` : 'there are no open findings to accept');
      return [{
        type: 'decision', pr, actor, decision, head, reference, accepted_findings: decision === 'accept' ? undecided : [],
        independent_outcome: last?.head === head ? last.outcome : null, // null: nobody independent reviewed this commit
      }];
    });
  }

  /** Everything known about a pull request. Pass the live head, otherwise staleness is `null` (not checked). */
  view(pr, { currentHead = null } = {}) {
    const events = this.events();
    const p = this.#pr(events, pr);
    const { budget, max_corrections: maxCorrections } = this.policy;
    const last = p.reviews.at(-1) ?? null;
    const decision = p.decisions.at(-1) ?? null;
    const moved = (head) => (currentHead === null ? null : head !== currentHead);
    const known = last?.findings ?? p.packet?.prior ?? [];
    const undecided = open(known);
    const exhausted = [
      ...Object.keys(NOTHING).filter((k) => p.spent[k] >= budget.per_pr[k]),
      ...Object.keys(NOTHING).filter((k) => this.#spentOnIssue(events, p.issue)[k] >= budget.per_issue[k]).map((k) => `issue ${k}`),
      ...p.runs.flatMap((r) => r.overrun ?? []).map((k) => `${k} over reservation`),
    ];
    let state;
    if (decision && !moved(decision.head) && (!p.packet || decision.head === p.packet.head || moved(p.packet.head))) state = decision.decision === 'accept' ? 'human-accepted' : 'human-rejected';
    else if (p.openRun) state = 'in-review';
    else if (!p.packet) state = 'authorized';
    else if (moved(p.packet.head)) state = 'stale';
    else if (p.run?.type === 'recorded' && p.run.outcome === 'pass') state = 'independent-pass';
    else if (p.run?.type === 'recorded' && undecided.length && p.corrections >= maxCorrections) state = 'escalated';
    else if (exhausted.length) state = 'budget-exhausted';
    else if (p.run?.type === 'failed') state = 'review-failed';
    else if (p.run) state = `independent-${p.run.outcome}`;
    else state = 'ready-for-review';
    return {
      pr, issue: p.issue, state,
      simulated: p.runs.some((r) => r.mode === 'dry-run'), // fixture results must never pass for a real review
      independent: last && { outcome: last.outcome, reported: last.reported, head: last.head, stale: moved(last.head), reviewer: last.reviewer, model: last.model, open: undecided.length, unverified_claims: last.gaps },
      human: decision && { decision: decision.decision, actor: decision.actor, head: decision.head, stale: moved(decision.head), independent_outcome_then: decision.independent_outcome, accepted_findings: decision.accepted_findings, reference: decision.reference },
      packet: p.packet && { id: p.packet.packet_id, base: p.packet.base, head: p.packet.head, round: p.packet.round },
      failure: p.run?.type === 'failed' ? { reason: p.run.reason, errors: p.run.errors, report: p.run.report ?? null } : null,
      reviews: p.reviews.map((r) => ({ head: r.head, base: r.base, outcome: r.outcome, report: r.report })),
      prior_report: p.packets.find((k) => k.prior_report)?.prior_report ?? null,
      findings: known,
      corrections: { used: p.corrections, max: maxCorrections },
      budget: { approved: budgetApproved(this.policy), spent: p.spent, limit: budget.per_pr, estimated: p.runs.some((r) => !r.usage_known), exhausted },
    };
  }
}

/** The part of a view that may be posted publicly: no finding ids, claims, sources or review text. */
export function publicSummary(view) {
  const { pr, issue, state, independent, human, corrections } = view;
  const counts = { open: open(view.findings).length, total: view.findings.length };
  return {
    pr, issue, state, simulated: view.simulated,
    independent_review: independent ? { outcome: independent.outcome, head: independent.head, stale: independent.stale } : 'none',
    human_decision: human ? { decision: human.decision, head: human.head, stale: human.stale } : 'none',
    findings: counts, corrections, merge: 'human only',
  };
}
