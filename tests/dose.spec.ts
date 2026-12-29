import { test, expect } from '@playwright/test';

// The amount a visitor reads: right unit, and vitamin D3 named on combination products.
const PAGES: [string, string][] = [
  ['/produkte/fairvital-vitamin-d3-k2/', '250 µg Vitamin D3'],
  ['/en/products/fairvital-vitamin-d3-k2/', '250 µg vitamin D3'],
  ['/produkte/sports-research-d3-k2-5000/', '125 µg Vitamin D3'],
  ['/en/products/sports-research-d3-k2-5000/', '125 µg vitamin D3'],
  ['/produkte/thorne-iodine-selenium/', '225 µg Jod'],
  ['/en/products/thorne-iodine-selenium/', '225 µg iodine'],
  ['/wirkstoffe/vitamin-d3-k2/', 'Studiendosis: 25 µg Vitamin D3'],
  ['/en/ingredients/vitamin-d3-k2/', 'Study dose: 25 µg vitamin D3'],
];

for (const [path, text] of PAGES) {
  test(`${path} shows "${text}"`, async ({ page }) => {
    await page.goto(path);
    const main = page.locator('main');
    await expect(main.getByText(text).first()).toBeVisible();
    await expect(main).not.toContainText(/\b(?:25|50|125|225) mg\b/);
  });
}

// Fairvital's 10,000 IU capsule is for every tenth day. A visitor must see that wherever the pack size is shown.
const INTERVAL: [string, RegExp][] = [
  ['/produkte/fairvital-vitamin-d3-k2/', /90\s*Portionen\/Packung, eine alle 10 Tage/],
  ['/en/products/fairvital-vitamin-d3-k2/', /Servings\/pack, one every 10 days\s*90/],
  ['/wirkstoffe/vitamin-d3-k2/', /90 Portionen\/Packung, eine alle 10 Tage/],
  ['/en/ingredients/vitamin-d3-k2/', /90 servings\/pack, one every 10 days/],
];

for (const [path, text] of INTERVAL) {
  test(`${path} shows the ten-day interval`, async ({ page }) => {
    await page.goto(path);
    const main = page.locator('main');
    // Other products on the page do have 90-day packs, so look only at Fairvital's own text.
    const isProduct = path.includes('/pro');
    const own = isProduct ? main.locator('section, div').filter({ hasText: text }).last() : main.locator('a[href*="fairvital-vitamin-d3-k2"]').first();
    await expect(own).toContainText(text);
    await expect(own).not.toContainText(/\b90 (?:Tage|days)|\b900\b/);
    if (isProduct) {
      const price = main.getByText(/\/ Packung \(/);
      if (path.startsWith('/produkte')) await expect(price.first()).toHaveText('/ Packung (90 Portionen, eine alle 10 Tage)');
      await expect(main.getByText(/Nicht täglich einnehmen|Do not take it daily/).first()).toBeVisible();
    }
  });
}
