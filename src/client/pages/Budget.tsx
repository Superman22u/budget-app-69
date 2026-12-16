import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { api, money, today } from '../api'
import { applySort } from '../sort'
import { Banner, SortHeader, SortLink, useBusy, useColumnSort, useUser } from '../ui'

type Entry = {
  id: string
  firstPayDate: string
  frequency: string
  intervalCount: number
  occurrenceCount: number | null
  untilDate: string | null
  description: string
  contactName: string | null
  direction: 'expense' | 'income'
  amount: number
  currency: string
  exchangeRate: number | null
  chfAmount: number
  familyMember: string | null
  category: string | null
  costKind: string | null
  inflationPercent: number
  notes: string | null
  schedule: string
  weekendShift: 'keep' | 'before' | 'after'
  paidWith: string | null
  change: 'edited' | 'added' | 'removed' | null
  hidden?: boolean
}

type Plan = { id: string; title: string; startDate: string; days: number; startAmount: number }
type BudgetSet = { id: string; name: string; createdAt: string; entryCount: number }
type ActiveSet = { id: string; name: string } | null
type CompareCell = {
  setId: string
  entryId: string | null
  sourceEntryId: string | null
  sourceSetName: string | null
  amount: number | null
  currency: string | null
  chfAmount: number | null
  direction: 'expense' | 'income' | null
  schedule: string | null
  firstPayDate: string | null
  contactName: string | null
  category: string | null
  paidWith: string | null
  inflationPercent: number | null
  differs: boolean
}
type CompareRow = { description: string; familyMember: string | null; direction: 'expense' | 'income'; cells: CompareCell[] }
type Compare = { sets: { id: string; name: string }[]; rows: CompareRow[] }

function addSources(row: CompareRow): CompareCell[] {
  const seen = new Set<string>()
  const sources: CompareCell[] = []
  for (const cell of row.cells) {
    if (!cell.entryId) continue
    const mark = [cell.amount, cell.currency, cell.schedule, cell.firstPayDate, cell.paidWith, cell.inflationPercent, cell.contactName, cell.category].join('|')
    if (seen.has(mark)) continue
    seen.add(mark)
    sources.push(cell)
  }
  return sources
}

const costLabels: Record<string, string> = { fixed: 'Fixed', variable: 'Variable', nice: 'Nice to have', optional: 'Optional', contingency: 'Contingency' }

const empty = {
  description: '', contactName: '', familyMember: '', category: '', costKind: '', direction: 'expense', firstPayDate: today(),
  frequency: 'month', intervalCount: '1', endMode: 'open', occurrenceCount: '12', untilDate: '', amount: '', currency: 'CHF', exchangeRate: '', inflationPercent: '0', weekendShift: 'keep', paidWith: '', notes: '',
}

