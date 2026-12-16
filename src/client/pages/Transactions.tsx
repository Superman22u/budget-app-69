import { useEffect, useState, type ChangeEvent } from 'react'
import { api, money, rateText } from '../api'
import { nextColumnSort } from '../sort'
import { Banner, useBusy, useUser } from '../ui'

type Row = {
  id: string
  sourceKind: string
  provider: string
  accountRef: string | null
  cardRef: string | null
  bookingDate: string
  valueDate: string | null
  description: string
  details: string | null
  currency: string
  amount: number
  chfAmount: number | null
  exchangeRate: number | null
  category: string | null
  familyMember: string | null
  importFile: string | null
  hidden: boolean
}

const columns = [
  ['bookingDate', 'Date'],
  ['description', 'Description'],
  ['familyMember', 'For'],
  ['provider', 'Source'],
  ['category', 'Category'],
  ['amount', 'Amount'],
  ['chfAmount', 'CHF'],
] as const

const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

function chfOf(row: Row): number | null {
  if (row.chfAmount != null) return Number(row.chfAmount)
  if (row.currency === 'CHF') return Number(row.amount)
  return null
}

function nextMonth(key: string): string {
  const [year, month] = key.split('-').map(Number)
  const date = new Date(Date.UTC(year, month, 1))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
}

function MonthChart({ rows, flow }: { rows: Row[]; flow: string }) {
  const buckets = new Map<string, { payment: number; income: number }>()
  let missing = 0
  for (const row of rows) {
    const signed = Number(row.amount)
    const value = chfOf(row)
    if (value == null) {
      missing += 1
      continue
    }
    if (signed === 0) continue
    const key = row.bookingDate.slice(0, 7)
    const bucket = buckets.get(key) || { payment: 0, income: 0 }
    if (signed < 0) bucket.payment += Math.abs(value)
    else bucket.income += Math.abs(value)
    buckets.set(key, bucket)
  }
  const keys = [...buckets.keys()].sort()
  const months: { key: string; payment: number; income: number }[] = []
  if (keys.length) {
    for (let key = keys[0]; key <= keys[keys.length - 1]; key = nextMonth(key)) {
      months.push({ key, ...(buckets.get(key) || { payment: 0, income: 0 }) })
    }
  }
  const showPayment = flow !== 'income'
  const showIncome = flow !== 'expense'
  const max = Math.max(1, ...months.flatMap((month) => [showPayment ? month.payment : 0, showIncome ? month.income : 0]))
  const [active, setActive] = useState('')
  const shown = months.find((month) => month.key === active) || months[months.length - 1]
  if (!months.length) return null
  return (
    <section className="card stack">
      <div className="spread">
        <h2>By month</h2>
        <div className="timeline-legend">
          {showPayment && <span><i className="swatch pay" />Payment</span>}
          {showIncome && <span><i className="swatch" />Income</span>}
        </div>
      </div>
      {shown && (
        <p className="timeline-readout month-readout">
          <strong>{monthNames[Number(shown.key.slice(5)) - 1]} {shown.key.slice(0, 4)}</strong>
          {showPayment && <span className="debit">Payment {money(shown.payment)}</span>}
          {showIncome && <span className="credit">Income {money(shown.income)}</span>}
        </p>
      )}
      <div className="month-chart">
        {months.map((month) => (
          <button key={month.key} type="button" className={month.key === shown?.key ? 'month-col active' : 'month-col'} onPointerEnter={() => setActive(month.key)} onFocus={() => setActive(month.key)}>
            <span className="month-bars">
              {showPayment && <i className="pay" style={{ height: `${(month.payment / max) * 100}%` }} />}
              {showIncome && <i className="in" style={{ height: `${(month.income / max) * 100}%` }} />}
            </span>
            <span className="muted">{month.key.slice(5)}.{month.key.slice(2, 4)}</span>
          </button>
        ))}
      </div>
      {missing > 0 && <p className="muted">{missing} {missing === 1 ? 'row has' : 'rows have'} no CHF amount, so {missing === 1 ? 'it is' : 'they are'} left out of the chart.</p>}
    </section>
  )
}

