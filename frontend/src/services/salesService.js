import { api, ApiError, USE_MOCK } from './api'
import { uid, userRead, userWrite } from './mockDb'
import { allocateFefo } from '../utils/expiry'
import { mockEnsureBatches as ensureBatches } from './productService'

/*
 * A "draft" is the list of items the owner is recording today. Stock only
 * changes when the draft is confirmed.
 * Draft item: { product_id, name, quantity, unit_price }
 */

export const salesService = {
  getDraft() {
    return userRead('sales-draft')
  },

  saveDraft(items) {
    userWrite('sales-draft', items)
  },

  addToDraft(product, quantity = 1) {
    const draft = salesService.getDraft()
    const qty = Math.max(1, Math.floor(Number(quantity) || 1))
    const existing = draft.find((i) => String(i.product_id) === String(product.id))
    if (existing) existing.quantity += qty
    else draft.push({ product_id: product.id, name: product.name, quantity: qty, unit_price: Number(product.unit_price) })
    salesService.saveDraft(draft)
    return draft
  },

  clearDraft() {
    salesService.saveDraft([])
  },

  /** Validates against current stock, deducts it and records the sale. */
  async confirm(items) {
    if (!items.length) throw new ApiError('Add at least one item before confirming.')
    if (!USE_MOCK) {
      const res = await api.post(`/api/sales?tz_offset=${new Date().getTimezoneOffset()}`, { items })
      salesService.clearDraft()
      return res
    }
    const products = userRead('products')
    const wanted = {}
    for (const item of items) wanted[item.product_id] = (wanted[item.product_id] || 0) + item.quantity
    const plans = {}
    for (const [pid, qty] of Object.entries(wanted)) {
      const p = products.find((x) => String(x.id) === String(pid))
      if (!p) throw new ApiError(`“${items.find((i) => String(i.product_id) === pid)?.name}” no longer exists in your inventory.`)
      ensureBatches(p)
      try { plans[pid] = allocateFefo(p.batches, qty) } catch (e) {
        if (e.expired && qty <= e.sellable + e.expired) throw new ApiError(`Only ${e.sellable} unexpired “${p.name}” can be sold. ${e.expired} more are expired: write them off on the Expiration page, or sell fewer.`)
        throw new ApiError(`Not enough stock for “${p.name}” (only ${e.sellable ?? p.quantity} left).`)
      }
    }
    // FEFO: take from the batches that expire first.
    const taken = {}
    for (const [pid, plan] of Object.entries(plans)) {
      const p = products.find((x) => String(x.id) === String(pid))
      taken[pid] = plan.map(({ batch, take }) => {
        batch.quantity_remaining -= take
        return { batch_code: batch.batch_code, expiration_date: batch.expiration_date || '', quantity: take }
      })
      p.quantity = p.batches.reduce((s, b) => s + b.quantity_remaining, 0)
    }
    const sale = {
      id: uid(),
      date: new Date().toISOString(),
      items: items.map((i) => ({ ...i, batches: taken[i.product_id] || [] })),
      total: items.reduce((sum, i) => sum + i.quantity * i.unit_price, 0),
    }
    userWrite('products', products)
    userWrite('sales', [sale, ...userRead('sales')])
    salesService.clearDraft()
    return sale
  },

  async list() {
    if (!USE_MOCK) {
      const d = await api.get('/api/sales')
      return Array.isArray(d) ? d : d?.items || []
    }
    return userRead('sales')
  },
}
