/** Same idea as the backend's name_key: ignore capitals, spaces and punctuation. Letters, digits and marks of any script (Khmer too) are kept. */
export const nameKey = (text) =>
  String(text || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, '')

/**
 * Existing products that match what the owner has typed so far (by name or alternative name).
 * Names that start with the text come first, then the shorter names. At most `limit` are returned.
 */
export function suggestProducts(products, typed, limit = 5) {
  const q = nameKey(typed)
  if (!q) return []
  const rank = (p) => {
    const keys = [p.name, ...(p.alternative_names || [])].map(nameKey)
    if (keys.some((k) => k === q)) return 0
    if (keys.some((k) => k.startsWith(q))) return 1
    if (keys.some((k) => k.includes(q))) return 2
    return -1
  }
  return (products || [])
    .map((p) => ({ p, r: rank(p) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || a.p.name.length - b.p.name.length)
    .slice(0, limit)
    .map((x) => x.p)
}