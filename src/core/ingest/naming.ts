/**
 * Naming rules per SPEC §4:
 * - filename stem = frame name, sanitized (filesystem-unsafe chars removed)
 * - de-duplicated with numeric suffixes on collision
 * - subfolder paths become name prefixes (`enemies/slime_0`)
 *
 * Pure string logic — unit-testable without any DOM.
 */

/** Characters that are unsafe on common filesystems / in URLs. */
// Stripping control characters (\u0000–\u001F) from names is the point of
// sanitizeName, so the control-char regex is intentional here.
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARS = /[<>:"/\\|?*\u0000-\u001F]/g;

/** Replacements used for control characters (kept deterministic). */
const CONTROL_CHAR_REPLACEMENT = '_';

/** Fallback name when sanitization would produce an empty string. */
const EMPTY_NAME_FALLBACK = 'sprite';

/** Separator between folder-prefix segments in a frame name. */
export const NAME_PATH_SEPARATOR = '/';

/** Strip the file extension from a base file name. */
export function fileStem(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot > 0 ? fileName.slice(0, dot) : fileName;
}

/** File extension (lowercased, no dot) or empty string. */
export function fileExtension(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot >= 0 ? fileName.slice(dot + 1).toLowerCase() : '';
}

/**
 * Sanitize a single path segment: replace filesystem-unsafe characters,
 * trim leading/trailing whitespace and dots, fall back when empty.
 */
export function sanitizeName(raw: string): string {
  const cleaned = raw
    .replace(UNSAFE_CHARS, CONTROL_CHAR_REPLACEMENT)
    .replace(/^[\s.]+/, '')
    .replace(/[\s.]+$/, '');
  return cleaned.length > 0 ? cleaned : EMPTY_NAME_FALLBACK;
}

/** Split a relative path into sanitized directory segments (no file name). */
export function directorySegments(relativePath: string): string[] {
  const segments = relativePath
    .split(NAME_PATH_SEPARATOR)
    .filter((part) => part.length > 0 && part !== '.');
  // The last segment is the file name itself; only keep directory parts.
  return segments.slice(0, -1).map(sanitizeName);
}

/**
 * Build the pre-dedupe frame name for one file: sanitized folder prefix
 * (if any) + sanitized filename stem.
 *
 * `fileName` is authoritative for the stem; `relativePath` (when present)
 * supplies the folder prefix.
 */
export function buildFrameName(fileName: string, relativePath?: string): string {
  const stem = sanitizeName(fileStem(fileName));
  if (!relativePath) return stem;
  const dirs = directorySegments(relativePath);
  return dirs.length > 0 ? `${dirs.join(NAME_PATH_SEPARATOR)}${NAME_PATH_SEPARATOR}${stem}` : stem;
}

/**
 * Assigns unique frame names from base names, in insertion order.
 * Collisions get numeric suffixes: `hero`, `hero-1`, `hero-2`, …
 * Case-sensitive; deterministic for a given input order.
 */
export class NameRegistry {
  #used = new Map<string, number>();

  /**
   * Allocate a unique name for `base`, appending a numeric suffix on
   * collision: `hero`, `hero-1`, `hero-2`, … Generated names are registered
   * too, so a literal `hero-1` file can never shadow a generated suffix.
   */
  allocate(base: string): string {
    const taken = this.#used.get(base);
    if (taken === undefined) {
      this.#used.set(base, 0);
      return base;
    }
    let n = taken + 1;
    while (this.#used.has(`${base}-${n}`)) n += 1;
    const candidate = `${base}-${n}`;
    this.#used.set(base, n);
    this.#used.set(candidate, 0);
    return candidate;
  }

  /** Number of names allocated so far. */
  get size(): number {
    return this.#used.size;
  }
}