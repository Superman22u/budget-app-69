import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api'
import { applySort } from '../sort'
import { Banner, SortLink, useBusy, useColumnSort, useUser } from '../ui'

type Account = { id: string; firstName: string; lastName: string; email: string; role: string; createdAt: string }
type NewAccount = { firstName: string; lastName: string; email: string; role: string; password: string }

const emptyAccount: NewAccount = { firstName: '', lastName: '', email: '', role: 'user', password: '' }

function generatedPassword(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  let password = ''
  for (let index = 0; index < 14; index++) password += alphabet[Math.floor(Math.random() * alphabet.length)]
  return password
}

export function AdminPage() {
  const me = useUser()
  const [users, setUsers] = useState<Account[]>([])
  const [drafts, setDrafts] = useState<Record<string, Account & { password: string }>>({})
  const [fresh, setFresh] = useState<NewAccount>(emptyAccount)
  const { error, note, setNote, run } = useBusy()
  const userSort = useColumnSort('lastName', 'asc')

  function load() {
    return api<{ users: Account[] }>('/api/admin/users').then((data) => {
      setUsers(data.users)
      setDrafts(Object.fromEntries(data.users.map((user) => [user.id, { ...user, password: '' }])))
    })
  }
  useEffect(() => { load().catch((caught) => setNote(caught.message)) }, [])
  if (me.role !== 'admin') return <p>Only an administrator can maintain accounts.</p>

  return (
    <div className="page">
      <h1>Users</h1>
      <Banner error={error} note={note} />
      <p className="muted">Add a person here, then send them the password. They can sign in with their first name or their email. Set a new password when someone forgets theirs. Deleting a person removes their sign-in. The budgets stay, including the entries and transactions in them.</p>
      <p><Link to="/choose">Choose who can open each budget</Link></p>
      <form className="card stack" onSubmit={(event) => {
        event.preventDefault()
        run(async () => {
          const created = await api<{ firstName: string; email: string; sharedFirstName: boolean }>('/api/admin/users', { method: 'POST', body: JSON.stringify(fresh) })
          const password = fresh.password
          setFresh(emptyAccount)
          setNote(created.sharedFirstName
            ? `Added ${created.firstName}. Password: ${password}. This first name is already used, so they must sign in with ${created.email}.`
            : `Added ${created.firstName}. Password: ${password}. They can sign in with ${created.firstName} or ${created.email}.`)
          await load()
        })
      }}>
        <h2>Add a person</h2>
        <div className="grid-2">
          <label className="field">First name<input value={fresh.firstName} onChange={(event) => setFresh({ ...fresh, firstName: event.target.value })} required /></label>
          <label className="field">Last name<input value={fresh.lastName} onChange={(event) => setFresh({ ...fresh, lastName: event.target.value })} required /></label>
          <label className="field">Email<input type="email" value={fresh.email} onChange={(event) => setFresh({ ...fresh, email: event.target.value })} required /></label>
          <label className="field">Role
            <select value={fresh.role} onChange={(event) => setFresh({ ...fresh, role: event.target.value })}>
              <option value="user">User</option>
              <option value="admin">Administrator</option>
            </select>
          </label>
          <label className="field">Password<input value={fresh.password} onChange={(event) => setFresh({ ...fresh, password: event.target.value })} required minLength={8} /></label>
        </div>
        <div className="row">
          <button className="btn" type="submit">Add user</button>
          <button className="btn secondary" type="button" onClick={() => setFresh({ ...fresh, password: generatedPassword() })}>Generate password</button>
        </div>
      </form>
      {!!users.length && (
        <div className="sort-row">
          <SortLink label="First name" column="firstName" {...userSort} />
          <SortLink label="Last name" column="lastName" {...userSort} />
          <SortLink label="Email" column="email" {...userSort} />
          <SortLink label="Role" column="role" {...userSort} />
        </div>
      )}
      {applySort(users, userSort.sort, userSort.dir, (user) => String(user[userSort.sort as keyof Account] || '')).map((user) => {
        const draft = drafts[user.id]
        if (!draft) return null
        return (
          <form className="card stack" key={user.id} onSubmit={(event) => {
            event.preventDefault()
            run(async () => {
              await api(`/api/admin/users/${user.id}`, { method: 'PATCH', body: JSON.stringify(draft) })
              setNote(draft.password ? `Saved ${draft.email}. New password: ${draft.password}` : `Saved ${draft.email}.`)
              await load()
            })
          }}>
            <div className="grid-2">
              <label className="field">First name<input value={draft.firstName} onChange={(event) => setDrafts({ ...drafts, [user.id]: { ...draft, firstName: event.target.value } })} /></label>
              <label className="field">Last name<input value={draft.lastName} onChange={(event) => setDrafts({ ...drafts, [user.id]: { ...draft, lastName: event.target.value } })} /></label>
              <label className="field">Email<input value={draft.email} onChange={(event) => setDrafts({ ...drafts, [user.id]: { ...draft, email: event.target.value } })} /></label>
              <label className="field">Role
                <select value={draft.role} onChange={(event) => setDrafts({ ...drafts, [user.id]: { ...draft, role: event.target.value } })}>
                  <option value="user">User</option>
                  <option value="admin">Administrator</option>
                </select>
              </label>
              <label className="field">New password<input value={draft.password} onChange={(event) => setDrafts({ ...drafts, [user.id]: { ...draft, password: event.target.value } })} placeholder="Leave empty to keep the current one" /></label>
            </div>
            <div className="row">
              <button className="btn" type="submit">Save</button>
              <button className="btn secondary" type="button" onClick={() => setDrafts({ ...drafts, [user.id]: { ...draft, password: generatedPassword() } })}>Generate password</button>
              {user.id !== me.id && <button className="btn danger" type="button" onClick={() => run(async () => { if (!confirm(`Delete ${user.email}?`)) return; await api(`/api/admin/users/${user.id}`, { method: 'DELETE' }); await load() })}>Delete</button>}
            </div>
          </form>
        )
      })}
    </div>
  )
}
