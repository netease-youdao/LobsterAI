/**
 * DSH-aligned fork title increment helpers.
 * Matches `@deepseek-ai/dsh-api-session-controller` (`increasedForkTitle` /
 * `incrementedTitle`): appends ` (1)` to an unnumbered title, or increments a
 * trailing half-width `(N)` / full-width `（N）` number until unused.
 */

const HALF_WIDTH_SUFFIX_RE = /^(.*?)\((\d+)\)$/u;
const FULL_WIDTH_SUFFIX_RE = /^(.*?)（(\d+)）$/u;

export function incrementForkTitle(title: string): string {
  const halfWidth = HALF_WIDTH_SUFFIX_RE.exec(title);
  if (halfWidth?.[1] !== undefined && halfWidth[2] !== undefined) {
    return `${halfWidth[1]}(${BigInt(halfWidth[2]) + 1n})`;
  }
  const fullWidth = FULL_WIDTH_SUFFIX_RE.exec(title);
  if (fullWidth?.[1] !== undefined && fullWidth[2] !== undefined) {
    return `${fullWidth[1]}（${BigInt(fullWidth[2]) + 1n}）`;
  }
  return title ? `${title} (1)` : '(1)';
}

export function buildIncreasedForkTitle(
  sourceTitle: string,
  takenTitles: ReadonlySet<string>,
): string {
  const base = sourceTitle.trim();
  let candidate = incrementForkTitle(base);
  while (takenTitles.has(candidate)) {
    candidate = incrementForkTitle(candidate);
  }
  return candidate;
}
