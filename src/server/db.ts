import { randomUUID } from 'node:crypto'
import { createPool, type Pool, type PoolConnection, type ResultSetHeader, type RowDataPacket } from 'mysql2/promise'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

export const pool: Pool = createPool({
  uri: process.env.DATABASE_URL,
  connectionLimit: 10,
  dateStrings: true,
  decimalNumbers: true,
  charset: 'utf8mb4',
  timezone: 'Z',
})

export async function many<T = RowDataPacket>(sql: string, params: unknown[] = []): Promise<T[]> {
  const [rows] = await pool.query(sql, params)
  return rows as T[]
}

export async function one<T = RowDataPacket>(sql: string, params: unknown[] = []): Promise<T | null> {
  const rows = await many<T>(sql, params)
  return rows[0] ?? null
}

export async function exec(sql: string, params: unknown[] = []): Promise<ResultSetHeader> {
  const [result] = await pool.query(sql, params)
  return result as ResultSetHeader
}

export async function withTx<T>(fn: (conn: PoolConnection) => Promise<T>): Promise<T> {
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    const result = await fn(conn)
    await conn.commit()
    return result
  } catch (error) {
    await conn.rollback()
    throw error
  } finally {
    conn.release()
  }
}

export async function waitForDatabase(): Promise<void> {
  let last = 'Database is not reachable'
  for (let attempt = 1; attempt <= 30; attempt++) {
    try {
      await pool.query('SELECT 1')
      return
    } catch (error) {
      last = error instanceof Error ? error.message : String(error)
      await new Promise((resolve) => setTimeout(resolve, 2000))
    }
  }
  throw new Error(last)
}

export async function migrate(): Promise<void> {
  const schemaPath = fileURLToPath(new URL('../../sql/schema.sql', import.meta.url))
  const sql = await readFile(schemaPath, 'utf8')
  const statements = sql
    .replace(/--.*$/gm, '')
    .split(/;\s*(?:\r?\n|$)/)
    .map((statement) => statement.trim())
    .filter(Boolean)
  for (const statement of statements) {
    await pool.query(statement)
  }
  const [columns] = await pool.query("SHOW COLUMNS FROM budget_entries LIKE 'weekend_shift'")
  if (!(columns as unknown[]).length) {
    await pool.query("ALTER TABLE budget_entries ADD COLUMN weekend_shift VARCHAR(10) NOT NULL DEFAULT 'keep' AFTER inflation_percent")
  }
  const [stocked] = await pool.query("SHOW COLUMNS FROM receipt_items LIKE 'stocked'")
  if (!(stocked as unknown[]).length) {
    await pool.query('ALTER TABLE receipt_items ADD COLUMN stocked TINYINT NOT NULL DEFAULT 1 AFTER expiry_date')
  }
  const [setEntry] = await pool.query("SHOW COLUMNS FROM budget_entries LIKE 'set_entry_id'")
  if (!(setEntry as unknown[]).length) {
    await pool.query('ALTER TABLE budget_entries ADD COLUMN set_entry_id CHAR(36) NULL AFTER notes, ADD KEY idx_budget_set_entry (set_entry_id)')
  }
  const [setLink] = await pool.query("SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'budget_entries' AND CONSTRAINT_NAME = 'fk_budget_set_entry'")
  if (!(setLink as unknown[]).length) {
    await pool.query('ALTER TABLE budget_entries ADD CONSTRAINT fk_budget_set_entry FOREIGN KEY (set_entry_id) REFERENCES budget_set_entries(id) ON DELETE SET NULL')
  }
  const [hidden] = await pool.query("SHOW COLUMNS FROM transactions LIKE 'hidden'")
  if (!(hidden as unknown[]).length) {
    await pool.query('ALTER TABLE transactions ADD COLUMN hidden TINYINT NOT NULL DEFAULT 0 AFTER category')
  }
  if (!(await columnExists('budget_plan_lines', 'adjusted_amount'))) {
    await pool.query('ALTER TABLE budget_plan_lines ADD COLUMN adjusted_amount DECIMAL(14,2) NULL AFTER chf_amount')
  }
  for (const table of ['budget_entries', 'budget_set_entries', 'budget_plan_lines']) {
    if (!(await columnExists(table, 'paid_with'))) {
      await pool.query(`ALTER TABLE \`${table}\` ADD COLUMN paid_with VARCHAR(40) NULL`)
    }
  }
  if (!(await columnExists('budget_plan_lines', 'set_name'))) {
    await pool.query('ALTER TABLE budget_plan_lines ADD COLUMN set_name VARCHAR(200) NULL')
  }
  if (!(await columnExists('budget_plan_lines', 'entry_key'))) {
    await pool.query('ALTER TABLE budget_plan_lines ADD COLUMN entry_key CHAR(36) NULL')
  }
  if (!(await columnExists('transactions', 'family_member'))) {
    await pool.query('ALTER TABLE transactions ADD COLUMN family_member VARCHAR(120) NULL AFTER category')
  }
  for (const table of ['budget_entries', 'budget_set_entries']) {
    if (!(await columnExists(table, 'cost_kind'))) {
      await pool.query(`ALTER TABLE \`${table}\` ADD COLUMN cost_kind VARCHAR(20) NULL AFTER category`)
    }
    if (!(await columnExists(table, 'interval_count'))) {
      await pool.query(`ALTER TABLE \`${table}\` ADD COLUMN interval_count INT NOT NULL DEFAULT 1 AFTER frequency`)
    }
    if (!(await columnExists(table, 'hidden'))) {
      await pool.query(`ALTER TABLE \`${table}\` ADD COLUMN hidden TINYINT NOT NULL DEFAULT 0`)
    }
  }
  if (!(await columnExists('budget_plan_lines', 'as_needed'))) {
    await pool.query('ALTER TABLE budget_plan_lines ADD COLUMN as_needed TINYINT NOT NULL DEFAULT 0')
  }
  if (!(await columnExists('budget_plan_lines', 'hidden'))) {
    await pool.query('ALTER TABLE budget_plan_lines ADD COLUMN hidden TINYINT NOT NULL DEFAULT 0')
  }
  for (const table of ['budget_entries', 'budget_set_entries']) {
    await pool.query(`UPDATE \`${table}\` SET interval_count = CASE frequency WHEN 'biweekly' THEN 2 WHEN 'bimonthly' THEN 2 WHEN 'quarterly' THEN 3 WHEN 'semiannual' THEN 6 ELSE interval_count END WHERE frequency IN ('biweekly', 'bimonthly', 'quarterly', 'semiannual')`)
    await pool.query(`UPDATE \`${table}\` SET frequency = CASE frequency WHEN 'weekly' THEN 'week' WHEN 'biweekly' THEN 'week' WHEN 'monthly' THEN 'month' WHEN 'bimonthly' THEN 'month' WHEN 'quarterly' THEN 'month' WHEN 'semiannual' THEN 'month' WHEN 'yearly' THEN 'year' ELSE frequency END WHERE frequency IN ('weekly', 'biweekly', 'monthly', 'bimonthly', 'quarterly', 'semiannual', 'yearly')`)
  }
  await moveRowsOntoBudgets()
}

