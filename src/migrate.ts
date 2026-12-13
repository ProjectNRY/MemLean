import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'

// One-way upgrade of the experimental table. Its free-text reasons stay in the backup.
// Never translate "skip" or "defer" to a negative statement.
export function migrateReviews(db: DatabaseSync, insert: (input: unknown) => void) {
  const legacy = () => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='reviews'").get()
  if (!legacy()) return
  const file = db.location()
  if (!file) throw Error('旧审查库需要先保存为文件才能迁移')
  const version = () => db.prepare('PRAGMA data_version').get()!.data_version
  const before = version()
  const backup = file + '.before-associations-' + Date.now() + '.sqlite'
  db.prepare('VACUUM INTO ?').run(backup)
  db.exec('BEGIN IMMEDIATE')
  try {
    if (version() !== before || !legacy()) throw Error('备份期间数据库发生变化，请重新打开')
    const mark = db.prepare('INSERT OR IGNORE INTO review_progress(reviewer,key) VALUES (?,?)')
    for (const row of db.prepare('SELECT * FROM reviews ORDER BY rowid').all()) {
      if (row.action === 'link') {
        const one = z.tuple([z.int().positive()])
        const [[left], [right]] = z.tuple([one, one]).parse(JSON.parse(String(row.evidence)))
        insert({ relation: '认为', args: [row.reviewer, {
          relation: '关联', args: [{ ref: left }, { ref: right }],
        }] })
      } else if (row.action !== 'skip' && row.action !== 'defer') {
        throw Error('未知的旧审查动作，停止迁移')
      }
      mark.run(row.reviewer, row.key)
    }
    db.exec('DROP TABLE reviews')
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
