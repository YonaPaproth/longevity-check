// Portable repository root for validation and audit scripts.
// The root is derived from this file's location, never from a developer machine path or the caller's cwd.
// Tests and fixtures can override it with `--root <dir>`.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Value of `--name <value>` in argv, or undefined. */
export function optionValue(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length && !argv[i + 1].startsWith('--') ? argv[i + 1] : undefined;
}

/** Repository root, honouring `--root <dir>`. */
export function resolveRoot(argv = process.argv.slice(2)) {
  const override = optionValue(argv, '--root');
  return override ? path.resolve(override) : repoRoot;
}
