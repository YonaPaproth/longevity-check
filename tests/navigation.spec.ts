import { expect, test, type Page } from '@playwright/test';

const pages = [
  { path: '/en/methodology/', checksHref: '/en/nutrient-check/', toolsHref: '/en/graph/' },
  { path: '/methodik/', checksHref: '/ernaehrungs-check/', toolsHref: '/graph/' },
];

function dropdown(page: Page, label: string) {
  const root = page.locator('[data-nav-dropdown]').filter({ has: page.getByRole('button', { name: label }) });
  return { button: root.getByRole('button'), panel: root.locator('> div') };
}

test.describe('navigation dropdowns on a tablet', () => {
  test.use({ viewport: { width: 810, height: 1080 }, hasTouch: true, isMobile: true });

  for (const { path, checksHref, toolsHref } of pages) {
    test(`${path} opens, switches and closes menus by tap`, async ({ page }) => {
      await page.goto(path);
      const checks = dropdown(page, 'Checks');
      const tools = dropdown(page, 'Tools');
      await expect(tools.panel).toBeHidden();

      await checks.button.tap();
      await expect(checks.panel.locator(`a[href="${checksHref}"]`)).toBeVisible();
      await expect(checks.button).toHaveAttribute('aria-expanded', 'true');

      await tools.button.tap();
      await expect(tools.panel).toBeVisible();
      await expect(checks.panel).toBeHidden();

      await tools.button.tap();
      await expect(tools.panel).toBeHidden();
      await expect(tools.button).toHaveAttribute('aria-expanded', 'false');

      await tools.button.tap();
      await page.locator('main h1').first().tap();
      await expect(tools.panel).toBeHidden();

      await tools.button.tap();
      await tools.panel.locator(`a[href="${toolsHref}"]`).tap();
      await expect(page).toHaveURL(new RegExp(`${toolsHref}$`));
    });
  }
});

test.describe('navigation dropdowns on a laptop', () => {
  test.use({ viewport: { width: 1366, height: 768 } });

  test('open on hover, and stay open after a click', async ({ page }) => {
    await page.goto('/en/methodology/');
    const { button, panel } = dropdown(page, 'Tools');
    const heading = page.locator('main h1').first();

    await button.hover();
    await expect(panel).toBeVisible();
    await panel.locator('a').first().hover();
    await expect(panel).toBeVisible();
    await heading.hover();
    await expect(panel).toBeHidden();

    await button.click();
    await heading.hover();
    await expect(panel).toBeVisible();
    await heading.click();
    await expect(panel).toBeHidden();
  });

  test('work by keyboard', async ({ page }) => {
    await page.goto('/en/methodology/');
    const { button, panel } = dropdown(page, 'Tools');

    await button.focus();
    await page.keyboard.press('Enter');
    await expect(panel).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(panel.locator('a').first()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(button).toBeFocused();

    await page.keyboard.press('Enter');
    await expect(panel).toBeVisible();
    await page.keyboard.press('Shift+Tab');
    await expect(panel).toBeHidden();
  });
});

for (const { path, link } of [
  { path: '/', link: '/evidenzpruefung/' },
  { path: '/en/', link: '/en/evidence-review/' },
]) {
  test(`${path} links the evidence page in the menu, and the menu fits narrow and wide screens`, async ({ page }) => {
    for (const width of [768, 1024, 1366]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(path);
      const nav = page.locator('header nav');
      await expect(nav.locator(`a[href="${link}"]`)).toBeVisible();
      const fits = await page.locator('header').evaluate((header) => {
        const items = [...header.querySelectorAll('nav > *')].map((item) => item.getBoundingClientRect());
        const logo = header.querySelector('a')!.getBoundingClientRect();
        return items[0].left > logo.right && items.at(-1)!.right <= window.innerWidth && items.every((item) => item.height < 34);
      });
      expect(fits, `width ${width}`).toBe(true);
    }
    await page.setViewportSize({ width: 375, height: 812 });
    await page.locator('#menu-btn').click();
    await expect(page.locator(`#mobile-menu a[href="${link}"]`)).toBeVisible();
  });
}
