// Private, append-only record of the reviews of a pull request. It records what people and tools did and starts nothing.
//
// Everything reported by `view()` is derived from the events, so there is no separate state to get out of step. Each
// line carries the hash of the line before it, which makes edits and deletions in the middle visible. The independent
// result and the human decision are separate fields, each tied to one commit.
import fs from 'node:fs';
import path from 'node:path';
import { Refused, sha256 } from '../benchmark/config.mjs';
import { report, sha } from '../review.mjs';
import { MAX_ITERATIONS } from '../round/correction.mjs';
import { AUTHOR } from './packet.mjs';
import { checkSidecar, isAuthor } from './sidecar.mjs';

const requireThat = (ok, code, message) => { if (!ok) throw new Refused(code, message); };
const slim = (findings) => findings.map(({ id, claim, file, source, category, severity, disposition }) => ({ id, claim, file, source, category, severity, disposition }));
const open = (findings) => findings.filter((f) => f.disposition !== 'resolved');

export class Ledger {
  constructor(dir, { owner, repo = null }) { Object.assign(this, { dir, owner, repo, file: path.join(dir, 'ledger.jsonl') }); }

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

  /** Runs `decide(events)` under an exclusive lock and appends the event it returns, if any. */
  #transact(decide) {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const lock = path.join(this.dir, 'ledger.lock');
    try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 }); } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      throw new Refused('locked', `another process holds ${lock}; delete it only if that process is dead`);
    }
    try {
      const event = decide(this.events());
      if (!event) return;
      const last = fs.existsSync(this.file) ? fs.readFileSync(this.file, 'utf8').split('\n').filter(Boolean).at(-1) : '';
      fs.appendFileSync(this.file, `${JSON.stringify({ at: new Date().toISOString(), ...event, previous: sha256(last) })}\n`, { mode: 0o600 });
    } finally { fs.rmSync(lock, { force: true }); }
  }

  #reduce(events, pr) {
    const own = events.filter((e) => e.pr === pr);
    const packets = own.filter((e) => e.type === 'packet');
    const reviews = own.filter((e) => e.type === 'recorded');
    const packet = packets.at(-1) ?? null;
    return {
      packets, reviews, packet,
      issue: packets[0]?.issue ?? null,
      result: own.findLast((e) => ['recorded', 'refused'].includes(e.type) && e.packet_id === packet?.packet_id) ?? null,
      decision: own.findLast((e) => e.type === 'decision') ?? null,
      corrections: packets.filter((p) => p.correction).length,
      known: reviews.at(-1)?.findings ?? packet?.prior ?? [],
    };
  }

  #pr(events, pr) {
    const p = this.#reduce(events, pr);
    requireThat(p.packet, 'no-packet', `there is no packet for PR ${pr} yet`);
    return p;
  }

  /** Last recorded review plus what the next packet needs to reuse it. */
  previous(pr) {
    const p = this.#reduce(this.events(), pr);
    const last = p.reviews.at(-1);
    if (!last) return null;
    const packet = p.packets.find((k) => k.packet_id === last.packet_id);
    // Keys of claims carried over from an older review stay valid, their evidence is looked up in every review.
    const evidence = new Map();
    for (const r of p.reviews) for (const [claim, entries] of Map.groupBy(this.report(r.report).evidence, (e) => e.claim)) evidence.set(claim, entries);
    return { report: { ...this.report(last.report), evidence: [...evidence.values()].flat() }, claimKeys: packet.claim_keys, criteria_sha256: packet.criteria_sha256 };
  }

  report(hash) {
    const text = fs.readFileSync(path.join(this.dir, 'reviews', `${hash}.json`), 'utf8');
    if (sha256(text) !== hash) throw new Error(`stored review ${hash} was changed`);
    return JSON.parse(text);
  }

  /** All reviews in order, beginning with the earlier review a pull request started from. */
  history(pr) {
    const { packets, reviews } = this.#reduce(this.events(), pr);
    return [packets.find((k) => k.prior_report)?.prior_report, ...reviews.map((r) => r.report)].filter(Boolean).map((hash) => this.report(hash));
  }

  nextRound(pr) { return this.#reduce(this.events(), pr).reviews.length + 1; }

  /**
   * Reads a review of the published dossier, made before this pull request existed. Its findings become the starting
   * point of round one. The first fix of them is not one of the counted corrections.
   */
  static priorReview(text) {
    const parsed = report.safeParse(JSON.parse(text));
    requireThat(parsed.success, 'rejected', 'the earlier review does not match the sidecar schema');
    requireThat(!isAuthor(parsed.data.reviewer, AUTHOR), 'rejected', 'the earlier review was written by the author');
    return { text, report: parsed.data, claimKeys: {}, criteria_sha256: null }; // nothing is carried over from it
  }

  /** Makes a packet the current one. Whether it carries a correction is measured, not declared. */
  register({ packet, claimKeys }, prior = null) {
    const { pr, issue, base, head, round, packet_id } = packet;
    let result = 'registered';
    this.#transact((events) => {
      const p = this.#reduce(events, pr);
      requireThat(!p.packet || p.issue === issue, 'rejected', `PR ${pr} belongs to issue ${p.issue}`);
      if (p.packet?.packet_id === packet_id) { result = 'unchanged'; return null; }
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
        correction = changed && !p.packets.some((k) => k.correction && k.round === round);
        requireThat(!correction || p.corrections < MAX_ITERATIONS, 'correction-limit',
          `${p.corrections} corrections were already reviewed; open findings go to ${this.owner}`);
      }
      return {
        type: 'packet', pr, issue, packet_id, base, head, round, correction, criteria_sha256: packet.criteria_sha256,
        required: packet.claims.map((c) => c.id), carried: packet.carried_from_previous_review,
        source_files: packet.files.source.map((f) => f.file), claim_keys: claimKeys,
        ...(prior ? { prior_report: this.#keep(prior.text), prior: slim(prior.report.findings) } : {}),
      };
    });
    return result;
  }

  /** Files the returned review. Anything but a valid, current one is kept but does not count, and may be sent again. */
  record({ pr, text, currentHead }) {
    let result;
    this.#transact((events) => {
      const p = this.#pr(events, pr);
      const { packet_id, base, head, required, carried } = p.packet;
      requireThat(p.result?.type !== 'recorded', 'duplicate', 'this packet already has a valid review');
      result = checkSidecar(text, { base, head, author: AUTHOR, required, known: carried, prior: p.known }, { currentHead, repo: this.repo });
      const hash = result.status === 'missing' ? null : this.#keep(text); // a stale review can still hold a real finding
      if (result.status !== 'valid') return { type: 'refused', pr, packet_id, reason: result.status, report: hash, errors: result.errors };
      const { reviewer, model, modelVersion, findings } = result.report;
      return { type: 'recorded', pr, packet_id, report: hash, base, head, reviewer, model, model_version: modelVersion, reported: result.reported, outcome: result.outcome, gaps: result.gaps, warnings: result.warnings, findings: slim(findings) };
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

  /**
   * Records the owner's own decision about one commit. It never changes the independent result. Open findings must be
   * named one by one, so that nobody accepts a finding without seeing it.
   */
  decide({ actor, pr, decision, head, currentHead, findings = [], reference }) {
    requireThat(actor === this.owner, 'unauthorized', `"${actor}" may not do this; only ${this.owner} can`);
    requireThat(['accept', 'reject'].includes(decision), 'rejected', `unknown decision "${decision}"`);
    requireThat(/^https:\/\/\S+$/.test(reference ?? ''), 'rejected', 'a link to the owner\'s own statement is required');
    requireThat(sha.safeParse(head).success && head === currentHead, 'stale', `the pull request is at ${currentHead}`);
    this.#transact((events) => {
      const p = this.#pr(events, pr);
      const undecided = open(p.known).map((f) => f.id).sort();
      requireThat(decision === 'reject' || JSON.stringify([...findings].sort()) === JSON.stringify(undecided), 'open-findings',
        undecided.length ? `name exactly the open findings being accepted: ${undecided.join(', ')}` : 'there are no open findings to accept');
      const last = p.reviews.at(-1);
      return {
        type: 'decision', pr, actor, decision, head, reference, accepted_findings: decision === 'accept' ? undecided : [],
        independent_outcome: last?.head === head ? last.outcome : null, // null: nobody independent reviewed this commit
      };
    });
  }

  /** Everything known about a pull request. Pass the live head, otherwise staleness is `null` (not checked). */
  view(pr, { currentHead = null } = {}) {
    const { issue, packet, reviews, result, decision, corrections, known } = this.#pr(this.events(), pr);
    const last = reviews.at(-1) ?? null;
    const moved = (head) => (currentHead === null ? null : head !== currentHead);
    const undecided = open(known);
    let state;
    if (decision && !moved(decision.head) && (decision.head === packet.head || moved(packet.head))) state = decision.decision === 'accept' ? 'human-accepted' : 'human-rejected';
    else if (moved(packet.head)) state = 'stale';
    else if (result?.type === 'refused') state = 'review-refused';
    else if (!result) state = 'ready-for-review';
    else if (result.outcome !== 'pass' && undecided.length && corrections >= MAX_ITERATIONS) state = 'escalated';
    else state = `independent-${result.outcome}`;
    return {
      pr, issue, state,
      independent: last && { outcome: last.outcome, reported: last.reported, head: last.head, stale: moved(last.head), reviewer: last.reviewer, model: last.model, open: undecided.length, unverified_claims: last.gaps },
      human: decision && { decision: decision.decision, actor: decision.actor, head: decision.head, stale: moved(decision.head), independent_outcome_then: decision.independent_outcome, accepted_findings: decision.accepted_findings, reference: decision.reference },
      packet: { id: packet.packet_id, base: packet.base, head: packet.head, round: packet.round },
      refused: result?.type === 'refused' ? { reason: result.reason, errors: result.errors, report: result.report } : null,
      findings: known,
      corrections: { used: corrections, max: MAX_ITERATIONS },
    };
  }
}

/** The part of a view that may be posted publicly: no finding ids, claims, sources or review text. */
export function publicSummary({ pr, issue, state, independent, human, corrections, findings }) {
  return {
    pr, issue, state,
    independent_review: independent ? { outcome: independent.outcome, head: independent.head, stale: independent.stale } : 'none',
    human_decision: human ? { decision: human.decision, head: human.head, stale: human.stale } : 'none',
    findings: { open: open(findings).length, total: findings.length }, corrections, merge: 'human only',
  };
}
