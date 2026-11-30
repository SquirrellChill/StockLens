import { useState } from 'react'
import Button from './Button'
import Modal from './Modal'
import { productService } from '../services/productService'

/** Confirm removing a batch from stock (expired or damaged goods thrown away). */
export default function WriteOffModal({ batch, onClose, onDone }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const go = async () => {
    setBusy(true)
    setError('')
    try { onDone(await productService.writeOff(batch.id)) } catch (e) { setError(e.message || 'Could not write this batch off.'); setBusy(false) }
  }
  return (
    <Modal onClose={onClose} className="confirm-modal" label="Write off batch">
      <h2>Write off batch {batch.batch_code || ''}?</h2>
      <p>
        This removes {batch.quantity_remaining} unit{batch.quantity_remaining === 1 ? '' : 's'} of{batch.product_name ? ` “${batch.product_name}”` : ' this product'} from your stock.
        Use it for goods you are throwing away. It is not recorded as a sale.
      </p>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="modal-actions">
        <Button kind="secondary" onClick={onClose}>Cancel</Button>
        <Button kind="danger" disabled={busy} onClick={go}>{busy ? 'Removing…' : 'Write off'}</Button>
      </div>
    </Modal>
  )
}
