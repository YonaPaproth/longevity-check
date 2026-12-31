/**
 * Dose text from a value stored in mg. Amounts below 1 mg are shown in µg.
 * Returns null when no dose is recorded (missing or 0), so pages never print "0 mg".
 */
export function formatDose(mg: number | null | undefined, locale: 'de' | 'en' = 'de'): string | null {
  if (!mg || mg <= 0) return null;
  const [value, unit] = mg < 1 ? [mg * 1000, 'µg'] : [mg, 'mg'];
  const text = value.toLocaleString(locale === 'de' ? 'de-DE' : 'en-GB', { useGrouping: false, maximumFractionDigits: 3 });
  return `${text} ${unit}`;
}

/**
 * What a recorded amount refers to, where the page title does not make that clear.
 * D3+K2 products store one number: the vitamin D3 amount. Products are matched first,
 * then their main ingredient.
 */
const DOSE_SUBJECT: Record<string, { de: string; en: string }> = {
  'now-foods-folate-800': { de: 'Folat-Äquivalente (DFE)', en: 'folate equivalents (DFE)' },
  'now-foods-egcg-400': { de: 'EGCg', en: 'EGCg' },
  'vitamin-d3-k2': { de: 'Vitamin D3', en: 'vitamin D3' },
  jod: { de: 'Jod', en: 'iodine' },
};

/** Dose text that names its substance, such as "50 µg Vitamin D3". Null when no dose is recorded. */
export function formatLabelledDose(
  mg: number | null | undefined, locale: 'de' | 'en', ingredient: string, product?: string,
): string | null {
  const dose = formatDose(mg, locale);
  const subject = DOSE_SUBJECT[product ?? ''] ?? DOSE_SUBJECT[ingredient];
  return dose && subject ? `${dose} ${subject[locale]}` : dose;
}
