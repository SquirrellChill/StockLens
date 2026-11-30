import { Pencil, Trash2 } from 'lucide-react'
import { formatCurrency, formatDate } from '../utils/formatCurrency'
import { isLowStock } from '../services/productService'
import ExpiryBadge from './ExpiryBadge'
import { daysLabel } from '../utils/expiry'

/** One row of the products table. */
export default function ProductCard({ product, onEdit, onDelete }) {
  const inStock = product.batches.filter((b) => b.quantity_remaining > 0).length
  const hasDate = !!product.expiration_date
  return (
    <div className="tr">
      <span className="product-name">
        <b className="product-avatar">{product.image_url ? <img src={product.image_url} alt="" /> : product.name?.[0]?.toUpperCase()}</b>
        <i><strong>{product.name}</strong><small>{product.alternative_names?.join(', ') || 'No alternative names'}</small></i>
      </span>
      <span><b>{product.quantity}</b> units {isLowStock(product) && <em className="status low">Low</em>}</span>
      <span>{formatCurrency(product.unit_price)}</span>
      <span className="next-expiry">
        {hasDate
          ? <><i><strong>{formatDate(product.expiration_date)}</strong><small>{daysLabel(product.expiration_status, product.days_left)} · {inStock} batch{inStock === 1 ? '' : 'es'}</small></i><ExpiryBadge status={product.expiration_status} /></>
          : <small>{product.expiration_status ? 'No expiry date' : '—'}</small>}
      </span>
      <span className="actions">
        <button type="button" aria-label={`Edit ${product.name}`} onClick={() => onEdit(product)}><Pencil size={17} /></button>
        <button type="button" aria-label={`Delete ${product.name}`} className="danger" onClick={() => onDelete(product)}><Trash2 size={17} /></button>
      </span>
    </div>
  )
}