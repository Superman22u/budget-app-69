import { useState } from 'react'
import { money } from './api'

type ChartLine = { dueDate: string; runningBudget: number; runningActual: number }

type Point = { date: string; budget: number; balance: number; index: number }

function dayNumber(iso: string): number {
  const [year, month, day] = iso.split('-').map(Number)
  return Date.UTC(year, month - 1, day) / 86400000
}

function fromDay(day: number): string {
  return new Date(day * 86400000).toISOString().slice(0, 10)
}

function addDays(iso: string, days: number): string {
  return fromDay(dayNumber(iso) + days)
}

function shortDate(iso: string): string {
  const [year, month, day] = iso.split('-')
  return `${day}.${month}.${year.slice(2)}`
}

function axisAmount(value: number): string {
  return new Intl.NumberFormat('de-CH', { maximumFractionDigits: 0 }).format(value)
}

function buildPoints(startDate: string, endDate: string, startAmount: number, lines: ChartLine[]): Point[] {
  const points: Point[] = [{ date: startDate, budget: startAmount, balance: startAmount, index: -1 }]
  lines.forEach((line, index) => {
    points.push({ date: line.dueDate, budget: Number(line.runningBudget), balance: Number(line.runningActual), index })
  })
  points.sort((left, right) => left.date.localeCompare(right.date) || left.index - right.index)
  const last = points[points.length - 1]
  if (last.date < endDate) points.push({ date: endDate, budget: last.budget, balance: last.balance, index: lines.length })
  return points
}

type Series = { name: string; color: string; lines: ChartLine[] }

export function BalanceChart({ startDate, days, startAmount, lines = [], series }: { startDate: string; days: number; startAmount: number; lines?: ChartLine[]; series?: Series[] }) {
  if (series && series.length > 1) return <CompareChart startDate={startDate} days={days} startAmount={startAmount} series={series} />
  const endDate = addDays(startDate, Math.max(0, days - 1))
  const points = buildPoints(startDate, endDate, Number(startAmount), lines)
  const minX = Math.min(...points.map((point) => dayNumber(point.date)))
  const maxX = Math.max(...points.map((point) => dayNumber(point.date)))
  const span = Math.max(1, maxX - minX)
  const values = points.flatMap((point) => [point.budget, point.balance])
  let minY = Math.min(...values)
  let maxY = Math.max(...values)
  if (minY === maxY) {
    minY -= 1
    maxY += 1
  }
  const pad = (maxY - minY) * 0.08
  minY -= pad
  maxY += pad
  const xOf = (date: string) => ((dayNumber(date) - minX) / span) * 100
  const yOf = (value: number) => 8 + ((maxY - value) / (maxY - minY)) * 84
  const path = (pick: (point: Point) => number) => points.map((point) => `${xOf(point.date)},${yOf(pick(point))}`).join(' ')
  const ticks = [0, 1, 2, 3].map((step) => maxY - ((maxY - minY) * step) / 3)
  const labels = span === 0 ? [fromDay(minX)] : [0, 1, 2, 3].map((step) => fromDay(Math.round(minX + (span * step) / 3)))
  const [active, setActive] = useState(points.length - 1)
  const current = points[Math.min(active, points.length - 1)]

  function choose(clientX: number, width: number, left: number) {
    const ratio = width ? ((clientX - left) / width) * 100 : 0
    let best = 0
    let bestDist = Infinity
    points.forEach((point, index) => {
      const dist = Math.abs(xOf(point.date) - ratio)
      if (dist < bestDist) {
        best = index
        bestDist = dist
      }
    })
    setActive(best)
  }

  return (
    <section className="card stack timeline" id="plan-balance">
      <div className="spread">
        <h2>Balance over time</h2>
        <div className="timeline-legend">
          <span><i className="swatch balance" /> Balance</span>
          <span><i className="swatch budget" /> Budget balance</span>
        </div>
      </div>
      <p className="timeline-readout">
        <strong>{shortDate(current.date)}</strong>
        {' · Balance '}{money(current.balance)}
        {' · Budget balance '}{money(current.budget)}
      </p>
      <div className="timeline-body">
        <div className="timeline-y">
          {ticks.map((tick, index) => <span key={index} style={{ top: `${yOf(tick)}%` }}>{axisAmount(tick)}</span>)}
        </div>
        <div
          className="timeline-plot"
          onPointerMove={(event) => {
            const rect = event.currentTarget.getBoundingClientRect()
            choose(event.clientX, rect.width, rect.left)
          }}
        >
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="timeline-svg" role="img" aria-label="Balance over the dates of this list">
            {ticks.map((tick, index) => <line key={index} x1="0" x2="100" y1={yOf(tick)} y2={yOf(tick)} className="timeline-grid" />)}
            {minY < 0 && maxY > 0 && <line x1="0" x2="100" y1={yOf(0)} y2={yOf(0)} className="timeline-zero" />}
            <polyline points={path((point) => point.budget)} className="timeline-line budget" />
            <polyline points={path((point) => point.balance)} className="timeline-line balance" />
          </svg>
          <span className="timeline-guide" style={{ left: `${xOf(current.date)}%` }} />
          <span className="timeline-dot" style={{ left: `${xOf(current.date)}%`, top: `${yOf(current.balance)}%` }} />
        </div>
        <div className="timeline-x">
          {labels.map((label, index) => <span key={`${label}-${index}`}>{shortDate(label)}</span>)}
        </div>
      </div>
      <p className="muted">Move along the line to read the balance on a date. The solid line is the balance. The dashed line is the budget balance. After the last row the line stays level until the end of the list.</p>
    </section>
  )
}

