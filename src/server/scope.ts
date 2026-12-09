import type { FastifyRequest } from 'fastify'
import { currentUser, type Authed } from './auth.ts'
import { exec, many, one } from './db.ts'
import { HttpError } from './http.ts'

export async function openBudget(user: Authed): Promise<{ id: string; name: string } | null> {
  const row = await one<{ id: string; name: string }>('SELECT b.id, b.name FROM open_budgets o JOIN budgets b ON b.id = o.budget_id WHERE o.user_id = ?', [user.id])
  if (!row) return null
  if (user.role !== 'admin') {
    const access = await one('SELECT user_id FROM budget_access WHERE budget_id = ? AND user_id = ?', [row.id, user.id])
    if (!access) {
      await exec('DELETE FROM open_budgets WHERE user_id = ?', [user.id])
      return null
    }
  }
  return row
}

export async function currentScope(request: FastifyRequest): Promise<{ user: Authed; budgetId: string }> {
  const user = await currentUser(request)
  const budget = await openBudget(user)
  if (!budget) throw new HttpError(409, 'Choose a budget')
  return { user, budgetId: budget.id }
}

export async function budgetsFor(user: Authed): Promise<{ id: string; name: string; memberIds?: string[] }[]> {
  if (user.role === 'admin') {
    const budgets = await many<{ id: string; name: string }>('SELECT id, name FROM budgets ORDER BY name')
    const access = await many<{ budget_id: string; user_id: string }>('SELECT budget_id, user_id FROM budget_access')
    return budgets.map((budget) => ({
      ...budget,
      memberIds: access.filter((row) => row.budget_id === budget.id).map((row) => row.user_id),
    }))
  }
  return many('SELECT b.id, b.name FROM budgets b JOIN budget_access a ON a.budget_id = b.id WHERE a.user_id = ? ORDER BY b.name', [user.id])
}
