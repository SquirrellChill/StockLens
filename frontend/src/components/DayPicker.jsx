import { useRef } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react'
import { addDays, localToday } from '../utils/expiry'

const pretty = (iso) =>
  new Intl.DateTimeFormat('en', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(`${iso}T12:00:00`))

/** Calendar control: pick ANY day (past or future) with the native picker, or step with the arrows. value/onChange use YYYY-MM-DD. */
export default function DayPicker({ value, onChange }) {
  const input = useRef(null)
  const today = localToday()
  const open = () => { try { input.current?.showPicker() } catch { input.current?.focus() } }
  const set = (v) => v && onChange(v)

  return (
    <div className="day-picker">
      <button type="button" className="dp-step" aria-label="Previous day" onClick={() => set(addDays(value, -1))}><ChevronLeft size={17} /></button>
      <div className="dp-field">
        <button type="button" className="dp-label" onClick={open}><CalendarDays size={16} /> {pretty(value)}</button>
        {/* Invisible native date input under the label; no min/max, so every day is selectable. */}
        <input ref={input} type="date" aria-label="Choose a date" value={value} onChange={(e) => set(e.target.value)} tabIndex={-1} />
      </div>
      <button type="button" className="dp-step" aria-label="Next day" onClick={() => set(addDays(value, 1))}><ChevronRight size={17} /></button>
      {value !== today && <button type="button" className="dp-today" onClick={() => set(today)}>Today</button>}
    </div>
  )
}
