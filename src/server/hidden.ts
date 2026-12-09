export function hiddenSql(role: string, column = 'hidden'): string {
  return role === 'admin' ? '' : ` AND ${column} = 0`
}
