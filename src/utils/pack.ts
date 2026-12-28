/**
 * Pack text for a product whose serving covers more than one day, such as a capsule for every tenth day.
 * Null for daily products: there servings equal days and the pages keep their own wording.
 * Never turns servings into a number of days, because a pack can expire before that.
 */
export function formatIntervalPack(servings: number, intervalDays: number | undefined, locale: 'de' | 'en'): string | null {
  if (!intervalDays || intervalDays <= 1) return null;
  return locale === 'de'
    ? `${servings} Portionen/Packung, eine alle ${intervalDays} Tage`
    : `${servings} servings/pack, one every ${intervalDays} days`;
}
