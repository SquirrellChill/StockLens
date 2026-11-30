import { useCallback, useEffect, useMemo, useState } from 'react'
import { CalendarClock } from 'lucide-react'
import BatchEditModal from '../components/BatchEditModal'
import BatchTable from '../components/BatchTable'
import { EmptyState, ErrorNotice, Loader } from '../components/Feedback'
import WriteOffModal from '../components/WriteOffModal'
import { productService } from '../services/productService'
import { EXPIRED, EXPIRING_SOON, NO_EXPIRATION, SAFE } from '../utils/expiry'

const FILTERS = [
  { key: 'all', label: 'All' },
  { key: EXPIRED, label: 'Expired' },
  { key: EXPIRING_SOON, label: 'Expiring soon' },
  { key: SAFE, label: 'Safe' },
  { key: NO_EXPIRATION, label: 'No expiry date' },
]

/** Every stock batch with its expiration status, filterable. The place to correct or write off a batch. */
export default function Expiration() {
  const [batches, setBatches] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [editing, setEditing] = useState(null)
  const [writing, setWriting] = useState(null)

  const load = useCallback(() => {
    setLoading(true)
    setError('')
    productService.listBatches().then(setBatches).catch((e) => setError(e.message)).finally(() => setLoading(false))
  }, [])
  useEffect(load, [load])

  const counts = useMemo(() => {
    const c = { all: batches.length }
    for (const b of batches) c[b.status] = (c[b.status] || 0) + 1
    return c
  }, [batches])

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase()
    return batches.filter((b) => (filter === 'all' || b.status === filter) && (!q || `${b.product_name} ${b.batch_code}`.toLowerCase().includes(q)))
  }, [batches, filter, search])

  return (
    <>
      <div className="title-row"><div><h1>Expiration</h1><p>Every batch in stock, judged against each product’s own warning window.</p></div></div>

      <div className="exp-summary">
        <button type="button" className={`exp-chip ${EXPIRED}`} onClick={() => setFilter(EXPIRED)}><strong>{counts[EXPIRED] || 0}</strong><span>Expired</span></button>
        <button type="button" className={`exp-chip ${EXPIRING_SOON}`} onClick={() => setFilter(EXPIRING_SOON)}><strong>{counts[EXPIRING_SOON] || 0}</strong><span>Expiring soon</span></button>
        <button type="button" className={`exp-chip ${SAFE}`} onClick={() => setFilter(SAFE)}><strong>{counts[SAFE] || 0}</strong><span>Safe</span></button>
        <button type="button" className={`exp-chip ${NO_EXPIRATION}`} onClick={() => setFilter(NO_EXPIRATION)}><strong>{counts[NO_EXPIRATION] || 0}</strong><span>No expiry date</span></button>
      </div>

      <div className="toolbar">
        <div className="search"><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by product or batch code" aria-label="Search batches" /></div>
        <div className="filter-tabs">
          {FILTERS.map((f) => <button key={f.key} className={filter === f.key ? 'active' : ''} onClick={() => setFilter(f.key)}>{f.label}{counts[f.key] ? ` (${counts[f.key]})` : ''}</button>)}
        </div>
      </div>

      {error && <ErrorNotice title="Something went wrong" message={error} onRetry={load} />}
      <section className="panel table-panel">
        {loading ? <Loader /> : shown.length
          ? <BatchTable showProduct batches={shown} onEdit={setEditing} onWriteOff={setWriting} />
          : <EmptyState icon={CalendarClock} title={batches.length ? 'No batches match' : 'No stock yet'} text={batches.length ? 'Try another filter or search.' : 'Batches appear here when you add products or confirm an invoice.'} />}
      </section>

      {editing && <BatchEditModal batch={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load() }} />}
      {writing && <WriteOffModal batch={writing} onClose={() => setWriting(null)} onDone={() => { setWriting(null); load() }} />}
    </>
  )
}
