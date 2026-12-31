// Portal routes can carry their query after the hash or on the URL itself.
export function appendLoginParams(baseUrl: string, params: Record<string, string>): string {
  const parsed = new URL(baseUrl);

  if (parsed.hash) {
    const hash = parsed.hash.slice(1);
    const queryStart = hash.indexOf('?');
    const hashPath = queryStart >= 0 ? hash.slice(0, queryStart) : hash;
    const hashQuery = queryStart >= 0 ? hash.slice(queryStart + 1) : '';
    const hashParams = new URLSearchParams(hashQuery);
    Object.entries(params).forEach(([key, value]) => {
      hashParams.set(key, value);
    });
    const nextQuery = hashParams.toString();
    parsed.hash = nextQuery ? `${hashPath}?${nextQuery}` : hashPath;
    return parsed.toString();
  }

  Object.entries(params).forEach(([key, value]) => {
    parsed.searchParams.set(key, value);
  });
  return parsed.toString();
}
