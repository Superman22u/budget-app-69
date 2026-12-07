import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import ExcelJS from 'exceljs'
import { currentUser } from '../auth.ts'
import { addDays, expandEntry, frequencyLabel, isFrequency, type BudgetEntry, type Frequency } from '../budgetMath.ts'
import { exec, many, one, withTx } from '../db.ts'
import { HttpError, round2 } from '../http.ts'
import { autoMatchPlan, setLineLinks } from '../match.ts'

type EntryRow = {
  id: string
  first_pay_date: string
  frequency: Frequency
  occurrence_count: number | null
  until_date: string | null
  description: string
  contact_name: string | null
  direction: 'expense' | 'income'
  amount: number
  currency: string
  exchange_rate: number | null
  chf_amount: number
  family_member: string | null
  category: string | null
  inflation_percent: number
  weekend_shift: string | null
  notes: string | null
  set_entry_id?: string | null
}

type SnapRow = {
  snap_id: string | null
  snap_first_pay_date: string | null
  snap_frequency: Frequency | null
  snap_occurrence_count: number | null
  snap_until_date: string | null
  snap_description: string | null
  snap_contact_name: string | null
  snap_direction: 'expense' | 'income' | null
  snap_amount: number | null
  snap_currency: string | null
  snap_exchange_rate: number | null
  snap_chf_amount: number | null
  snap_family_member: string | null
  snap_category: string | null
  snap_inflation_percent: number | null
  snap_weekend_shift: string | null
  snap_notes: string | null
}

function blank(value: unknown): string {
  return value == null ? '' : String(value).trim()
}

function day(value: unknown): string {
  return value ? String(value).slice(0, 10) : ''
}

function closeNumber(left: unknown, right: unknown): boolean {
  if (left == null && right == null) return true
  if (left == null || right == null) return false
  return Math.abs(Number(left) - Number(right)) < 0.0001
}

function sameSnapshot(row: EntryRow & SnapRow): boolean {
  return day(row.first_pay_date) === day(row.snap_first_pay_date)
    && row.frequency === row.snap_frequency
    && Number(row.occurrence_count ?? 0) === Number(row.snap_occurrence_count ?? 0)
    && day(row.until_date) === day(row.snap_until_date)
    && blank(row.description) === blank(row.snap_description)
    && blank(row.contact_name) === blank(row.snap_contact_name)
    && row.direction === row.snap_direction
    && closeNumber(row.amount, row.snap_amount)
    && blank(row.currency) === blank(row.snap_currency)
    && closeNumber(row.exchange_rate, row.snap_exchange_rate)
    && closeNumber(row.chf_amount, row.snap_chf_amount)
    && blank(row.family_member) === blank(row.snap_family_member)
    && blank(row.category) === blank(row.snap_category)
    && closeNumber(row.inflation_percent, row.snap_inflation_percent)
    && (row.weekend_shift || 'keep') === (row.snap_weekend_shift || 'keep')
    && blank(row.notes) === blank(row.snap_notes)
}

function toEntry(row: EntryRow): BudgetEntry {
  return {
    id: row.id,
    firstPayDate: String(row.first_pay_date).slice(0, 10),
    frequency: row.frequency,
    occurrenceCount: row.occurrence_count == null ? null : Number(row.occurrence_count),
    untilDate: row.until_date ? String(row.until_date).slice(0, 10) : null,
    description: row.description,
    contactName: row.contact_name,
    direction: row.direction,
    amount: Number(row.amount),
    currency: row.currency,
    exchangeRate: row.exchange_rate == null ? null : Number(row.exchange_rate),
    chfAmount: Number(row.chf_amount),
    familyMember: row.family_member,
    category: row.category,
    inflationPercent: Number(row.inflation_percent),
    notes: row.notes,
    weekendShift: row.weekend_shift === 'before' || row.weekend_shift === 'after' ? row.weekend_shift : 'keep',
  }
}