export function BudgetPage() {
  const user = useUser()
  const [entries, setEntries] = useState<Entry[]>([])
  const [categories, setCategories] = useState<string[]>([])
  const [family, setFamily] = useState<string[]>([])
  const [plans, setPlans] = useState<Plan[]>([])
  const [sets, setSets] = useState<BudgetSet[]>([])
  const [activeSet, setActiveSet] = useState<ActiveSet>(null)
  const [setName, setSetName] = useState('')
  const [pickedSets, setPickedSets] = useState<string[]>([])
  const [compare, setCompare] = useState<Compare | null>(null)
  const [compareError, setCompareError] = useState('')
  const [compareTick, setCompareTick] = useState(0)
  const [query, setQuery] = useState('')
  const [form, setForm] = useState({ ...empty })
  const [editing, setEditing] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [reveal, setReveal] = useState(0)
  const location = useLocation()
  const formRef = useRef<HTMLFormElement>(null)
  const [plan, setPlan] = useState({ startDate: today(), days: '360', startAmount: '0', title: '' })
  const { error, note, setNote, busy, run } = useBusy()
  const entrySort = useColumnSort('firstPayDate', 'asc')
  const listSort = useColumnSort('startDate', 'desc')
  const setSort = useColumnSort('createdAt', 'desc')

  function load(search = query) {
    return api<{ entries: Entry[]; categories: string[]; family: string[]; plans: Plan[]; sets: BudgetSet[]; activeSet: ActiveSet }>(`/api/budget?q=${encodeURIComponent(search)}`).then((data) => {
      setEntries(data.entries)
      setCategories(data.categories)
      setFamily(data.family)
      setPlans(data.plans)
      setSets(data.sets || [])
      setActiveSet(data.activeSet)
    })
  }
  useEffect(() => { load('').catch((caught) => setNote(caught.message)) }, [])
  useEffect(() => {
    if (!reveal) return
    formRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }, [reveal])
  useEffect(() => {
    const id = location.hash.slice(1)
    if (!id) return
    document.getElementById(id)?.scrollIntoView({ block: 'start' })
  }, [location.hash])
  const pickedKey = pickedSets.join(',')
  useEffect(() => {
    let cancel = false
    if (pickedSets.length < 2) {
      setCompare(null)
      setCompareError('')
      return
    }
    setCompareError('')
    api<Compare>(`/api/budget-sets/compare?ids=${pickedSets.map((id) => encodeURIComponent(id)).join(',')}`)
      .then((data) => { if (!cancel) setCompare(data) })
      .catch((caught) => { if (!cancel) setCompareError(caught instanceof Error ? caught.message : 'Could not compare the sets') })
    return () => { cancel = true }
  }, [pickedKey, compareTick])

  function onImport(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    run(async () => {
      const body = new FormData()
      body.set('file', file)
      const result = await api<{ added: number; skipped: number; duplicates: number; problems: string[] }>('/api/budget/import', { method: 'POST', body })
      const already = result.duplicates ? ` ${result.duplicates} ${result.duplicates === 1 ? 'was' : 'were'} already in the list.` : ''
      const problem = result.skipped ? ` ${result.skipped} ${result.skipped === 1 ? 'row was' : 'rows were'} skipped.${result.problems[0] ? ` ${result.problems[0]}` : ''}` : ''
      setNote(`Added ${result.added} ${result.added === 1 ? 'entry' : 'entries'} from Excel.${already}${problem}`)
      await load()
    })
  }

  function edit(entry: Entry) {
    setEditing(entry.id)
    setOpen(true)
    setReveal((count) => count + 1)
    setForm({
      description: entry.description,
      contactName: entry.contactName || '',
      familyMember: entry.familyMember || '',
      category: entry.category || '',
      costKind: entry.costKind || '',
      direction: entry.direction,
      firstPayDate: entry.firstPayDate,
      frequency: entry.frequency,
      intervalCount: String(entry.intervalCount || 1),
      endMode: entry.occurrenceCount ? 'count' : entry.untilDate ? 'until' : 'open',
      occurrenceCount: String(entry.occurrenceCount || 12),
      untilDate: entry.untilDate || '',
      amount: String(entry.amount),
      currency: entry.currency,
      exchangeRate: entry.exchangeRate && entry.currency !== 'CHF' ? String(entry.exchangeRate) : '',
      inflationPercent: String(entry.inflationPercent),
      weekendShift: entry.weekendShift || 'keep',
      paidWith: entry.paidWith || '',
      notes: entry.notes || '',
    })
  }

  const chfPreview = form.currency === 'CHF' ? Number(form.amount) : Number(form.amount) * Number(form.exchangeRate)
  const frequencyRank = (entry: Entry): number => {
    const count = Number(entry.intervalCount) || 1
    if (entry.frequency === 'once') return 0
    if (entry.frequency === 'asneeded') return 1
    if (entry.frequency === 'day') return 10 + count
    if (entry.frequency === 'week') return 100 + count * 7
    if (entry.frequency === 'month') return 1000 + count * 30
    if (entry.frequency === 'year') return 10000 + count * 365
    return 9
  }
  const changedCount = entries.filter((entry) => entry.change).length
  const shownEntries = applySort(entries, entrySort.sort, entrySort.dir, (entry) => {
    if (entrySort.sort === 'description') return entry.description
    if (entrySort.sort === 'contact') return entry.contactName || ''
    if (entrySort.sort === 'category') return entry.category || ''
    if (entrySort.sort === 'family') return entry.familyMember || ''
    if (entrySort.sort === 'schedule') return `${String(frequencyRank(entry)).padStart(6, '0')} ${entry.schedule}`
    if (entrySort.sort === 'amount') return entry.direction === 'expense' ? -Number(entry.chfAmount) : Number(entry.chfAmount)
    return entry.firstPayDate
  })
  const shownSets = applySort(sets, setSort.sort, setSort.dir, (item) => {
    if (setSort.sort === 'name') return item.name
    if (setSort.sort === 'entryCount') return Number(item.entryCount)
    return String(item.createdAt)
  })
  const shownPlans = applySort(plans, listSort.sort, listSort.dir, (item) => {
    if (listSort.sort === 'title') return item.title
    if (listSort.sort === 'days') return Number(item.days)
    if (listSort.sort === 'startAmount') return Number(item.startAmount)
    return String(item.startDate).slice(0, 10)
  })

  return (
    <div className="page">
      <div className="spread">
        <h1>Budget</h1>
        <div className="row">
          <a className="btn secondary" href="/api/budget/export">Excel</a>
          <label className="btn secondary">Import Excel<input type="file" accept=".xlsx" onChange={(event) => onImport(event)} /></label>
          <button className="btn" type="button" onClick={() => { setEditing(null); setForm({ ...empty, firstPayDate: today() }); setOpen(true); setReveal((count) => count + 1) }}>Add entry</button>
        </div>
        <nav className="page-jump" aria-label="Budget sections">
          <Link to="#budget-create">Create the budget list</Link>
          <Link to="#budget-entries">Entries</Link>
          <Link to="#budget-sets">Budget sets</Link>
          <Link to="#budget-compare">Compare entries</Link>
          <Link to="#budget-lists">Saved lists</Link>
        </nav>
      </div>
      <Banner error={error} note={note} />
      {open && (
        <form className="card stack" id="budget-entry-form" ref={formRef} onSubmit={(event) => {
          event.preventDefault()
          run(async () => {
            const body = { ...form, amount: Number(form.amount), intervalCount: Number(form.intervalCount), exchangeRate: form.exchangeRate ? Number(form.exchangeRate) : null, occurrenceCount: Number(form.occurrenceCount), inflationPercent: Number(form.inflationPercent) }
            if (editing) await api(`/api/budget/${editing}`, { method: 'PUT', body: JSON.stringify(body) })
            else await api('/api/budget', { method: 'POST', body: JSON.stringify(body) })
            setOpen(false)
            setNote(editing ? 'Entry updated.' : 'Entry added.')
            await load()
          })
        }}>
          <h2>{editing ? 'Change entry' : 'New entry'}</h2>
          <div className="grid-2">
            <label className="field">Description<input value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} required /></label>
            <label className="field">Contact, store, or person<input value={form.contactName} onChange={(event) => setForm({ ...form, contactName: event.target.value })} /></label>
            <label className="field">Who it is for<input list="family" value={form.familyMember} onChange={(event) => setForm({ ...form, familyMember: event.target.value })} /></label>
            <datalist id="family">{family.map((name) => <option key={name} value={name} />)}</datalist>
            <label className="field">Category
              <input list="budget-categories" value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value })} />
            </label>
            <datalist id="budget-categories">{categories.map((name) => <option key={name} value={name} />)}</datalist>
            <label className="field">Cost
              <select value={form.costKind} onChange={(event) => setForm({ ...form, costKind: event.target.value })}>
                <option value="">Choose</option>
                <option value="fixed">Fixed</option>
                <option value="variable">Variable</option>
                <option value="nice">Nice to have</option>
                <option value="optional">Optional</option>
                <option value="contingency">Contingency</option>
              </select>
            </label>
            <label className="field">Direction
              <select value={form.direction} onChange={(event) => setForm({ ...form, direction: event.target.value })}>
                <option value="expense">Expense</option>
                <option value="income">Income</option>
              </select>
            </label>
            <label className="field">Paid with
              <select value={form.paidWith} onChange={(event) => setForm({ ...form, paidWith: event.target.value })}>
                <option value="">Bank account</option>
                <option value="Liberty">Liberty</option>
                <option value="Viseca">Viseca</option>
                <option value="Swisscard">Swisscard</option>
                <option value="UBS Visa">UBS Visa</option>
                <option value="Revolut">Revolut</option>
              </select>
            </label>
          </div>
          <div className="grid-3">
            <label className="field">First pay date<input type="date" value={form.firstPayDate} onChange={(event) => setForm({ ...form, firstPayDate: event.target.value })} required /></label>
            <label className="field">How often
              <select value={form.frequency} onChange={(event) => setForm({ ...form, frequency: event.target.value })}>
                <option value="once">Once</option>
                <option value="asneeded">As needed</option>
                <option value="day">Day</option>
                <option value="week">Week</option>
                <option value="month">Month</option>
                <option value="year">Year</option>
              </select>
            </label>
            {form.frequency !== 'once' && form.frequency !== 'asneeded' ? (
              <label className="field">Every
                <input type="number" min="1" max="365" value={form.intervalCount} onChange={(event) => setForm({ ...form, intervalCount: event.target.value })} required />
              </label>
            ) : <span />}
          </div>
          {form.frequency !== 'once' && form.frequency !== 'asneeded' && (
            <div className="grid-3">
              <label className="field">If it falls on a weekend
                <select value={form.weekendShift} onChange={(event) => setForm({ ...form, weekendShift: event.target.value })}>
                  <option value="keep">Keep that date</option>
                  <option value="before">Pay the weekday before</option>
                  <option value="after">Pay the weekday after</option>
                </select>
              </label>
              <label className="field">Ends
                <select value={form.endMode} onChange={(event) => setForm({ ...form, endMode: event.target.value })}>
                  <option value="open">Keep going for the whole budget list</option>
                  <option value="count">A fixed number of times</option>
                  <option value="until">Until a date</option>
                </select>
              </label>
              {form.endMode === 'count' && <label className="field">How many times<input type="number" min="1" value={form.occurrenceCount} onChange={(event) => setForm({ ...form, occurrenceCount: event.target.value })} /></label>}
              {form.endMode === 'until' && <label className="field">Until<input type="date" value={form.untilDate} onChange={(event) => setForm({ ...form, untilDate: event.target.value })} /></label>}
            </div>
          )}
          <div className="grid-3">
            <label className="field">Amount<input type="number" min="0.01" step="0.01" value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} required /></label>
            <label className="field">Currency
              <input list="currencies" value={form.currency} onChange={(event) => setForm({ ...form, currency: event.target.value.toUpperCase() })} maxLength={3} />
            </label>
            <datalist id="currencies"><option value="CHF" /><option value="EUR" /><option value="USD" /></datalist>
            <label className="field">Increase %<input type="number" min="0" step="0.1" value={form.inflationPercent} onChange={(event) => setForm({ ...form, inflationPercent: event.target.value })} /></label>
            {form.currency !== 'CHF' && <label className="field">CHF per 1 {form.currency || 'unit'}<input type="number" min="0" step="0.0001" value={form.exchangeRate} onChange={(event) => setForm({ ...form, exchangeRate: event.target.value })} required /></label>}
          </div>
          <p className="muted">{form.currency === 'CHF' ? money(Number(form.amount) || 0) : `${form.amount || 0} ${form.currency} · ${Number.isFinite(chfPreview) ? money(chfPreview) : 'CHF —'} · rate ${form.exchangeRate || '—'}`}</p>
          <p className="muted">Every 2 and Month repeats two months after the first pay date. As needed is added once to a budget list, on the first pay date, or on the list start if that date has passed. The increase applies on each anniversary of the first pay date and compounds. A car insurance of 100 with 5% becomes 105 the next year. A repeated payment that lands on Saturday or Sunday can move to Friday or Monday. The following payment still uses the original day.</p>
          {form.paidWith && <p className="muted">This stays in the list and is left out of the balance. The {form.paidWith} payment is the amount that leaves the bank. Create the budget list again after this choice.</p>}
          <label className="field">Notes<textarea value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} /></label>
          <div className="row">
            <button className="btn" disabled={busy} type="submit">{editing ? 'Save changes' : 'Save entry'}</button>
            <button className="btn secondary" type="button" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </form>
      )}

      <form className="card stack" id="budget-create" onSubmit={(event) => {
        event.preventDefault()
        run(async () => {
          const created = await api<{ id: string; lines: number }>('/api/budget-plans', { method: 'POST', body: JSON.stringify({ ...plan, days: Number(plan.days), startAmount: Number(plan.startAmount), setIds: pickedSets }) })
          setNote(`Budget list created with ${created.lines} rows.`)
          window.location.href = `/budget/plans/${created.id}`
        })
      }}>
        <h2>Create the budget list</h2>
        <div className="grid-3">
          <label className="field">Start date<input type="date" value={plan.startDate} onChange={(event) => setPlan({ ...plan, startDate: event.target.value })} /></label>
          <label className="field">Days<input type="number" min="1" value={plan.days} onChange={(event) => setPlan({ ...plan, days: event.target.value })} /></label>
          <label className="field">Starting cash, CHF<input type="number" step="0.01" value={plan.startAmount} onChange={(event) => setPlan({ ...plan, startAmount: event.target.value })} /></label>
        </div>
        <div className="row">
          <button className="btn secondary" type="button" onClick={() => setPlan({ ...plan, days: '180' })}>180 days</button>
          <button className="btn secondary" type="button" onClick={() => setPlan({ ...plan, days: '360' })}>360 days</button>
          <button className="btn secondary" type="button" onClick={() => setPlan({ ...plan, days: '720' })}>720 days</button>
          <button className="btn" disabled={busy} type="submit">{pickedSets.length > 1 ? 'Compare sets' : 'Create list'}</button>
        </div>
        {pickedSets.length > 0 && <p className="muted">This list uses {sets.filter((item) => pickedSets.includes(item.id)).map((item) => item.name).join(', ')}. Each ticked set keeps its own balance. Two or more are drawn in different colors.</p>}
      </form>

      <div className="card stack" id="budget-entries">
        <div className="spread">
          <h2>Entries</h2>
          <input placeholder="Search description, contact, person, category" value={query} onChange={(event) => { setQuery(event.target.value); load(event.target.value) }} />
        </div>
        <div className="spread">
          <p className="muted">{activeSet ? <>Loaded set: <strong>{activeSet.name}</strong>{changedCount ? ` · ${changedCount} ${changedCount === 1 ? 'entry is' : 'entries are'} changed` : ''}</> : 'No budget set is loaded.'}</p>
          {activeSet && changedCount > 0 && <button className="btn" type="button" disabled={busy} onClick={() => run(async () => {
            if (!confirm(`Update “${activeSet.name}” with the current entries? The saved set will match this list, and Undo will no longer be available.`)) return
            const saved = await api<{ name: string; entryCount: number }>('/api/budget-sets/active', { method: 'POST' })
            setOpen(false)
            setNote(`Updated “${saved.name}” with ${saved.entryCount} ${saved.entryCount === 1 ? 'entry' : 'entries'}.`)
            await load()
          })}>Update this set</button>}
        </div>
        {user.role === 'admin' && <p className="muted">Hide keeps an entry on your lists only. On a new budget list it is added once, as needed.</p>}
        {!entries.length && <p className="empty muted">No budget entries yet.</p>}
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <SortHeader label="First date" column="firstPayDate" first="asc" {...entrySort} />
                <SortHeader label="Description" column="description" className="wrap" {...entrySort} />
                <SortHeader label="Contact" column="contact" {...entrySort} />
                <SortHeader label="For" column="family" {...entrySort} />
                <SortHeader label="Category" column="category" {...entrySort} />
                <SortHeader label="Schedule" column="schedule" {...entrySort} />
                <SortHeader label="Amount" column="amount" first="desc" {...entrySort} />
              </tr>
            </thead>
            <tbody>
              {shownEntries.map((entry) => (
                <tr key={`${entry.change || 'same'}-${entry.id}`} className={[entry.hidden ? 'tx-hidden' : '', entry.change === 'edited' ? 'entry-changed' : entry.change === 'added' ? 'entry-added' : entry.change === 'removed' ? 'entry-removed' : ''].filter(Boolean).join(' ') || undefined}>
                  <td data-label="First date">{entry.firstPayDate}</td>
                  <td className="wrap" data-label="Description">{entry.description}{entry.paidWith ? <span className="tag">Paid with {entry.paidWith}</span> : null}{entry.hidden ? <span className="tag">Hidden</span> : null}{entry.change === 'edited' ? <span className="tag warn">Changed</span> : entry.change === 'added' ? <span className="tag">Added</span> : entry.change === 'removed' ? <span className="tag bad">Removed</span> : null}</td>
                  <td data-label="Contact">{entry.contactName}</td>
                  <td data-label="For">{entry.familyMember}</td>
                  <td data-label="Category">{entry.category}{entry.costKind ? <div className={`cost cost-${entry.costKind}`}>{costLabels[entry.costKind] || entry.costKind}</div> : null}</td>
                  <td className="schedule-cell" data-label="Schedule">
                    <div>{entry.schedule}{entry.inflationPercent ? <div className="muted">+{entry.inflationPercent}% / year</div> : null}</div>
                    <div className="entry-actions">
                      {entry.change !== 'removed' && <button className="btn tiny secondary" type="button" onClick={() => edit(entry)}>Edit</button>}
                      {entry.change !== 'removed' && <button className="btn tiny danger" type="button" onClick={() => run(async () => { if (!confirm('Delete this budget entry?')) return; await api(`/api/budget/${entry.id}`, { method: 'DELETE' }); await load() })}>Delete</button>}
                      {user.role === 'admin' && entry.change !== 'removed' && <label className="check hide-check"><input type="checkbox" checked={!!entry.hidden} disabled={busy} onChange={(event) => {
                        const hidden = event.target.checked
                        run(async () => {
                          await api(`/api/budget/${entry.id}/hidden`, { method: 'POST', body: JSON.stringify({ hidden }) })
                          await load()
                        })
                      }} /> Hide</label>}
                      {entry.change && <button className="btn tiny" type="button" disabled={busy} onClick={() => run(async () => {
                        if (entry.change === 'removed') await api(`/api/budget/removed/${entry.id}/restore`, { method: 'POST' })
                        else await api(`/api/budget/${entry.id}/undo`, { method: 'POST' })
                        setOpen(false)
                        setNote(entry.change === 'added' ? 'Removed the added entry.' : 'Undid the change.')
                        await load()
                      })}>Undo</button>}
                    </div>
                  </td>
                  <td className={entry.direction === 'expense' ? 'debit' : 'credit'} data-label="Amount">
                    {money(entry.direction === 'expense' ? -entry.amount : entry.amount, entry.currency)}
                    {entry.currency !== 'CHF' && <div className="muted">{money(entry.direction === 'expense' ? -entry.chfAmount : entry.chfAmount)} · rate {entry.exchangeRate}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card stack" id="budget-sets">
        <h2>Budget sets</h2>
        <p className="muted">Give this list of entries a name to keep a copy. Changing an entry afterwards leaves the saved set as it was until you choose Update this set. That writes the current entries into the loaded set, and then the highlights and Undo are cleared. Save the current entries under another name first if you still want the previous copy. Loading a set replaces the entries shown here. Tick two or more sets to line them up under Compare entries. Compare sets above draws each set on the balance chart.</p>
        <form className="row" onSubmit={(event) => {
          event.preventDefault()
          run(async () => {
            const saved = await api<{ name: string; entryCount: number }>('/api/budget-sets', { method: 'POST', body: JSON.stringify({ name: setName }) })
            setSetName('')
            setNote(`Saved budget set “${saved.name}” with ${saved.entryCount} entries.`)
            await load()
          })
        }}>
          <label className="field grow">Set name<input value={setName} onChange={(event) => setSetName(event.target.value)} placeholder="For example, 2027 household" required /></label>
          <button className="btn" type="submit" disabled={busy || !entries.length}>Save current entries</button>
        </form>
        {!!sets.length && (
          <div className="sort-row">
            <SortLink label="Name" column="name" {...setSort} />
            <SortLink label="Saved" column="createdAt" first="desc" {...setSort} />
            <SortLink label="Entries" column="entryCount" first="desc" {...setSort} />
          </div>
        )}
        <div className="stripes">
          {shownSets.map((item) => (
            <div className="spread" key={item.id}>
              <span className="row">
                <input className="set-pick" type="checkbox" checked={pickedSets.includes(item.id)} aria-label={`Include ${item.name}`} onChange={() => setPickedSets((current) => current.includes(item.id) ? current.filter((id) => id !== item.id) : [...current, item.id])} />
                <span>{item.name}<br /><span className="muted">{String(item.createdAt).slice(0, 16)} · {Number(item.entryCount)} entries</span></span>
              </span>
              <span className="row">
                <button className="btn small" type="button" disabled={busy} onClick={() => run(async () => {
                  if (!confirm(`Replace the current budget entries with “${item.name}”? Changes that are not saved as a set will be lost. Saved day-by-day lists stay.`)) return
                  const loaded = await api<{ name: string; entryCount: number }>(`/api/budget-sets/${item.id}/load`, { method: 'POST' })
                  setOpen(false)
                  setNote(`Loaded budget set “${loaded.name}” with ${loaded.entryCount} entries.`)
                  await load()
                })}>Load</button>
                <button className="btn small danger" type="button" disabled={busy} onClick={() => run(async () => {
                  if (!confirm(`Delete the budget set “${item.name}”? The current budget entries stay.`)) return
                  await api(`/api/budget-sets/${item.id}`, { method: 'DELETE' })
                  setPickedSets((current) => current.filter((id) => id !== item.id))
                  setNote(`Deleted budget set “${item.name}”.`)
                  await load()
                })}>Delete</button>
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className="card stack" id="budget-compare">
        <h2>Compare entries</h2>
        <p className="muted">Entries with the same description, for the same person, stay on one row. Add copies that entry into a set that does not have it. Remove takes it out of that set.</p>
        {pickedSets.length < 2 && <p className="muted">Tick two or more budget sets.</p>}
        {compareError && <p className="debit">{compareError}</p>}
        {pickedSets.length > 1 && !compare && !compareError && <p className="muted">Loading the sets…</p>}
        {compare && (
          compare.rows.length ? (
            <div className="table-wrap">
              <table className="compare">
                <thead>
                  <tr>
                    <th>Entry</th>
                    {compare.sets.map((set) => <th key={set.id}>{set.name}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {compare.rows.map((row, rowIndex) => {
                    const sources = addSources(row)
                    return (
                    <tr key={`${rowIndex}-${row.description}-${row.familyMember || ''}-${row.direction}`}>
                      <td data-label="Entry">
                        <div className="compare-cell">
                          <strong>{row.description}</strong>
                          {row.familyMember && <span className="muted">{row.familyMember}</span>}
                          {row.direction === 'income' && <span className="tag">Income</span>}
                        </div>
                      </td>
                      {row.cells.map((cell) => {
                        const setName = compare.sets.find((set) => set.id === cell.setId)?.name || 'this set'
                        return (
                          <td key={cell.setId} data-label={setName} className={cell.entryId ? (cell.differs ? 'compare-diff' : undefined) : 'compare-missing'}>
                            {cell.entryId ? (
                              <div className="compare-cell">
                                <strong className={cell.direction === 'expense' ? 'debit' : 'credit'}>{money(cell.direction === 'expense' ? -(cell.amount || 0) : cell.amount, cell.currency || 'CHF')}</strong>
                                {cell.currency && cell.currency !== 'CHF' && <span className="muted">{money(cell.direction === 'expense' ? -(cell.chfAmount || 0) : cell.chfAmount)}</span>}
                                <span className="muted">{cell.schedule}</span>
                                <span className="muted">{cell.firstPayDate}{cell.inflationPercent ? ` · +${cell.inflationPercent}% / year` : ''}</span>
                                {cell.contactName && <span className="muted">{cell.contactName}</span>}
                                {cell.category && <span className="tag">{cell.category}</span>}
                                {cell.paidWith && <span className="tag">Paid with {cell.paidWith}</span>}
                                <button className="btn small danger" type="button" disabled={busy} onClick={() => run(async () => {
                                  const loadedNote = activeSet?.id === cell.setId ? ' The current entries lose it too.' : ''
                                  if (!confirm(`Remove “${row.description}” from “${setName}”?${loadedNote}`)) return
                                  const saved = await api<{ name: string; description: string; loaded: boolean }>(`/api/budget-sets/${cell.setId}/entries/${cell.entryId}`, { method: 'DELETE' })
                                  setNote(saved.loaded ? `Removed “${saved.description}” from “${saved.name}”, and from the current entries.` : `Removed “${saved.description}” from “${saved.name}”.`)
                                  setCompareTick((tick) => tick + 1)
                                  await load()
                                })}>Remove</button>
                              </div>
                            ) : (
                              <div className="compare-cell">
                                {sources.map((source) => {
                                  const sourceName = compare.sets.find((set) => set.id === source.setId)?.name || 'the other set'
                                  return (
                                    <button className="btn small" key={source.entryId} type="button" disabled={busy} onClick={() => run(async () => {
                                      const saved = await api<{ name: string; description: string; loaded: boolean }>(`/api/budget-sets/${cell.setId}/entries`, { method: 'POST', body: JSON.stringify({ sourceEntryId: source.entryId }) })
                                      setNote(saved.loaded ? `Added “${saved.description}” to “${saved.name}”, and to the current entries.` : `Added “${saved.description}” to “${saved.name}”.`)
                                      setCompareTick((tick) => tick + 1)
                                      await load()
                                    })}>{sources.length > 1 ? `Add from ${sourceName}` : 'Add'}</button>
                                  )
                                })}
                              </div>
                            )}
                          </td>
                        )
                      })}
                    </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          ) : <p className="muted">These sets have no entries.</p>
        )}
      </div>

      <div className="card stack" id="budget-lists">
        <h2>Saved lists</h2>
        {!plans.length && <p className="muted">A list is the day-by-day projection you can export and match to real transactions.</p>}
        {!!plans.length && (
          <div className="sort-row">
            <SortLink label="Name" column="title" {...listSort} />
            <SortLink label="Start" column="startDate" first="desc" {...listSort} />
            <SortLink label="Days" column="days" first="desc" {...listSort} />
            <SortLink label="Starting cash" column="startAmount" first="desc" {...listSort} />
          </div>
        )}
        {shownPlans.map((item) => (
          <div className="spread" key={item.id}>
            <Link to={`/budget/plans/${item.id}`}>{item.title}</Link>
            <span className="row">
              <span className="muted">{String(item.startDate).slice(0, 10)} · {item.days} days · start {money(Number(item.startAmount))}</span>
              <button className="btn small danger" type="button" onClick={() => run(async () => {
                if (!confirm('Delete this saved list? Budget entries and bank transactions stay.')) return
                await api(`/api/budget-plans/${item.id}`, { method: 'DELETE' })
                setNote('List deleted.')
                await load()
              })}>Delete</button>
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}
