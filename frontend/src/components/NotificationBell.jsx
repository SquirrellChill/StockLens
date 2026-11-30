import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { AlertTriangle, Bell, CalendarClock, PackageX } from 'lucide-react'
import { isLowStock, productService } from '../services/productService'
import { daysLabel } from '../utils/expiry'

function buildAlerts(products) {
  const alerts = []
  for (const p of products) {
    const qty = Number(p.quantity)
    if (qty <= 0) alerts.push({ id: `out-${p.id}`, kind: 'danger', icon: PackageX, rank: 0, title: `${p.name} is out of stock`, text: 'Restock to keep selling.' })
    else if (isLowStock(p)) alerts.push({ id: `low-${p.id}`, kind: 'warn', icon: AlertTriangle, rank: 2, title: `${p.name} is running low`, text: `Only ${qty} left.` })
    // One alert per batch, judged against THIS product's own warning window.
    for (const b of p.batches || []) {
      if (b.quantity_remaining <= 0) continue
      const what = `${b.quantity_remaining} unit${b.quantity_remaining === 1 ? '' : 's'}${b.batch_code ? ` · batch ${b.batch_code}` : ''}`
      if (b.status === 'expired') alerts.push({ id: `exp-${b.id}`, kind: 'danger', icon: CalendarClock, rank: 1, title: `${p.name} has expired`, text: `${daysLabel(b.status, b.days_left)} · ${what}` })
      else if (b.status === 'expiring_soon') alerts.push({ id: `soon-${b.id}`, kind: 'warn', icon: CalendarClock, rank: 3, rank2: b.days_left, title: `${p.name} expires soon`, text: `${daysLabel(b.status, b.days_left)} · ${what} · warns ${p.effective_alert_days} days ahead` })
    }
  }
  return alerts.sort((a, b) => a.rank - b.rank || (a.rank2 ?? 0) - (b.rank2 ?? 0))
}

export default function NotificationBell() {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const [alerts, setAlerts] = useState([])
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState(false)
  const ref = useRef(null)

  const load = useCallback(() => {
    productService.list()
      .then((list) => { setAlerts(buildAlerts(list)); setFailed(false) })
      .catch(() => setFailed(true))
  }, [])

  // Refresh on every navigation so counts follow sales / invoices / edits.
  useEffect(() => { load(); setOpen(false) }, [pathname, load])
  useEffect(() => {
    const close = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false) }
    const esc = (e) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc) }
  }, [])

  const toggle = () => { if (!open) load(); setOpen(!open) }

  return (
    <div className="bell" ref={ref}>
      <button className="icon-button" aria-label={alerts.length ? `Notifications, ${alerts.length} new` : 'Notifications'} aria-haspopup="true" aria-expanded={open} onClick={toggle}>
        <Bell size={20} />
        {alerts.length > 0 && <i className="bell-badge">{alerts.length > 9 ? '9+' : alerts.length}</i>}
      </button>
      {open && (
        <div className="bell-menu" role="region" aria-label="Notifications">
          <div className="bell-head"><strong>Notifications</strong>{alerts.length > 0 && <span>{alerts.length}</span>}</div>
          {failed && <p className="bell-empty">Couldn’t load notifications.</p>}
          {!failed && !alerts.length && <p className="bell-empty">You’re all caught up. Stock levels and expiry dates look good.</p>}
          <div className="bell-list">
            {alerts.map(({ id, kind, icon: Icon, title, text }) => (
              <button key={id} className={`bell-item ${kind}`} onClick={() => navigate(id.startsWith('exp-') || id.startsWith('soon-') ? '/app/expiration' : '/app/products')}>
                <span><Icon size={16} /></span>
                <div><strong>{title}</strong><small>{text}</small></div>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
