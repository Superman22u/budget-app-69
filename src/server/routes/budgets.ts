import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import { currentUser, requireAdmin } from '../auth.ts'
import { exec, many, one } from '../db.ts'
import { resolveUpload } from '../files.ts'
import { HttpError } from '../http.ts'
import { seedBudgetDefaults } from '../seed.ts'
import { budgetsFor, openBudget } from '../scope.ts'

function budgetName(value: unknown): string {
  const name = String(value || '').trim()
  if (!name) throw new HttpError(400, 'Give the budget a name')
  if (name.length > 200) throw new HttpError(400, 'A budget name can be at most 200 characters')
  return name
}

export function registerBudgets(app: FastifyInstance): void {
  app.get('/api/budgets', async (request) => {
    const user = await currentUser(request)
    const budgets = await budgetsFor(user)
    const current = await openBudget(user)
    if (user.role !== 'admin') return { budgets, current }
    const users = await many('SELECT id, first_name AS firstName, last_name AS lastName, email FROM users WHERE role <> ? ORDER BY first_name, last_name', ['admin'])
    return { budgets, current, users }
  })

  app.post('/api/budgets', async (request, reply) => {
    await requireAdmin(request)
    const name = budgetName((request.body as { name?: unknown }).name)
    const taken = await one('SELECT id FROM budgets WHERE name = ?', [name])
    if (taken) throw new HttpError(409, 'A budget with that name already exists')
    const id = randomUUID()
    await exec('INSERT INTO budgets (id, name) VALUES (?, ?)', [id, name])
    await seedBudgetDefaults(id)
    reply.code(201)
    return { id, name }
  })

  app.post('/api/budgets/:id/open', async (request) => {
    const user = await currentUser(request)
    const { id } = request.params as { id: string }
    const budget = await one<{ id: string; name: string }>('SELECT id, name FROM budgets WHERE id = ?', [id])
    if (!budget) throw new HttpError(404, 'That budget was not found')
    if (user.role !== 'admin') {
      const access = await one('SELECT user_id FROM budget_access WHERE budget_id = ? AND user_id = ?', [id, user.id])
      if (!access) throw new HttpError(403, 'You cannot open this budget')
    }
    await exec('INSERT INTO open_budgets (user_id, budget_id) VALUES (?, ?) ON DUPLICATE KEY UPDATE budget_id = VALUES(budget_id)', [user.id, id])
    return budget
  })

  app.patch('/api/budgets/:id', async (request) => {
    await requireAdmin(request)
    const { id } = request.params as { id: string }
    const name = budgetName((request.body as { name?: unknown }).name)
    const taken = await one('SELECT id FROM budgets WHERE name = ? AND id <> ?', [name, id])
    if (taken) throw new HttpError(409, 'A budget with that name already exists')
    const result = await exec('UPDATE budgets SET name = ? WHERE id = ?', [name, id])
    if (!result.affectedRows) throw new HttpError(404, 'That budget was not found')
    return { id, name }
  })

  app.delete('/api/budgets/:id', async (request) => {
    await requireAdmin(request)
    const { id } = request.params as { id: string }
    const budget = await one('SELECT id FROM budgets WHERE id = ?', [id])
    if (!budget) throw new HttpError(404, 'That budget was not found')
    const files = await many<{ stored_path: string | null }>(
      `SELECT stored_path FROM receipts WHERE budget_id = ? AND stored_path IS NOT NULL
       UNION ALL
       SELECT stored_path FROM healthcare_documents WHERE budget_id = ? AND stored_path IS NOT NULL`,
      [id, id],
    )
    const result = await exec('DELETE FROM budgets WHERE id = ?', [id])
    if (!result.affectedRows) throw new HttpError(404, 'That budget was not found')
    for (const file of files) {
      if (!file.stored_path) continue
      try { await rm(resolveUpload(file.stored_path), { force: true }) } catch { /* the row is already gone */ }
    }
    if (/^[0-9a-f-]{36}$/i.test(id)) await rm(path.resolve('data', 'uploads', id), { recursive: true, force: true })
    return { ok: true }
  })

  app.put('/api/budgets/:id/access', async (request) => {
    await requireAdmin(request)
    const { id } = request.params as { id: string }
    const budget = await one('SELECT id FROM budgets WHERE id = ?', [id])
    if (!budget) throw new HttpError(404, 'That budget was not found')
    const raw = (request.body as { userIds?: unknown }).userIds
    if (!Array.isArray(raw)) throw new HttpError(400, 'Choose the people who can open this budget')
    const userIds = [...new Set(raw.map((value) => String(value)))]
    if (userIds.length) {
      const rows = await many<{ id: string }>(`SELECT id FROM users WHERE role <> 'admin' AND id IN (${userIds.map(() => '?').join(',')})`, userIds)
      if (rows.length !== userIds.length) throw new HttpError(400, 'One of those people cannot be assigned to a budget')
    }
    await exec('DELETE FROM budget_access WHERE budget_id = ?', [id])
    for (const userId of userIds) await exec('INSERT INTO budget_access (budget_id, user_id) VALUES (?, ?)', [id, userId])
    return { ok: true }
  })
}
