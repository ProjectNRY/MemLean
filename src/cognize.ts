import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import type { Group } from './memory.js'

export const reviewer = z.string().trim().min(1).max(128)
const decision = z.strictObject({
  key: z.string().regex(/^[0-9a-f]{32}$/),
  action: z.enum(['link', 'skip', 'defer']),
  reason: z.string().trim().min(1).max(256),
})
export const cognize = z.strictObject({
  reviewer,
  decisions: z.array(decision).max(8).optional(),
  limit: z.int().min(1).max(8).optional(),
})
type Decision = z.infer<typeof decision>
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

export function prepareReviews(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS reviews (
    reviewer TEXT NOT NULL, key TEXT NOT NULL, action TEXT NOT NULL, reason TEXT NOT NULL,
    evidence TEXT NOT NULL, PRIMARY KEY(reviewer, key)
  )`)
}

function previous(db: DatabaseSync, name: string) {
  const rows = db.prepare('SELECT key, action, reason FROM reviews WHERE reviewer = ?').all(name)
  return new Map((rows as Decision[]).map(r => [r.key, r]))
}

export function links(db: DatabaseSync, groups: Group[], name: string) {
  const decisions = previous(db, name)
  const active = new Map<string, Decision>()
  for (const { key, groups: ids } of nominations(groups)) {
    const d = decisions.get(key)
    if (d?.action === 'link') active.set(ids.join(','), d)
  }
  return active
}

// Called inside one transaction so validation, writes and the next page use the same evidence.
export function review(db: DatabaseSync, groups: Group[], { reviewer, decisions = [], limit = 5 }: z.infer<typeof cognize>) {
  const items = nominations(groups)
  const byKey = new Map(items.map(i => [i.key, i]))
  const known = previous(db, reviewer)
  const save = db.prepare('INSERT INTO reviews(reviewer, key, action, reason, evidence) VALUES (?, ?, ?, ?, ?)')
  const byId = new Map(groups.map(g => [g.id, g]))
  let stored = 0
  for (const d of decisions) {
    const task = byKey.get(d.key)
    if (!task) throw Error('审查项不存在或依据已变，请重新调用 Cognize')
    if (d.action === 'link' && task.groups.length !== 2) throw Error('同一组的不同版本已一起返回，只能 skip 或 defer')
    const old = known.get(d.key)
    if (old) {
      if (old.action !== d.action || old.reason !== d.reason) throw Error('该审查者已提交其他判断')
      continue
    }
    const evidence = task.groups.map(id => byId.get(id)!.variants.map(v => v.id))
    save.run(reviewer, d.key, d.action, d.reason, JSON.stringify(evidence))
    known.set(d.key, d)
    stored++
  }
  const pending = items.filter(i => !known.has(i.key))
  const tasks = pending.slice(0, limit)
  const ids = new Set(tasks.flatMap(t => t.groups))
  return {
    reviewer, stored, tasks, remaining: pending.length - tasks.length,
    records: [...ids].map(id => ({ id, ...byId.get(id)!.candidate })),
  }
}
