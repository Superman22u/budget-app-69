export type Frequency = 'once' | 'asneeded' | 'day' | 'week' | 'month' | 'year'
export type Direction = 'expense' | 'income'
export type WeekendShift = 'keep' | 'before' | 'after'

export type BudgetEntry = {
  id: string
  firstPayDate: string
  frequency: Frequency
  intervalCount: number
  occurrenceCount: number | null
  untilDate: string | null
  description: string
  contactName: string | null
  direction: Direction
  amount: number
  currency: string
  exchangeRate: number | null
  chfAmount: number
  familyMember: string | null
  category: string | null
  costKind: string | null
  inflationPercent: number
  notes: string | null
  weekendShift: WeekendShift
  paidWith: string | null
  hidden?: boolean
}

export type PlanLineDraft = {
  budgetEntryId: string
  dueDate: string
  description: string
  contactName: string | null
  direction: Direction
  currency: string
  amount: number
  exchangeRate: number | null
  chfAmount: number
  familyMember: string | null
  category: string | null
  paidWith: string | null
}

const FREQUENCIES = new Set<Frequency>(['once', 'asneeded', 'day', 'week', 'month', 'year'])

const LEGACY: Record<string, { unit: Frequency; count: number }> = {
  weekly: { unit: 'week', count: 1 },
  biweekly: { unit: 'week', count: 2 },
  monthly: { unit: 'month', count: 1 },
  bimonthly: { unit: 'month', count: 2 },
  quarterly: { unit: 'month', count: 3 },
  semiannual: { unit: 'month', count: 6 },
  yearly: { unit: 'year', count: 1 },
}

export function parseScheduleLabel(label: string): { frequency: Frequency; intervalCount: number; occurrenceCount: number | null; untilDate: string | null; weekendShift: WeekendShift } | null {
  const text = label.trim()
  if (!text) return null
  let weekendShift: WeekendShift = 'keep'
  if (/weekday before/i.test(text)) weekendShift = 'before'
  else if (/weekday after/i.test(text)) weekendShift = 'after'
  const parts = text.split('·').map((part) => part.trim())
  let occurrenceCount: number | null = null
  let untilDate: string | null = null
  for (const part of parts.slice(1)) {
    const times = part.match(/^(\d+) times$/i)
    const until = part.match(/^until (\d{4}-\d{2}-\d{2})$/i)
    if (times) occurrenceCount = Number(times[1])
    else if (until) untilDate = until[1]
  }
  const base = parts[0]
  let frequency: Frequency | null = null
  let intervalCount = 1
  if (/^once$/i.test(base)) frequency = 'once'
  else if (/^as needed$/i.test(base)) frequency = 'asneeded'
  else {
    const everyN = base.match(/^every (\d+) (day|week|month|year)s?$/i)
    const everyOne = base.match(/^every (day|week|month|year)$/i)
    if (everyN) {
      frequency = everyN[2].toLowerCase() as Frequency
      intervalCount = Number(everyN[1])
    } else if (everyOne) frequency = everyOne[1].toLowerCase() as Frequency
  }
  if (!frequency) return null
  if (frequency === 'once' || frequency === 'asneeded') return { frequency, intervalCount: 1, occurrenceCount: null, untilDate: null, weekendShift: 'keep' }
  return { frequency, intervalCount, occurrenceCount, untilDate, weekendShift }
}

export function scheduleOf(frequency: string, intervalCount?: number | null): { frequency: Frequency; intervalCount: number } {
  const legacy = LEGACY[frequency]
  if (legacy) return { frequency: legacy.unit, intervalCount: legacy.count }
  const unit: Frequency = isFrequency(frequency) ? frequency : 'month'
  const count = Number(intervalCount)
  return { frequency: unit, intervalCount: Number.isInteger(count) && count > 0 ? count : 1 }
}

export function isFrequency(value: string): value is Frequency {
  return FREQUENCIES.has(value as Frequency)
}

export function pad(value: number): string {
  return String(value).padStart(2, '0')
}

export function addDays(date: string, days: number): string {
  const next = new Date(`${date}T00:00:00Z`)
  next.setUTCDate(next.getUTCDate() + days)
  return next.toISOString().slice(0, 10)
}

export function shiftWeekend(date: string, shift: WeekendShift): string {
  if (shift === 'keep') return date
  const day = new Date(`${date}T00:00:00Z`).getUTCDay()
  if (day === 6) return addDays(date, shift === 'before' ? -1 : 2)
  if (day === 0) return addDays(date, shift === 'before' ? -2 : 1)
  return date
}

