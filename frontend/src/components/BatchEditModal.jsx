import { useState } from 'react'
import Button from './Button'
import Modal from './Modal'
import { productService } from '../services/productService'

/** Correct one batch: its code, expiry date, how many units are left, and a note. */
export default function BatchEditModal({ batch, onClose, onSaved }) {
  const [form, setForm] = useState({
    batch_code: batch.batch_code || '', expiration_date: batch.expiration_date || '',
    quantity_remaining: String(batch.quantity_remaining), notes: batch.notes || '',
  })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }))

  const submit = async (e) => {
    e.preventDefault()
    const q = Number(form.quantity_remaining)
    if (form.quantity_remaining === '' || !Number.isInteger(q) || q < 0) return setError('Units remaining must be a whole number, 0 or more.')
    setSaving(true)
    setError('')
    try {
      onSaved(await productService.updateBatch(batch.id, { ...form, quantity_remaining: q }))
    } catch (err) {
      setError(err.message || 'Could not save this batch.')
      setSaving(false)
    }
  }

  return (
    <Modal onClose={onClose} label="Edit batch">
      <form onSubmit={submit} noValidate>
        <h2>Edit batch{batch.product_name ? ` · ${batch.product_name}` : ''}</h2>
        <p className="modal-note">Changing the units remaining corrects your stock count; the product total updates to match.</p>
        {error && <div className="form-error" role="alert">{error}</div>}
        <div className="form-grid">
          <label><span>Batch code</span><input value={form.batch_code} onChange={(e) => set('batch_code', e.target.value)} placeholder="e.g. LOT-2041" /></label>
          <label><span>Units remaining *</span><input type="number" min="0" step="1" value={form.quantity_remaining} onChange={(e) => set('quantity_remaining', e.target.value)} /></label>
        </div>
        <label><span>Expiration date <em>Leave empty if it has none</em></span><input type="date" value={form.expiration_date} onChange={(e) => set('expiration_date', e.target.value)} /></label>
        <label><span>Note <em>Optional</em></span><input value={form.notes} onChange={(e) => set('notes', e.target.value)} maxLength={500} /></label>
        <div className="modal-actions">
          <Button kind="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save batch'}</Button>
        </div>
      </form>
    </Modal>
  )
}
