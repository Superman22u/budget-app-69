import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import ExcelJS from 'exceljs'
import { currentScope } from '../scope.ts'
import { addDays, expandEntry, frequencyLabel, isFrequency, parseScheduleLabel, scheduleOf, type BudgetEntry, type Frequency } from '../budgetMath.ts'
import { exec, many, one, withTx } from '../db.ts'
import { hiddenSql } from '../hidden.ts'
import { HttpError, round2 } from '../http.ts'
import { autoMatchPlan, cardAccount, setLineLinks, settlementCard } from '../match.ts'

type EntryRow = {
  id: string
  first_pay_date: string
  frequency: Frequency
  interval_count: number | null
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
  cost_kind: string | null
  inflation_percent: number
  weekend_shift: string | null
  paid_with: string | null
  notes: string | null
  hidden?: number | null
  set_entry_id?: string | null
}

type SnapRow = {
  snap_id: string | null
  snap_first_pay_date: string | null
  snap_frequency: Frequency | null
  snap_interval_count: number | null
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
  snap_cost_kind: string | null
  snap_inflation_percent: number | null
  snap_weekend_shift: string | null
  snap_paid_with: string | null
  snap_notes: string | null
  snap_hidden: number | null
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

function sameEntryKey(row: EntryRow): string {
  return `${blank(row.description).toLowerCase()}\u0001${blank(row.family_member).toLowerCase()}\u0001${row.direction}`
}

function byEntryPosition(left: EntryRow, right: EntryRow): number {
  return day(left.first_pay_date).localeCompare(day(right.first_pay_date)) || Number(left.amount) - Number(right.amount) || left.id.localeCompare(right.id)
}

function entryMark(row: EntryRow): string {
  return [day(row.first_pay_date), row.frequency, Number(row.interval_count ?? 1), Number(row.occurrence_count ?? 0), day(row.until_date), Number(row.amount).toFixed(2), blank(row.currency).toUpperCase(), blank(row.paid_with), Number(row.inflation_percent), row.weekend_shift || 'keep', blank(row.contact_name).toLowerCase(), blank(row.category).toLowerCase(), blank(row.cost_kind), Number(row.hidden ?? 0)].join('|')
}

function entryFields(row: EntryRow): unknown[] {
  return [row.first_pay_date, row.frequency, row.interval_count || 1, row.occurrence_count, row.until_date, row.description, row.contact_name, row.direction, row.amount, row.currency, row.exchange_rate, row.chf_amount, row.family_member, row.category, row.cost_kind || null, row.inflation_percent, row.weekend_shift || 'keep', row.paid_with, row.notes, Number(row.hidden) === 1 ? 1 : 0]
}

function sameSnapshot(row: EntryRow & SnapRow): boolean {
  return day(row.first_pay_date) === day(row.snap_first_pay_date)
    && row.frequency === row.snap_frequency
    && Number(row.interval_count ?? 1) === Number(row.snap_interval_count ?? 1)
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
    && blank(row.cost_kind) === blank(row.snap_cost_kind)
    && closeNumber(row.inflation_percent, row.snap_inflation_percent)
    && (row.weekend_shift || 'keep') === (row.snap_weekend_shift || 'keep')
    && blank(row.paid_with) === blank(row.snap_paid_with)
    && blank(row.notes) === blank(row.snap_notes)
    && Number(row.hidden ?? 0) === Number(row.snap_hidden ?? 0)
}

function toEntry(row: EntryRow): BudgetEntry {
  return {
    id: row.id,
    firstPayDate: String(row.first_pay_date).slice(0, 10),
    ...scheduleOf(row.frequency, row.interval_count),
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
    costKind: costKindOf(row.cost_kind),
    inflationPercent: Number(row.inflation_percent),
    notes: row.notes,
    weekendShift: row.weekend_shift === 'before' || row.weekend_shift === 'after' ? row.weekend_shift : 'keep',
    paidWith: cardAccount(row.paid_with),
    hidden: Number(row.hidden) === 1,
  }
}

function readEntry(body: Record<string, unknown>) {
  const description = String(body.description || '').trim()
  if (!description) throw new HttpError(400, 'Description is required')
  const firstPayDate = String(body.firstPayDate || '')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(firstPayDate)) throw new HttpError(400, 'First pay date is required')
  const frequency = String(body.frequency || '')
  if (!isFrequency(frequency)) throw new HttpError(400, 'Choose how often this is paid')
  const repeating = frequency !== 'once' && frequency !== 'asneeded'
  const intervalCount = repeating ? Number(body.intervalCount) : 1
  if (!Number.isInteger(intervalCount) || intervalCount < 1 || intervalCount > 365) throw new HttpError(400, 'Every should be a whole number from 1 to 365')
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
    intervalCount,
    occurrenceCount: repeating ? occurrenceCount : null,
    untilDate: repeating ? untilDate : null,
    description: description.slice(0, 500),
    contactName: String(body.contactName || '').trim().slice(0, 255) || null,
    direction,
    amount: round2(amount),
    currency,
    exchangeRate,
    chfAmount: round2(currency === 'CHF' ? amount : amount * (exchangeRate || 0)),
    familyMember: String(body.familyMember || '').trim().slice(0, 120) || null,
    category: String(body.category || '').trim().slice(0, 80) || null,
    costKind: costKindOf(body.costKind),
    inflationPercent,
    notes: String(body.notes || '').trim().slice(0, 2000) || null,
    weekendShift: weekendShiftOf(frequency, body.weekendShift),
    paidWith: paidWithOf(description, String(body.contactName || ''), body.paidWith),
  }
}

const COST_KINDS = new Set(['fixed', 'variable', 'nice', 'optional', 'contingency'])

function costKindOf(value: unknown): string | null {
  const key = String(value || '').trim().toLowerCase()
  if (key === 'nice to have' || key === 'nice-to-have') return 'nice'
  return COST_KINDS.has(key) ? key : null
}

function paidWithOf(description: string, contactName: string, value: unknown): string | null {
  const card = cardAccount(value)
  if (!card || settlementCard(description, contactName, null) === card) return null
  return card
}

function weekendShiftOf(frequency: string, value: unknown): 'keep' | 'before' | 'after' {
  if (frequency === 'once' || frequency === 'asneeded') return 'keep'
  return value === 'before' || value === 'after' ? value : 'keep'
}

async function rememberFamily(userId: string, name: string | null) {
  if (!name) return
  await exec('INSERT IGNORE INTO family_members (id, budget_id, name) VALUES (?, ?, ?)', [randomUUID(), userId, name])
}

async function rememberCategory(userId: string, name: string | null) {
  if (!name) return
  await exec('INSERT IGNORE INTO categories (id, budget_id, name, kind) VALUES (?, ?, ?, ?)', [randomUUID(), userId, name, 'budget'])
}

function unwrapCell(value: unknown): unknown {
  if (value && typeof value === 'object') {
    if ('richText' in value && Array.isArray((value as { richText: { text: string }[] }).richText)) {
      return (value as { richText: { text: string }[] }).richText.map((part) => part.text).join('')
    }
    if ('result' in value) return unwrapCell((value as { result: unknown }).result)
    if ('text' in value) return (value as { text: unknown }).text
  }
  return value
}

function cellText(value: unknown): string {
  const raw = unwrapCell(value)
  if (raw == null) return ''
  if (raw instanceof Date) return dateText(raw)
  return String(raw).trim()
}

