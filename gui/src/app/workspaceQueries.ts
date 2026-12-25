// The server answers for so many at once, and takes no address over 16 KB: long names go in more requests.
const MOST_IDS = 100;
const MOST_CHARACTERS = 8_000;

/** The query of each request that asks about these workspaces. */
export function workspaceQueries(ids: readonly string[]): string[] {
  const queries: string[] = [];
  let query = '';
  let count = 0;
  for (const id of ids) {
    const next = String(new URLSearchParams({ workspace: id }));
    if (count === MOST_IDS || (count > 0 && query.length + next.length >= MOST_CHARACTERS)) {
      queries.push(query);
      query = '';
      count = 0;
    }
    query += (count ? '&' : '') + next;
    count += 1;
  }
  return count ? [...queries, query] : queries;
}
