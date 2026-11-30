import { api, USE_MOCK } from './api'
import { userRead } from './mockDb'
import { isLowStock, productService } from './productService'
import { addDays, DEFAULT_ALERT_DAYS, EXPIRED, EXPIRING_SOON, flattenBatches, localToday } from '../utils/expiry'
import { formatCurrency, formatDate } from '../utils/formatCurrency'

const dayKey = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }

export const dashboardService = {
  /** @param {string} [date] YYYY-MM-DD picked in the calendar; defaults to today. */
  async summary(date) {
    const selected = date || localToday()
    if (!USE_MOCK) return api.get(`/api/dashboard?tz_offset=${new Date().getTimezoneOffset()}&date=${selected}`)

    const products = await productService.list()
    const sales = userRead('sales')
    const invoices = userRead('invoices')
    const lowStock = products.filter(isLowStock)

    const perDay = {}
    const countByDay = {}
    sales.forEach((s) => { const k = dayKey(s.date); perDay[k] = (perDay[k] || 0) + s.total; countByDay[k] = (countByDay[k] || 0) + 1 })

    const recent = [
      ...sales.map((s) => ({ date: s.date, title: `Sale · ${s.items.length} item${s.items.length === 1 ? '' : 's'}`, amount: formatCurrency(s.total) })),
      ...invoices.map((i) => ({ date: i.date, title: `Invoice · ${i.supplier}`, amount: formatCurrency(i.total) })),
    ]
      .sort((a, b) => new Date(b.date) - new Date(a.date))
      .slice(0, 5)
      .map((a) => ({ ...a, date: formatDate(a.date) }))

    const all = flattenBatches(products)
    const stock_by_status = { expired: 0, expiring_soon: 0, safe: 0, no_expiration: 0 }
    all.forEach((b) => { stock_by_status[b.status] += b.quantity_remaining })

    const sales_by_day = Array.from({ length: 7 }, (_, i) => {
      const d = addDays(selected, i - 6)
      return { date: d, label: new Intl.DateTimeFormat('en', { weekday: 'short' }).format(new Date(`${d}T12:00:00`)), total: Math.round((perDay[d] || 0) * 100) / 100 }
    })
    const urgent = all.filter((b) => b.status === EXPIRED || b.status === EXPIRING_SOON).sort((a, b) => a.days_left - b.days_left)

    return {
      selected_date: selected,
      is_today: selected === localToday(),
      sales_by_day,
      stock_by_status,
      expired_batches: urgent.filter((b) => b.status === EXPIRED).length,
      expiring_soon_batches: urgent.filter((b) => b.status === EXPIRING_SOON).length,
      expiring_items: urgent.slice(0, 8),
      default_alert_days: DEFAULT_ALERT_DAYS,
      total_products: products.length,
      today_sales: perDay[selected] || 0,
      selected_orders: countByDay[selected] || 0,
      low_stock: lowStock.length,
      low_stock_items: lowStock.slice(0, 5),
      recent_activity: recent,
    }
  },

  /** @param {'today'|'yesterday'|'week'|'month'|'year'} range  sales + expiry buckets (demo mode mirrors GET /api/dashboard/trends). */
  async trends(range = 'week') {
    if (!USE_MOCK) return api.get(`/api/dashboard/trends?range=${range}&tz_offset=${new Date().getTimezoneOffset()}`)

    const today = localToday()
    const hourLabel = (h) => `${h % 12 || 12}${h < 12 ? 'a' : 'p'}`
    const fmt = (iso, opts) => new Intl.DateTimeFormat('en', opts).format(new Date(`${iso}T12:00:00`))
    let mode, start, end, keys, labels, expiryKeys, expiryLabels
    if (range === 'today' || range === 'yesterday') {
      mode = 'hour'; start = end = range === 'today' ? today : addDays(today, -1)
      keys = Array.from({ length: 24 }, (_, h) => String(h)); labels = Object.fromEntries(keys.map((k) => [k, hourLabel(Number(k))]))
      expiryKeys = [start]; expiryLabels = { [start]: fmt(start, { month: 'short', day: 'numeric' }) }
    } else if (range === 'week' || range === 'month') {
      mode = 'day'; end = today; start = addDays(today, range === 'week' ? -6 : -29)
      keys = Array.from({ length: range === 'week' ? 7 : 30 }, (_, i) => addDays(start, i))
      labels = Object.fromEntries(keys.map((k) => [k, range === 'week' ? fmt(k, { weekday: 'short' }) : fmt(k, { month: 'short', day: 'numeric' })]))
      expiryKeys = keys; expiryLabels = labels
    } else {
      mode = 'month'; end = today
      const [y, m] = today.split('-').map(Number)
      keys = Array.from({ length: 12 }, (_, i) => { const d = new Date(y, m - 1 - (11 - i), 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01` })
      start = keys[0]
      labels = Object.fromEntries(keys.map((k) => [k, fmt(k, { month: 'short' })]))
      expiryKeys = keys; expiryLabels = labels
    }

    const totals = Object.fromEntries(keys.map((k) => [k, 0]))
    const counts = Object.fromEntries(keys.map((k) => [k, 0]))
    userRead('sales').forEach((s) => {
      const d = dayKey(s.date)
      if (d < start || d > end) return
      const key = mode === 'hour' ? String(new Date(s.date).getHours()) : mode === 'day' ? d : `${d.slice(0, 7)}-01`
      totals[key] += s.total; counts[key] += 1
    })

    const products = await productService.list()
    const expBatches = Object.fromEntries(expiryKeys.map((k) => [k, 0]))
    const expUnits = Object.fromEntries(expiryKeys.map((k) => [k, 0]))
    const items = []
    flattenBatches(products).forEach((b) => {
      const d = b.expiration_date
      if (!d || d < start || d > end) return
      const key = mode === 'month' ? `${d.slice(0, 7)}-01` : mode === 'hour' ? start : d
      expBatches[key] += 1; expUnits[key] += b.quantity_remaining; items.push(b)
    })
    items.sort((a, b) => a.expiration_date.localeCompare(b.expiration_date) || a.product_name.localeCompare(b.product_name))

    return {
      range, from: start, to: end, granularity: mode,
      sales: keys.map((k) => ({ key: k, label: labels[k], total: Math.round(totals[k] * 100) / 100, count: counts[k] })),
      sales_total: Math.round(keys.reduce((s, k) => s + totals[k], 0) * 100) / 100,
      sales_count: keys.reduce((s, k) => s + counts[k], 0),
      expiry: expiryKeys.map((k) => ({ key: k, label: expiryLabels[k], batches: expBatches[k], units: expUnits[k] })),
      expiry_units: expiryKeys.reduce((s, k) => s + expUnits[k], 0),
      expiry_batches: expiryKeys.reduce((s, k) => s + expBatches[k], 0),
      expiry_items: items.slice(0, 6),
    }
  },
}