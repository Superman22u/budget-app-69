import { randomUUID } from 'node:crypto'
import { exec, many } from './db.ts'
import { round2 } from './http.ts'
import { addDays, addFrequency, type Frequency } from './budgetMath.ts'
import { hiddenSql } from './hidden.ts'

const PROVIDERS: [string, string][] = [
  ['liberty', 'Liberty'],
  ['cornèr', 'Liberty'],
  ['corner', 'Liberty'],
  ['bonuscard', 'Liberty'],
  ['viseca', 'Viseca'],
  ['swisscard', 'Swisscard'],
  ['revolut', 'Revolut'],
  ['raiffeisen', 'Raiffeisen'],
  ['ubs visa', 'UBS Visa'],
]

const STOP = new Set(['with', 'from', 'this', 'that', 'und', 'für', 'fuer', 'der', 'die', 'das', 'monthly', 'monat', 'monatlich', 'amount', 'credit', 'card', 'karte', 'kreditkarte', 'budget', 'payment', 'zahlung', 'family', 'schweiz', 'swiss'])

export const CARD_ACCOUNTS = ['Liberty', 'Viseca', 'Swisscard', 'UBS Visa', 'Revolut'] as const

const CARD_NEEDLES: Record<string, string[]> = {
  Liberty: ['liberty', 'cornèr', 'corner', 'bonuscard'],
  Viseca: ['viseca'],
  Swisscard: ['swisscard'],
  'UBS Visa': ['ubs visa', 'visacard'],
  Revolut: ['revolut'],
}

function cardMention(haystack: string, card: string): boolean {
  if (card === 'UBS Visa' && haystack.includes('ubs') && haystack.includes('visa')) return true
  return (CARD_NEEDLES[card] || []).some((needle) => haystack.includes(needle))
}

export function cardAccount(value: unknown): string | null {
  const name = String(value ?? '').trim()
  return (CARD_ACCOUNTS as readonly string[]).includes(name) ? name : null
}

export function settlementCard(description: string, contactName?: string | null, paidWith?: string | null): string | null {
  if (cardAccount(paidWith)) return null
  const card = providerFrom(`${description} ${contactName || ''}`)
  if (!card) return null
  const needles = CARD_NEEDLES[card] || []
  const leftover = words(`${description} ${contactName || ''}`).filter((word) => !/^\d+$/.test(word) && !needles.some((needle) => word.includes(needle) || needle.includes(word)))
  return leftover.length ? null : card
}

type Line = {
  id: string
  budgetEntryId: string | null
  dueDate: string
  description: string
  contactName: string | null
  direction: string
  frequency: Frequency | null
  intervalCount: number | null
  paid_with: string | null
  entryKey: string | null
}

type Tx = {
  id: string
  bookingDate: string
  description: string
  merchant: string | null
  provider: string
  sourceKind: string
  amount: number
  chf: number | null
}

