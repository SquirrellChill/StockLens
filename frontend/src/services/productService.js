import { api, ApiError, USE_MOCK } from './api'
import { uid, userRead, userWrite } from './mockDb'
import { DEFAULT_ALERT_DAYS, enrichProduct, flattenBatches } from '../utils/expiry'

/** The browser's UTC offset, so "today" means the shop's today (same as the dashboard). */
export const tz = () => `tz_offset=${new Date().getTimezoneOffset()}`

const setMockImage = (id, image_url) => {
  const list = userRead('products')
  const p = list.find((x) => String(x.id) === String(id))
  if (!p) throw new ApiError('Product not found.', 404)
  if (image_url) p.image_url = image_url; else delete p.image_url
  userWrite('products', list)
  return enrichProduct(p)
}

const alertDays = (v) => (v === '' || v == null ? null : Number(v))
const names = (p) => (p.alternative_names || []).map((n) => String(n).trim()).filter(Boolean)

/** Product details only. Stock and expiry belong to batches. */
const cleanDetails = (p) => ({
  name: String(p.name).trim(),
  unit_price: Number(p.unit_price),
  alternative_names: names(p),
  expiration_alert_days: alertDays(p.expiration_alert_days),
})

const cleanBatch = (b) => ({
  quantity: Number(b.quantity),
  expiration_date: b.expiration_date || '',
  batch_code: String(b.batch_code || '').trim() || null,
  notes: String(b.notes || '').trim() || null,
})

// ---- demo mode: products live in localStorage with their batches inside ----
const readRaw = () => userRead('products')
const findRaw = (list, id) => {
  const p = list.find((x) => String(x.id) === String(id))
  if (!p) throw new ApiError('Product not found.', 404)
  return p
}
/** Gives a legacy product (stock but no batch list yet) its batch so it can be edited. */
const ensureBatches = (p) => {
  if (!p.batches) {
    p.batches = Number(p.quantity) > 0
      ? [{ id: uid(), batch_code: 'EXISTING', quantity_received: p.quantity, quantity_remaining: p.quantity, expiration_date: p.expiration_date || '', received_at: new Date().toISOString(), source: 'migration', notes: '' }]
      : []
  }
  delete p.expiration_date
  return p
}
export const mockEnsureBatches = ensureBatches
const sync = (p) => { p.quantity = p.batches.reduce((s, b) => s + b.quantity_remaining, 0); return p }

/** Adds a batch to a raw demo product. Exported for the demo invoice flow. */
export function mockAddBatch(p, { quantity, expiration_date, batch_code, notes, source = 'manual', unit_cost = null }) {
  ensureBatches(p)
  const code = batch_code || `${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${String(p.batches.length + 1).padStart(2, '0')}`
  p.batches.push({ id: uid(), batch_code: code, quantity_received: quantity, quantity_remaining: quantity, unit_cost, expiration_date: expiration_date || '', received_at: new Date().toISOString(), source, notes: notes || '' })
  return sync(p)
}

