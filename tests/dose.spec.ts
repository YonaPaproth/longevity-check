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
