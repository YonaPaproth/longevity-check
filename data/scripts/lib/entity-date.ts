import { existsSync, readFileSync } from 'node:fs';

/**
 * `updatedAt` of a knowledge graph entity. The API documents it as a freshness date, so a
 * regeneration alone must not move it. Order: the date in the YAML, the date the entity already
 * has, and today only for a new entity.
 */
export function entityDate(path: string, recorded?: string | Date): string {
  const day = (value: string | Date) => (value instanceof Date ? value.toISOString() : String(value)).slice(0, 10);
  if (recorded) return day(recorded);
  const previous = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).updatedAt : undefined;
  return day(previous ?? new Date());
}
