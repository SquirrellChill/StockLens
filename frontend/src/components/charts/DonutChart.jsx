/** SVG donut with a legend. segments: [{ key, label, value, color }]. */
export default function DonutChart({ segments, centerLabel = 'units' }) {
  const total = segments.reduce((s, x) => s + x.value, 0)
  const R = 54, C = 2 * Math.PI * R
  let offset = 0
  return (
    <div className="donut-wrap">
      <svg className="donut" viewBox="0 0 140 140" role="img" aria-label={`Donut chart. ${segments.map((s) => `${s.label}: ${s.value}`).join(', ')}`}>
        <circle cx="70" cy="70" r={R} fill="none" stroke="#eef2f0" strokeWidth="18" />
        {total > 0 && segments.filter((s) => s.value > 0).map((s) => {
          const len = (s.value / total) * C
          const el = <circle key={s.key} cx="70" cy="70" r={R} fill="none" stroke={s.color} strokeWidth="18" strokeDasharray={`${len} ${C - len}`} strokeDashoffset={-offset} transform="rotate(-90 70 70)"><title>{`${s.label}: ${s.value}`}</title></circle>
          offset += len
          return el
        })}
        <text x="70" y="68" textAnchor="middle" className="donut-total">{total}</text>
        <text x="70" y="86" textAnchor="middle" className="chart-label">{centerLabel}</text>
      </svg>
      <ul className="donut-legend">
        {segments.map((s) => (
          <li key={s.key}><i style={{ background: s.color }} /><span>{s.label}</span><b>{s.value}</b><small>{total ? Math.round((s.value / total) * 100) : 0}%</small></li>
        ))}
      </ul>
    </div>
  )
}
