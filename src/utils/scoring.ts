type Ratings = {
  evidenceForIngredient: { score: number };
  valueForMoney:         { score: number };
  productQuality:        { score: number };
  labelHonesty:          { score: number };
  thirdPartyTesting:     { score: number };
};

// Weights: quality + honesty more important; value for money reduced
// Updated 2026-07-16 (was: evidence 10, value 30, quality 25, honesty 20, testing 15)
export const WEIGHTS = {
  evidenceForIngredient: 0.15,
  valueForMoney:         0.15,
  productQuality:        0.30,
  labelHonesty:          0.25,
  thirdPartyTesting:     0.15,
};

export function compositeScore(ratings: Ratings): number {
  return (
    ratings.evidenceForIngredient.score * WEIGHTS.evidenceForIngredient +
    ratings.valueForMoney.score         * WEIGHTS.valueForMoney +
    ratings.productQuality.score        * WEIGHTS.productQuality +
    ratings.labelHonesty.score          * WEIGHTS.labelHonesty +
    ratings.thirdPartyTesting.score     * WEIGHTS.thirdPartyTesting
  );
}

// Verdict is auto-computed from score — not set manually in YAMLs
// Thresholds: ≥7.0 empfehlenswert | 5.5–6.9 akzeptabel | <5.5 nicht-empfehlenswert
// Evidence cap (2026-07-24): prevents high-quality products with weak ingredient
// evidence from being rated "empfehlenswert" (e.g., lithium with evidence score 5).
// Safety cap (2026-12-31): a documented EU rule, an unconfirmed EU authorisation, an upper intake level or official advice against it limits the
// verdict, whatever the score. The cap can only lower a verdict, never raise it.
export type Verdict = 'empfehlenswert' | 'akzeptabel' | 'nicht-empfehlenswert';
export const SAFETY_CAPS = {
  /** An EU safety rule bans or limits what the daily serving contains. Not a finding that a pack is illegal. */
  'eu-rule': 'nicht-empfehlenswert',
  /** An EU rule requires an authorisation, and we could not confirm that it covers this product. */
  'eu-unconfirmed': 'nicht-empfehlenswert',
  /** The full daily serving alone reaches or exceeds an upper intake level (UL) or an EFSA acceptable daily intake (ADI, 70 kg adult). */
  'upper-level': 'akzeptabel',
  /** An official authority advises against supplements with this ingredient in general. */
  'official-advice': 'akzeptabel',
} as const satisfies Record<string, Verdict>;
export type SafetyRule = keyof typeof SAFETY_CAPS;

const ORDER: Verdict[] = ['nicht-empfehlenswert', 'akzeptabel', 'empfehlenswert'];

export function autoVerdict(score: number, evidenceScore?: number, safetyRule?: SafetyRule): Verdict {
  const verdict = scoreVerdict(score, evidenceScore);
  if (safetyRule === undefined) return verdict;
  const cap = SAFETY_CAPS[safetyRule];
  if (!cap) throw new Error(`Unknown safety rule: ${safetyRule}`);
  return ORDER[Math.min(ORDER.indexOf(verdict), ORDER.indexOf(cap))];
}

function scoreVerdict(score: number, evidenceScore?: number): Verdict {
  if (evidenceScore !== undefined) {
    if (evidenceScore < 3) return 'nicht-empfehlenswert';
    if (evidenceScore <= 5) return score >= 5.5 ? 'akzeptabel' : 'nicht-empfehlenswert';
  }
  if (score >= 7.0) return 'empfehlenswert';
  if (score >= 5.5) return 'akzeptabel';
  return 'nicht-empfehlenswert';
}
