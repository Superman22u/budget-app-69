export type SortDir = 'asc' | 'desc'

function blank(value: unknown): boolean {
  return value == null || value === '' || (typeof value === 'number' && Number.isNaN(value))
}

export function sortBy<T>(rows: readonly T[], pick: (row: T) => unknown, dir: SortDir): T[] {
  return [...rows].sort((left, right) => {
    const a = pick(left)
    const b = pick(right)
    if (blank(a) && blank(b)) return 0
    if (blank(a)) return 1
    if (blank(b)) return -1
    const base = typeof a === 'number' && typeof b === 'number'
      ? a - b
      : String(a).localeCompare(String(b), 'de-CH', { numeric: true, sensitivity: 'base' })
    return dir === 'asc' ? base : -base
  })
}
