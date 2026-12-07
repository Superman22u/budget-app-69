export type SortDir = 'asc' | 'desc'

function blank(value: unknown): boolean {
  return value == null || value === '' || (typeof value === 'number' && Number.isNaN(value))
}

export function nextColumnSort(current: { sort: string; dir: SortDir }, column: string): { sort: string; dir: SortDir } {
  if (current.sort !== column) return { sort: column, dir: 'asc' }
  if (current.dir === 'asc') return { sort: column, dir: 'desc' }
  return { sort: '', dir: 'asc' }
}

export function applySort<T>(rows: readonly T[], column: string, dir: SortDir, pick: (row: T) => unknown): T[] {
  if (!column) return [...rows]
  return sortBy(rows, pick, dir)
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
