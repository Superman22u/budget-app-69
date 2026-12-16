import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { api, money } from '../api'
import { BalanceChart } from '../balanceChart'
import { applySort } from '../sort'
import { Banner, SortHeader, SortLink, useBusy, useColumnSort } from '../ui'

type LinkRow = { id: string; bookingDate: string; description: string; amount: number; currency: string; chfAmount: number | null; provider: string }
type Line = {
  id: string
  dueDate: string
  description: string
  contactName: string | null
  direction: string
  currency: string
  amount: number
  exchangeRate: number | null
  chfAmount: number
  originalAmount: number | null
  adjusted: boolean
  actualChf: number | null
  familyMember: string | null
  category: string | null
  runningBudget: number
  runningActual: number
  paidWith: string | null
  setName: string | null
  asNeeded?: boolean
  countsInBalance: boolean
  parts: { description: string; chfAmount: number }[]
  otherCardChf: number | null
  links: LinkRow[]
}
const setColors = ['#1a4f8b', '#c4512c', '#2f7d4a', '#7a4ea3', '#0e7490', '#a16207', '#9d3b32', '#3f6212', '#9d174d', '#365314']

type Payload = { plan: { id: string; title: string; startDate: string; days: number; startAmount: number }; sets: { name: string }[]; lines: Line[] }
type SearchRow = { id: string; bookingDate: string; description: string; provider: string; currency: string; amount: number; chfAmount: number | null }

