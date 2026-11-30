import { useState } from 'react'
import { Plus } from 'lucide-react'
import BatchEditModal from './BatchEditModal'
import BatchTable from './BatchTable'
import Button from './Button'
import WriteOffModal from './WriteOffModal'
import { productService } from '../services/productService'

/** The "Stock batches" section of a product's edit page: see every batch, correct it, write it off, or add a new delivery. */
export default function BatchPanel({ product, onChange }) {
  const [editing, setEditing] = useState(null)
  const [writing, setWriting] = useState(null)
  const [adding, setAdding] = useState(false)
  const [form, setForm] = useState({ quantity: '', expiration_date: '', batch_code: '' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const live = product.batches.filter((b) => b.quantity_remaining > 0)
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }))
  const withName = (b) => ({ ...b, product_name: product.name })

  const add = async (e) => {
    e.preventDefault()
    const q = Number(form.quantity)
    if (!Number.isInteger(q) || q < 1) return setError('Enter how many units arrived (a whole number, 1 or more).')
    setBusy(true)
    setError('')
    try {
      onChange(await productService.restock(product.id, form))
      setForm({ quantity: '', expiration_date: '', batch_code: '' })
      setAdding(false)
    } catch (err) { setError(err.message || 'Could not add this batch.') } finally { setBusy(false) }
  }

  return (
    <section className="panel batch-panel">
      <div className="panel-head">
        <div><h2>Stock batches</h2><p>{product.quantity} unit{product.quantity === 1 ? '' : 's'} in total across {live.length} batch{live.length === 1 ? '' : 'es'}. Sales use the batch that expires first.</p></div>
        {!adding && <Button kind="secondary" icon={Plus} onClick={() => setAdding(true)}>Add batch</Button>}
      </div>
      {adding && (
        <form className="batch-add" onSubmit={add} noValidate>
          {error && <div className="form-error" role="alert">{error}</div>}
          <div className="form-grid three">
            <label><span>Units received *</span><input type="number" min="1" step="1" value={form.quantity} onChange={(e) => set('quantity', e.target.value)} placeholder="0" /></label>
            <label><span>Expiration date</span><input type="date" value={form.expiration_date} onChange={(e) => set('expiration_date', e.target.value)} /></label>
            <label><span>Batch code <em>Optional</em></span><input value={form.batch_code} onChange={(e) => set('batch_code', e.target.value)} placeholder="auto" /></label>
          </div>
          <div className="modal-actions"><Button kind="secondary" onClick={() => { setAdding(false); setError('') }}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? 'Adding…' : 'Add batch'}</Button></div>
        </form>
      )}
      {live.length
        ? <BatchTable batches={live} onEdit={(b) => setEditing(withName(b))} onWriteOff={(b) => setWriting(withName(b))} />
        : <p className="panel-empty">No stock on hand. Add a batch when new stock arrives.</p>}
      {editing && <BatchEditModal batch={editing} onClose={() => setEditing(null)} onSaved={(p) => { setEditing(null); onChange(p) }} />}
      {writing && <WriteOffModal batch={writing} onClose={() => setWriting(null)} onDone={(p) => { setWriting(null); onChange(p) }} />}
    </section>
  )
}