function CompareChart({ startDate, days, startAmount, series }: { startDate: string; days: number; startAmount: number; series: Series[] }) {
  const endDate = addDays(startDate, Math.max(0, days - 1))
  const built = series.map((item) => ({ ...item, points: buildPoints(startDate, endDate, Number(startAmount), item.lines) }))
  const dates = built.flatMap((item) => item.points.map((point) => dayNumber(point.date)))
  const minX = Math.min(...dates)
  const maxX = Math.max(...dates)
  const span = Math.max(1, maxX - minX)
  const values = built.flatMap((item) => item.points.map((point) => point.balance))
  let minY = Math.min(...values)
  let maxY = Math.max(...values)
  if (minY === maxY) {
    minY -= 1
    maxY += 1
  }
  const pad = (maxY - minY) * 0.08
  minY -= pad
  maxY += pad
  const xOf = (date: string) => ((dayNumber(date) - minX) / span) * 100
  const yOf = (value: number) => 8 + ((maxY - value) / (maxY - minY)) * 84
  const ticks = [0, 1, 2, 3].map((step) => maxY - ((maxY - minY) * step) / 3)
  const labels = span === 0 ? [fromDay(minX)] : [0, 1, 2, 3].map((step) => fromDay(Math.round(minX + (span * step) / 3)))
  const [activeDate, setActiveDate] = useState(endDate)
  const shownDate = activeDate < startDate ? startDate : activeDate > endDate ? endDate : activeDate

  function valueAt(points: Point[], date: string): number {
    let value = Number(startAmount)
    for (const point of points) {
      if (point.date <= date) value = point.balance
    }
    return value
  }

  function choose(clientX: number, width: number, left: number) {
    const ratio = width ? Math.min(1, Math.max(0, (clientX - left) / width)) : 0
    setActiveDate(fromDay(Math.round(minX + ratio * span)))
  }

  return (
    <section className="card stack timeline" id="plan-balance">
      <div className="spread">
        <h2>Balance over time</h2>
        <div className="timeline-legend">
          {built.map((item) => <span key={item.name}><i className="swatch" style={{ borderTopColor: item.color }} />{item.name}</span>)}
        </div>
      </div>
      <div className="timeline-readout compare">
        <strong>{shortDate(shownDate)}</strong>
        {built.map((item) => <span key={item.name}><i className="legend-dot" style={{ background: item.color }} />{item.name} · {money(valueAt(item.points, shownDate))}</span>)}
      </div>
      <div className="timeline-body">
        <div className="timeline-y">
          {ticks.map((tick, index) => <span key={index} style={{ top: `${yOf(tick)}%` }}>{axisAmount(tick)}</span>)}
        </div>
        <div
          className="timeline-plot"
          onPointerMove={(event) => {
            const rect = event.currentTarget.getBoundingClientRect()
            choose(event.clientX, rect.width, rect.left)
          }}
        >
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="timeline-svg" role="img" aria-label="Balance of each budget set over time">
            {ticks.map((tick, index) => <line key={index} x1="0" x2="100" y1={yOf(tick)} y2={yOf(tick)} className="timeline-grid" />)}
            {minY < 0 && maxY > 0 && <line x1="0" x2="100" y1={yOf(0)} y2={yOf(0)} className="timeline-zero" />}
            {built.map((item) => <polyline key={item.name} points={item.points.map((point) => `${xOf(point.date)},${yOf(point.balance)}`).join(' ')} className="timeline-line" style={{ stroke: item.color }} />)}
          </svg>
          <span className="timeline-guide" style={{ left: `${xOf(shownDate)}%` }} />
          {built.map((item) => <span key={item.name} className="timeline-dot" style={{ left: `${xOf(shownDate)}%`, top: `${yOf(valueAt(item.points, shownDate))}%`, background: item.color }} />)}
        </div>
        <div className="timeline-x">
          {labels.map((label, index) => <span key={`${label}-${index}`}>{shortDate(label)}</span>)}
        </div>
      </div>
      <p className="muted">Each color is one budget set. Move along the chart to read every balance on that date. A line stays level after its last row until the list ends.</p>
    </section>
  )
}
