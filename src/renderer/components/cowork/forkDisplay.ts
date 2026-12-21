export interface SplitForkTitle {
  baseTitle: string;
  forkSuffix: string | null;
}

const TRAILING_FORK_NUMBER_SUFFIX_RE = /^(.*?)(\s*)(\(\d+\)|（\d+）)$/u;

export function isForkedSession(parentSessionId?: string | null): boolean {
  return Boolean(parentSessionId?.trim());
}

/**
 * Split a trailing numbered fork suffix (such as ` (1)` or `（2）`) so UI
 * containers can truncate long titles while keeping the fork index visible.
 */
export function splitForkTitleSuffix(
  title: string,
  isForked = true,
): SplitForkTitle {
  if (!isForked) {
    return { baseTitle: title, forkSuffix: null };
  }
  const match = TRAILING_FORK_NUMBER_SUFFIX_RE.exec(title);
  if (!match?.[1] || !match[3] || !match[1].trim()) {
    return { baseTitle: title, forkSuffix: null };
  }
  const leadingSpace = match[2] ? ' ' : '';
  return {
    baseTitle: match[1],
    forkSuffix: `${leadingSpace}${match[3]}`,
  };
}
