import { useState, type FormEvent } from 'react'
import { useOutletContext } from 'react-router-dom'
import type { User } from './api'
import type { SortDir } from './sort'

export function useUser(): User {
  return useOutletContext<User>()
}

export function Banner({ error, note }: { error?: string; note?: string }) {
  if (error) return <div className="banner error">{error}</div>
  if (note) return <div className="banner ok">{note}</div>
  return null
}

export function useBusy() {
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError('')
    setNote('')
    try { await action() } catch (caught) { setError(caught instanceof Error ? caught.message : 'Something went wrong') }
    finally { setBusy(false) }
  }
  return { error, note, setNote, busy, run }
}

export function useColumnSort(initial: string, initialDir: SortDir = 'asc') {
  const [sort, setSort] = useState(initial)
  const [dir, setDir] = useState<SortDir>(initialDir)
  function onSort(column: string, first: SortDir = 'asc') {
    if (sort === column) setDir(dir === 'asc' ? 'desc' : 'asc')
    else { setSort(column); setDir(first) }
  }
  return { sort, dir, onSort }
}

export function SortHeader({ label, column, sort, dir, first = 'asc', onSort, className }: { label: string; column: string; sort: string; dir: SortDir; first?: SortDir; onSort: (column: string, first: SortDir) => void; className?: string }) {
  return <th className={className}><button type="button" onClick={() => onSort(column, first)}>{label}{sort === column ? (dir === 'asc' ? ' ↑' : ' ↓') : ''}</button></th>
}

export function SortLink({ label, column, sort, dir, first = 'asc', onSort }: { label: string; column: string; sort: string; dir: SortDir; first?: SortDir; onSort: (column: string, first: SortDir) => void }) {
  return <button className="sort-link" type="button" onClick={() => onSort(column, first)}>{label}{sort === column ? (dir === 'asc' ? ' ↑' : ' ↓') : ''}</button>
}

export function onSubmit(run: () => void | Promise<void>) {
  return (event: FormEvent) => {
    event.preventDefault()
    void run()
  }
}
