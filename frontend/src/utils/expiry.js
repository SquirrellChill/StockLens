/**
 * Expiration rules, in one place. (With a backend the server does this work and the screens just
 * display what it sends; this file is the same rule for the browser-only demo mode.)
 *
 *   days_left = expiration_date - today
 *   expired        days_left < 0
 *   expiring_soon  0 <= days_left <= the PRODUCT's alert days
 *   safe           days_left > the product's alert days
 *   no_expiration  no date recorded -> nothing is calculated
 *
 * Alert days come from each product (`expiration_alert_days`); only a product with none set falls back to the default.
 */
export const EXPIRED = 'expired'
export const EXPIRING_SOON = 'expiring_soon'
export const SAFE = 'safe'
export const NO_EXPIRATION = 'no_expiration'

export const STATUS_LABEL = {
  [EXPIRED]: 'Expired',
  [EXPIRING_SOON]: 'Expiring soon',
  [SAFE]: 'Safe',
  [NO_EXPIRATION]: 'No expiry date',
}
const SEVERITY = { [EXPIRED]: 3, [EXPIRING_SOON]: 2, [SAFE]: 1, [NO_EXPIRATION]: 0 }

/** Used by the browser-only demo when the owner sets no threshold. With a backend, the server's value is used. */
export const DEFAULT_ALERT_DAYS = Math.max(0, Number(import.meta.env.VITE_DEFAULT_EXPIRATION_ALERT_DAYS) || 30)
export const MAX_ALERT_DAYS = 3650

const pad = (n) => String(n).padStart(2, '0')
export const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }
const dayNumber = (iso) => { const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number); return Date.UTC(y, m - 1, d) / 864e5 }
export const addDays = (iso, n) => { const t = new Date(dayNumber(iso) * 864e5 + n * 864e5); return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}` }

export function classify(expirationDate, alertDays, today = localToday()) {
  if (!expirationDate) return { status: NO_EXPIRATION, days_left: null }
  const days_left = Math.round(dayNumber(expirationDate) - dayNumber(today))
  if (days_left < 0) return { status: EXPIRED, days_left }
  return { status: days_left <= alertDays ? EXPIRING_SOON : SAFE, days_left }
}

/** "Expired 3 days ago" / "Expires today" / "12 days left" / "No expiry date" */
export function daysLabel(status, daysLeft) {
  if (status === NO_EXPIRATION || daysLeft == null) return 'No expiry date'
  const n = Math.abs(daysLeft)
  if (daysLeft < 0) return `Expired ${n} day${n === 1 ? '' : 's'} ago`
  if (daysLeft === 0) return 'Expires today'
  return `${n} day${n === 1 ? '' : 's'} left`
}

/** FEFO order: earliest expiry first, undated last, older delivery first on ties. */
export const fefoCompare = (a, b) =>
  (a.expiration_date ? 0 : 1) - (b.expiration_date ? 0 : 1)
  || String(a.expiration_date).localeCompare(String(b.expiration_date))
  || String(a.received_at || '').localeCompare(String(b.received_at || ''))

/** [{batch, take}] drawn earliest-expiry-first, or throws {sellable, expired}. Expired stock is skipped (as on the server). */
export function allocateFefo(batches, quantity, today = localToday()) {
  const live = batches.filter((b) => b.quantity_remaining > 0).sort(fefoCompare)
  const usable = live.filter((b) => !b.expiration_date || b.expiration_date >= today)
  const sellable = usable.reduce((s, b) => s + b.quantity_remaining, 0)
  if (quantity > sellable) {
    throw Object.assign(new Error('insufficient'), { sellable, expired: live.reduce((s, b) => s + b.quantity_remaining, 0) - sellable })
  }
  const plan = []
  let left = quantity
  for (const b of usable) {
    if (left <= 0) break
    const take = Math.min(left, b.quantity_remaining)
    plan.push({ batch: b, take })
    left -= take
  }
  return plan
}

/** Demo mode: the same fields the server adds to every product (batches with statuses + product rollup). */
export function enrichProduct(p, defaultDays = DEFAULT_ALERT_DAYS, today = localToday()) {
  const custom = p.expiration_alert_days ?? null
  const alert = custom ?? defaultDays
  // Stock saved before batches existed becomes one batch.
  const raw = p.batches || (Number(p.quantity) > 0 ? [{ id: `legacy-${p.id}`, batch_code: 'EXISTING', quantity_received: p.quantity, quantity_remaining: p.quantity, expiration_date: p.expiration_date || '', received_at: '', source: 'migration' }] : [])
  const batches = raw.map((b) => ({ ...b, product_id: p.id, ...classify(b.expiration_date, alert, today), alert_days: alert })).sort(fefoCompare)
  const live = batches.filter((b) => b.quantity_remaining > 0)
  const nearest = live.find((b) => b.expiration_date)
  const qty = (st) => live.filter((b) => b.status === st).reduce((s, b) => s + b.quantity_remaining, 0)
  const total = batches.reduce((s, b) => s + b.quantity_remaining, 0)
  return {
    ...p,
    quantity: total,
    expiration_alert_days: custom,
    effective_alert_days: alert,
    expiration_status: live.length ? live.map((b) => b.status).sort((a, b) => SEVERITY[b] - SEVERITY[a])[0] : null,
    expiration_date: nearest?.expiration_date || '',
    days_left: nearest ? nearest.days_left : null,
    expired_quantity: qty(EXPIRED),
    expiring_soon_quantity: qty(EXPIRING_SOON),
    available_quantity: total - qty(EXPIRED),
    batches,
  }
}

/** Every batch that still holds stock, with its product's name, soonest expiry first. */
export function flattenBatches(products, { includeEmpty = false } = {}) {
  return products
    .flatMap((p) => (p.batches || []).map((b) => ({ ...b, product_id: p.id, product_name: p.name, image_url: p.image_url })))
    .filter((b) => includeEmpty || b.quantity_remaining > 0)
    .sort((a, b) => (a.expiration_date ? 0 : 1) - (b.expiration_date ? 0 : 1) || String(a.expiration_date).localeCompare(String(b.expiration_date)) || a.product_name.localeCompare(b.product_name))
}

export function validateAlertDays(value) {
  if (value === '' || value == null) return ''
  const n = Number(value)
  if (!Number.isInteger(n) || n < 0 || n > MAX_ALERT_DAYS) return `Warning days must be a whole number from 0 to ${MAX_ALERT_DAYS}.`
  return ''
}
