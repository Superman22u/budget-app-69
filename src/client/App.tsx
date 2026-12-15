import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import { Link, NavLink, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom'
import { api, type User } from './api'
import { AdminPage } from './pages/Admin'
import { AnalysisPage } from './pages/Analysis'
import { ForgotPage, LoginPage, RegisterPage, ResetPage } from './pages/AuthPages'
import { BudgetPage } from './pages/Budget'
import { ChoosePage } from './pages/Choose'
import { HealthcarePage } from './pages/Healthcare'
import { InventoryPage } from './pages/Inventory'
import { HomePage } from './pages/Home'
import { PlanPage } from './pages/Plan'
import { ReceiptDetailPage, ReceiptsPage } from './pages/Receipts'
import { SettingsPage } from './pages/Settings'
import { TransactionsPage } from './pages/Transactions'
import { useUser } from './ui'

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/forgot" element={<ForgotPage />} />
      <Route path="/reset" element={<ResetPage />} />
      <Route element={<Gate />}>
        <Route path="/choose" element={<ChoosePage />} />
        <Route path="/" element={<HomePage />} />
        <Route path="/budget" element={<BudgetPage />} />
        <Route path="/budget/plans/:id" element={<PlanPage />} />
        <Route path="/transactions" element={<TransactionsPage />} />
        <Route path="/healthcare" element={<HealthcarePage />} />
        <Route path="/inventory" element={<InventoryPage />} />
        <Route path="/receipts" element={<ReceiptsPage />} />
        <Route path="/receipts/:id" element={<ReceiptDetailPage />} />
        <Route path="/analysis" element={<AnalysisPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/admin" element={<AdminPage />} />
        <Route path="/more" element={<MorePage />} />
      </Route>
    </Routes>
  )
}

function Gate() {
  const location = useLocation()
  const [user, setUser] = useState<User | null | undefined>(undefined)
  useEffect(() => {
    api<User>('/api/auth/me').then(setUser).catch(() => setUser(null))
  }, [])
  if (user === undefined) return <p className="muted auth-wrap">Loading…</p>
  if (!user) return <Navigate to="/login" replace />
  if (location.pathname === '/choose') return <Outlet context={user} />
  if (!user.budget) return <Navigate to="/choose" replace />
  return <Layout user={user} onLogout={() => { api('/api/auth/logout', { method: 'POST' }).finally(() => setUser(null)) }} />
}

const budgetSections = [
  ['budget-create', 'Create the budget list'],
  ['budget-entries', 'Entries'],
  ['budget-sets', 'Budget sets'],
  ['budget-compare', 'Compare entries'],
  ['budget-lists', 'Saved lists'],
] as const

const settingsSections = [
  ['settings-rates', 'Exchange rates'],
  ['settings-categories', 'Categories'],
  ['settings-family', 'Family'],
  ['settings-rules', 'Category rules'],
] as const

function SectionLinks({ sections, here, hash }: { sections: readonly (readonly [string, string])[]; here: boolean; hash: string }) {
  return (
    <div className="subnav">
      {sections.map(([id, label]) => (
        <Link key={id} to={here ? `#${id}` : `#${id}`} className={here && hash === `#${id}` ? 'active' : undefined}>{label}</Link>
      ))}
    </div>
  )
}

function BudgetLinks({ here, onPlan, hash }: { here: boolean; onPlan: boolean; hash: string }) {
  return (
    <div className="subnav">
      {budgetSections.map(([id, label]) => (
        <Link key={id} to={here ? `#${id}` : `/budget#${id}`} className={here && hash === `#${id}` ? 'active' : undefined}>{label}</Link>
      ))}
      {onPlan && (
        <>
          <Link to="#plan-balance" className={hash === '#plan-balance' ? 'active' : undefined}>Balance over time</Link>
          <Link to="#plan-lines" className={hash === '#plan-lines' ? 'active' : undefined}>The list</Link>
        </>
      )}
    </div>
  )
}

