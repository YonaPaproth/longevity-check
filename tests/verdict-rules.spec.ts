import { expect, test } from '@playwright/test';
import { autoVerdict } from '../src/utils/scoring';

test('methodology pages explain the evidence limit used by the scoring code', async ({ page }) => {
  // The limits stated on the pages. If the code changes, the text must change too.
  expect(autoVerdict(9, 5)).toBe('akzeptabel');
  expect(autoVerdict(9, 5.1)).toBe('empfehlenswert');
  expect(autoVerdict(9, 3)).toBe('akzeptabel');
  expect(autoVerdict(9, 2.9)).toBe('nicht-empfehlenswert');

  await page.goto('/methodik/');
  await expect(page.locator('main')).toContainText('höchstens 5 von 10 Punkten, lautet es höchstens „Akzeptabel“');
  await expect(page.locator('main')).toContainText('Bei weniger als 3 Punkten lautet es immer „Nicht empfehlenswert“');
  await page.goto('/en/methodology/');
  await expect(page.locator('main')).toContainText('scores 5 out of 10 or less, the verdict is “Acceptable” at most');
  await expect(page.locator('main')).toContainText('Below 3, it is always “Not recommended”');
});

test('English pages show an English legal notice with text', async ({ page }) => {
  for (const [url, text] of [
    ['/en/products/now-foods-melatonin-3mg/', 'Food supplements are not medicines'],
    ['/en/nutrient-check/', 'not medical diagnostics'],
  ]) {
    await page.goto(url);
    const notice = page.locator('aside', { hasText: 'Important notice' });
    await expect(notice, url).toContainText(text);
    await expect(page.getByText('Wichtiger Hinweis'), url).toHaveCount(0);
  }
});