export function addFrequency(date: string, frequency: Frequency, intervalCount = 1): string {
  const count = Math.max(1, Math.trunc(intervalCount) || 1)
  const next = new Date(`${date}T00:00:00Z`)
  const day = next.getUTCDate()
  if (frequency === 'once' || frequency === 'asneeded') return date
  if (frequency === 'day') next.setUTCDate(day + count)
  else if (frequency === 'week') next.setUTCDate(day + count * 7)
  else if (frequency === 'month') moveMonth(next, day, count)
  else if (frequency === 'year') moveMonth(next, day, count * 12)
  return next.toISOString().slice(0, 10)
}

function moveMonth(date: Date, day: number, months: number): void {
  const month = date.getUTCMonth()
  date.setUTCDate(1)
  date.setUTCMonth(month + months)
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate()
  date.setUTCDate(Math.min(day, last))
}

export function fullYears(from: string, to: string): number {
  const [fy, fm, fd] = from.split('-').map(Number)
  const [ty, tm, td] = to.split('-').map(Number)
  let years = ty - fy
  if (tm < fm || (tm === fm && td < fd)) years -= 1
  return Math.max(0, years)
}

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

export function expandEntry(entry: BudgetEntry, windowStart: string, windowEnd: string): PlanLineDraft[] {
  const lines: PlanLineDraft[] = []
  const single = entry.frequency === 'once' || entry.frequency === 'asneeded'
  const shift = single ? 'keep' : (entry.weekendShift || 'keep')
  if (entry.frequency === 'asneeded') {
    const due = entry.firstPayDate < windowStart ? windowStart : entry.firstPayDate
    if (due >= windowStart && due < windowEnd) lines.push(draftLine(entry, due, entry.firstPayDate))
    return lines
  }
  let due = entry.firstPayDate
  let count = 0
  const horizon = addDays(windowEnd, 2)
  while (count < 4000) {
    if (entry.occurrenceCount != null && count >= entry.occurrenceCount) break
    if (entry.untilDate && due > entry.untilDate) break
    if (due >= horizon) break
    const scheduled = shiftWeekend(due, shift)
    if (scheduled >= windowStart && scheduled < windowEnd) lines.push(draftLine(entry, scheduled, due))
    count += 1
    if (entry.frequency === 'once') break
    const next = addFrequency(due, entry.frequency, entry.intervalCount)
    if (next <= due) break
    due = next
  }
  return lines
}

function draftLine(entry: BudgetEntry, dueDate: string, anniversary: string): PlanLineDraft {
  const factor = Math.pow(1 + (Number(entry.inflationPercent) || 0) / 100, fullYears(entry.firstPayDate, anniversary))
  const magnitude = round2(Number(entry.amount) * factor)
  const chfMagnitude = round2((entry.currency === 'CHF' ? magnitude : Number(entry.chfAmount) * factor))
  const sign = entry.direction === 'expense' ? -1 : 1
  return {
    budgetEntryId: entry.id,
    dueDate,
    description: entry.description,
    contactName: entry.contactName,
    direction: entry.direction,
    currency: entry.currency,
    amount: round2(sign * magnitude),
    exchangeRate: entry.currency === 'CHF' ? 1 : entry.exchangeRate,
    chfAmount: round2(sign * chfMagnitude),
    familyMember: entry.familyMember,
    category: entry.category,
    paidWith: entry.paidWith || null,
  }
}

export function frequencyLabel(entry: Pick<BudgetEntry, 'frequency' | 'intervalCount' | 'occurrenceCount' | 'untilDate' | 'weekendShift'>): string {
  const count = Math.max(1, Number(entry.intervalCount) || 1)
  const unit: Record<Frequency, [string, string]> = {
    once: ['Once', 'Once'],
    asneeded: ['As needed', 'As needed'],
    day: ['Every day', 'days'],
    week: ['Every week', 'weeks'],
    month: ['Every month', 'months'],
    year: ['Every year', 'years'],
  }
  const [single, plural] = unit[entry.frequency]
  const base = entry.frequency === 'once' || entry.frequency === 'asneeded' || count === 1 ? single : `Every ${count} ${plural}`
  const repeating = entry.frequency !== 'once' && entry.frequency !== 'asneeded'
  const span = entry.occurrenceCount && repeating ? `${base} · ${entry.occurrenceCount} times` : entry.untilDate && repeating ? `${base} · until ${entry.untilDate}` : repeating ? `${base} · ongoing` : base
  if (!repeating || (entry.weekendShift !== 'before' && entry.weekendShift !== 'after')) return span
  return `${span} · ${entry.weekendShift === 'before' ? 'weekday before a weekend' : 'weekday after a weekend'}`
}