function dateText(value: unknown): string {
  const raw = unwrapCell(value)
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return `${raw.getFullYear()}-${String(raw.getMonth() + 1).padStart(2, '0')}-${String(raw.getDate()).padStart(2, '0')}`
  }
  if (typeof raw === 'number' && raw > 20000 && raw < 80000) {
    return new Date(Date.UTC(1899, 11, 30) + Math.round(raw) * 86400000).toISOString().slice(0, 10)
  }
  const text = raw == null ? '' : String(raw).trim()
  const iso = text.match(/^(\d{4}-\d{2}-\d{2})/)
  if (iso) return iso[1]
  const dotted = text.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/)
  if (dotted) return `${dotted[3]}-${dotted[2].padStart(2, '0')}-${dotted[1].padStart(2, '0')}`
  return ''
}

function numberText(value: unknown): number | null {
  const raw = unwrapCell(value)
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (raw == null) return null
  const text = String(raw).trim().replace(/['’\s]/g, '')
  if (!text) return null
  const normalized = text.includes(',') && text.lastIndexOf(',') > text.lastIndexOf('.') ? text.replace(/\./g, '').replace(',', '.') : text.replace(/,/g, '')
  const number = Number(normalized)
  return Number.isFinite(number) ? number : null
}

function unitOf(text: string): { frequency: Frequency; intervalCount: number } | null {
  const key = text.trim().toLowerCase()
  const known = ['once', 'asneeded', 'as needed', 'day', 'week', 'month', 'year', 'weekly', 'biweekly', 'monthly', 'bimonthly', 'quarterly', 'semiannual', 'yearly']
  if (!known.includes(key)) return null
  return scheduleOf(key === 'as needed' ? 'asneeded' : key, 1)
}

function importKey(entry: { firstPayDate: string; frequency: string; intervalCount: number; description: string; direction: string; amount: number; currency: string; familyMember: string | null }): string {
  return [entry.firstPayDate, entry.frequency, entry.intervalCount, entry.description.trim().toLowerCase(), entry.direction, Number(entry.amount).toFixed(2), entry.currency.toUpperCase(), (entry.familyMember || '').trim().toLowerCase()].join('|')
}

const ENTRY_COLUMNS = `id, first_pay_date, frequency, interval_count, occurrence_count, until_date, description, contact_name, direction,
  amount, currency, exchange_rate, chf_amount, family_member, category, cost_kind, inflation_percent, weekend_shift, paid_with, notes, hidden`
const ENTRY_SQL = `SELECT ${ENTRY_COLUMNS} FROM budget_entries`
const SET_ENTRY_SQL = `SELECT ${ENTRY_COLUMNS} FROM budget_set_entries`

export function registerBudget(app: FastifyInstance): void {
  app.get('/api/budget', async (request) => {
    const { user, budgetId } = await currentScope(request)
    const query = request.query as { q?: string }
    const term = String(query.q || '').trim()
    const params: unknown[] = [budgetId]
    if (term) {
      const like = `%${term.replace(/[\\%_]/g, (char) => `\\${char}`)}%`
      params.push(like, like, like, like, like)
    }
    const rows = await many<EntryRow & SnapRow>(`SELECT e.id, e.first_pay_date, e.frequency, e.interval_count, e.occurrence_count, e.until_date, e.description, e.contact_name, e.direction, e.amount, e.currency, e.exchange_rate, e.chf_amount, e.family_member, e.category, e.cost_kind, e.inflation_percent, e.weekend_shift, e.paid_with, e.notes, e.hidden, e.set_entry_id,
        s.id AS snap_id, s.first_pay_date AS snap_first_pay_date, s.frequency AS snap_frequency, s.interval_count AS snap_interval_count, s.occurrence_count AS snap_occurrence_count, s.until_date AS snap_until_date, s.description AS snap_description, s.contact_name AS snap_contact_name, s.direction AS snap_direction, s.amount AS snap_amount, s.currency AS snap_currency, s.exchange_rate AS snap_exchange_rate, s.chf_amount AS snap_chf_amount, s.family_member AS snap_family_member, s.category AS snap_category, s.cost_kind AS snap_cost_kind, s.inflation_percent AS snap_inflation_percent, s.weekend_shift AS snap_weekend_shift, s.paid_with AS snap_paid_with, s.notes AS snap_notes, s.hidden AS snap_hidden
      FROM budget_entries e
      LEFT JOIN budget_set_entries s ON s.id = e.set_entry_id
      WHERE e.budget_id = ?${hiddenSql(user.role, 'e.hidden')}${term ? ' AND (e.description LIKE ? OR e.contact_name LIKE ? OR e.family_member LIKE ? OR e.category LIKE ? OR e.currency LIKE ?)' : ''}
      ORDER BY e.first_pay_date, e.description`, params)
    const categories = await many<{ name: string }>('SELECT name FROM categories WHERE budget_id = ? AND kind = ? ORDER BY name', [budgetId, 'budget'])
    const family = await many<{ name: string }>('SELECT name FROM family_members WHERE budget_id = ? ORDER BY name', [budgetId])
    const plans = await many('SELECT id, title, start_date AS startDate, days, start_amount AS startAmount, created_at AS createdAt FROM budget_plans WHERE budget_id = ? ORDER BY created_at DESC', [budgetId])
    const sets = await many('SELECT s.id, s.name, s.created_at AS createdAt, COUNT(e.id) AS entryCount FROM budget_sets s LEFT JOIN budget_set_entries e ON e.set_id = s.id WHERE s.budget_id = ? GROUP BY s.id, s.name, s.created_at ORDER BY s.created_at DESC', [budgetId])
    const activeSet = await one<{ id: string; name: string }>('SELECT s.id, s.name FROM budget_active_sets a JOIN budget_sets s ON s.id = a.set_id WHERE a.budget_id = ?', [budgetId])
    const removed = activeSet
      ? await many<EntryRow>(`SELECT s.id, s.first_pay_date, s.frequency, s.interval_count, s.occurrence_count, s.until_date, s.description, s.contact_name, s.direction, s.amount, s.currency, s.exchange_rate, s.chf_amount, s.family_member, s.category, s.cost_kind, s.inflation_percent, s.weekend_shift, s.paid_with, s.notes, s.hidden
          FROM budget_set_entries s
          WHERE s.set_id = ? AND NOT EXISTS (SELECT 1 FROM budget_entries e WHERE e.budget_id = ? AND e.set_entry_id = s.id)
          ${hiddenSql(user.role, 's.hidden')}
          ${term ? 'AND (s.description LIKE ? OR s.contact_name LIKE ? OR s.family_member LIKE ? OR s.category LIKE ? OR s.currency LIKE ?)' : ''}
          ORDER BY s.sort_order, s.description`, term ? [activeSet.id, budgetId, ...params.slice(1)] : [activeSet.id, budgetId])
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
    const { user, budgetId } = await currentScope(request)
    const rows = await many<EntryRow>(`${ENTRY_SQL} WHERE budget_id = ?${hiddenSql(user.role)} ORDER BY first_pay_date, description`, [budgetId])
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('Budget entries')
    sheet.columns = [
      { header: 'First pay date', key: 'date', width: 16 },
      { header: 'Schedule', key: 'schedule', width: 36 },
      { header: 'How often', key: 'howOften', width: 14 },
      { header: 'Every', key: 'every', width: 10 },
      { header: 'How many times', key: 'times', width: 16 },
      { header: 'Until', key: 'until', width: 14 },
      { header: 'Description', key: 'description', width: 36 },
      { header: 'Contact', key: 'contact', width: 24 },
      { header: 'For', key: 'family', width: 18 },
      { header: 'Category', key: 'category', width: 16 },
      { header: 'Cost', key: 'cost', width: 16 },
      { header: 'Direction', key: 'direction', width: 12 },
      { header: 'Paid with', key: 'paidWith', width: 16 },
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
        howOften: entry.frequency === 'asneeded' ? 'As needed' : entry.frequency === 'once' ? 'Once' : entry.frequency[0].toUpperCase() + entry.frequency.slice(1),
        every: entry.frequency === 'once' || entry.frequency === 'asneeded' ? '' : entry.intervalCount,
        times: entry.occurrenceCount || '',
        until: entry.untilDate || '',
        description: entry.description,
        contact: entry.contactName,
        family: entry.familyMember,
        category: entry.category,
        cost: entry.costKind === 'nice' ? 'Nice to have' : entry.costKind ? entry.costKind[0].toUpperCase() + entry.costKind.slice(1) : '',
        direction: entry.direction,
        paidWith: entry.paidWith || 'Bank account',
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

  app.post('/api/budget/import', async (request) => {
    const { user, budgetId } = await currentScope(request)
    const file = await request.file()
    if (!file) throw new HttpError(400, 'Choose an Excel file to import')
    const name = file.filename.toLowerCase()
    if (!name.endsWith('.xlsx') && !name.endsWith('.xlsm')) throw new HttpError(400, 'Save the file as .xlsx and import that')
    const workbook = new ExcelJS.Workbook()
    const bytes = await file.toBuffer()
    await workbook.xlsx.load(bytes as unknown as Parameters<ExcelJS.Xlsx['load']>[0])
    const sheet = workbook.worksheets[0]
    if (!sheet) throw new HttpError(400, 'The workbook has no sheet')
    const headers = new Map<string, number>()
    sheet.getRow(1).eachCell((cell, column) => {
      const title = cellText(cell.value).toLowerCase()
      if (title) headers.set(title, column)
    })
    const column = (...names: string[]) => {
      for (const title of names) {
        const found = headers.get(title)
        if (found) return found
      }
      return 0
    }
    const dateCol = column('first pay date', 'first date', 'date')
    const descriptionCol = column('description')
    if (!dateCol || !descriptionCol) throw new HttpError(400, 'The sheet needs the columns from the budget entries Excel: First pay date and Description')
    const existing = await many<EntryRow>(`${ENTRY_SQL} WHERE budget_id = ?`, [budgetId])
    const known = new Set(existing.map((row) => importKey(toEntry(row))))
    const problems: string[] = []
    const ready: ReturnType<typeof readEntry>[] = []
    let duplicates = 0
    const at = (row: ExcelJS.Row, ...names: string[]) => {
      const index = column(...names)
      return index ? row.getCell(index).value : ''
    }
    sheet.eachRow((row, index) => {
      if (index === 1) return
      const description = cellText(row.getCell(descriptionCol).value)
      const firstPayDate = dateText(row.getCell(dateCol).value)
      if (!description && !firstPayDate) return
      try {
        const scheduleText = cellText(at(row, 'schedule'))
        const howOften = cellText(at(row, 'how often'))
        const fromHow = howOften ? (unitOf(howOften) || parseScheduleLabel(howOften)) : null
        const parsed = fromHow ? null : parseScheduleLabel(scheduleText)
        const unit = fromHow || parsed
        if (!unit) throw new HttpError(400, 'Choose how often this is paid')
        const every = numberText(at(row, 'every'))
        const times = numberText(at(row, 'how many times', 'times'))
        const until = dateText(at(row, 'until'))
        const occurrenceCount = times || parsed?.occurrenceCount || null
        const untilDate = until || parsed?.untilDate || ''
        const repeating = unit.frequency !== 'once' && unit.frequency !== 'asneeded'
        const weekend = cellText(at(row, 'weekend'))
        const directionText = cellText(at(row, 'direction'))
        const currency = (cellText(at(row, 'currency')) || 'CHF').toUpperCase()
        const amount = numberText(at(row, 'amount'))
        const rate = numberText(at(row, 'exchange rate', 'rate'))
        const chf = numberText(at(row, 'chf'))
        const entry = readEntry({
          description,
          contactName: cellText(at(row, 'contact', 'contact, store, or person')),
          familyMember: cellText(at(row, 'for', 'who it is for')),
          category: cellText(at(row, 'category')),
          costKind: cellText(at(row, 'cost')),
          direction: /^income$/i.test(directionText) ? 'income' : 'expense',
          paidWith: cellText(at(row, 'paid with')),
          firstPayDate,
          frequency: unit.frequency,
          intervalCount: repeating ? (every || unit.intervalCount) : 1,
          endMode: !repeating ? 'open' : occurrenceCount ? 'count' : untilDate ? 'until' : 'open',
          occurrenceCount,
          untilDate,
          weekendShift: /before/i.test(weekend) ? 'before' : /after/i.test(weekend) ? 'after' : parsed?.weekendShift || 'keep',
          amount: amount == null ? null : Math.abs(amount),
          currency,
          exchangeRate: currency === 'CHF' ? 1 : rate || (amount && chf ? Math.abs(chf / amount) : null),
          inflationPercent: numberText(at(row, 'yearly increase %', 'increase %', 'increase')) || 0,
          notes: cellText(at(row, 'notes')),
        })
        const key = importKey(entry)
        if (known.has(key)) {
          duplicates += 1
          return
        }
        known.add(key)
        ready.push(entry)
      } catch (caught) {
        const message = caught instanceof HttpError ? caught.message : 'This row could not be read'
        problems.push(`Row ${index}: ${message}`)
      }
    })
    if (!ready.length && problems.length) throw new HttpError(400, problems.slice(0, 5).join(' '))
    if (!ready.length) throw new HttpError(400, 'No new budget entries were found in that file')
    await withTx(async (conn) => {
      for (const entry of ready) {
        await conn.query(`INSERT INTO budget_entries (id, budget_id, first_pay_date, frequency, interval_count, occurrence_count, until_date, description, contact_name, direction, amount, currency, exchange_rate, chf_amount, family_member, category, cost_kind, inflation_percent, weekend_shift, paid_with, notes, hidden)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
          randomUUID(), budgetId, entry.firstPayDate, entry.frequency, entry.intervalCount, entry.occurrenceCount, entry.untilDate, entry.description, entry.contactName, entry.direction, entry.amount, entry.currency, entry.exchangeRate, entry.chfAmount, entry.familyMember, entry.category, entry.costKind, entry.inflationPercent, entry.weekendShift, entry.paidWith, entry.notes, 0,
        ])
        if (entry.familyMember) await conn.query('INSERT IGNORE INTO family_members (id, budget_id, name) VALUES (?, ?, ?)', [randomUUID(), budgetId, entry.familyMember])
        if (entry.category) await conn.query('INSERT IGNORE INTO categories (id, budget_id, name, kind) VALUES (?, ?, ?, ?)', [randomUUID(), budgetId, entry.category, 'budget'])
      }
    })
    return { added: ready.length, skipped: problems.length, duplicates, problems: problems.slice(0, 8) }
  })

  app.post('/api/budget', async (request, reply) => {
    const { user, budgetId } = await currentScope(request)
    const entry = readEntry(request.body as Record<string, unknown>)
    const id = randomUUID()
    await exec(`INSERT INTO budget_entries (id, budget_id, first_pay_date, frequency, interval_count, occurrence_count, until_date, description, contact_name, direction, amount, currency, exchange_rate, chf_amount, family_member, category, cost_kind, inflation_percent, weekend_shift, paid_with, notes, hidden)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
      id, budgetId, entry.firstPayDate, entry.frequency, entry.intervalCount, entry.occurrenceCount, entry.untilDate, entry.description, entry.contactName, entry.direction, entry.amount, entry.currency, entry.exchangeRate, entry.chfAmount, entry.familyMember, entry.category, entry.costKind, entry.inflationPercent, entry.weekendShift, entry.paidWith, entry.notes, 0,
    ])
    await rememberFamily(budgetId, entry.familyMember)
    await rememberCategory(budgetId, entry.category)
    reply.code(201)
    return { id }
  })

  app.put('/api/budget/:id', async (request) => {
    const { user, budgetId } = await currentScope(request)
    const { id } = request.params as { id: string }
    const owned = await one('SELECT id FROM budget_entries WHERE id = ? AND budget_id = ?', [id, budgetId])
    if (!owned) throw new HttpError(404, 'Budget entry not found')
    const entry = readEntry(request.body as Record<string, unknown>)
    await exec(`UPDATE budget_entries SET first_pay_date=?, frequency=?, interval_count=?, occurrence_count=?, until_date=?, description=?, contact_name=?, direction=?, amount=?, currency=?, exchange_rate=?, chf_amount=?, family_member=?, category=?, cost_kind=?, inflation_percent=?, weekend_shift=?, paid_with=?, notes=? WHERE id=?`, [
      entry.firstPayDate, entry.frequency, entry.intervalCount, entry.occurrenceCount, entry.untilDate, entry.description, entry.contactName, entry.direction, entry.amount, entry.currency, entry.exchangeRate, entry.chfAmount, entry.familyMember, entry.category, entry.costKind, entry.inflationPercent, entry.weekendShift, entry.paidWith, entry.notes, id,
    ])
    await rememberFamily(budgetId, entry.familyMember)
    await rememberCategory(budgetId, entry.category)
    return { ok: true }
  })

  app.post('/api/budget-sets', async (request, reply) => {
    const { user, budgetId } = await currentScope(request)
    const name = String((request.body as { name?: unknown }).name || '').trim().slice(0, 200)
    if (!name) throw new HttpError(400, 'Give the budget set a name')
    const taken = await one('SELECT id FROM budget_sets WHERE budget_id = ? AND name = ?', [budgetId, name])
    if (taken) throw new HttpError(409, 'A budget set with this name already exists. Choose another name.')
    const rows = await many<EntryRow>(`${ENTRY_SQL} WHERE budget_id = ?${hiddenSql(user.role)} ORDER BY first_pay_date, description`, [budgetId])
    if (!rows.length) throw new HttpError(400, 'Add at least one budget entry before saving a set')
    const setId = randomUUID()
    await withTx(async (conn) => {
      await conn.query('INSERT INTO budget_sets (id, budget_id, name) VALUES (?, ?, ?)', [setId, budgetId, name])
      for (const [index, row] of rows.entries()) {
        await conn.query(`INSERT INTO budget_set_entries (id, set_id, first_pay_date, frequency, interval_count, occurrence_count, until_date, description, contact_name, direction, amount, currency, exchange_rate, chf_amount, family_member, category, cost_kind, inflation_percent, weekend_shift, paid_with, notes, hidden, sort_order)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
          randomUUID(), setId, row.first_pay_date, row.frequency, row.interval_count || 1, row.occurrence_count, row.until_date, row.description, row.contact_name, row.direction, row.amount, row.currency, row.exchange_rate, row.chf_amount, row.family_member, row.category, row.cost_kind || null, row.inflation_percent, row.weekend_shift || 'keep', row.paid_with, row.notes, Number(row.hidden) === 1 ? 1 : 0, index,
        ])
      }
    })
    reply.code(201)
    return { id: setId, name, entryCount: rows.length }
  })

  app.post('/api/budget-sets/:id/load', async (request) => {
    const { user, budgetId } = await currentScope(request)
    const { id } = request.params as { id: string }
    const set = await one<{ name: string }>('SELECT name FROM budget_sets WHERE id = ? AND budget_id = ?', [id, budgetId])
    if (!set) throw new HttpError(404, 'Budget set not found')
    const rows = await many<EntryRow>(`SELECT id, first_pay_date, frequency, interval_count, occurrence_count, until_date, description, contact_name, direction, amount, currency, exchange_rate, chf_amount, family_member, category, cost_kind, inflation_percent, weekend_shift, paid_with, notes, hidden FROM budget_set_entries WHERE set_id = ? ORDER BY sort_order, description`, [id])
    await withTx(async (conn) => {
      await conn.query('DELETE FROM budget_entries WHERE budget_id = ?', [budgetId])
      for (const row of rows) {
        await conn.query(`INSERT INTO budget_entries (id, budget_id, first_pay_date, frequency, interval_count, occurrence_count, until_date, description, contact_name, direction, amount, currency, exchange_rate, chf_amount, family_member, category, cost_kind, inflation_percent, weekend_shift, paid_with, notes, hidden, set_entry_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
          randomUUID(), budgetId, row.first_pay_date, row.frequency, row.interval_count || 1, row.occurrence_count, row.until_date, row.description, row.contact_name, row.direction, row.amount, row.currency, row.exchange_rate, row.chf_amount, row.family_member, row.category, row.cost_kind || null, row.inflation_percent, row.weekend_shift || 'keep', row.paid_with, row.notes, Number(row.hidden) === 1 ? 1 : 0, row.id,
        ])
      }
      await conn.query('INSERT INTO budget_active_sets (budget_id, set_id) VALUES (?, ?) ON DUPLICATE KEY UPDATE set_id = VALUES(set_id)', [budgetId, id])
    })
    return { ok: true, name: set.name, entryCount: rows.length }
  })

  app.post('/api/budget-sets/active', async (request) => {
    const { budgetId } = await currentScope(request)
    const active = await one<{ set_id: string; name: string }>('SELECT a.set_id, s.name FROM budget_active_sets a JOIN budget_sets s ON s.id = a.set_id WHERE a.budget_id = ?', [budgetId])
    if (!active) throw new HttpError(400, 'No budget set is loaded')
    const rows = await many<EntryRow>(`SELECT ${ENTRY_COLUMNS}, set_entry_id FROM budget_entries WHERE budget_id = ? ORDER BY first_pay_date, description`, [budgetId])
    const kept: string[] = []
    await withTx(async (conn) => {
      for (const [index, row] of rows.entries()) {
        const values = [row.first_pay_date, row.frequency, row.interval_count || 1, row.occurrence_count, row.until_date, row.description, row.contact_name, row.direction, row.amount, row.currency, row.exchange_rate, row.chf_amount, row.family_member, row.category, row.cost_kind || null, row.inflation_percent, row.weekend_shift || 'keep', row.paid_with, row.notes, Number(row.hidden) === 1 ? 1 : 0, index]
        const [found] = await conn.query('SELECT id FROM budget_set_entries WHERE id = ? AND set_id = ?', [row.set_entry_id || '', active.set_id])
        const existing = Array.isArray(found) && found.length > 0 && !kept.includes(String(row.set_entry_id))
        if (existing) {
          await conn.query(`UPDATE budget_set_entries SET first_pay_date=?, frequency=?, interval_count=?, occurrence_count=?, until_date=?, description=?, contact_name=?, direction=?, amount=?, currency=?, exchange_rate=?, chf_amount=?, family_member=?, category=?, cost_kind=?, inflation_percent=?, weekend_shift=?, paid_with=?, notes=?, hidden=?, sort_order=? WHERE id=? AND set_id=?`, [...values, row.set_entry_id, active.set_id])
          kept.push(String(row.set_entry_id))
        } else {
          const setEntryId = randomUUID()
          await conn.query(`INSERT INTO budget_set_entries (id, set_id, first_pay_date, frequency, interval_count, occurrence_count, until_date, description, contact_name, direction, amount, currency, exchange_rate, chf_amount, family_member, category, cost_kind, inflation_percent, weekend_shift, paid_with, notes, hidden, sort_order)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [setEntryId, active.set_id, ...values])
          await conn.query('UPDATE budget_entries SET set_entry_id = ? WHERE id = ? AND budget_id = ?', [setEntryId, row.id, budgetId])
          kept.push(setEntryId)
        }
      }
      if (kept.length) await conn.query('DELETE FROM budget_set_entries WHERE set_id = ? AND id NOT IN (?)', [active.set_id, kept])
      else await conn.query('DELETE FROM budget_set_entries WHERE set_id = ?', [active.set_id])
    })
    return { ok: true, name: active.name, entryCount: rows.length }
  })

  app.get('/api/budget-sets/compare', async (request) => {
    const { budgetId } = await currentScope(request)
    const setIds = [...new Set(String((request.query as { ids?: unknown }).ids || '').split(',').map((id) => id.trim()).filter(Boolean))].slice(0, 12)
    if (setIds.length < 2) throw new HttpError(400, 'Tick at least two budget sets')
    const found = await many<{ id: string; name: string }>('SELECT id, name FROM budget_sets WHERE budget_id = ? AND id IN (?)', [budgetId, setIds])
    if (found.length !== setIds.length) throw new HttpError(400, 'Choose budget sets from this budget')
    const names = new Map(found.map((set) => [set.id, set.name]))
    const rows = await many<EntryRow & { set_id: string }>(`SELECT set_id, ${ENTRY_COLUMNS} FROM budget_set_entries WHERE set_id IN (?)`, [setIds])
    const grouped = new Map<string, Map<string, (EntryRow & { set_id: string })[]>>()
    for (const setId of setIds) grouped.set(setId, new Map())
    for (const row of rows) {
      const key = sameEntryKey(row)
      const bucket = grouped.get(row.set_id)
      if (!bucket) continue
      bucket.set(key, [...(bucket.get(key) || []), row])
    }
    for (const bucket of grouped.values()) {
      for (const list of bucket.values()) list.sort(byEntryPosition)
    }
    const keys = [...new Set(rows.map((row) => sameEntryKey(row)))]
    keys.sort((left, right) => left.localeCompare(right, 'de'))
    return {
      sets: setIds.map((id) => ({ id, name: names.get(id) || id })),
      rows: keys.map((key) => {
        const slotCount = Math.max(...setIds.map((setId) => grouped.get(setId)?.get(key)?.length || 0))
        return Array.from({ length: slotCount }, (_, slot) => {
          const present = setIds.map((setId) => grouped.get(setId)?.get(key)?.[slot] || null)
          const sample = present.find((entry) => entry)
          const marks = present.map((entry) => entry ? entryMark(entry) : null)
          const marksDiffer = new Set(marks.filter((mark) => mark)).size > 1
          const source = present.find((entry) => entry) || null
          return {
            description: sample?.description || '',
            familyMember: sample?.family_member || null,
            direction: sample?.direction || 'expense',
            cells: present.map((entry, index) => ({
              setId: setIds[index],
              entryId: entry?.id || null,
              sourceEntryId: entry ? null : source?.id || null,
              sourceSetName: entry ? null : (source ? names.get(source.set_id) || null : null),
              amount: entry ? Number(entry.amount) : null,
              currency: entry?.currency || null,
              chfAmount: entry ? Number(entry.chf_amount) : null,
              direction: entry?.direction || null,
              schedule: entry ? frequencyLabel(toEntry(entry)) : null,
              firstPayDate: entry ? day(entry.first_pay_date) : null,
              contactName: entry?.contact_name || null,
              category: entry?.category || null,
              paidWith: entry ? cardAccount(entry.paid_with) : null,
              inflationPercent: entry ? Number(entry.inflation_percent) : null,
              differs: Boolean(entry && marksDiffer),
            })),
          }
        })
      }).flat(),
    }
  })

  app.post('/api/budget-sets/:id/entries', async (request) => {
    const { budgetId } = await currentScope(request)
    const { id } = request.params as { id: string }
    const sourceId = String((request.body as { sourceEntryId?: unknown }).sourceEntryId || '')
    const target = await one<{ name: string }>('SELECT name FROM budget_sets WHERE id = ? AND budget_id = ?', [id, budgetId])
    if (!target) throw new HttpError(404, 'Budget set not found')
    const source = await one<EntryRow & { set_id: string }>(`SELECT e.set_id, ${ENTRY_COLUMNS.split(',').map((column) => `e.${column.trim()}`).join(', ')} FROM budget_set_entries e JOIN budget_sets s ON s.id = e.set_id WHERE e.id = ? AND s.budget_id = ?`, [sourceId, budgetId])
    if (!source) throw new HttpError(404, 'That entry is not in a budget set')
    if (source.set_id === id) throw new HttpError(400, 'This set already has that entry')
    const fields = entryFields(source)
    let loaded = false
    await withTx(async (conn) => {
      const [orderRows] = await conn.query('SELECT COALESCE(MAX(sort_order), -1) + 1 AS nextOrder FROM budget_set_entries WHERE set_id = ?', [id])
      const nextOrder = Array.isArray(orderRows) && orderRows[0] ? Number((orderRows[0] as { nextOrder: number }).nextOrder) : 0
      const setEntryId = randomUUID()
      await conn.query(`INSERT INTO budget_set_entries (id, set_id, first_pay_date, frequency, interval_count, occurrence_count, until_date, description, contact_name, direction, amount, currency, exchange_rate, chf_amount, family_member, category, cost_kind, inflation_percent, weekend_shift, paid_with, notes, hidden, sort_order)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [setEntryId, id, ...fields, nextOrder])
      const [activeRows] = await conn.query('SELECT set_id FROM budget_active_sets WHERE budget_id = ?', [budgetId])
      const activeId = Array.isArray(activeRows) && activeRows[0] ? String((activeRows[0] as { set_id: string }).set_id) : ''
      if (activeId !== id) return
      loaded = true
      const [lives] = await conn.query(`SELECT id FROM budget_entries WHERE budget_id = ? AND set_entry_id IS NULL AND LOWER(TRIM(description)) = ? AND direction = ? AND LOWER(TRIM(IFNULL(family_member, ''))) = ? ORDER BY created_at LIMIT 1`, [budgetId, blank(source.description).toLowerCase(), source.direction, blank(source.family_member).toLowerCase()])
      const liveId = Array.isArray(lives) && lives[0] ? String((lives[0] as { id: string }).id) : ''
      if (liveId) {
        await conn.query(`UPDATE budget_entries SET first_pay_date=?, frequency=?, interval_count=?, occurrence_count=?, until_date=?, description=?, contact_name=?, direction=?, amount=?, currency=?, exchange_rate=?, chf_amount=?, family_member=?, category=?, cost_kind=?, inflation_percent=?, weekend_shift=?, paid_with=?, notes=?, hidden=?, set_entry_id=? WHERE id=? AND budget_id=?`, [...fields, setEntryId, liveId, budgetId])
      } else {
        await conn.query(`INSERT INTO budget_entries (id, budget_id, first_pay_date, frequency, interval_count, occurrence_count, until_date, description, contact_name, direction, amount, currency, exchange_rate, chf_amount, family_member, category, cost_kind, inflation_percent, weekend_shift, paid_with, notes, hidden, set_entry_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [randomUUID(), budgetId, ...fields, setEntryId])
      }
    })
    return { name: target.name, description: source.description, loaded }
  })

  app.delete('/api/budget-sets/:id/entries/:entryId', async (request) => {
    const { budgetId } = await currentScope(request)
    const { id, entryId } = request.params as { id: string; entryId: string }
    const target = await one<{ name: string }>('SELECT name FROM budget_sets WHERE id = ? AND budget_id = ?', [id, budgetId])
    if (!target) throw new HttpError(404, 'Budget set not found')
    const entry = await one<{ description: string }>('SELECT description FROM budget_set_entries WHERE id = ? AND set_id = ?', [entryId, id])
    if (!entry) throw new HttpError(404, 'That entry is not in this set')
    let loaded = false
    await withTx(async (conn) => {
      const [activeRows] = await conn.query('SELECT set_id FROM budget_active_sets WHERE budget_id = ?', [budgetId])
      const activeId = Array.isArray(activeRows) && activeRows[0] ? String((activeRows[0] as { set_id: string }).set_id) : ''
      if (activeId === id) {
        loaded = true
        await conn.query('DELETE FROM budget_entries WHERE budget_id = ? AND set_entry_id = ?', [budgetId, entryId])
      }
      await conn.query('DELETE FROM budget_set_entries WHERE id = ? AND set_id = ?', [entryId, id])
    })
    return { name: target.name, description: entry.description, loaded }
  })

  app.post('/api/budget/:id/undo', async (request) => {
    const { user, budgetId } = await currentScope(request)
    const { id } = request.params as { id: string }
    const live = await one<{ set_entry_id: string | null }>('SELECT set_entry_id FROM budget_entries WHERE id = ? AND budget_id = ?', [id, budgetId])
    if (!live) throw new HttpError(404, 'Budget entry not found')
    if (!live.set_entry_id) {
      const active = await one('SELECT budget_id FROM budget_active_sets WHERE budget_id = ?', [budgetId])
      if (!active) throw new HttpError(400, 'This entry is not part of a loaded set')
      await exec('DELETE FROM budget_entries WHERE id = ? AND budget_id = ?', [id, budgetId])
      return { ok: true }
    }
    const result = await exec(`UPDATE budget_entries e JOIN budget_set_entries s ON s.id = e.set_entry_id
      SET e.first_pay_date = s.first_pay_date, e.frequency = s.frequency, e.interval_count = s.interval_count, e.occurrence_count = s.occurrence_count, e.until_date = s.until_date, e.description = s.description, e.contact_name = s.contact_name, e.direction = s.direction, e.amount = s.amount, e.currency = s.currency, e.exchange_rate = s.exchange_rate, e.chf_amount = s.chf_amount, e.family_member = s.family_member, e.category = s.category, e.cost_kind = s.cost_kind, e.inflation_percent = s.inflation_percent, e.weekend_shift = s.weekend_shift, e.paid_with = s.paid_with, e.notes = s.notes, e.hidden = s.hidden
      WHERE e.id = ? AND e.budget_id = ?`, [id, budgetId])
    if (!result.affectedRows) throw new HttpError(404, 'The saved copy of this entry is gone')
    return { ok: true }
  })

  app.post('/api/budget/removed/:id/restore', async (request) => {
    const { user, budgetId } = await currentScope(request)
    const { id } = request.params as { id: string }
    const active = await one<{ set_id: string }>('SELECT set_id FROM budget_active_sets WHERE budget_id = ?', [budgetId])
    if (!active) throw new HttpError(400, 'No budget set is loaded')
    const row = await one<EntryRow>('SELECT id, first_pay_date, frequency, interval_count, occurrence_count, until_date, description, contact_name, direction, amount, currency, exchange_rate, chf_amount, family_member, category, cost_kind, inflation_percent, weekend_shift, paid_with, notes, hidden FROM budget_set_entries WHERE id = ? AND set_id = ?', [id, active.set_id])
    if (!row) throw new HttpError(404, 'That entry is not in the loaded set')
    const existing = await one('SELECT id FROM budget_entries WHERE budget_id = ? AND set_entry_id = ?', [budgetId, id])
    if (existing) return { ok: true }
    await exec(`INSERT INTO budget_entries (id, budget_id, first_pay_date, frequency, interval_count, occurrence_count, until_date, description, contact_name, direction, amount, currency, exchange_rate, chf_amount, family_member, category, cost_kind, inflation_percent, weekend_shift, paid_with, notes, hidden, set_entry_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
      randomUUID(), budgetId, row.first_pay_date, row.frequency, row.interval_count || 1, row.occurrence_count, row.until_date, row.description, row.contact_name, row.direction, row.amount, row.currency, row.exchange_rate, row.chf_amount, row.family_member, row.category, row.cost_kind || null, row.inflation_percent, row.weekend_shift || 'keep', row.paid_with, row.notes, Number(row.hidden) === 1 ? 1 : 0, row.id,
    ])
    return { ok: true }
  })

  app.delete('/api/budget-sets/:id', async (request) => {
    const { user, budgetId } = await currentScope(request)
    const { id } = request.params as { id: string }
    const result = await exec('DELETE FROM budget_sets WHERE id = ? AND budget_id = ?', [id, budgetId])
    if (!result.affectedRows) throw new HttpError(404, 'Budget set not found')
    return { ok: true }
  })

  app.post('/api/budget/:id/hidden', async (request) => {
    const { user, budgetId } = await currentScope(request)
    if (user.role !== 'admin') throw new HttpError(403, 'Administrator only')
    const { id } = request.params as { id: string }
    const hidden = Boolean((request.body as { hidden?: unknown }).hidden)
    const result = await exec('UPDATE budget_entries SET hidden = ? WHERE id = ? AND budget_id = ?', [hidden ? 1 : 0, id, budgetId])
    if (!result.affectedRows) throw new HttpError(404, 'Budget entry not found')
    return { ok: true }
  })

  app.delete('/api/budget/:id', async (request) => {
    const { user, budgetId } = await currentScope(request)
    const { id } = request.params as { id: string }
    const result = await exec('DELETE FROM budget_entries WHERE id = ? AND budget_id = ?', [id, budgetId])
    if (!result.affectedRows) throw new HttpError(404, 'Budget entry not found')
    return { ok: true }
  })

  app.post('/api/budget-plans', async (request, reply) => {
    const { user, budgetId } = await currentScope(request)
    const body = request.body as Record<string, unknown>
    const startDate = String(body.startDate || '')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) throw new HttpError(400, 'Start date is required')
    const days = Number(body.days)
    if (!Number.isInteger(days) || days < 1 || days > 3650) throw new HttpError(400, 'Days should be between 1 and 3650')
    const startAmount = Number(body.startAmount)
    if (!Number.isFinite(startAmount)) throw new HttpError(400, 'Starting amount is required')
    const setIds = [...new Set((Array.isArray(body.setIds) ? body.setIds : []).map(String))].slice(0, 12)
    const windowEnd = addDays(startDate, days)
    const sources: { name: string | null; rows: EntryRow[] }[] = []
    if (setIds.length) {
      for (const setId of setIds) {
        const set = await one<{ name: string }>('SELECT name FROM budget_sets WHERE id = ? AND budget_id = ?', [setId, budgetId])
        if (!set) throw new HttpError(400, 'Choose budget sets from this budget')
        const rows = await many<EntryRow>(`${SET_ENTRY_SQL} WHERE set_id = ? ORDER BY sort_order, description`, [setId])
        if (!rows.length) throw new HttpError(400, `“${set.name}” has no entries`)
        sources.push({ name: set.name, rows })
      }
    } else {
      sources.push({ name: null, rows: await many<EntryRow>(`${ENTRY_SQL} WHERE budget_id = ?`, [budgetId]) })
    }
    const title = String(body.title || (sources.length > 1 ? sources.map((source) => source.name).join(' · ') : `Budget from ${startDate}`)).trim().slice(0, 200)
    const planId = randomUUID()
    await exec('INSERT INTO budget_plans (id, budget_id, title, start_date, days, start_amount) VALUES (?, ?, ?, ?, ?, ?)', [planId, budgetId, title, startDate, days, round2(startAmount)])
    let lineCount = 0
    for (const [index, source] of sources.entries()) {
      if (source.name) await exec('INSERT INTO budget_plan_sets (plan_id, name, sort_order) VALUES (?, ?, ?)', [planId, source.name, index])
      for (const row of source.rows) {
        const entry = toEntry(row)
        if (entry.hidden && user.role !== 'admin') continue
        const asNeeded = Boolean(entry.hidden) || entry.frequency === 'asneeded'
        const produced = expandEntry(asNeeded ? { ...entry, frequency: 'asneeded', occurrenceCount: 1, untilDate: null, weekendShift: 'keep' } : entry, startDate, windowEnd)
        for (const line of produced) {
          await exec(`INSERT INTO budget_plan_lines (id, plan_id, budget_entry_id, due_date, description, contact_name, direction, currency, amount, exchange_rate, chf_amount, family_member, category, paid_with, set_name, entry_key, as_needed, hidden)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
            randomUUID(), planId, source.name ? null : line.budgetEntryId, line.dueDate, line.description, line.contactName, line.direction, line.currency, line.amount, line.exchangeRate, line.chfAmount, line.familyMember, line.category, line.paidWith, source.name, source.name ? row.id : null, asNeeded ? 1 : 0, entry.hidden ? 1 : 0,
          ])
          lineCount += 1
        }
      }
    }
    reply.code(201)
    return { id: planId, lines: lineCount }
  })

  app.get('/api/budget-plans/:id', async (request) => {
    const { user, budgetId } = await currentScope(request)
    return loadPlan(budgetId, (request.params as { id: string }).id, user.role)
  })

  app.delete('/api/budget-plans/:id', async (request) => {
    const { user, budgetId } = await currentScope(request)
    const { id } = request.params as { id: string }
    const result = await exec('DELETE FROM budget_plans WHERE id = ? AND budget_id = ?', [id, budgetId])
    if (!result.affectedRows) throw new HttpError(404, 'Budget list not found')
    return { ok: true }
  })

  app.get('/api/budget-plans/:id/export', async (request, reply) => {
    const { user, budgetId } = await currentScope(request)
    const payload = await loadPlan(budgetId, (request.params as { id: string }).id, user.role)
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('Budget list')
    const endDate = addDays(payload.plan.startDate, Math.max(0, Number(payload.plan.days) - 1))
    sheet.addRow(['Title', payload.plan.title])
    sheet.addRow(['Start date', payload.plan.startDate])
    sheet.addRow(['End date', endDate])
    sheet.addRow(['Days', payload.plan.days])
    sheet.addRow(['Starting CHF', payload.plan.startAmount])
    sheet.addRow([])
    const header = sheet.addRow(['Date', 'Budget set', 'Description', 'Contact', 'For', 'Category', 'Direction', 'Paid with', 'Currency', 'Amount', 'Exchange rate', 'Budget CHF', 'Actual CHF', 'Budget balance', 'Balance with actuals'])
    header.font = { bold: true }
    for (const line of payload.lines) {
      sheet.addRow([line.dueDate, line.setName, line.description, line.contactName, line.familyMember, line.category, line.direction, line.paidWith || 'Bank account', line.currency, line.amount, line.exchangeRate, line.chfAmount, line.actualChf, line.countsInBalance ? line.runningBudget : null, line.countsInBalance ? line.runningActual : null])
    }
    fitSheet(sheet)
    const buffer = await workbook.xlsx.writeBuffer()
    reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    reply.header('Content-Disposition', `attachment; filename="budget-list.xlsx"`)
    return reply.send(Buffer.from(buffer))
  })

  app.post('/api/budget-plans/:id/auto-match', async (request) => {
    const { user, budgetId } = await currentScope(request)
    const { id } = request.params as { id: string }
    const plan = await one('SELECT id FROM budget_plans WHERE id = ? AND budget_id = ?', [id, budgetId])
    if (!plan) throw new HttpError(404, 'Budget list not found')
    return autoMatchPlan(budgetId, id, user.role)
  })

  app.post('/api/budget-plans/:id/clear-matches', async (request) => {
    const { user, budgetId } = await currentScope(request)
    const { id } = request.params as { id: string }
    const plan = await one('SELECT id FROM budget_plans WHERE id = ? AND budget_id = ?', [id, budgetId])
    if (!plan) throw new HttpError(404, 'Budget list not found')
    await exec('DELETE FROM budget_links WHERE plan_id = ?', [id])
    await exec('UPDATE budget_plan_lines SET actual_chf = NULL WHERE plan_id = ?', [id])
    return { ok: true }
  })

  app.patch('/api/budget-plans/:planId/lines/:lineId', async (request) => {
    const { user, budgetId } = await currentScope(request)
    const { planId, lineId } = request.params as { planId: string; lineId: string }
    const plan = await one('SELECT id FROM budget_plans WHERE id = ? AND budget_id = ?', [planId, budgetId])
    if (!plan) throw new HttpError(404, 'Budget list not found')
    const line = await one<{ direction: string; currency: string }>('SELECT direction, currency FROM budget_plan_lines WHERE id = ? AND plan_id = ?', [lineId, planId])
    if (!line) throw new HttpError(404, 'Budget row not found')
    const raw = (request.body as { amount?: unknown }).amount
    if (raw == null || raw === '') {
      await exec('UPDATE budget_plan_lines SET adjusted_amount = NULL WHERE id = ?', [lineId])
      return loadPlan(budgetId, planId, user.role)
    }
    const magnitude = Number(raw)
    if (!Number.isFinite(magnitude) || magnitude < 0 || magnitude > 999999999999.99) throw new HttpError(400, 'Enter the amount for this row')
    const sign = line.direction === 'expense' ? -1 : 1
    await exec('UPDATE budget_plan_lines SET adjusted_amount = ? WHERE id = ?', [round2(sign * magnitude), lineId])
    return loadPlan(budgetId, planId, user.role)
  })

  app.delete('/api/budget-plans/:planId/lines/:lineId', async (request) => {
    const { user, budgetId } = await currentScope(request)
    const { planId, lineId } = request.params as { planId: string; lineId: string }
    const plan = await one('SELECT id FROM budget_plans WHERE id = ? AND budget_id = ?', [planId, budgetId])
    if (!plan) throw new HttpError(404, 'Budget list not found')
    const result = await exec('DELETE FROM budget_plan_lines WHERE id = ? AND plan_id = ?', [lineId, planId])
    if (!result.affectedRows) throw new HttpError(404, 'Budget row not found')
    return { ok: true }
  })

  app.put('/api/budget-plans/:planId/lines/:lineId/links', async (request) => {
    const { user, budgetId } = await currentScope(request)
    const { planId, lineId } = request.params as { planId: string; lineId: string }
    const plan = await one('SELECT id FROM budget_plans WHERE id = ? AND budget_id = ?', [planId, budgetId])
    if (!plan) throw new HttpError(404, 'Budget list not found')
    const line = await one('SELECT id FROM budget_plan_lines WHERE id = ? AND plan_id = ?', [lineId, planId])
    if (!line) throw new HttpError(404, 'Budget row not found')
    const ids = ((request.body as { transactionIds?: unknown }).transactionIds || []) as unknown[]
    const transactionIds = ids.map(String).slice(0, 200)
    if (transactionIds.length) {
      const owned = await many<{ id: string }>(`SELECT id FROM transactions WHERE budget_id = ? AND id IN (${transactionIds.map(() => '?').join(',')})${hiddenSql(user.role)}`, [budgetId, ...transactionIds])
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

function lineChf(amount: number, currency: string, rate: number | null, originalAmount: number, originalChf: number): number {
  if (currency === 'CHF') return round2(amount)
  if (rate != null && Number.isFinite(rate) && rate !== 0) return round2(amount * rate)
  if (originalAmount !== 0) return round2(originalChf * (amount / originalAmount))
  return originalChf
}

async function loadPlan(userId: string, planId: string, role = 'user') {
  const plan = await one<{ id: string; title: string; start_date: string; days: number; start_amount: number }>('SELECT id, title, start_date, days, start_amount FROM budget_plans WHERE id = ? AND budget_id = ?', [planId, userId])
  if (!plan) throw new HttpError(404, 'Budget list not found')
  const lines = await many<{
    id: string
    budget_entry_id: string | null
    due_date: string
    description: string
    contact_name: string | null
    direction: string
    currency: string
    amount: number
    exchange_rate: number | null
    chf_amount: number
    adjusted_amount: number | null
    actual_chf: number | null
    family_member: string | null
    category: string | null
    paid_with: string | null
    set_name: string | null
    entry_key: string | null
    as_needed: number | null
    hidden: number | null
  }>(`SELECT id, budget_entry_id, due_date, description, contact_name, direction, currency, amount, exchange_rate, chf_amount, adjusted_amount, actual_chf, family_member, category, paid_with, set_name, entry_key, as_needed, hidden FROM budget_plan_lines WHERE plan_id = ?${role === 'admin' ? '' : ' AND hidden = 0'} ORDER BY due_date, description, set_name`, [planId])
  const links = await many<{ plan_line_id: string; id: string; booking_date: string; description: string; amount: number; currency: string; chf_amount: number | null; provider: string }>(`SELECT b.plan_line_id, t.id, t.booking_date, t.description, t.amount, t.currency, t.chf_amount, t.provider FROM budget_links b JOIN transactions t ON t.id = b.transaction_id WHERE b.plan_id = ?${hiddenSql(role, 't.hidden')}`, [planId])
  const byLine = new Map<string, typeof links>()
  for (const link of links) byLine.set(link.plan_line_id, [...(byLine.get(link.plan_line_id) || []), link])
  const planStart = String(plan.start_date).slice(0, 10)
  const planEnd = addDays(planStart, Number(plan.days))
  const cardSpend = await many<{ id: string; provider: string; booking_date: string; description: string; chf: number | null }>(`SELECT t.id, t.provider, t.booking_date, t.description, COALESCE(t.chf_amount, IF(t.currency = 'CHF', t.amount, NULL)) AS chf
    FROM transactions t
    WHERE t.budget_id = ? AND t.source_kind = 'creditcard' AND t.booking_date >= ? AND t.booking_date < ?${hiddenSql(role, 't.hidden')}`, [userId, planStart, planEnd])
  const planSets = await many<{ name: string }>('SELECT name FROM budget_plan_sets WHERE plan_id = ? ORDER BY sort_order, name', [planId])
  const runningBySet = new Map<string, { budget: number; actual: number }>()
  const mapped = lines.map((line) => {
    const originalAmount = Number(line.amount)
    const originalChf = Number(line.chf_amount)
    const adjustedAmount = line.adjusted_amount == null ? null : Number(line.adjusted_amount)
    const amount = adjustedAmount == null ? originalAmount : adjustedAmount
    const chf = adjustedAmount == null ? originalChf : lineChf(amount, line.currency, line.exchange_rate == null ? null : Number(line.exchange_rate), originalAmount, originalChf)
    const actual = line.actual_chf == null ? null : Number(line.actual_chf)
    const paidWith = cardAccount(line.paid_with)
    const countsInBalance = !paidWith
    const setKey = line.set_name || ''
    const running = runningBySet.get(setKey) || { budget: Number(plan.start_amount), actual: Number(plan.start_amount) }
    if (countsInBalance) {
      running.budget = round2(running.budget + chf)
      running.actual = round2(running.actual + (actual == null ? chf : actual))
      runningBySet.set(setKey, running)
    }
    return {
      id: line.id,
      budgetEntryId: line.budget_entry_id,
      entryKey: line.entry_key,
      dueDate: String(line.due_date).slice(0, 10),
      description: line.description,
      contactName: line.contact_name,
      direction: line.direction,
      currency: line.currency,
      amount,
      exchangeRate: line.exchange_rate == null ? null : Number(line.exchange_rate),
      chfAmount: chf,
      originalAmount: adjustedAmount == null ? null : originalAmount,
      adjusted: adjustedAmount != null,
      actualChf: actual,
      familyMember: line.family_member,
      category: line.category,
      paidWith,
      settlementCard: settlementCard(line.description, line.contact_name, line.paid_with),
      countsInBalance,
      setName: line.set_name,
      asNeeded: Number(line.as_needed) === 1,
      runningBudget: running.budget,
      runningActual: running.actual,
      links: (byLine.get(line.id) || []).map((link) => ({
        id: link.id,
        bookingDate: String(link.booking_date).slice(0, 10),
        description: link.description,
        amount: Number(link.amount),
        currency: link.currency,
        chfAmount: link.chf_amount == null ? null : Number(link.chf_amount),
        provider: link.provider,
      })),
      parts: [] as { description: string; chfAmount: number }[],
      otherCardChf: null as number | null,
    }
  })
  const byEntry = new Map<string, typeof mapped>()
  for (const line of mapped) {
    const key = `${line.setName || ''}:${line.budgetEntryId || line.entryKey || line.id}`
    byEntry.set(key, [...(byEntry.get(key) || []), line])
  }
  for (const line of mapped) {
    if (!line.settlementCard) continue
    const group = [...(byEntry.get(`${line.setName || ''}:${line.budgetEntryId || line.entryKey || line.id}`) || [])].sort((left, right) => left.dueDate.localeCompare(right.dueDate) || left.id.localeCompare(right.id))
    const index = group.findIndex((item) => item.id === line.id)
    const end = group[index + 1]?.dueDate || planEnd
    const parts = mapped.filter((item) => item.setName === line.setName && item.paidWith === line.settlementCard && item.dueDate >= line.dueDate && item.dueDate < end)
    line.parts = parts.map((item) => ({ description: item.description, chfAmount: item.chfAmount }))
    const linked = new Set(parts.flatMap((item) => item.links.map((link) => link.id)))
    const partTokens = parts.flatMap((item) => item.description.toLowerCase().split(/[^a-z0-9äöüéèàáâêîôû]+/i).filter((word) => word.length >= 4))
    const other = cardSpend.filter((row) => {
      if (row.provider !== line.settlementCard || linked.has(row.id)) return false
      const booked = String(row.booking_date).slice(0, 10)
      if (booked < line.dueDate || booked >= end) return false
      const haystack = row.description.toLowerCase()
      return !partTokens.some((token) => haystack.includes(token))
    })
    const known = other.filter((row) => row.chf != null)
    line.otherCardChf = known.length ? round2(known.reduce((sum, row) => sum + Number(row.chf), 0)) : null
  }
  return {
    plan: { id: plan.id, title: plan.title, startDate: planStart, days: Number(plan.days), startAmount: Number(plan.start_amount) },
    sets: planSets.map((set) => ({ name: set.name })),
    lines: mapped.map(({ budgetEntryId: _budgetEntryId, entryKey: _entryKey, settlementCard: _settlementCard, ...line }) => line),
  }
}
