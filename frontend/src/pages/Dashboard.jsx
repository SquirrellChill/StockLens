import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { AlertTriangle, CalendarClock, ChevronRight, CircleDollarSign, ClipboardList, History, Mic, Package, ReceiptText, ShoppingBag, Sparkles } from 'lucide-react'
import DashboardCard from '../components/DashboardCard'
import DayPicker from '../components/DayPicker'
import BarChart from '../components/charts/BarChart'
import DonutChart from '../components/charts/DonutChart'
import ExpiryBadge from '../components/ExpiryBadge'
import { EmptyState, ErrorNotice, Loader } from '../components/Feedback'
import { useAuth } from '../auth/AuthContext'
import { dashboardService } from '../services/dashboardService'
import { daysLabel, localToday, STATUS_LABEL } from '../utils/expiry'
import { formatCurrency, formatDate } from '../utils/formatCurrency'
import '../dashboard.css'

const STATUS_COLOR = { expired: '#e5534b', expiring_soon: '#f0a52e', safe: '#168453', no_expiration: '#c3ccc7' }

function greeting() {
  const h = new Date().getHours()
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
}

export default function Dashboard() {
  const navigate = useNavigate()
  const { user } = useAuth()
  const [date, setDate] = useState(localToday())
  const [summary, setSummary] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  const load = useCallback(() => {
    setLoading(true)
    setError('')
    dashboardService.summary(date).then(setSummary).catch((e) => setError(e.message)).finally(() => setLoading(false))
  }, [date])
  useEffect(load, [load])

  const first = (user?.name || user?.full_name || '').split(' ')[0]
  const isToday = date === localToday()
  const shortDay = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' }).format(new Date(`${date}T12:00:00`))
  const dayWord = isToday ? 'Today’s' : shortDay
  const v = (x, fmt = (n) => n) => (loading ? '…' : x != null ? fmt(x) : '—')

  return (
    <>
      <section className="hero-banner">
        <div className="hero-text">
          <span className="hero-chip"><Sparkles size={13} /> Shop overview</span>
          <h1>{greeting()}{first ? `, ${first}` : ''}!</h1>
          <p>{isToday ? 'Here’s how your shop is doing today.' : `Showing sales for ${shortDay}.`}</p>
          <div className="hero-actions">
            <button className="hero-btn primary" onClick={() => navigate('/app/sales/voice')}><Mic size={16} /> Record sale</button>
            <button className="hero-btn" onClick={() => navigate('/app/invoices/upload')}><ReceiptText size={16} /> Scan invoice</button>
          </div>
        </div>
        <div className="hero-side">
          <DayPicker value={date} onChange={setDate} />
          <div className="hero-total">
            <small>{isToday ? 'Sales today' : `Sales on ${shortDay}`}</small>
            <strong>{v(summary?.today_sales, formatCurrency)}</strong>
            <span><ShoppingBag size={13} /> {loading ? '…' : `${summary?.selected_orders ?? 0} sale${summary?.selected_orders === 1 ? '' : 's'}`}</span>
          </div>
        </div>
      </section>

      {error && <ErrorNotice title="Dashboard data is unavailable" message={error} onRetry={load} />}

      <div className="kpi-grid">
        <DashboardCard icon={Package} label="Total products" value={v(summary?.total_products)} note="Products in inventory" />
        <DashboardCard icon={CircleDollarSign} label={`${dayWord} sales`} value={v(summary?.today_sales, formatCurrency)} note="Confirmed sales" tone="blue" />
        <DashboardCard icon={AlertTriangle} label="Low stock" value={v(summary?.low_stock)} note="Items need attention" tone="amber" />
        <DashboardCard icon={CalendarClock} label="Expired batches" value={v(summary?.expired_batches)} note="Remove or write off" tone="red" />
        <DashboardCard icon={CalendarClock} label="Expiring soon" value={v(summary?.expiring_soon_batches)} note="Inside warning window" tone="amber" />
      </div>

      <div className="two-column charts-row">
        <section className="panel fancy">
          <div className="panel-head"><div><h2>Sales, 7 days up to {isToday ? 'today' : shortDay}</h2><p>Confirmed sales per day</p></div></div>
          <div className="chart-body">
            {loading ? <Loader /> : summary?.sales_by_day
              ? <BarChart data={summary.sales_by_day.map((d) => ({ label: d.label, value: d.total }))} format={formatCurrency} />
              : <EmptyState icon={History} title="No chart data" text="Sales will be charted here." />}
          </div>
        </section>
        <section className="panel fancy">
          <div className="panel-head"><div><h2>Stock by expiry status</h2><p>Units in stock, judged by each product’s own warning window</p></div><button onClick={() => navigate('/app/expiration')}>Details <ChevronRight size={15} /></button></div>
          <div className="chart-body">
            {loading ? <Loader /> : summary?.stock_by_status
              ? <DonutChart segments={['expired', 'expiring_soon', 'safe', 'no_expiration'].map((k) => ({ key: k, label: STATUS_LABEL[k], value: summary.stock_by_status[k] || 0, color: STATUS_COLOR[k] }))} />
              : <EmptyState icon={Package} title="No chart data" text="Stock will be charted here." />}
          </div>
        </section>
      </div>

      <section className="panel expiry-panel fancy">
        <div className="panel-head"><div><h2>Expiration alerts</h2><p>Batches that have expired or are inside their product’s warning window</p></div><button onClick={() => navigate('/app/expiration')}>View all <ChevronRight size={15} /></button></div>
        {loading ? <Loader /> : summary?.expiring_items?.length
          ? summary.expiring_items.map((b) => (
            <div className={`list-row exp-row ${b.status}`} key={b.id}>
              <div className="product-avatar">{b.image_url ? <img src={b.image_url} alt="" /> : b.product_name?.[0]}</div>
              <div><strong>{b.product_name}</strong><small>Batch {b.batch_code || '—'} · {b.quantity_remaining} remaining · {formatDate(b.expiration_date)}</small></div>
              <span className={`days ${b.status}`}>{daysLabel(b.status, b.days_left)}</span>
              <ExpiryBadge status={b.status} />
            </div>
          ))
          : <EmptyState icon={CalendarClock} title="Nothing is close to expiring" text="Batches show up here once they enter their product’s warning window." />}
      </section>

      <div className="two-column">
        <section className="panel fancy">
          <div className="panel-head"><div><h2>Low stock items</h2><p>Products that need restocking</p></div><button onClick={() => navigate('/app/products')}>View all <ChevronRight size={15} /></button></div>
          {loading ? <Loader /> : summary?.low_stock_items?.length
            ? summary.low_stock_items.map((p) => (
              <div className="list-row" key={p.id}><div className="product-avatar">{p.image_url ? <img src={p.image_url} alt="" /> : p.name?.[0]}</div><div><strong>{p.name}</strong><small>{p.quantity} remaining</small></div><span className="status low">Low stock</span></div>
            ))
            : <EmptyState icon={Package} title="Nothing running low" text="Items at or below 5 units will appear here." />}
        </section>
        <section className="panel fancy">
          <div className="panel-head"><div><h2>Recent activity</h2><p>Latest invoices and sales</p></div><button onClick={() => navigate('/app/history')}>View all <ChevronRight size={15} /></button></div>
          {loading ? <Loader /> : summary?.recent_activity?.length
            ? summary.recent_activity.map((a, i) => (
              <div className="list-row" key={i}><div className="activity-icon"><ClipboardList size={18} /></div><div><strong>{a.title}</strong><small>{a.date}</small></div><b>{a.amount}</b></div>
            ))
            : <EmptyState icon={History} title="No recent activity" text="Confirmed invoices and sales will show up here." />}
        </section>
      </div>
    </>
  )
}