export function TransactionsPage() {
  const me = useUser()
  const admin = me.role === 'admin'
  const [rows, setRows] = useState<Row[]>([])
  const [total, setTotal] = useState(0)
  const [categories, setCategories] = useState<string[]>([])
  const [family, setFamily] = useState<string[]>([])
  const [providers, setProviders] = useState<string[]>([])
  const [source, setSource] = useState('')
  const [query, setQuery] = useState('')
  const [provider, setProvider] = useState('')
  const [category, setCategory] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [flow, setFlow] = useState('')
  const [sort, setSort] = useState('')
  const [dir, setDir] = useState<'asc' | 'desc'>('asc')
  const [remember, setRemember] = useState(false)
  const { error, note, setNote, busy, run } = useBusy()

  function url() {
    const params = new URLSearchParams()
    if (sort) { params.set('sort', sort); params.set('dir', dir) }
    if (source) params.set('source', source)
    if (query) params.set('q', query)
    if (provider) params.set('provider', provider)
    if (category) params.set('category', category)
    if (from) params.set('from', from)
    if (to) params.set('to', to)
    if (flow) params.set('flow', flow)
    return `/api/transactions?${params}`
  }

  function load() {
    return Promise.all([
      api<{ rows: Row[]; total: number }>(url()),
      api<{ categories: string[]; providers: string[]; family: string[] }>('/api/transactions/meta'),
    ]).then(([list, meta]) => {
      setRows(list.rows)
      setTotal(list.total)
      setCategories(meta.categories)
      setFamily(meta.family || [])
      setProviders(meta.providers)
    })
  }

  useEffect(() => { load().catch((caught) => setNote(caught.message)) }, [source, provider, category, from, to, flow, sort, dir])

  async function onFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    await run(async () => {
      const body = new FormData()
      body.set('file', file)
      const result = await api<{ provider: string; imported: number; skipped: number; missingChf: number }>(`/api/import?expect=money`, { method: 'POST', body })
      setNote(`${result.provider}: imported ${result.imported}, skipped ${result.skipped} already stored.${result.missingChf ? ` ${result.missingChf} rows have no CHF amount yet. Add a rate in Settings.` : ''}`)
      await load()
    })
  }

  function toggle(column: string) {
    const next = nextColumnSort({ sort, dir }, column)
    setSort(next.sort)
    setDir(next.dir)
  }

  const exportParams = new URLSearchParams()
  if (source) exportParams.set('source', source)
  if (query) exportParams.set('q', query)
  if (provider) exportParams.set('provider', provider)
  if (category) exportParams.set('category', category)
  if (from) exportParams.set('from', from)
  if (to) exportParams.set('to', to)
  if (flow) exportParams.set('flow', flow)

  return (
    <div className="page">
      <div className="spread">
        <h1>Transactions</h1>
        <div className="row">
          <a className="btn secondary" href={`/api/transactions/export?${exportParams}`}>Excel</a>
          <label className="btn">Import CSV, Excel, or PDF<input type="file" accept=".csv,.xlsx,.xls,.pdf" onChange={onFile} /></label>
        </div>
      </div>
      <Banner error={error} note={note} />
      <p className="muted">UBS and Revolut CSV, Raiffeisen PDF, Viseca CSV, Swisscard CSV or Excel, Liberty Excel, and UBS Visa CSV or PDF. Importing the same download again skips rows that are already stored. Card files and the bank payment of that card stay separate, so a Liberty budget can use the card lines.</p>
      {admin && <p className="muted">Hide keeps a transaction on your lists and leaves it out of every other account.</p>}
      <div className="row">
        <button className={`btn ${source === '' ? '' : 'secondary'}`} onClick={() => setSource('')}>All</button>
        <button className={`btn ${source === 'bank' ? '' : 'secondary'}`} onClick={() => setSource('bank')}>Bank</button>
        <button className={`btn ${source === 'creditcard' ? '' : 'secondary'}`} onClick={() => setSource('creditcard')}>Cards</button>
        <button className="btn secondary" disabled={busy} onClick={() => run(async () => {
          const result = await api<{ updated: number }>('/api/transactions/categorize', { method: 'POST' })
          setNote(`Filled ${result.updated} empty categories from your rules.`)
          await load()
        })}>Fill empty categories</button>
      </div>
      <div className="filters">
        <input placeholder="Search description, person, card, file" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') load() }} />
        <select value={provider} onChange={(event) => setProvider(event.target.value)}><option value="">Every source</option>{providers.map((item) => <option key={item}>{item}</option>)}</select>
        <select value={category} onChange={(event) => setCategory(event.target.value)}><option value="">Every category</option><option value="__none__">Uncategorized</option>{categories.map((item) => <option key={item}>{item}</option>)}</select>
        <select value={flow} onChange={(event) => setFlow(event.target.value)} aria-label="Payment or income">
          <option value="">Payment and income</option>
          <option value="expense">Payment</option>
          <option value="income">Income</option>
        </select>
        <input type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
        <input type="date" value={to} onChange={(event) => setTo(event.target.value)} />
        <button className="btn secondary" onClick={() => load()}>Search</button>
        <label className="check"><input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} /> Remember the next category for similar text</label>
      </div>
      <MonthChart rows={rows} flow={flow} />
      <div className="card table-wrap">
        <table>
          <thead>
            <tr>
              {columns.map(([key, label]) => <th key={key}><button onClick={() => toggle(key)}>{label}{sort === key ? (dir === 'asc' ? ' ↑' : ' ↓') : ''}</button></th>)}
              {admin && <th>Hide</th>}
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className={row.hidden ? 'tx-hidden' : undefined}>
                <td data-label="Date">{row.bookingDate}{row.valueDate && row.valueDate !== row.bookingDate ? <div className="muted">value {row.valueDate}</div> : null}</td>
                <td className="wrap" data-label="Description">{row.description}{row.details ? <div className="muted">{row.details}</div> : null}<div className="muted">{[row.accountRef, row.cardRef, row.importFile].filter(Boolean).join(' · ')}</div></td>
                <td className="person-cell" data-label="For">
                  <select className="person-pick" title={row.familyMember || undefined} value={row.familyMember || ''} onChange={(event) => run(async () => {
                    const familyMember = event.target.value || null
                    await api(`/api/transactions/${row.id}`, { method: 'PATCH', body: JSON.stringify({ familyMember }) })
                    setRows((current) => current.map((item) => item.id === row.id ? { ...item, familyMember } : item))
                  })}>
                    <option value="">—</option>
                    {(row.familyMember && !family.includes(row.familyMember) ? [row.familyMember, ...family] : family).map((item) => <option key={item}>{item}</option>)}
                  </select>
                </td>
                <td data-label="Source">{row.provider}<div className="muted">{row.sourceKind}</div></td>
                <td data-label="Category">
                  <select value={row.category || ''} onChange={(event) => run(async () => {
                    const nextCategory = event.target.value || null
                    await api(`/api/transactions/${row.id}`, { method: 'PATCH', body: JSON.stringify({ category: nextCategory, remember }) })
                    setRows((current) => current.map((item) => item.id === row.id ? { ...item, category: nextCategory } : item))
                  })}>
                    <option value="">—</option>
                    {categories.map((item) => <option key={item}>{item}</option>)}
                  </select>
                </td>
                <td className={row.amount < 0 ? 'debit' : 'credit'} data-label="Amount">{money(row.amount, row.currency)}</td>
                <td className={row.chfAmount != null && row.chfAmount < 0 ? 'debit' : 'credit'} data-label="CHF">
                  {row.currency === 'CHF' ? money(row.amount) : row.chfAmount == null ? '—' : money(row.chfAmount)}
                  {row.currency !== 'CHF' && <div className="muted">{row.exchangeRate ? `rate ${rateText(row.exchangeRate)}` : 'no rate'}</div>}
                </td>
                {admin && <td data-label="Hide">
                  <label className="check hide-check">
                    <input type="checkbox" checked={row.hidden} disabled={busy} onChange={(event) => {
                      const hidden = event.target.checked
                      run(async () => {
                        await api(`/api/transactions/${row.id}`, { method: 'PATCH', body: JSON.stringify({ hidden }) })
                        setRows((current) => current.map((item) => item.id === row.id ? { ...item, hidden } : item))
                      })
                    }} />
                    Hide
                  </label>
                </td>}
                <td className="action" data-label=""><button className="btn small danger" onClick={() => run(async () => { if (!confirm('Delete this transaction?')) return; await api(`/api/transactions/${row.id}`, { method: 'DELETE' }); setRows((current) => current.filter((item) => item.id !== row.id)); setTotal((current) => Math.max(0, current - 1)) })}>Delete</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <p className="empty muted">No transactions for this filter.</p>}
      </div>
      <p className="muted">{total} {total === 1 ? 'transaction' : 'transactions'}</p>
    </div>
  )
}