async function columnExists(table: string, column: string): Promise<boolean> {
  const [rows] = await pool.query(`SHOW COLUMNS FROM \`${table}\` LIKE ?`, [column])
  return (rows as unknown[]).length > 0
}

async function moveRowsOntoBudgets(): Promise<void> {
  if (!(await columnExists('budget_entries', 'user_id'))) return
  const tables = [
    'categories', 'category_rules', 'family_members', 'exchange_rates', 'budget_entries', 'budget_sets', 'budget_active_sets',
    'budget_plans', 'import_batches', 'transactions', 'healthcare_documents', 'receipts', 'inventory_items',
  ]
  const userIds = new Set<string>()
  for (const table of tables) {
    if (!(await columnExists(table, 'user_id'))) continue
    const [rows] = await pool.query(`SELECT DISTINCT user_id AS id FROM \`${table}\` WHERE user_id IS NOT NULL`)
    for (const row of rows as { id: string }[]) userIds.add(row.id)
  }
  const [named] = await pool.query('SELECT LOWER(name) AS name FROM budgets')
  const used = new Set((named as { name: string }[]).map((row) => row.name))
  const [people] = userIds.size
    ? await pool.query(`SELECT id, first_name, last_name, role FROM users WHERE id IN (${[...userIds].map(() => '?').join(',')})`, [...userIds])
    : [[]]
  const owners = new Map<string, string>()
  for (const person of people as { id: string; first_name: string; last_name: string; role: string }[]) {
    const base = `${person.first_name} ${person.last_name}`.trim().slice(0, 200) || 'Budget'
    let name = base
    let n = 2
    while (used.has(name.toLowerCase())) {
      const suffix = ` ${n++}`
      name = `${base.slice(0, 200 - suffix.length)}${suffix}`
    }
    used.add(name.toLowerCase())
    const budgetId = randomUUID()
    owners.set(person.id, budgetId)
    await pool.query('INSERT INTO budgets (id, name) VALUES (?, ?)', [budgetId, name])
    await pool.query('INSERT IGNORE INTO budget_access (budget_id, user_id) VALUES (?, ?)', [budgetId, person.id])
  }
  const followUp: Record<string, string> = {
    categories: 'ADD UNIQUE KEY uq_category (budget_id, kind, name), ADD CONSTRAINT fk_category_budget FOREIGN KEY (budget_id) REFERENCES budgets(id) ON DELETE CASCADE',
    category_rules: 'ADD UNIQUE KEY uq_rule (budget_id, pattern), ADD CONSTRAINT fk_rule_budget FOREIGN KEY (budget_id) REFERENCES budgets(id) ON DELETE CASCADE',
    family_members: 'ADD UNIQUE KEY uq_family (budget_id, name), ADD CONSTRAINT fk_family_budget FOREIGN KEY (budget_id) REFERENCES budgets(id) ON DELETE CASCADE',
    exchange_rates: 'ADD UNIQUE KEY uq_rate (budget_id, currency, as_of), ADD CONSTRAINT fk_rate_budget FOREIGN KEY (budget_id) REFERENCES budgets(id) ON DELETE CASCADE',
    budget_entries: 'ADD KEY idx_budget_owner (budget_id, first_pay_date), ADD CONSTRAINT fk_budget_owner FOREIGN KEY (budget_id) REFERENCES budgets(id) ON DELETE CASCADE',
    budget_sets: 'ADD UNIQUE KEY uq_budget_set_name (budget_id, name), ADD KEY idx_budget_set_owner (budget_id, created_at), ADD CONSTRAINT fk_budget_set_owner FOREIGN KEY (budget_id) REFERENCES budgets(id) ON DELETE CASCADE',
    budget_plans: 'ADD KEY idx_plan_owner (budget_id, created_at), ADD CONSTRAINT fk_plan_owner FOREIGN KEY (budget_id) REFERENCES budgets(id) ON DELETE CASCADE',
    import_batches: 'ADD KEY idx_batch_owner (budget_id, created_at), ADD CONSTRAINT fk_batch_owner FOREIGN KEY (budget_id) REFERENCES budgets(id) ON DELETE CASCADE',
    transactions: 'ADD UNIQUE KEY uq_tx_ext (budget_id, provider, external_id), ADD KEY idx_tx_date (budget_id, booking_date), ADD KEY idx_tx_dedupe (budget_id, provider, booking_date, amount, currency), ADD CONSTRAINT fk_tx_owner FOREIGN KEY (budget_id) REFERENCES budgets(id) ON DELETE CASCADE',
    healthcare_documents: 'ADD KEY idx_health_owner (budget_id, document_date), ADD CONSTRAINT fk_health_owner FOREIGN KEY (budget_id) REFERENCES budgets(id) ON DELETE CASCADE',
    receipts: 'ADD KEY idx_receipt_owner (budget_id, purchased_at), ADD CONSTRAINT fk_receipt_owner FOREIGN KEY (budget_id) REFERENCES budgets(id) ON DELETE CASCADE',
    inventory_items: 'ADD KEY idx_inventory_owner (budget_id, consumed_at, expiry_date), ADD CONSTRAINT fk_inventory_owner FOREIGN KEY (budget_id) REFERENCES budgets(id) ON DELETE CASCADE',
  }
  for (const table of tables) {
    if (!(await columnExists(table, 'user_id'))) continue
    if (!(await columnExists(table, 'budget_id'))) {
      await pool.query(`ALTER TABLE \`${table}\` ADD COLUMN budget_id CHAR(36) NULL`)
    }
    for (const [userId, budgetId] of owners) {
      await pool.query(`UPDATE \`${table}\` SET budget_id = ? WHERE user_id = ? AND budget_id IS NULL`, [budgetId, userId])
    }
    const [links] = await pool.query(
      `SELECT CONSTRAINT_NAME AS name FROM information_schema.KEY_COLUMN_USAGE
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'user_id' AND REFERENCED_TABLE_NAME = 'users'`,
      [table],
    )
    for (const link of links as { name: string }[]) {
      await pool.query(`ALTER TABLE \`${table}\` DROP FOREIGN KEY \`${link.name}\``)
    }
    const [indexes] = await pool.query(`SHOW INDEX FROM \`${table}\` WHERE Column_name = 'user_id'`)
    const names = [...new Set((indexes as { Key_name: string }[]).map((row) => row.Key_name).filter((name) => name !== 'PRIMARY'))]
    for (const name of names) await pool.query(`ALTER TABLE \`${table}\` DROP INDEX \`${name}\``)
    const primaryOnUser = (indexes as { Key_name: string }[]).some((row) => row.Key_name === 'PRIMARY')
    if (primaryOnUser) await pool.query(`ALTER TABLE \`${table}\` DROP PRIMARY KEY`)
    await pool.query(`ALTER TABLE \`${table}\` DROP COLUMN user_id`)
    await pool.query(`DELETE FROM \`${table}\` WHERE budget_id IS NULL`)
    await pool.query(`ALTER TABLE \`${table}\` MODIFY budget_id CHAR(36) NOT NULL`)
    if (table === 'budget_active_sets') {
      await pool.query('ALTER TABLE budget_active_sets ADD PRIMARY KEY (budget_id), ADD CONSTRAINT fk_active_set_budget FOREIGN KEY (budget_id) REFERENCES budgets(id) ON DELETE CASCADE')
    } else if (followUp[table]) {
      await pool.query(`ALTER TABLE \`${table}\` ${followUp[table]}`)
    }
  }
}