export async function autoMatchPlan(userId: string, planId: string, role = 'user'): Promise<{ linked: number }> {
  const lines = await many<Line>(`SELECT l.id, l.budget_entry_id AS budgetEntryId, l.entry_key AS entryKey, l.due_date AS dueDate,
      l.description, l.contact_name AS contactName, l.direction, l.paid_with, COALESCE(e.frequency, se.frequency) AS frequency, COALESCE(e.interval_count, se.interval_count) AS intervalCount
    FROM budget_plan_lines l
    LEFT JOIN budget_entries e ON e.id = l.budget_entry_id
    LEFT JOIN budget_set_entries se ON se.id = l.entry_key
    WHERE l.plan_id = ?${hiddenSql(role, 'l.hidden')} ORDER BY l.due_date, l.id`, [planId])
  await exec('DELETE FROM budget_links WHERE plan_id = ? AND source = ?', [planId, 'auto'])
  const grouped = new Map<string, Line[]>()
  for (const line of lines) {
    const key = line.budgetEntryId || line.entryKey || line.id
    grouped.set(key, [...(grouped.get(key) || []), line])
  }
  let linked = 0
  const groups = [...grouped.values()].sort((left, right) => Number(Boolean(cardAccount(right[0]?.paid_with))) - Number(Boolean(cardAccount(left[0]?.paid_with))))
  for (const group of groups) {
    for (let index = 0; index < group.length; index++) {
      const line = group[index]
      const start = line.dueDate
      const unit = line.frequency || 'month'
      const end = group[index + 1]?.dueDate || (unit === 'once' || unit === 'asneeded' ? addDays(line.dueDate, 365) : addFrequency(line.dueDate, unit, Number(line.intervalCount) || 1))
      const text = `${line.description} ${line.contactName || ''}`
      const paidWith = cardAccount(line.paid_with)
      const settlement = settlementCard(line.description, line.contactName, line.paid_with)
      const tokens = words(text)
      if (!paidWith && !settlement && !tokens.length) continue
      const rows = await many<Tx>(`SELECT t.id, t.booking_date AS bookingDate, t.description, t.merchant, t.provider, t.source_kind AS sourceKind, t.amount,
          COALESCE(t.chf_amount, IF(t.currency = 'CHF', t.amount, NULL)) AS chf
        FROM transactions t
        WHERE t.budget_id = ? AND t.booking_date >= ? AND t.booking_date < ?
          AND NOT EXISTS (SELECT 1 FROM budget_links b WHERE b.plan_id = ? AND b.transaction_id = t.id)${hiddenSql(role, 't.hidden')}`, [userId, start, end, planId])
      const chosen = rows.filter((row) => {
        if (line.direction === 'expense' && !(row.amount < 0)) return false
        if (line.direction === 'income' && !(row.amount > 0)) return false
        const haystack = `${row.description} ${row.merchant || ''}`.toLowerCase()
        if (paidWith) return row.sourceKind === 'creditcard' && row.provider === paidWith && tokens.some((token) => haystack.includes(token))
        if (settlement) return row.sourceKind === 'bank' && cardMention(haystack, settlement)
        return tokens.some((token) => haystack.includes(token))
      })
      for (const row of chosen) {
        await exec('INSERT IGNORE INTO budget_links (id, plan_id, plan_line_id, transaction_id, source) VALUES (?, ?, ?, ?, ?)', [randomUUID(), planId, line.id, row.id, 'auto'])
        linked += 1
      }
    }
  }
  await recalcPlan(planId)
  return { linked }
}

export async function setLineLinks(planId: string, lineId: string, transactionIds: string[]): Promise<void> {
  await exec('DELETE FROM budget_links WHERE plan_line_id = ?', [lineId])
  for (const transactionId of transactionIds) {
    await exec('INSERT IGNORE INTO budget_links (id, plan_id, plan_line_id, transaction_id, source) VALUES (?, ?, ?, ?, ?)', [randomUUID(), planId, lineId, transactionId, 'manual'])
  }
  await recalcLine(lineId)
}

export async function recalcPlan(planId: string): Promise<void> {
  const lines = await many<{ id: string }>('SELECT id FROM budget_plan_lines WHERE plan_id = ?', [planId])
  for (const line of lines) await recalcLine(line.id)
}

export async function recalcLine(lineId: string): Promise<void> {
  const rows = await many<{ chf: number | null }>('SELECT COALESCE(t.chf_amount, IF(t.currency = \'CHF\', t.amount, NULL)) AS chf FROM budget_links b JOIN transactions t ON t.id = b.transaction_id WHERE b.plan_line_id = ?', [lineId])
  if (!rows.length) {
    await exec('UPDATE budget_plan_lines SET actual_chf = NULL WHERE id = ?', [lineId])
    return
  }
  const known = rows.filter((row) => row.chf != null)
  await exec('UPDATE budget_plan_lines SET actual_chf = ? WHERE id = ?', [known.length ? round2(known.reduce((sum, row) => sum + Number(row.chf), 0)) : null, lineId])
}

function providerFrom(text: string): string | null {
  const haystack = text.toLowerCase()
  if (/\bubs\b/.test(haystack) && /visa|kreditkarte|credit card/.test(haystack)) return 'UBS Visa'
  for (const [needle, provider] of PROVIDERS) {
    if (haystack.includes(needle)) return provider
  }
  return null
}

function words(text: string): string[] {
  return [...new Set(text.toLowerCase().replace(/[^a-z0-9äöüéèàáâêîôû.+-]+/gi, ' ').split(/\s+/).filter((word) => word.length >= 4 && !STOP.has(word)))]
}
