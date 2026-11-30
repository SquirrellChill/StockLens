/**
 * Returns a human-readable problem if `wanted` units of `product` cannot be sold
 * (given `alreadyDrafted` units already in today's draft), otherwise ''.
 * Expired batches are not sold, so they don't count as available (the server enforces the same).
 */
export function stockProblem(product, wanted, alreadyDrafted = 0) {
  const stock = Number(product.quantity) || 0
  const sellable = Number(product.available_quantity ?? stock)
  if (stock <= 0) return `“${product.name}” is out of stock.`
  if (sellable <= 0) return `All ${stock} “${product.name}” in stock have expired. Write them off on the Expiration page.`
  const available = sellable - alreadyDrafted
  const expiredNote = sellable < stock ? ` (${stock - sellable} expired, not for sale)` : ''
  if (available <= 0) return `All ${sellable} sellable “${product.name}” are already in today’s sales.`
  if (wanted > available) return `Only ${available} “${product.name}” left${alreadyDrafted ? ' to add' : ''}${expiredNote} — you asked for ${wanted}.`
  return ''
}
