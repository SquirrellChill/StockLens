import { STATUS_LABEL } from '../utils/expiry'

/** A coloured pill for a batch/product expiration status. Expired and expiring soon look clearly different. */
export default function ExpiryBadge({ status }) {
  if (!status) return null
  return <em className={`status exp ${status}`}>{STATUS_LABEL[status] || status}</em>
}
