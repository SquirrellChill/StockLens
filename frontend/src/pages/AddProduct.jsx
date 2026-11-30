import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { ImagePlus, Plus, X } from 'lucide-react'
import Button from '../components/Button'
import BatchPanel from '../components/BatchPanel'
import { ErrorNotice, Loader } from '../components/Feedback'
import { productService } from '../services/productService'
import { MAX_ALERT_DAYS, DEFAULT_ALERT_DAYS } from '../utils/expiry'
import { processProductImage } from '../utils/image'
import { formatCurrency } from '../utils/formatCurrency'
import { suggestProducts } from '../utils/productSuggestions'
import { validateProduct } from '../utils/validation'

const EMPTY = { name: '', quantity: '', unit_price: '', expiration_date: '', batch_code: '', expiration_alert_days: '', alternative_names: [''] }

/** Handles both /app/products/new and /app/products/:id/edit */
export default function AddProduct() {
  const { id } = useParams()
  const navigate = useNavigate()
  const editing = !!id
  const [form, setForm] = useState(EMPTY)
  const [loading, setLoading] = useState(editing)
  const [loadError, setLoadError] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [products, setProducts] = useState([]) // for suggestions (add mode only)
  const [existing, setExisting] = useState(null) // the product the owner picked from the suggestions
  const [photo, setPhoto] = useState(null) // a newly chosen photo: { blob, dataUrl }
  const [removePhoto, setRemovePhoto] = useState(false)
  const [defaultDays, setDefaultDays] = useState(DEFAULT_ALERT_DAYS) // what a product uses when it has no threshold of its own
  const [product, setProduct] = useState(null) // the product being edited, with its batches

  useEffect(() => { productService.config().then((c) => setDefaultDays(c.default_alert_days)) }, [])

  useEffect(() => {
    if (editing) return
    productService.list().then(setProducts).catch(() => {}) // suggestions are a nicety; the form works without them
  }, [editing])

  useEffect(() => {
    if (!editing) return
    productService.get(id)
      .then((p) => { setProduct(p); setForm({ ...p, expiration_alert_days: p.expiration_alert_days ?? '', alternative_names: p.alternative_names?.length ? p.alternative_names : [''] }) })
      .catch((e) => setLoadError(e.message))
      .finally(() => setLoading(false))
  }, [id, editing])

  const change = (key, value) => setForm((f) => ({ ...f, [key]: value }))
  const suggestions = !editing && !existing ? suggestProducts(products, form.name) : []

  const typeName = (value) => {
    setExisting(null) // typing again means "not that product"
    change('name', value)
  }
  const pick = (p) => {
    setExisting(p)
    setError('')
    setForm({ ...EMPTY, name: p.name, unit_price: p.unit_price }) // a restock is a new batch: it brings its own expiry date
  }
  const dismiss = () => { setExisting(null); setForm(EMPTY); setPhoto(null); setRemovePhoto(false) }
  const currentPhoto = removePhoto ? null : (existing?.image_url || (editing ? form.image_url : null) || null)
  const shownPhoto = photo?.dataUrl || currentPhoto

  const choosePhoto = async (file) => {
    if (!file) return
    setError('')
    try { setPhoto(await processProductImage(file)); setRemovePhoto(false) } catch (err) { setError(err.message || 'We could not use that photo.') }
  }
  const setAlt = (i, value) => change('alternative_names', form.alternative_names.map((n, x) => (x === i ? value : n)))

  const submit = async (e) => {
    e.preventDefault()
    const problem = validateProduct(form, { stock: !editing })
    if (problem) return setError(problem)
    setSaving(true)
    setError('')
    try {
      let savedId = id
      if (existing) {
        const added = Number(form.quantity)
        if (!Number.isInteger(added) || added < 1) { setSaving(false); return setError('Enter how many units to add (a whole number, 1 or more).') }
        savedId = existing.id
        // Restock: the existing product is kept; this delivery becomes its own batch with its own expiry date.
        await productService.restock(existing.id, { quantity: added, unit_price: form.unit_price, expiration_date: form.expiration_date, batch_code: form.batch_code })
      } else if (editing) await productService.update(id, form)
      else savedId = (await productService.create(form)).id

      // The product is saved at this point. A photo problem must not make the owner save (and double-count) it again.
      let notice = ''
      try {
        if (photo) await productService.setImage(savedId, photo)
        else if (removePhoto && (editing || existing)) await productService.removeImage(savedId)
      } catch (err) {
        notice = `“${form.name}” was saved, but its photo could not be uploaded (${err.message || 'unknown error'}). Open it with the edit button to try the photo again.`
      }
      navigate('/app/products', notice ? { state: { notice } } : undefined)
    } catch (err) {
      setError(err.message || 'Could not save your changes. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  if (loading) return <Loader />
  if (loadError) return <ErrorNotice title="Unable to load product" message={loadError} />

  return (
    <>
      <div className="title-row"><div><h1>{editing ? 'Edit product' : 'Add product'}</h1><p>{editing ? 'Update product details. Stock and expiry dates are managed per batch, below.' : existing ? 'Receive a new delivery of a product you already have.' : 'Add a new item to your inventory.'}</p></div></div>
      <form className="modal inline-modal" onSubmit={submit} noValidate>
        {error && <div className="form-error" role="alert">{error}</div>}
        <div className="suggest-wrap">
          <label><span>Product name *</span><input name="name" autoComplete="off" value={form.name} onChange={(e) => typeName(e.target.value)} placeholder="e.g. Coca-Cola 500ml" /></label>
          {suggestions.length > 0 && (
            <div className="suggest-list" role="listbox" aria-label="Products you already have">
              <small>Already in your inventory. Pick one to add stock to it:</small>
              {suggestions.map((p) => (
                <button type="button" role="option" key={p.id} onClick={() => pick(p)}>
                  <strong>{p.name}</strong>
                  <span>{formatCurrency(p.unit_price)} · {p.quantity} in stock</span>
                </button>
              ))}
            </div>
          )}
        </div>
        {existing && (
          <div className="notice existing-note">
            <div><strong>{existing.name}</strong> is already in your inventory ({existing.quantity} in stock, {existing.batches?.filter((b) => b.quantity_remaining > 0).length || 0} batch{existing.batches?.filter((b) => b.quantity_remaining > 0).length === 1 ? '' : 'es'}). No second product is created: this delivery is saved as a <b>new batch</b> with its own quantity and expiry date.</div>
            <button type="button" onClick={dismiss}>Not this one</button>
          </div>
        )}
        <div className="form-grid">
          {editing
            ? <div className="readonly-field"><span>In stock</span><strong>{product?.quantity ?? form.quantity} units</strong><small>Total of all batches. Change it below by adding, editing or writing off a batch.</small></div>
            : <label><span>{existing ? 'Quantity received *' : 'Quantity *'}</span><input name="quantity" type="number" min="0" value={form.quantity} onChange={(e) => change('quantity', e.target.value)} placeholder="0" /></label>}
          <label><span>Unit price *</span><div className="money-input"><i>$</i><input name="unit_price" type="number" min="0" step=".01" value={form.unit_price} onChange={(e) => change('unit_price', e.target.value)} placeholder="0.00" /></div></label>
        </div>
        <div className="photo-field">
          <span>Photo <em>Optional</em></span>
          <div className="photo-row">
            <div className="photo-preview">{shownPhoto ? <img src={shownPhoto} alt="Product" /> : <ImagePlus size={22} aria-hidden="true" />}</div>
            <div className="photo-actions">
              <label className="button secondary photo-pick">{shownPhoto ? 'Change photo' : 'Upload photo'}<input type="file" name="photo" accept="image/jpeg,image/png,image/webp,image/gif" hidden onChange={(e) => { choosePhoto(e.target.files?.[0]); e.target.value = '' }} /></label>
              {shownPhoto && <button type="button" className="text-button" onClick={() => { setPhoto(null); setRemovePhoto(!!currentPhoto || removePhoto) }}>Remove photo</button>}
            </div>
          </div>
        </div>
        {!editing && (
          <div className="form-grid">
            <label><span>{existing ? 'Expiration date of this delivery' : 'Expiration date'} <em>Optional</em></span><input name="expiration_date" type="date" value={form.expiration_date || ''} onChange={(e) => change('expiration_date', e.target.value)} /></label>
            <label><span>Batch code <em>Optional</em></span><input name="batch_code" value={form.batch_code || ''} onChange={(e) => change('batch_code', e.target.value)} placeholder="Generated if empty" /></label>
          </div>
        )}
        {!existing && (
          <label>
            <span>Warn me before it expires <em>Optional</em></span>
            <div className="days-input"><input name="expiration_alert_days" type="number" min="0" max={MAX_ALERT_DAYS} step="1" value={form.expiration_alert_days ?? ''} onChange={(e) => change('expiration_alert_days', e.target.value)} placeholder={String(defaultDays)} /><i>days before expiry</i></div>
            <small className="field-hint">How early a batch of this product counts as “expiring soon”. Leave empty to use the standard {defaultDays} days.</small>
          </label>
        )}
        <label>
          <span>Alternative names <em>Optional</em></span>
          {form.alternative_names.map((n, i) => (
            <div className="alt-row" key={i}>
              <input value={n} onChange={(e) => setAlt(i, e.target.value)} placeholder="e.g. Coke" aria-label={`Alternative name ${i + 1}`} />
              {i > 0 && <button type="button" aria-label="Remove name" onClick={() => change('alternative_names', form.alternative_names.filter((_, x) => x !== i))}><X size={17} /></button>}
            </div>
          ))}
        </label>
        <button type="button" className="text-button" onClick={() => change('alternative_names', [...form.alternative_names, ''])}><Plus size={16} /> Add another name</button>
        <div className="modal-actions">
          <Button kind="secondary" onClick={() => navigate('/app/products')}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Saving…' : existing ? 'Add batch' : 'Save product'}</Button>
        </div>
      </form>
      {editing && product && <BatchPanel product={product} onChange={setProduct} />}
    </>
  )
}