function readEntry(body: Record<string, unknown>) {
  const description = String(body.description || '').trim()
  if (!description) throw new HttpError(400, 'Description is required')
  const firstPayDate = String(body.firstPayDate || '')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(firstPayDate)) throw new HttpError(400, 'First pay date is required')
  const frequency = String(body.frequency || '')
  if (!isFrequency(frequency)) throw new HttpError(400, 'Choose how often this is paid')
  const amount = Number(body.amount)
  if (!Number.isFinite(amount) || amount <= 0) throw new HttpError(400, 'Amount must be greater than zero')
  const currency = String(body.currency || 'CHF').trim().toUpperCase()
  if (!/^[A-Z]{3}$/.test(currency)) throw new HttpError(400, 'Currency is a 3-letter code such as CHF, EUR, or USD')
  const direction = body.direction === 'income' ? 'income' : 'expense'
  let exchangeRate = body.exchangeRate == null || body.exchangeRate === '' ? null : Number(body.exchangeRate)
  if (currency === 'CHF') exchangeRate = 1
  else if (!exchangeRate || exchangeRate <= 0) throw new HttpError(400, 'Enter how many CHF one unit of this currency is worth')
  const endMode = String(body.endMode || 'open')
  let occurrenceCount: number | null = null
  let untilDate: string | null = null
  if (endMode === 'count') {
    occurrenceCount = Number(body.occurrenceCount)
    if (!Number.isInteger(occurrenceCount) || occurrenceCount < 1) throw new HttpError(400, 'Enter how many times it is paid')
  } else if (endMode === 'until') {
    untilDate = String(body.untilDate || '')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(untilDate)) throw new HttpError(400, 'Enter the last date')
  }
  const inflationPercent = body.inflationPercent == null || body.inflationPercent === '' ? 0 : Number(body.inflationPercent)
  if (!Number.isFinite(inflationPercent) || inflationPercent < 0 || inflationPercent > 100) throw new HttpError(400, 'Inflation percent should be between 0 and 100')
  return {
    firstPayDate,
    frequency,
    occurrenceCount,
    untilDate,
    description: description.slice(0, 500),
    contactName: String(body.contactName || '').trim().slice(0, 255) || null,
    direction,
    amount: round2(amount),
    currency,
    exchangeRate,
    chfAmount: round2(currency === 'CHF' ? amount : amount * (exchangeRate || 0)),
    familyMember: String(body.familyMember || '').trim().slice(0, 120) || null,
    category: String(body.category || '').trim().slice(0, 80) || null,
    inflationPercent,
    notes: String(body.notes || '').trim().slice(0, 2000) || null,
    weekendShift: weekendShiftOf(frequency, body.weekendShift),
  }
}

function weekendShiftOf(frequency: string, value: unknown): 'keep' | 'before' | 'after' {
  if (frequency === 'once') return 'keep'
  return value === 'before' || value === 'after' ? value : 'keep'
}

async function rememberFamily(userId: string, name: string | null) {
  if (!name) return
  await exec('INSERT IGNORE INTO family_members (id, user_id, name) VALUES (?, ?, ?)', [randomUUID(), userId, name])
}

async function rememberCategory(userId: string, name: string | null) {
  if (!name) return
  await exec('INSERT IGNORE INTO categories (id, user_id, name, kind) VALUES (?, ?, ?, ?)', [randomUUID(), userId, name, 'budget'])
}

const ENTRY_SQL = `SELECT id, first_pay_date, frequency, occurrence_count, until_date, description, contact_name, direction,
  amount, currency, exchange_rate, chf_amount, family_member, category, inflation_percent, weekend_shift, notes FROM budget_entries`