export const productService = {
  async list() {
    if (!USE_MOCK) {
      const d = await api.get(`/api/products?${tz()}`)
      return Array.isArray(d) ? d : d?.items || []
    }
    return readRaw().map((p) => enrichProduct(p))
  },

  async get(id) {
    if (!USE_MOCK) return api.get(`/api/products/${id}?${tz()}`)
    return enrichProduct(findRaw(readRaw(), id))
  },

  /** The system default warning window (what a product uses when the owner sets none). */
  async config() {
    if (!USE_MOCK) {
      try { return await api.get('/api/batches/config') } catch { /* fall through to the built-in default */ }
    }
    return { default_alert_days: DEFAULT_ALERT_DAYS }
  },

  /** New product. quantity + expiration_date become its first batch. */
  async create(data) {
    const body = { ...cleanDetails(data), quantity: Number(data.quantity), expiration_date: data.expiration_date || '', batch_code: String(data.batch_code || '').trim() || null }
    if (!USE_MOCK) return api.post(`/api/products?${tz()}`, body)
    const list = readRaw()
    const taken = new Set(list.flatMap((p) => [p.name, ...(p.alternative_names || [])]).map((n) => n.toLowerCase()))
    const clash = [body.name, ...body.alternative_names].find((n) => taken.has(n.toLowerCase()))
    if (clash) throw new ApiError(`You already have a product called “${clash}”. Restock that one instead of adding it again.`, 409)
    const product = { id: uid(), name: body.name, unit_price: body.unit_price, alternative_names: body.alternative_names, expiration_alert_days: body.expiration_alert_days, quantity: 0, batches: [] }
    if (body.quantity > 0) mockAddBatch(product, body)
    userWrite('products', [product, ...list])
    return enrichProduct(product)
  },

  /** Edits the product's details (name, price, names, warning days). Stock changes go through restock / batches. */
  async update(id, data) {
    const body = cleanDetails(data)
    if (!USE_MOCK) return api.put(`/api/products/${id}?${tz()}`, body)
    const list = readRaw()
    const p = ensureBatches(findRaw(list, id))
    Object.assign(p, body)
    userWrite('products', list)
    return enrichProduct(p)
  },

  /** Restock: the existing product gets a NEW batch (own quantity + expiry); no duplicate product. */
  async restock(id, data) {
    const body = { ...cleanBatch(data), unit_price: data.unit_price === '' || data.unit_price == null ? null : Number(data.unit_price) }
    if (!USE_MOCK) return api.post(`/api/products/${id}/batches?${tz()}`, body)
    if (!Number.isInteger(body.quantity) || body.quantity < 1) throw new ApiError('Quantity must be at least 1.', 400)
    const list = readRaw()
    const p = findRaw(list, id)
    mockAddBatch(p, body)
    if (body.unit_price != null) p.unit_price = body.unit_price
    userWrite('products', list)
    return enrichProduct(p)
  },

  /** Correct one batch: code, expiry date, quantity remaining, notes. Returns the whole product. */
  async updateBatch(batchId, changes) {
    const body = {}
    if ('batch_code' in changes) body.batch_code = String(changes.batch_code || '').trim()
    if ('expiration_date' in changes) body.expiration_date = changes.expiration_date || ''
    if ('notes' in changes) body.notes = String(changes.notes || '').trim()
    if ('quantity_remaining' in changes) body.quantity_remaining = Number(changes.quantity_remaining)
    if (!USE_MOCK) return api.put(`/api/batches/${batchId}?${tz()}`, body)
    const list = readRaw()
    const p = list.map(ensureBatches).find((x) => x.batches.some((b) => b.id === batchId))
    if (!p) throw new ApiError('Batch not found.', 404)
    const b = p.batches.find((x) => x.id === batchId)
    if ('quantity_remaining' in body) {
      if (!Number.isInteger(body.quantity_remaining) || body.quantity_remaining < 0) throw new ApiError('Quantity must be a whole number, 0 or more.', 400)
      b.quantity_received = Math.max(b.quantity_received, body.quantity_remaining)
    }
    Object.assign(b, body)
    sync(p)
    userWrite('products', list)
    return enrichProduct(p)
  },

  /** Throws a batch away (e.g. expired goods); its remaining units leave the product's stock. */
  async writeOff(batchId) {
    if (!USE_MOCK) return api.delete(`/api/batches/${batchId}?${tz()}`)
    const list = readRaw()
    const p = list.map(ensureBatches).find((x) => x.batches.some((b) => b.id === batchId))
    if (!p) throw new ApiError('Batch not found.', 404)
    p.batches = p.batches.filter((b) => b.id !== batchId)
    sync(p)
    userWrite('products', list)
    return enrichProduct(p)
  },

  /** All batches still holding stock, soonest expiry first (each with its product's name and photo). */
  async listBatches() {
    return flattenBatches(await productService.list())
  },

  /** Sets or replaces the product's photo. `image` is { blob, dataUrl } from processProductImage. */
  async setImage(id, image) {
    if (!USE_MOCK) {
      const fd = new FormData()
      fd.append('file', image.blob, 'product.jpg')
      return api.upload(`/api/products/${id}/image?${tz()}`, fd)
    }
    return setMockImage(id, image.dataUrl)
  },

  async removeImage(id) {
    if (!USE_MOCK) return api.delete(`/api/products/${id}/image?${tz()}`)
    return setMockImage(id, null)
  },

  async remove(id) {
    if (!USE_MOCK) return api.delete(`/api/products/${id}`)
    userWrite('products', readRaw().filter((x) => String(x.id) !== String(id)))
  },
}

export const LOW_STOCK_THRESHOLD = 5
export const isLowStock = (p) => Number(p.quantity) <= LOW_STOCK_THRESHOLD
