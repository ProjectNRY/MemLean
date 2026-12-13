import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import type { Group } from './memory.js'

export const reviewer = z.string().trim().min(1).max(128)
export const cognize = z.strictObject({
  reviewer,
  completed: z.array(z.string().regex(/^[0-9a-f]{32}$/)).max(8).optional(),
  limit: z.int().min(1).max(8).optional(),
})
export const windowSize = 32

// Nominate a bounded number of comparisons, never assert that names are aliases.
function overlaps(x: string, y: string) {
  if (x === y) return false
  const a = x.normalize('NFKC').toLowerCase()
  const b = y.normalize('NFKC').toLowerCase()
  const [short, long] = a.length <= b.length ? [a, b] : [b, a]
  // A possessive prefix usually identifies an owner, not the object owned.
  return a === b || (short.length >= 2 && long.includes(short) && !long.startsWith(short + '的'))
}

function issue(left: Group, right: Group) {
  const a = left.atom.relation.id
  const b = right.atom.relation.id
  if (a !== b && (overlaps(a, b) || JSON.stringify(left.atom.args) === JSON.stringify(right.atom.args))) {
    return 'relation'
  }
  if (left.entities.includes(b) || right.entities.includes(a)) return 'entity_relation'
  if (left.entities.some(x => right.entities.some(y => overlaps(x, y)))) return 'entity'
}

function item(kind: string, a: Group, b?: Group) {
  const records = b ? [a, b] : [a]
  // Claims are immutable. The ordered IDs include every confidence and polarity variant.
  const key = createHash('sha256').update(JSON.stringify(['review-v1', kind,
    ...records.map(r => [r.key, r.variants])])).digest('hex').slice(0, 32)
  return { key, kind, groups: records.map(r => r.id) }
}

export function nominations(groups: Group[]) {
  const items = []
  for (const [i, current] of groups.entries()) {
    if (current.variants.length > 1) {
      const signs = new Set(current.variants.map(v => v.negated))
      items.push(item(signs.size > 1 ? 'opposite' : 'different_confidence', current))
    }
    let count = 0
    for (let j = i - 1; j >= Math.max(0, i - windowSize); j--) {
      const kind = issue(groups[j], current)
      if (!kind) continue
      items.push(item(kind, groups[j], current))
      if (++count === 2) break
    }
  }
  return items
}

// This table is a work queue cursor only. It cannot grant a retrieval path.
export function review(db: DatabaseSync, groups: Group[], { reviewer, completed = [], limit = 5 }: z.infer<typeof cognize>) {
  const items = nominations(groups)
  const valid = new Set(items.map(i => i.key))
  const save = db.prepare('INSERT OR IGNORE INTO review_progress(reviewer, key) VALUES (?, ?)')
  let stored = 0
  for (const key of completed) {
    if (!valid.has(key)) throw Error('审查项不存在或依据已变，请重新调用 Cognize')
    stored += Number(save.run(reviewer, key).changes)
  }
  const seen = db.prepare('SELECT key FROM review_progress WHERE reviewer = ?').all(reviewer)
  const known = new Set(seen.map(r => r.key))
  const pending = items.filter(i => !known.has(i.key))
  const tasks = pending.slice(0, limit)
  const ids = new Set(tasks.flatMap(t => t.groups))
  return {
    reviewer, stored, tasks, remaining: pending.length - tasks.length,
    records: groups.filter(g => ids.has(g.id)).map(g => ({ id: g.id, ...g.candidate })),
  }
}
