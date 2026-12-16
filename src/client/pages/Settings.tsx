import { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { api, today } from '../api'
import { applySort } from '../sort'
import { Banner, SortHeader, SortLink, useBusy, useColumnSort } from '../ui'

type Settings = {
  emailEnabled: boolean
  rates: { id: string; currency: string; rateToChf: number; asOf: string }[]
  categories: { id: string; name: string; kind: string }[]
  family: { id: string; name: string }[]
  rules: { id: string; pattern: string; category: string; priority: number }[]
}

export function SettingsPage() {
  const [data, setData] = useState<Settings | null>(null)
  const [currency, setCurrency] = useState('EUR')
  const [rate, setRate] = useState('')
  const [asOf, setAsOf] = useState(today())
  const [category, setCategory] = useState('')
  const [kind, setKind] = useState('spending')
  const [name, setName] = useState('')
  const [notice, setNotice] = useState<{ section: 'categories' | 'family'; message: string } | null>(null)
  const noticeRef = useRef<HTMLDivElement>(null)
  const location = useLocation()
  const { error, note, setNote, run } = useBusy()
  const rateSort = useColumnSort('asOf', 'desc')
  const categorySort = useColumnSort('name', 'asc')
  const familySort = useColumnSort('name', 'asc')
  const ruleSort = useColumnSort('pattern', 'asc')

  function load() { return api<Settings>('/api/settings').then(setData) }
  useEffect(() => { load().catch((caught) => setNote(caught.message)) }, [])
  useEffect(() => { noticeRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }) }, [notice])
  useEffect(() => {
    const id = location.hash.slice(1)
    if (!id) return
    document.getElementById(id)?.scrollIntoView({ block: 'start' })
  }, [location.hash])

  function remove(section: 'categories' | 'family', path: string) {
    setNotice(null)
    void run(async () => {
      try {
        await api(path, { method: 'DELETE' })
        await load()
      } catch (caught) {
        setNotice({ section, message: caught instanceof Error ? caught.message : 'Something went wrong' })
      }
    })
  }

  return (
    <div className="page">
      <div className="spread">
        <h1>Settings</h1>
        <nav className="page-jump" aria-label="Settings sections">
          <Link to="#settings-rates">Exchange rates</Link>
          <Link to="#settings-categories">Categories</Link>
          <Link to="#settings-family">Family</Link>
          <Link to="#settings-rules">Category rules</Link>
        </nav>
      </div>
      <Banner error={error} note={note} />
      <p className="muted">{data?.emailEnabled ? 'Password reset email is switched on.' : 'Password reset email is not configured. An administrator can still set a new password under Users.'}</p>
      <section className="card stack" id="settings-rates">
        <h2>Exchange rates to CHF</h2>
        <p className="muted">Used when a budget line or an imported transaction is in EUR or USD and the file itself does not contain the bank’s rate. One euro at 0.95 means 1 EUR is 0.95 CHF.</p>
        <form className="grid-3" onSubmit={(event) => { event.preventDefault(); run(async () => { const result = await api<{ updatedTransactions: number }>('/api/rates', { method: 'POST', body: JSON.stringify({ currency, rateToChf: Number(rate), asOf }) }); setNote(`Rate saved. Updated ${result.updatedTransactions} transactions that had no CHF amount.`); await load() }) }}>
          <input value={currency} onChange={(event) => setCurrency(event.target.value.toUpperCase())} maxLength={3} />
          <input type="number" step="0.0001" placeholder="CHF for 1 unit" value={rate} onChange={(event) => setRate(event.target.value)} required />
          <input type="date" value={asOf} onChange={(event) => setAsOf(event.target.value)} />
          <button className="btn" type="submit">Save rate</button>
        </form>
        {!!data?.rates.length && (
          <div className="sort-row">
            <SortLink label="Currency" column="currency" {...rateSort} />
            <SortLink label="Rate" column="rate" first="desc" {...rateSort} />
            <SortLink label="Date" column="asOf" first="desc" {...rateSort} />
          </div>
        )}
        <div className="stripes">
          {applySort(data?.rates || [], rateSort.sort, rateSort.dir, (row) => {
            if (rateSort.sort === 'currency') return row.currency
            if (rateSort.sort === 'rate') return Number(row.rateToChf)
            return String(row.asOf)
          }).map((row) => (
            <div className="spread" key={row.id}><span>1 {row.currency} = {row.rateToChf} CHF · {String(row.asOf).slice(0, 10)}</span><button className="btn small danger" onClick={() => run(async () => { await api(`/api/rates/${row.id}`, { method: 'DELETE' }); await load() })}>Delete</button></div>
          ))}
        </div>
      </section>
      <section className="card stack" id="settings-categories">
        <h2>Categories</h2>
        <p className="muted">A category stays while a budget entry, a saved list, or a transaction still uses it.</p>
        {notice?.section === 'categories' && <div ref={noticeRef}><Banner error={notice.message} /></div>}
        <form className="row" onSubmit={(event) => { event.preventDefault(); run(async () => { await api('/api/categories', { method: 'POST', body: JSON.stringify({ name: category, kind }) }); setCategory(''); await load() }) }}>
          <input value={category} onChange={(event) => setCategory(event.target.value)} placeholder="New category" />
          <select value={kind} onChange={(event) => setKind(event.target.value)}><option value="spending">Spending</option><option value="budget">Budget</option></select>
          <button className="btn" type="submit">Add</button>
        </form>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <SortHeader label="Name" column="name" {...categorySort} />
                <SortHeader label="Kind" column="kind" {...categorySort} />
                <th className="action"></th>
              </tr>
            </thead>
            <tbody>
              {applySort(data?.categories || [], categorySort.sort, categorySort.dir, (row) => categorySort.sort === 'kind' ? row.kind : row.name).map((row) => (
                <tr key={row.id}>
                  <td data-label="Name">{row.name}</td>
                  <td data-label="Kind">{row.kind === 'budget' ? 'Budget' : 'Spending'}</td>
                  <td className="action" data-label=""><button className="btn small danger" type="button" onClick={() => remove('categories', `/api/categories/${row.id}`)}>Delete</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          {!data?.categories.length && <p className="empty muted">No categories yet.</p>}
        </div>
      </section>
      <section className="card stack" id="settings-family">
        <h2>Family</h2>
        <p className="muted">A name stays while a budget entry or a saved list still uses it.</p>
        {notice?.section === 'family' && <div ref={noticeRef}><Banner error={notice.message} /></div>}
        <form className="row" onSubmit={(event) => { event.preventDefault(); run(async () => { await api('/api/family', { method: 'POST', body: JSON.stringify({ name }) }); setName(''); await load() }) }}>
          <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Name" />
          <button className="btn" type="submit">Add</button>
        </form>
        {!!data?.family.length && (
          <div className="sort-row">
            <SortLink label="Name" column="name" {...familySort} />
          </div>
        )}
        <div className="stripes">
          {applySort(data?.family || [], familySort.sort, familySort.dir, (row) => row.name).map((row) => <div className="spread" key={row.id}><span>{row.name}</span><button className="btn small danger" onClick={() => remove('family', `/api/family/${row.id}`)}>Delete</button></div>)}
        </div>
      </section>
      <section className="card stack" id="settings-rules">
        <h2>Category rules</h2>
        <p className="muted">If a description contains the pattern, that category is suggested on import.</p>
        {!!data?.rules.length && (
          <div className="sort-row">
            <SortLink label="Pattern" column="pattern" {...ruleSort} />
            <SortLink label="Category" column="category" {...ruleSort} />
            <SortLink label="Priority" column="priority" first="desc" {...ruleSort} />
          </div>
        )}
        <div className="stripes">
          {applySort(data?.rules || [], ruleSort.sort, ruleSort.dir, (row) => {
            if (ruleSort.sort === 'category') return row.category
            if (ruleSort.sort === 'priority') return Number(row.priority)
            return row.pattern
          }).map((row) => <div className="spread" key={row.id}><span>{row.pattern} → {row.category}</span><button className="btn small danger" onClick={() => run(async () => { await api(`/api/rules/${row.id}`, { method: 'DELETE' }); await load() })}>Delete</button></div>)}
        </div>
      </section>
    </div>
  )
}
