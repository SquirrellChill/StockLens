import { Pencil, Trash2 } from 'lucide-react'
import ExpiryBadge from './ExpiryBadge'
import { daysLabel } from '../utils/expiry'
import { formatDate } from '../utils/formatCurrency'

/**
 * One row per stock batch: product (optional), batch, quantity remaining, expiry date, days left, status.
 * Used on the Expiration page (showProduct) and inside a product's edit page.
 */
export default function BatchTable({ batches, showProduct = false, onEdit, onWriteOff }) {
  return (
    <div className={`btable ${showProduct ? 'with-product' : ''}`} role="table" aria-label="Stock batches">
      <div className="brow bhead" role="row">
        {showProduct && <span role="columnheader">Product</span>}
        <span role="columnheader">Batch</span><span role="columnheader">Remaining</span><span role="columnheader">Expires</span>
        <span role="columnheader">Days left</span><span role="columnheader">Status</span><span role="columnheader">Actions</span>
      </div>
      {batches.map((b) => (
        <div className={`brow ${b.status || ''}`} role="row" key={b.id}>
          {showProduct && (
            <span className="product-name" data-label="Product" role="cell">
              <b className="product-avatar">{b.image_url ? <img src={b.image_url} alt="" /> : b.product_name?.[0]?.toUpperCase()}</b>
              <i><strong>{b.product_name}</strong></i>
            </span>
          )}
          <span data-label="Batch" role="cell"><strong>{b.batch_code || '—'}</strong><small>of {b.quantity_received} received</small></span>
          <span data-label="Remaining" role="cell"><b>{b.quantity_remaining}</b> units</span>
          <span data-label="Expires" role="cell">{formatDate(b.expiration_date)}</span>
          <span data-label="Days left" role="cell" className={`days ${b.status || ''}`}>{daysLabel(b.status, b.days_left)}</span>
          <span data-label="Status" role="cell"><ExpiryBadge status={b.status} /></span>
          <span className="actions" role="cell">
            <button type="button" aria-label={`Edit batch ${b.batch_code || ''}`} onClick={() => onEdit(b)}><Pencil size={17} /></button>
            <button type="button" className="danger" aria-label={`Write off batch ${b.batch_code || ''}`} title="Write off (remove this batch from stock)" onClick={() => onWriteOff(b)}><Trash2 size={17} /></button>
          </span>
        </div>
      ))}
    </div>
  )
}