export function registerBudget(app: FastifyInstance): void {
  app.get('/api/budget', async (request) => {
    const user = await currentUser(request)
    const query = request.query as { q?: string }
    const term = String(query.q || '').trim()
    const params: unknown[] = [user.id]
    if (term) {
      const like = `%${term.replace(/[\\%_]/g, (char) => `\\${char}`)}%`
      params.push(like, like, like, like, like)
    }
    const rows = await many<EntryRow & SnapRow>(`SELECT e.id, e.first_pay_date, e.frequency, e.occurrence_count, e.until_date, e.description, e.contact_name, e.direction, e.amount, e.currency, e.exchange_rate, e.chf_amount, e.family_member, e.category, e.inflation_percent, e.weekend_shift, e.notes, e.set_entry_id,
        s.id AS snap_id, s.first_pay_date AS snap_first_pay_date, s.frequency AS snap_frequency, s.occurrence_count AS snap_occurrence_count, s.until_date AS snap_until_date, s.description AS snap_description, s.contact_name AS snap_contact_name, s.direction AS snap_direction, s.amount AS snap_amount, s.currency AS snap_currency, s.exchange_rate AS snap_exchange_rate, s.chf_amount AS snap_chf_amount, s.family_member AS snap_family_member, s.category AS snap_category, s.inflation_percent AS snap_inflation_percent, s.weekend_shift AS snap_weekend_shift, s.notes AS snap_notes
      FROM budget_entries e
      LEFT JOIN budget_set_entries s ON s.id = e.set_entry_id
      WHERE e.user_id = ?${term ? ' AND (e.description LIKE ? OR e.contact_name LIKE ? OR e.family_member LIKE ? OR e.category LIKE ? OR e.currency LIKE ?)' : ''}
      ORDER BY e.first_pay_date, e.description`, params)
    const categories = await many<{ name: string }>('SELECT name FROM categories WHERE user_id = ? AND kind = ? ORDER BY name', [user.id, 'budget'])
    const family = await many<{ name: string }>('SELECT name FROM family_members WHERE user_id = ? ORDER BY name', [user.id])
    const plans = await many('SELECT id, title, start_date AS startDate, days, start_amount AS startAmount, created_at AS createdAt FROM budget_plans WHERE user_id = ? ORDER BY created_at DESC', [user.id])
    const sets = await many('SELECT s.id, s.name, s.created_at AS createdAt, COUNT(e.id) AS entryCount FROM budget_sets s LEFT JOIN budget_set_entries e ON e.set_id = s.id WHERE s.user_id = ? GROUP BY s.id, s.name, s.created_at ORDER BY s.created_at DESC', [user.id])
    const activeSet = await one<{ id: string; name: string }>('SELECT s.id, s.name FROM budget_active_sets a JOIN budget_sets s ON s.id = a.set_id WHERE a.user_id = ?', [user.id])
    const removed = activeSet
      ? await many<EntryRow>(`SELECT s.id, s.first_pay_date, s.frequency, s.occurrence_count, s.until_date, s.description, s.contact_name, s.direction, s.amount, s.currency, s.exchange_rate, s.chf_amount, s.family_member, s.category, s.inflation_percent, s.weekend_shift, s.notes
          FROM budget_set_entries s
          WHERE s.set_id = ? AND NOT EXISTS (SELECT 1 FROM budget_entries e WHERE e.user_id = ? AND e.set_entry_id = s.id)
          ${term ? 'AND (s.description LIKE ? OR s.contact_name LIKE ? OR s.family_member LIKE ? OR s.category LIKE ? OR s.currency LIKE ?)' : ''}
          ORDER BY s.sort_order, s.description`, term ? [activeSet.id, user.id, ...params.slice(1)] : [activeSet.id, user.id])
      : []
    return {
      activeSet,
      entries: [
        ...rows.map((row) => {
          const entry = toEntry(row)
          const change = row.snap_id ? (sameSnapshot(row) ? null : 'edited') : activeSet ? 'added' : null
          return { ...entry, schedule: frequencyLabel(entry), change }
        }),
        ...removed.map((row) => {
          const entry = toEntry(row)
          return { ...entry, schedule: frequencyLabel(entry), change: 'removed' as const }
        }),
      ],
      categories: categories.map((row) => row.name),
      family: family.map((row) => row.name),
      plans,
      sets,
    }
  })

  app.get('/api/budget/export', async (request, reply) => {
    const user = await currentUser(request)
    const rows = await many<EntryRow>(`${ENTRY_SQL} WHERE user_id = ? ORDER BY first_pay_date, description`, [user.id])
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('Budget entries')
    sheet.columns = [
      { header: 'First pay date', key: 'date', width: 16 },
      { header: 'Schedule', key: 'schedule', width: 28 },
      { header: 'Description', key: 'description', width: 36 },
      { header: 'Contact', key: 'contact', width: 24 },
      { header: 'For', key: 'family', width: 18 },
      { header: 'Category', key: 'category', width: 16 },
      { header: 'Direction', key: 'direction', width: 12 },
      { header: 'Amount', key: 'amount', width: 14 },
      { header: 'Currency', key: 'currency', width: 12 },
      { header: 'Exchange rate', key: 'rate', width: 16 },
      { header: 'CHF', key: 'chf', width: 14 },
      { header: 'Yearly increase %', key: 'inflation', width: 18 },
      { header: 'Weekend', key: 'weekend', width: 22 },
      { header: 'Notes', key: 'notes', width: 30 },
    ]
    for (const row of rows) {
      const entry = toEntry(row)
      sheet.addRow({
        date: entry.firstPayDate,
        schedule: frequencyLabel(entry),
        description: entry.description,
        contact: entry.contactName,
        family: entry.familyMember,
        category: entry.category,
        direction: entry.direction,
        amount: entry.amount,
        currency: entry.currency,
        rate: entry.currency === 'CHF' ? 1 : entry.exchangeRate,
        chf: entry.chfAmount,
        inflation: entry.inflationPercent,
        weekend: entry.weekendShift === 'before' ? 'Weekday before' : entry.weekendShift === 'after' ? 'Weekday after' : 'Keep the date',
        notes: entry.notes,
      })
    }
    sheet.getRow(1).font = { bold: true }
    const buffer = await workbook.xlsx.writeBuffer()
    reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    reply.header('Content-Disposition', 'attachment; filename="budget-entries.xlsx"')
    return reply.send(Buffer.from(buffer))
  })

  app.post('/api/budget', async (request, reply) => {
    const user = await currentUser(request)
    const entry = readEntry(request.body as Record<string, unknown>)
    const id = randomUUID()
    await exec(`INSERT INTO budget_entries (id, user_id, first_pay_date, frequency, occurrence_count, until_date, description, contact_name, direction, amount, currency, exchange_rate, chf_amount, family_member, category, inflation_percent, weekend_shift, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
      id, user.id, entry.firstPayDate, entry.frequency, entry.occurrenceCount, entry.untilDate, entry.description, entry.contactName, entry.direction, entry.amount, entry.currency, entry.exchangeRate, entry.chfAmount, entry.familyMember, entry.category, entry.inflationPercent, entry.weekendShift, entry.notes,
    ])
    await rememberFamily(user.id, entry.familyMember)
    await rememberCategory(user.id, entry.category)
    reply.code(201)
    return { id }
  })

  app.put('/api/budget/:id', async (request) => {
    const user = await currentUser(request)
    const { id } = request.params as { id: string }
    const owned = await one('SELECT id FROM budget_entries WHERE id = ? AND user_id = ?', [id, user.id])
    if (!owned) throw new HttpError(404, 'Budget entry not found')
    const entry = readEntry(request.body as Record<string, unknown>)
    await exec(`UPDATE budget_entries SET first_pay_date=?, frequency=?, occurrence_count=?, until_date=?, description=?, contact_name=?, direction=?, amount=?, currency=?, exchange_rate=?, chf_amount=?, family_member=?, category=?, inflation_percent=?, weekend_shift=?, notes=? WHERE id=?`, [
      entry.firstPayDate, entry.frequency, entry.occurrenceCount, entry.untilDate, entry.description, entry.contactName, entry.direction, entry.amount, entry.currency, entry.exchangeRate, entry.chfAmount, entry.familyMember, entry.category, entry.inflationPercent, entry.weekendShift, entry.notes, id,
    ])
    await rememberFamily(user.id, entry.familyMember)
    await rememberCategory(user.id, entry.category)
    return { ok: true }
  })

  app.post('/api/budget-sets', async (request, reply) => {
    const user = await currentUser(request)
    const name = String((request.body as { name?: unknown }).name || '').trim().slice(0, 200)
    if (!name) throw new HttpError(400, 'Give the budget set a name')
    const taken = await one('SELECT id FROM budget_sets WHERE user_id = ? AND name = ?', [user.id, name])
    if (taken) throw new HttpError(409, 'A budget set with this name already exists. Choose another name.')
    const rows = await many<EntryRow>(`${ENTRY_SQL} WHERE user_id = ? ORDER BY first_pay_date, description`, [user.id])
    if (!rows.length) throw new HttpError(400, 'Add at least one budget entry before saving a set')
    const setId = randomUUID()
    await withTx(async (conn) => {
      await conn.query('INSERT INTO budget_sets (id, user_id, name) VALUES (?, ?, ?)', [setId, user.id, name])
      for (const [index, row] of rows.entries()) {
        await conn.query(`INSERT INTO budget_set_entries (id, set_id, first_pay_date, frequency, occurrence_count, until_date, description, contact_name, direction, amount, currency, exchange_rate, chf_amount, family_member, category, inflation_percent, weekend_shift, notes, sort_order)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
          randomUUID(), setId, row.first_pay_date, row.frequency, row.occurrence_count, row.until_date, row.description, row.contact_name, row.direction, row.amount, row.currency, row.exchange_rate, row.chf_amount, row.family_member, row.category, row.inflation_percent, row.weekend_shift || 'keep', row.notes, index,
        ])
      }
    })
    reply.code(201)
    return { id: setId, name, entryCount: rows.length }
  })

  app.post('/api/budget-sets/:id/load', async (request) => {
    const user = await currentUser(request)
    const { id } = request.params as { id: string }
    const set = await one<{ name: string }>('SELECT name FROM budget_sets WHERE id = ? AND user_id = ?', [id, user.id])
    if (!set) throw new HttpError(404, 'Budget set not found')
    const rows = await many<EntryRow>(`SELECT id, first_pay_date, frequency, occurrence_count, until_date, description, contact_name, direction, amount, currency, exchange_rate, chf_amount, family_member, category, inflation_percent, weekend_shift, notes FROM budget_set_entries WHERE set_id = ? ORDER BY sort_order, description`, [id])
    await withTx(async (conn) => {
      await conn.query('DELETE FROM budget_entries WHERE user_id = ?', [user.id])
      for (const row of rows) {
        await conn.query(`INSERT INTO budget_entries (id, user_id, first_pay_date, frequency, occurrence_count, until_date, description, contact_name, direction, amount, currency, exchange_rate, chf_amount, family_member, category, inflation_percent, weekend_shift, notes, set_entry_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
          randomUUID(), user.id, row.first_pay_date, row.frequency, row.occurrence_count, row.until_date, row.description, row.contact_name, row.direction, row.amount, row.currency, row.exchange_rate, row.chf_amount, row.family_member, row.category, row.inflation_percent, row.weekend_shift || 'keep', row.notes, row.id,
        ])
      }
      await conn.query('INSERT INTO budget_active_sets (user_id, set_id) VALUES (?, ?) ON DUPLICATE KEY UPDATE set_id = VALUES(set_id)', [user.id, id])
    })
    return { ok: true, name: set.name, entryCount: rows.length }
  })

  app.post('/api/budget/:id/undo', async (request) => {
    const user = await currentUser(request)
    const { id } = request.params as { id: string }
    const live = await one<{ set_entry_id: string | null }>('SELECT set_entry_id FROM budget_entries WHERE id = ? AND user_id = ?', [id, user.id])
    if (!live) throw new HttpError(404, 'Budget entry not found')
    if (!live.set_entry_id) {
      const active = await one('SELECT user_id FROM budget_active_sets WHERE user_id = ?', [user.id])
      if (!active) throw new HttpError(400, 'This entry is not part of a loaded set')
      await exec('DELETE FROM budget_entries WHERE id = ? AND user_id = ?', [id, user.id])
      return { ok: true }
    }
    const result = await exec(`UPDATE budget_entries e JOIN budget_set_entries s ON s.id = e.set_entry_id
      SET e.first_pay_date = s.first_pay_date, e.frequency = s.frequency, e.occurrence_count = s.occurrence_count, e.until_date = s.until_date, e.description = s.description, e.contact_name = s.contact_name, e.direction = s.direction, e.amount = s.amount, e.currency = s.currency, e.exchange_rate = s.exchange_rate, e.chf_amount = s.chf_amount, e.family_member = s.family_member, e.category = s.category, e.inflation_percent = s.inflation_percent, e.weekend_shift = s.weekend_shift, e.notes = s.notes
      WHERE e.id = ? AND e.user_id = ?`, [id, user.id])
    if (!result.affectedRows) throw new HttpError(404, 'The saved copy of this entry is gone')
    return { ok: true }
  })

  app.post('/api/budget/removed/:id/restore', async (request) => {
    const user = await currentUser(request)
    const { id } = request.params as { id: string }
    const active = await one<{ set_id: string }>('SELECT set_id FROM budget_active_sets WHERE user_id = ?', [user.id])
    if (!active) throw new HttpError(400, 'No budget set is loaded')
    const row = await one<EntryRow>('SELECT id, first_pay_date, frequency, occurrence_count, until_date, description, contact_name, direction, amount, currency, exchange_rate, chf_amount, family_member, category, inflation_percent, weekend_shift, notes FROM budget_set_entries WHERE id = ? AND set_id = ?', [id, active.set_id])
    if (!row) throw new HttpError(404, 'That entry is not in the loaded set')
    const existing = await one('SELECT id FROM budget_entries WHERE user_id = ? AND set_entry_id = ?', [user.id, id])
    if (existing) return { ok: true }
    await exec(`INSERT INTO budget_entries (id, user_id, first_pay_date, frequency, occurrence_count, until_date, description, contact_name, direction, amount, currency, exchange_rate, chf_amount, family_member, category, inflation_percent, weekend_shift, notes, set_entry_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
      randomUUID(), user.id, row.first_pay_date, row.frequency, row.occurrence_count, row.until_date, row.description, row.contact_name, row.direction, row.amount, row.currency, row.exchange_rate, row.chf_amount, row.family_member, row.category, row.inflation_percent, row.weekend_shift || 'keep', row.notes, row.id,
    ])
    return { ok: true }
  })

  app.delete('/api/budget-sets/:id', async (request) => {
    const user = await currentUser(request)
    const { id } = request.params as { id: string }
    const result = await exec('DELETE FROM budget_sets WHERE id = ? AND user_id = ?', [id, user.id])
    if (!result.affectedRows) throw new HttpError(404, 'Budget set not found')
    return { ok: true }
  })

  app.delete('/api/budget/:id', async (request) => {
    const user = await currentUser(request)
    const { id } = request.params as { id: string }
    const result = await exec('DELETE FROM budget_entries WHERE id = ? AND user_id = ?', [id, user.id])
    if (!result.affectedRows) throw new HttpError(404, 'Budget entry not found')
    return { ok: true }
  })

  app.post('/api/budget-plans', async (request, reply) => {
    const user = await currentUser(request)
    const body = request.body as Record<string, unknown>
    const startDate = String(body.startDate || '')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) throw new HttpError(400, 'Start date is required')
    const days = Number(body.days)
    if (!Number.isInteger(days) || days < 1 || days > 3650) throw new HttpError(400, 'Days should be between 1 and 3650')
    const startAmount = Number(body.startAmount)
    if (!Number.isFinite(startAmount)) throw new HttpError(400, 'Starting amount is required')
    const title = String(body.title || `Budget from ${startDate}`).trim().slice(0, 200)
    const rows = await many<EntryRow>(`${ENTRY_SQL} WHERE user_id = ?`, [user.id])
    const windowEnd = addDays(startDate, days)
    const drafts = rows.flatMap((row) => expandEntry(toEntry(row), startDate, windowEnd)).sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.description.localeCompare(b.description))
    const planId = randomUUID()
    await exec('INSERT INTO budget_plans (id, user_id, title, start_date, days, start_amount) VALUES (?, ?, ?, ?, ?, ?)', [planId, user.id, title, startDate, days, round2(startAmount)])
    for (const line of drafts) {
      await exec(`INSERT INTO budget_plan_lines (id, plan_id, budget_entry_id, due_date, description, contact_name, direction, currency, amount, exchange_rate, chf_amount, family_member, category)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
        randomUUID(), planId, line.budgetEntryId, line.dueDate, line.description, line.contactName, line.direction, line.currency, line.amount, line.exchangeRate, line.chfAmount, line.familyMember, line.category,
      ])
    }
    reply.code(201)
    return { id: planId, lines: drafts.length }
  })

  app.get('/api/budget-plans/:id', async (request) => {
    const user = await currentUser(request)
    return loadPlan(user.id, (request.params as { id: string }).id)
  })

  app.delete('/api/budget-plans/:id', async (request) => {
    const user = await currentUser(request)
    const { id } = request.params as { id: string }
    const result = await exec('DELETE FROM budget_plans WHERE id = ? AND user_id = ?', [id, user.id])
    if (!result.affectedRows) throw new HttpError(404, 'Budget list not found')
    return { ok: true }
  })

  app.get('/api/budget-plans/:id/export', async (request, reply) => {
    const user = await currentUser(request)
    const payload = await loadPlan(user.id, (request.params as { id: string }).id)
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('Budget list')
    const endDate = addDays(payload.plan.startDate, Math.max(0, Number(payload.plan.days) - 1))
    sheet.addRow(['Title', payload.plan.title])
    sheet.addRow(['Start date', payload.plan.startDate])
    sheet.addRow(['End date', endDate])
    sheet.addRow(['Days', payload.plan.days])
    sheet.addRow(['Starting CHF', payload.plan.startAmount])
    sheet.addRow([])
    const header = sheet.addRow(['Date', 'Description', 'Contact', 'For', 'Category', 'Direction', 'Currency', 'Amount', 'Exchange rate', 'Budget CHF', 'Actual CHF', 'Budget balance', 'Balance with actuals'])
    header.font = { bold: true }
    for (const line of payload.lines) {
      sheet.addRow([line.dueDate, line.description, line.contactName, line.familyMember, line.category, line.direction, line.currency, line.amount, line.exchangeRate, line.chfAmount, line.actualChf, line.runningBudget, line.runningActual])
    }
    fitSheet(sheet)
    const buffer = await workbook.xlsx.writeBuffer()
    reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    reply.header('Content-Disposition', `attachment; filename="budget-list.xlsx"`)
    return reply.send(Buffer.from(buffer))
  })

  app.post('/api/budget-plans/:id/auto-match', async (request) => {
    const user = await currentUser(request)
    const { id } = request.params as { id: string }
    const plan = await one('SELECT id FROM budget_plans WHERE id = ? AND user_id = ?', [id, user.id])
    if (!plan) throw new HttpError(404, 'Budget list not found')
    return autoMatchPlan(user.id, id)
  })

  app.post('/api/budget-plans/:id/clear-matches', async (request) => {
    const user = await currentUser(request)
    const { id } = request.params as { id: string }
    const plan = await one('SELECT id FROM budget_plans WHERE id = ? AND user_id = ?', [id, user.id])
    if (!plan) throw new HttpError(404, 'Budget list not found')
    await exec('DELETE FROM budget_links WHERE plan_id = ?', [id])
    await exec('UPDATE budget_plan_lines SET actual_chf = NULL WHERE plan_id = ?', [id])
    return { ok: true }
  })

  app.put('/api/budget-plans/:planId/lines/:lineId/links', async (request) => {
    const user = await currentUser(request)
    const { planId, lineId } = request.params as { planId: string; lineId: string }
    const plan = await one('SELECT id FROM budget_plans WHERE id = ? AND user_id = ?', [planId, user.id])
    if (!plan) throw new HttpError(404, 'Budget list not found')
    const line = await one('SELECT id FROM budget_plan_lines WHERE id = ? AND plan_id = ?', [lineId, planId])
    if (!line) throw new HttpError(404, 'Budget row not found')
    const ids = ((request.body as { transactionIds?: unknown }).transactionIds || []) as unknown[]
    const transactionIds = ids.map(String).slice(0, 200)
    if (transactionIds.length) {
      const owned = await many<{ id: string }>(`SELECT id FROM transactions WHERE user_id = ? AND id IN (${transactionIds.map(() => '?').join(',')})`, [user.id, ...transactionIds])
      if (owned.length !== new Set(transactionIds).size) throw new HttpError(400, 'One of those transactions is not yours')
    }
    await setLineLinks(planId, lineId, transactionIds)
    return { ok: true }
  })
}

function fitSheet(sheet: ExcelJS.Worksheet): void {
  const widths: number[] = []
  sheet.eachRow((row) => {
    row.eachCell({ includeEmpty: true }, (cell, column) => {
      cell.alignment = { vertical: 'top', wrapText: false }
      const text = cell.value == null ? '' : String(cell.value)
      const length = Math.min(255, text.length + 2)
      widths[column] = Math.max(widths[column] || 10, length)
    })
  })
  for (const [index, width] of widths.entries()) {
    if (!width) continue
    sheet.getColumn(index).width = width
  }
}

async function loadPlan(userId: string, planId: string) {
  const plan = await one<{ id: string; title: string; start_date: string; days: number; start_amount: number }>('SELECT id, title, start_date, days, start_amount FROM budget_plans WHERE id = ? AND user_id = ?', [planId, userId])
  if (!plan) throw new HttpError(404, 'Budget list not found')
  const lines = await many<{
    id: string
    due_date: string
    description: string
    contact_name: string | null
    direction: string
    currency: string
    amount: number
    exchange_rate: number | null
    chf_amount: number
    actual_chf: number | null
    family_member: string | null
    category: string | null
  }>('SELECT id, due_date, description, contact_name, direction, currency, amount, exchange_rate, chf_amount, actual_chf, family_member, category FROM budget_plan_lines WHERE plan_id = ? ORDER BY due_date, description', [planId])
  const links = await many<{ plan_line_id: string; id: string; booking_date: string; description: string; amount: number; currency: string; chf_amount: number | null; provider: string }>('SELECT b.plan_line_id, t.id, t.booking_date, t.description, t.amount, t.currency, t.chf_amount, t.provider FROM budget_links b JOIN transactions t ON t.id = b.transaction_id WHERE b.plan_id = ?', [planId])
  const byLine = new Map<string, typeof links>()
  for (const link of links) byLine.set(link.plan_line_id, [...(byLine.get(link.plan_line_id) || []), link])
  let runningBudget = Number(plan.start_amount)
  let runningActual = Number(plan.start_amount)
  return {
    plan: { id: plan.id, title: plan.title, startDate: String(plan.start_date).slice(0, 10), days: Number(plan.days), startAmount: Number(plan.start_amount) },
    lines: lines.map((line) => {
      const chf = Number(line.chf_amount)
      const actual = line.actual_chf == null ? null : Number(line.actual_chf)
      runningBudget = round2(runningBudget + chf)
      runningActual = round2(runningActual + (actual == null ? chf : actual))
      return {
        id: line.id,
        dueDate: String(line.due_date).slice(0, 10),
        description: line.description,
        contactName: line.contact_name,
        direction: line.direction,
        currency: line.currency,
        amount: Number(line.amount),
        exchangeRate: line.exchange_rate == null ? null : Number(line.exchange_rate),
        chfAmount: chf,
        actualChf: actual,
        familyMember: line.family_member,
        category: line.category,
        runningBudget,
        runningActual,
        links: (byLine.get(line.id) || []).map((link) => ({
          id: link.id,
          bookingDate: String(link.booking_date).slice(0, 10),
          description: link.description,
          amount: Number(link.amount),
          currency: link.currency,
          chfAmount: link.chf_amount == null ? null : Number(link.chf_amount),
          provider: link.provider,
        })),
      }
    }),
  }
}
