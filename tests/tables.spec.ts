import { expect, test } from '@playwright/test';

// The Hyaluronic acid and B12 dossiers have the widest Markdown tables.
for (const path of [
  '/wirkstoffe/vitamin-b12/',
  '/en/ingredients/vitamin-b12/',
  '/wirkstoffe/hyaluronsaeure/',
]) {
  test(`Markdown tables render and fit the page: ${path}`, async ({ page }) => {
    await page.goto(path);
    await expect(page.locator('.prose table').first()).toBeVisible();
    // Unparsed Markdown tables leave their delimiter row in the text.
    await expect(page.locator('.prose').first()).not.toContainText('|---');
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
}
