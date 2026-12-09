import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api'
import { Banner, useUser } from '../ui'

type BudgetChoice = { id: string; name: string; memberIds?: string[] }
type Person = { id: string; firstName: string; lastName: string; email: string }
type Desk = { budgets: BudgetChoice[]; current: { id: string; name: string } | null; users?: Person[] }

export function ChoosePage() {
  const user = useUser()
  const [desk, setDesk] = useState<Desk | null>(null)
  const [error, setError] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)

  function load() {
    return api<Desk>('/api/budgets').then(setDesk).catch((caught) => setError(caught instanceof Error ? caught.message : 'Could not load budgets'))
  }

  useEffect(() => { load() }, [])

  async function openBudget(id: string) {
    setError('')
    setBusy(true)
    try {
      await api(`/api/budgets/${id}/open`, { method: 'POST' })
      location.assign('/')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not open that budget')
      setBusy(false)
    }
  }

  async function create(event: FormEvent) {
    event.preventDefault()
    setError('')
    setBusy(true)
    try {
      await api('/api/budgets', { method: 'POST', body: JSON.stringify({ name }) })
      setName('')
      await load()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not create the budget')
    } finally {
      setBusy(false)
    }
  }

  async function rename(budget: BudgetChoice, next: string) {
    const trimmed = next.trim()
    if (!trimmed || trimmed === budget.name) return
    setError('')
    try {
      await api(`/api/budgets/${budget.id}`, { method: 'PATCH', body: JSON.stringify({ name: trimmed }) })
      await load()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not rename the budget')
    }
  }

  async function remove(budget: BudgetChoice) {
    if (!confirm(`Delete the budget “${budget.name}”? Its entries, transactions, receipts, healthcare documents, and saved lists are removed for everyone.`)) return
    setError('')
    setBusy(true)
    try {
      await api(`/api/budgets/${budget.id}`, { method: 'DELETE' })
      if (user.budget?.id === budget.id || desk?.current?.id === budget.id) location.assign('/choose')
      else await load()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not delete the budget')
    } finally {
      setBusy(false)
    }
  }

  async function assign(budget: BudgetChoice, personId: string, allowed: boolean) {
    const people = new Set(desk?.users?.map((person) => person.id) || [])
    const current = (budget.memberIds || []).filter((id) => people.has(id))
    const userIds = allowed ? [...new Set([...current, personId])] : current.filter((id) => id !== personId)
    setError('')
    try {
      await api(`/api/budgets/${budget.id}/access`, { method: 'PUT', body: JSON.stringify({ userIds }) })
      await load()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not update who can open this budget')
    }
  }

  return (
    <div className="auth-wrap choose-wrap">
      <div className="card stack choose-card">
        <h1>Choose a budget</h1>
        <p className="muted">{user.firstName}, pick the budget you want to work with. You can switch later.</p>
        <button className="btn secondary" type="button" onClick={() => api('/api/auth/logout', { method: 'POST' }).finally(() => location.assign('/login'))}>Sign out</button>
        <Banner error={error} />
        {desk && !desk.budgets.length && user.role !== 'admin' && <p>An administrator has not given you a budget yet.</p>}
        <div className="stack">
          {desk?.budgets.map((budget) => (
            <button className="btn" key={budget.id} type="button" disabled={busy} onClick={() => openBudget(budget.id)}>
              {budget.name}{desk.current?.id === budget.id ? ' · open now' : ''}
            </button>
          ))}
        </div>
        {user.role === 'admin' && (
          <>
            <h2>New budget</h2>
            <form className="stack" onSubmit={create}>
              <label className="field">Name<input value={name} onChange={(event) => setName(event.target.value)} maxLength={200} required /></label>
              <button className="btn" type="submit" disabled={busy}>Create budget</button>
            </form>
            <h2>Who can open a budget</h2>
            <p className="muted">Tick the people who may work in each budget. Administrators can open every budget. Delete removes that budget and everything saved in it. {user.budget ? <Link to="/admin">Add a person</Link> : 'Open a budget, then add people from Users, and come back here to tick them.'}</p>
            {desk?.budgets.map((budget) => (
              <section className="stack" key={budget.id}>
                <div className="spread">
                  <label className="field grow">Budget name
                    <input defaultValue={budget.name} maxLength={200} onBlur={(event) => rename(budget, event.target.value)} />
                  </label>
                  <button className="btn danger" type="button" disabled={busy} onClick={() => remove(budget)}>Delete budget</button>
                </div>
                {desk.users?.map((person) => (
                  <label className="check" key={person.id}>
                    <input
                      type="checkbox"
                      checked={budget.memberIds?.includes(person.id) || false}
                      onChange={(event) => assign(budget, person.id, event.target.checked)}
                    />
                    <span>{person.firstName} {person.lastName}<small className="muted"> {person.email}</small></span>
                  </label>
                ))}
                {!desk.users?.length && <p className="muted">No other people yet.</p>}
              </section>
            ))}
          </>
        )}
      </div>
    </div>
  )
}