function Layout({ user, onLogout }: { user: User; onLogout: () => void }) {
  const location = useLocation()
  const budgetOpen = location.pathname === '/budget' || location.pathname.startsWith('/budget/')
  const settingsOpen = location.pathname === '/settings'
  useLayoutEffect(() => {
    const content = document.querySelector<HTMLElement>('.content')
    if (!content) return
    const selector = '.page > h1:first-child, .page > .spread:first-child, .page > a:first-child + h1'
    let frame = 0
    const measure = () => {
      const head = content.querySelector<HTMLElement>(selector)
      if (!head) {
        content.style.setProperty('--pinned-top', '0px')
        return
      }
      const top = Number.parseFloat(getComputedStyle(head).top) || 0
      const pinned = Math.round(top + head.offsetHeight)
      content.style.setProperty('--pinned-top', `${pinned}px`)
      content.querySelectorAll<HTMLElement>('.card, section.stack').forEach((section) => {
        const sectionHead = section.querySelector<HTMLElement>(':scope > h2, :scope > .spread')
        if (!sectionHead) return
        observer.observe(sectionHead)
        section.style.setProperty('--table-top', `${pinned + sectionHead.offsetHeight}px`)
      })
    }
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(measure)
    }
    schedule()
    const observer = new ResizeObserver(schedule)
    observer.observe(content)
    const head = content.querySelector(selector)
    if (head) observer.observe(head)
    const mutation = new MutationObserver(() => {
      const next = content.querySelector(selector)
      if (next) observer.observe(next)
      schedule()
    })
    mutation.observe(content, { childList: true, subtree: true })
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      mutation.disconnect()
    }
  }, [location.pathname])
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">Budget<small>Household ledger</small></div>
        <nav>
          <Item to="/">Overview</Item>
          <Item to="/budget">Budget</Item>
          {budgetOpen && <BudgetLinks here={location.pathname === '/budget'} onPlan={location.pathname.startsWith('/budget/plans/')} hash={location.hash} />}
          <Item to="/transactions">Transactions</Item>
          <Item to="/healthcare">Healthcare</Item>
          <Item to="/inventory">Inventory</Item>
          <Item to="/receipts">Receipts</Item>
          <Item to="/analysis">Analysis</Item>
          <Item to="/settings">Settings</Item>
          {settingsOpen && <SectionLinks sections={settingsSections} here hash={location.hash} />}
          {user.role === 'admin' && <Item to="/admin">Users</Item>}
        </nav>
        <div className="who">
          <div className="budget-open">{user.budget?.name}</div>
          {user.firstName} {user.lastName}
          <NavLink to="/choose">Switch budget</NavLink>
          <button className="btn secondary" onClick={onLogout}>Sign out</button>
        </div>
      </aside>
      <main className="content">
        <div className="topbar">
          <strong>{user.budget?.name || 'Budget'}</strong>
          <NavLink to="/choose">Switch</NavLink>
          <button className="btn ghost" onClick={onLogout}>Sign out</button>
        </div>
        <Outlet context={user} />
      </main>
      <nav className="bottom-nav">
        <Item to="/">Home</Item>
        <Item to="/budget">Budget</Item>
        <Item to="/transactions">Money</Item>
        <Item to="/receipts">Receipts</Item>
        <Item to="/more">More</Item>
      </nav>
    </div>
  )
}

function Item({ to, children }: { to: string; children: ReactNode }) {
  return <NavLink to={to} end={to === '/'} className={({ isActive }) => (isActive ? 'active' : undefined)}>{children}</NavLink>
}

function MorePage() {
  const user = useUser()
  return (
    <div className="page">
      <h1>More</h1>
      <div className="card stack">
        <NavLink to="/healthcare">Healthcare</NavLink>
        <NavLink to="/inventory">Inventory</NavLink>
        <NavLink to="/analysis">Analysis</NavLink>
        <NavLink to="/settings">Settings</NavLink>
        {user.role === 'admin' && <NavLink to="/admin">Users</NavLink>}
      </div>
    </div>
  )
}
