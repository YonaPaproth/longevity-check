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
