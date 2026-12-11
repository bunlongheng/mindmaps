// The home search box matches a map by its name, or by any topic inside it. Topic
// matches come from the server (`GET /api/mindmaps?search=`) as map id -> first
// matching topic title, which the card shows under its name.

/** Maps whose name holds the query, plus any map the server found a topic in. */
export function filterBySearch<T extends { id: string; name: string }>(
  maps: T[], query: string, topicHits: Map<string, string>,
): T[] {
  const q = query.trim().toLowerCase()
  if (!q) return maps
  return maps.filter(d => d.name.toLowerCase().includes(q) || topicHits.has(d.id))
}

/** ILIKE pattern for a plain substring: %, _ and \ in the query match themselves. */
export function likePattern(query: string): string {
  return `%${query.trim().replace(/[\\%_]/g, '\\$&')}%`
}
