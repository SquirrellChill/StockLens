import { useCallback, useEffect, useState } from 'react'
import { CalendarClock, History, ShoppingBag } from 'lucide-react'
import BarChart from './charts/BarChart'
import ExpiryBadge from './ExpiryBadge'
import { EmptyState, ErrorNotice, Loader } from './Feedback'
import { dashboardService } from '../services/dashboardService'
import { daysLabel } from '../utils/expiry'
import { formatCurrency, formatDate } from '../utils/formatCurrency'

const RANGES = [
  { id: 'today', label: 'Today', note: 'Hour by hour' },
  { id: 'yesterday', label: 'Yesterday', note: 'Hour by hour' },
  { id: 'week', label: 'Last week', note: 'Last 7 days' },
  { id: 'month', label: 'Last month', note: 'Last 30 days' },
  { id: 'year', label: 'Last year', note: 'Last 12 months, by month' },
]

/** One chart, two views (Sales / Expiry), five ranges. Expiry = stock whose expiration date falls inside the range. */
export default function TrendsPanel() {
  const [range, setRange] = useState('week')
  const [metric, setMetric] = useState('sales')
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = useCallback(() => {
    setLoading(true)
    setError('')
    dashboardService.trends(range).then(setData).catch((e) => setError(e.message)).finally(() => setLoading(false))
  }, [range])
  useEffect(load, [load])

  const info = RANGES.find((r) => r.id === range)
  const isSales = metric === 'sales'
  const single = data?.expiry?.length === 1 // today / yesterday: one date, so a list reads better than a chart
  const currentHour = new Date().getHours()
  const highlight = data?.granularity === 'hour' ? (range === 'today' ? currentHour : -1) : undefined

  return (
    <section className="panel fancy trends">
      <div className="panel-head trends-head">
        <div><h2>Trends</h2><p>{info.note} · {isSales ? 'confirmed sales' : 'stock reaching its expiration date'}</p></div>
        <div className="seg" role="tablist" aria-label="Metric">
          <button role="tab" aria-selected={isSales} className={isSales ? 'active' : ''} onClick={() => setMetric('sales')}>Sales</button>
          <button role="tab" aria-selected={!isSales} className={!isSales ? 'active' : ''} onClick={() => setMetric('expiry')}>Expiry</button>
        </div>
      </div>

      <div className="range-tabs" role="tablist" aria-label="Date range">
        {RANGES.map((r) => (
          <button key={r.id} role="tab" aria-selected={range === r.id} className={range === r.id ? 'active' : ''} onClick={() => setRange(r.id)}>{r.label}</button>
        ))}
      </div>

      {error && <div className="trend-pad"><ErrorNotice title="Couldn’t load trends" message={error} onRetry={load} /></div>}

      {loading && !data ? <Loader /> : data && (
        <div className={`trend-body${loading ? ' is-loading' : ''}`}>
          <div className="trend-stats">
            {isSales ? (
              <>
                <div><small>Total sales</small><strong>{formatCurrency(data.sales_total)}</strong></div>
                <div><small>Number of sales</small><strong><ShoppingBag size={15} /> {data.sales_count}</strong></div>
              </>
            ) : (
              <>
                <div><small>Units expiring</small><strong>{data.expiry_units}</strong></div>
                <div><small>Batches</small><strong><CalendarClock size={15} /> {data.expiry_batches}</strong></div>
              </>
            )}
          </div>

          <div className="chart-body">
            {isSales
              ? (data.sales_total > 0
                ? <BarChart data={data.sales.map((d) => ({ label: d.label, value: d.total }))} format={formatCurrency} highlight={highlight} />
                : <EmptyState icon={History} title="No sales in this period" text="Confirmed sales will be charted here." />)
              : (single
                ? null
                : data.expiry_batches > 0
                  ? <BarChart data={data.expiry.map((d) => ({ label: d.label, value: d.units }))} format={(v) => `${v} units`} tone="amber" highlight={-1} />
                  : <EmptyState icon={CalendarClock} title="Nothing expires in this period" text="Batches whose expiration date falls here will be charted." />)}
          </div>

          {!isSales && data.expiry_items.length > 0 && (
            <div className="trend-list">
              {data.expiry_items.map((b) => (
                <div className={`list-row exp-row ${b.status}`} key={b.id}>
                  <div className="product-avatar">{b.image_url ? <img src={b.image_url} alt="" /> : b.product_name?.[0]}</div>
                  <div><strong>{b.product_name}</strong><small>Batch {b.batch_code || '—'} · {b.quantity_remaining} remaining · {formatDate(b.expiration_date)}</small></div>
                  <span className={`days ${b.status}`}>{daysLabel(b.status, b.days_left)}</span>
                  <ExpiryBadge status={b.status} />
                </div>
              ))}
            </div>
          )}
          {!isSales && single && data.expiry_items.length === 0 && (
            <EmptyState icon={CalendarClock} title={`Nothing expires ${range === 'today' ? 'today' : 'yesterday'}`} text="Batches whose expiration date is that day will be listed here." />
          )}
        </div>
      )}
    </section>
  )
}