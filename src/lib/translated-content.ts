import { getCollection } from 'astro:content';
import type { PairedContent } from './hreflang';

const ENGLISH = { ingredients: 'enIngredients', products: 'enProducts', researchReview: 'enResearchReview' } as const;

const cache = new Map<PairedContent, Promise<Set<string>>>();

async function loadTranslatedSlugs(content: PairedContent): Promise<Set<string>> {
  const [de, en] = await Promise.all([getCollection(content), getCollection(ENGLISH[content])]);
  const german = new Set(de.map((entry) => entry.data.slug));
  return new Set(en.map((entry) => entry.data.slug).filter((slug) => german.has(slug)));
}

/** True if a dossier slug is published in both languages. */
export async function isTranslated(content: PairedContent, slug: string): Promise<boolean> {
  // Cached for the build only: in dev, content can change between requests.
  let slugs = import.meta.env.DEV ? undefined : cache.get(content);
  if (!slugs) cache.set(content, (slugs = loadTranslatedSlugs(content)));
  return (await slugs).has(slug);
}
