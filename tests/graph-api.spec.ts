import { test, expect } from '@playwright/test';
import { z } from 'zod';
import { STUDY_TIERS } from '../src/lib/study-types';

const edge = z.strictObject({
  source: z.string(), target: z.string(), relation: z.string(), confidence: z.number().min(0).max(1),
  // Optional on purpose: absent means that no source, or no study type, is recorded.
  relationSource: z.string().min(1).optional(),
  evidenceLevel: z.enum(STUDY_TIERS.map((tier) => tier.key) as [string, ...string[]]).optional(),
});

for (const [path, page_] of [['/data/graph.json', '/graph/'], ['/data/graph.en.json', '/en/graph/']]) {
  test(`${path} matches the edge contract`, async ({ request }) => {
    const { edges } = await (await request.get(path)).json();
    z.array(edge).parse(edges);
    expect(edges.some((e: { relationSource?: string }) => e.relationSource === 'expert-review')).toBe(false);
    expect(edges.some((e: { relationSource?: string }) => e.relationSource === undefined)).toBe(true);
  });

  test(`${page_} explains unsourced connections and offers every category`, async ({ page }) => {
    await page.goto(page_);
    await expect(page.getByText(page_.startsWith('/en') ? 'Dashed: no source recorded.' : 'Gestrichelt: keine Quelle hinterlegt.')).toBeVisible();
    for (const tier of STUDY_TIERS) {
      await expect(page.locator(`#ks-evidence-filters [data-evidence="${tier.key}"]`)).toHaveText(page_.startsWith('/en') ? tier.en : tier.de);
    }
  });
}
