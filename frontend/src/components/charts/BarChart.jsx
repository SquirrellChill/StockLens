import { useEffect, useRef, useState } from 'react'

/**
 * Responsive SVG bar chart. data: [{ label, value }].
 * - Measures its own width, so text stays readable on phones (no shrunken viewBox).
 * - Thins x labels and hides value labels when there are many bars (hover/tap a bar for its value).
 * - highlight: index of the emphasised bar (default: last; -1 for none). tone: 'green' | 'amber'.
 */
export default function BarChart({ data, format = (v) => v, height = 230, highlight, tone = 'green' }) {
  const wrap = useRef(null)
  const [W, setW] = useState(560)
  useEffect(() => {
    const el = wrap.current
    if (!el) return undefined
    const measure = () => setW(Math.max(260, Math.round(el.clientWidth)))
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const n = data.length || 1
  const hi = highlight === undefined ? n - 1 : highlight
  const padL = 6, padR = 6, padT = 24, padB = 30
  const max = Math.max(...data.map((d) => d.value), 0)
  const top = max > 0 ? max : 1
  const innerH = height - padT - padB
  const slot = (W - padL - padR) / n
  const barW = Math.max(3, Math.min(46, slot * (n > 14 ? 0.7 : 0.6)))
  const every = n > 14 ? Math.ceil(n / (W < 400 ? 5 : 8)) : n > 8 ? 2 : 1
  const showValues = n <= 8 && W >= 330
  const summary = data.map((d) => `${d.label}: ${format(d.value)}`).join(', ')

  return (
    <div className="chart-wrap" ref={wrap}>
      <svg className="chart" width={W} height={height} viewBox={`0 0 ${W} ${height}`} role="img" aria-label={`Bar chart. ${summary}`}>
        {[0, 0.5, 1].map((t) => <line key={t} x1={padL} x2={W - padR} y1={padT + innerH * (1 - t)} y2={padT + innerH * (1 - t)} className="chart-grid" />)}
        {data.map((d, i) => {
          const h = (d.value / top) * innerH
          const x = padL + slot * i + (slot - barW) / 2
          return (
            <g key={`${d.label}-${i}`}>
              <rect x={x} y={padT + innerH - h} width={barW} height={Math.max(h, d.value > 0 ? 2 : 0)} rx={Math.min(6, barW / 2)} className={`chart-bar ${tone}${i === hi ? ' today' : ''}`}>
                <title>{`${d.label}: ${format(d.value)}`}</title>
              </rect>
              {showValues && d.value > 0 && <text x={x + barW / 2} y={padT + innerH - h - 6} textAnchor="middle" className="chart-val">{format(d.value)}</text>}
              {(i % every === 0 || i === hi) && i % every === 0 && <text x={x + barW / 2} y={height - 9} textAnchor="middle" className="chart-label">{d.label}</text>}
            </g>
          )
        })}
      </svg>
    </div>
  )
}