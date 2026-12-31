import { expect, test } from '@playwright/test';
import { autoVerdict } from '../src/utils/scoring';

const PAGES = [
  {
    path: '/evidenzpruefung/', other: '/en/evidence-review/', lang: 'de', heading: 'So finden und prüfen wir Evidenz',
    scope: 'Noch nicht alle Aussagen haben den vollständigen Prozess durchlaufen.', testing: /In Erprobung|in Erprobung/,
    from: ['/', '/transparenz/', '/methodik/', '/wirkstoffe/magnesium/', '/produkte/now-foods-melatonin-3mg/'],
  },
  {
    path: '/en/evidence-review/', other: '/evidenzpruefung/', lang: 'en', heading: 'How we find and check evidence',
    scope: 'Not every statement has completed the full process.', testing: /being tested/i,
    from: ['/en/', '/en/transparency/', '/en/methodology/', '/en/ingredients/magnesium/', '/en/products/now-foods-melatonin-3mg/'],
  },
];

for (const { path, other, lang, heading, scope, testing, from } of PAGES) {
  test(`${path} states scope and status, fits the screen and links its translation`, async ({ page }) => {
    await page.goto(path);
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
    await expect(page.getByText(scope)).toBeVisible();
    await expect(page.locator(`link[rel="alternate"][hreflang="${lang === 'de' ? 'en' : 'de'}"]`)).toHaveAttribute('href', new RegExp(`${other}$`));

    const steps = page.locator('[data-assurance-steps] > li');
    await expect(steps).toHaveCount(6);
    // Steps 3 to 6 are not fully in use. Change this only together with the practice it describes.
    for (const i of [2, 3, 4, 5]) await expect(steps.nth(i)).toContainText(testing);

    // One drawing fits the screen size; its dashed outlines match the steps that are not fully in use.
    const drawing = page.locator('[data-assurance-flow] svg:visible');
    await expect(drawing).toHaveCount(1);
    await expect(drawing.locator('rect[stroke-dasharray]')).toHaveCount(4);

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test(`${path} is linked from home, transparency, methodology, dossier and product pages`, async ({ page }) => {
    for (const source of from) {
      await page.goto(source);
      await expect(page.locator(`main a[href="${path}"]`).first(), source).toBeVisible();
    }
  });
}

test('the note on dossier and product pages states general scope and is no review label', async ({ page }) => {
  for (const [url, scope] of [
    ['/wirkstoffe/magnesium/', 'Noch nicht alle Aussagen'],
    ['/en/products/now-foods-melatonin-3mg/', 'Not every statement'],
  ]) {
    await page.goto(url);
    const note = page.locator('[data-evidence-assurance]');
    await expect(note).toHaveCount(1);
    await expect(note).toContainText(scope);
    await expect(note).not.toContainText(/certified|validated|zertifiziert|validiert|review completed|Prüfung erfolgt/i);
  }
});

test('the English methodology page shows the verdict limits of the scoring code', async ({ page }) => {
  await page.goto('/en/methodology/');
  const main = await page.locator('main').innerText();
  const limits = [...main.matchAll(/(\d\.\d)\s*–\s*6\.9/g)].map((m) => Number(m[1]));
  expect(limits.length).toBeGreaterThanOrEqual(2);
  for (const limit of limits) {
    expect(autoVerdict(limit)).toBe('akzeptabel');
    expect(autoVerdict(limit - 0.1)).toBe('nicht-empfehlenswert');
  }
});

test('evidence and transparency pages say that products are not tested by us', async ({ page }) => {
  for (const [url, text] of [
    ['/evidenzpruefung/', 'Wir testen keine Produkte selbst.'],
    ['/transparenz/', 'Wir testen keine Produkte selbst.'],
    ['/en/evidence-review/', 'We do not test physical products ourselves.'],
    ['/en/transparency/', 'We do not test physical products ourselves.'],
  ]) {
    await page.goto(url);
    await expect(page.getByText(text), url).toBeVisible();
  }
});