export function PlanPage() {
  const { id = '' } = useParams()
  const location = useLocation()
  const navigate = useNavigate()
  const [data, setData] = useState<Payload | null>(null)
  const [matching, setMatching] = useState<Line | null>(null)
  const [search, setSearch] = useState('')
  const [found, setFound] = useState<SearchRow[]>([])
  const [picked, setPicked] = useState<string[]>([])
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const { error, note, setNote, busy, run } = useBusy()
  const lineSort = useColumnSort('dueDate', 'asc')
  const matchSort = useColumnSort('date', 'desc')

  function load() {
    return api<Payload>(`/api/budget-plans/${id}`).then(setData)
  }

  async function saveAmount(line: Line, amount: number | null = Number(draft)) {
    if (amount != null && (!Number.isFinite(amount) || amount < 0)) throw new Error('Enter the amount for this row')
    await api(`/api/budget-plans/${id}/lines/${line.id}`, { method: 'PATCH', body: JSON.stringify({ amount }) })
    setEditing(null)
    setNote(amount == null ? 'This row uses the original budget amount again.' : 'This row uses the new amount. The budget entry is unchanged.')
    await load()
  }
  useEffect(() => { load().catch((caught) => setNote(caught.message)) }, [id])
  const ready = Boolean(data)
  useEffect(() => {
    const target = location.hash.slice(1)
    if (!target || !ready) return
    document.getElementById(target)?.scrollIntoView({ block: 'start' })
  }, [location.hash, ready])

  useEffect(() => {
    if (!matching) return
    const handle = setTimeout(() => {
      api<{ rows: SearchRow[] }>(`/api/search/transactions?q=${encodeURIComponent(search || matching.description)}`).then((result) => setFound(result.rows))
    }, 250)
    return () => clearTimeout(handle)
  }, [search, matching])

  const lines = applySort(data?.lines || [], lineSort.sort, lineSort.dir, (line) => {
    if (lineSort.sort === 'description') return line.description
    if (lineSort.sort === 'setName') return line.setName || ''
    if (lineSort.sort === 'budget') return Number(line.chfAmount)
    if (lineSort.sort === 'actual') return line.actualChf == null ? null : Number(line.actualChf)
    if (lineSort.sort === 'budgetBalance') return Number(line.runningBudget)
    if (lineSort.sort === 'balance') return Number(line.runningActual)
    return line.dueDate
  })

  if (!data) return <p className="muted">Loading the budget list…</p>
  return (
    <div className="page">
      <div className="spread">
        <div>
          <Link to="/budget">Budget</Link>
          <h1>{data.plan.title}</h1>
          <p className="muted">{data.plan.startDate} · {data.plan.days} days · starting {money(data.plan.startAmount)}</p>
        </div>
        <div className="row">
          <a className="btn secondary" href={`/api/budget-plans/${id}/export`}>Excel</a>
          <button className="btn" disabled={busy} onClick={() => run(async () => {
            const result = await api<{ linked: number }>(`/api/budget-plans/${id}/auto-match`, { method: 'POST' })
            setNote(`Linked ${result.linked} transactions. Rows with a known provider or a clear name were matched. Use Match on a row to choose the rest.`)
            await load()
          })}>Match transactions</button>
          <button className="btn secondary" onClick={() => run(async () => { await api(`/api/budget-plans/${id}/clear-matches`, { method: 'POST' }); setNote('Matches cleared.'); await load() })}>Clear matches</button>
          <button className="btn danger" type="button" onClick={() => run(async () => {
            if (!confirm('Delete this saved list? Budget entries and bank transactions stay.')) return
            await api(`/api/budget-plans/${id}`, { method: 'DELETE' })
            navigate('/budget')
          })}>Delete list</button>
        </div>
        <nav className="section-jump" aria-label="This list">
          <Link to="#plan-balance" className={location.hash === '#plan-balance' ? 'active' : undefined}>Balance over time</Link>
          <Link to="#plan-lines" className={location.hash === '#plan-lines' ? 'active' : undefined}>The list</Link>
        </nav>
      </div>
      <Banner error={error} note={note} />
      <p className="muted">A card payment such as Liberty is the amount that leaves the bank. An entry set to Paid with Liberty stays in this list and is left out of the balance and the chart, because that money is already inside the Liberty payment. Match links the card payment to the bank debit, and the cell row to the card purchase. Create the list again after choosing Paid with. Anything the app cannot recognise can be chosen by hand. Change sets another budget amount for this row only, when this time is different. Remove leaves a row out of this list when it does not apply this time. The budget entry stays for the next list.</p>
      {(data.sets || []).length > 1 ? (
        <BalanceChart
          startDate={data.plan.startDate}
          days={data.plan.days}
          startAmount={data.plan.startAmount}
          series={(data.sets || []).map((set, index) => ({
            name: set.name,
            color: setColors[index % setColors.length],
            lines: data.lines.filter((line) => line.countsInBalance && line.setName === set.name),
          }))}
        />
      ) : (
        <BalanceChart startDate={data.plan.startDate} days={data.plan.days} startAmount={data.plan.startAmount} lines={data.lines.filter((line) => line.countsInBalance)} />
      )}
      <section id="plan-lines" className="stack">
      <h2>The list</h2>
      {(data.sets || []).length > 1 && <p className="muted">Each color is one budget set. A row’s balance belongs to that set only.</p>}
      <div className="card table-wrap">
        <table>
          <thead>
            <tr>
              <SortHeader label="Date" column="dueDate" first="asc" {...lineSort} />
              {(data.sets || []).length > 0 && <SortHeader label="Budget set" column="setName" {...lineSort} />}
              <SortHeader label="Description" column="description" className="wrap" {...lineSort} />
              <SortHeader label="Budget" column="budget" first="desc" {...lineSort} />
              <SortHeader label="Actual" column="actual" first="desc" {...lineSort} />
              <SortHeader label="Budget balance" column="budgetBalance" first="desc" {...lineSort} />
              <SortHeader label="Balance" column="balance" first="desc" {...lineSort} />
              <th></th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => (
              <tr key={line.id} className={[line.adjusted ? 'line-adjusted' : '', line.paidWith ? 'line-included' : ''].filter(Boolean).join(' ') || undefined}>
                <td data-label="Date">{line.dueDate}</td>
                {(data.sets || []).length > 0 && <td data-label="Budget set">{line.setName ? <span className="budget-name"><i className="legend-dot" style={{ background: setColors[(data.sets || []).findIndex((set) => set.name === line.setName) % setColors.length] }} />{line.setName}</span> : '—'}</td>}
                <td className="wrap" data-label="Description">
                  {line.description}
                  {line.paidWith ? <span className="tag">Paid with {line.paidWith}</span> : null}
                  {line.asNeeded ? <span className="tag">As needed</span> : null}
                  <div className="muted">{[line.contactName, line.familyMember, line.category].filter(Boolean).join(' · ')}</div>
                  {!!line.parts.length && line.parts.map((part, index) => <div className="muted" key={`${part.description}-${index}`}>Includes {part.description} · {money(part.chfAmount)}</div>)}
                  {line.otherCardChf != null && line.otherCardChf !== 0 && <div className="muted">Other card spending {money(line.otherCardChf)}</div>}
                  {!!line.links.length && <div className="muted">{line.links.length} linked · {line.links.map((link) => link.description).slice(0, 2).join('; ')}</div>}
                </td>
                <td className={line.chfAmount < 0 ? 'debit' : 'credit'} data-label="Budget">
                  {editing === line.id ? (
                    <form onSubmit={(event) => { event.preventDefault(); run(async () => { await saveAmount(line) }) }}>
                      <input className="amount-edit" type="number" min="0" step="0.01" value={draft} onChange={(event) => setDraft(event.target.value)} autoFocus />
                      <div className="row">
                        <button className="btn small" type="submit" disabled={busy}>Save</button>
                        <button className="btn small secondary" type="button" onClick={() => setEditing(null)}>Cancel</button>
                      </div>
                    </form>
                  ) : (
                    <>
                      {money(line.amount, line.currency)}
                      {line.currency !== 'CHF' && <div className="muted">{money(line.chfAmount)} · rate {line.exchangeRate}</div>}
                      {line.adjusted && line.originalAmount != null && <div className="muted">This time · was {money(line.originalAmount, line.currency)}</div>}
                      <div className="row">
                        <button className="btn small ghost" type="button" onClick={() => { setEditing(line.id); setDraft(Math.abs(line.amount).toFixed(2)) }}>Change</button>
                        {line.adjusted && <button className="btn small ghost" type="button" disabled={busy} onClick={() => run(async () => { await saveAmount(line, null) })}>Use original</button>}
                      </div>
                    </>
                  )}
                </td>
                <td className={line.actualChf != null && line.actualChf < 0 ? 'debit' : 'credit'} data-label="Actual">{line.actualChf == null ? '—' : money(line.actualChf)}</td>
                <td className={line.countsInBalance && line.runningBudget < 0 ? 'debit' : line.countsInBalance ? 'credit' : undefined} data-label="Budget balance">{line.countsInBalance ? money(line.runningBudget) : '—'}</td>
                <td className={line.countsInBalance && line.runningActual < 0 ? 'debit' : line.countsInBalance ? 'credit' : undefined} data-label="Balance">{line.countsInBalance ? money(line.runningActual) : '—'}</td>
                <td data-label="">
                  <div className="row">
                    <button className="btn small secondary" onClick={() => { setMatching(line); setPicked(line.links.map((link) => link.id)); setSearch(line.contactName || line.description) }}>Match</button>
                    <button className="btn small danger" disabled={busy} onClick={() => run(async () => {
                      if (!confirm('Remove this row from the list? It is left out this time. The budget entry stays.')) return
                      await api(`/api/budget-plans/${id}/lines/${line.id}`, { method: 'DELETE' })
                      if (matching?.id === line.id) setMatching(null)
                      setNote('Row removed from this list.')
                      await load()
                    })}>Remove</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!data.lines.length && <p className="empty muted">Nothing falls in this window. Check the first pay date and how many times each entry repeats.</p>}
      </div>
      </section>
      {matching && (
        <dialog open className="modal" onClose={() => setMatching(null)}>
          <h2>Match {matching.description}</h2>
          <p className="muted">Budgeted {money(matching.chfAmount)}. Search and tick the transactions that belong to this row.</p>
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search transactions" />
          <div className="sort-row">
            <SortLink label="Date" column="date" first="desc" {...matchSort} />
            <SortLink label="Description" column="description" {...matchSort} />
            <SortLink label="Amount" column="amount" first="desc" {...matchSort} />
          </div>
          <div>
            {applySort(found, matchSort.sort, matchSort.dir, (row) => {
              if (matchSort.sort === 'description') return row.description
              if (matchSort.sort === 'amount') return row.chfAmount ?? row.amount
              return row.bookingDate
            }).map((row) => (
              <label className="check" key={row.id}>
                <input type="checkbox" checked={picked.includes(row.id)} onChange={(event) => setPicked(event.target.checked ? [...picked, row.id] : picked.filter((item) => item !== row.id))} />
                <span>{row.bookingDate} · {row.provider}<br />{row.description}<br /><strong>{row.currency === 'CHF' ? money(row.amount) : `${money(row.amount, row.currency)} · ${money(row.chfAmount)}`}</strong></span>
              </label>
            ))}
            {!found.length && <p className="muted">No transactions found.</p>}
          </div>
          <div className="row">
            <button className="btn" disabled={busy} onClick={() => run(async () => {
              await api(`/api/budget-plans/${id}/lines/${matching.id}/links`, { method: 'PUT', body: JSON.stringify({ transactionIds: picked }) })
              setMatching(null)
              setNote('Row updated with the selected transactions.')
              await load()
            })}>Save match</button>
            <button className="btn secondary" onClick={() => setMatching(null)}>Close</button>
          </div>
        </dialog>
      )}
    </div>
  )
}
