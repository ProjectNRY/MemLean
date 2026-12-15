import { createHash } from 'node:crypto'
import type { Graph } from './storage.js'
import { z } from 'zod'
import type { Beliefs } from './beliefs.js'
import { not, type Proposition } from './index.js'
import type { Group } from './catalog.js'

export const reviewer = z.string().trim().min(1).max(128)
const taskKey = z.string().regex(/^[0-9a-f]{32}$/)
export const savedBelief = z.strictObject({ reviewer, key: taskKey })
export const cognize = z.strictObject({
  reviewer,
  reading: z.array(z.int().positive()).max(4096).optional(),
  completed: z.array(taskKey).max(8).optional(),
  adopt: z.array(taskKey).max(8).optional(),
  include: z.array(z.int().positive()).max(8).optional(),
  repair: z.strictObject({ opinion:z.int().positive(), side:z.enum(['sql','lean']) }).optional(),
  resolve: z.boolean().optional(),
  exportInputs: z.array(z.int().positive()).max(4096).optional(),
  exportLibrary: z.boolean().optional(),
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
  // Propositions are immutable. The ordered IDs include every confidence and polarity variant.
  const key = createHash('sha256').update(JSON.stringify(['review-v1', kind,
    ...records.map(r => [r.key, r.variants])])).digest('hex').slice(0, 32)
  return { key, kind, groups: records.map(r => r.id) }
}

export function nominations(groups: Group[], reviewed = new Set<number>()) {
  const items = []
  for (const [i, current] of groups.entries()) {
    if (current.variants.length > 1 && !current.complementary &&
        !current.variants.some(v => reviewed.has(v.id))) {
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

// Materialized theorems are always replayed against the *current* inputs.
// A stale conclusion is never a seed, including while its proof is rebuilt.
export function saved(graph: Graph, beliefs: Beliefs, reviewer: string, key?: string,
  matches?: (goal:Proposition) => boolean, limit = Infinity) {
  const rows = graph.db.prepare(`SELECT key, goal_id FROM proofs WHERE reviewer = ?
    AND reason IS NULL ${key ? 'AND key = ?' : ''} ORDER BY rowid DESC`)
  const results = []
  for (const row of rows.iterate(reviewer, ...(key ? [key] : []))) {
    const goal = graph.get(Number(row.goal_id))
    if (matches && !matches(goal)) continue
    const current = beliefs.certificate(goal, true)
    if (current?.key === row.key && current.verification.reliable && current.verification.positive) results.push(current)
    if (results.length >= limit) break
  }
  return results
}

export function review(
  graph: Graph, groups: Group[], { reviewer, completed = [], adopt = [], limit = 5 }: z.infer<typeof cognize>,
  beliefs: Beliefs, describe: (p: Proposition) => object,
  ordinary: { opinion: number; goal: Proposition }[],
  changed: boolean,
) {
  const { db } = graph
  const certificates = [...beliefs.targets.values()].flatMap(goal => {
    const cert = beliefs.certificate(goal)
    if (cert?.verification.status === 'refuted') return beliefs.certificate(not(goal)) ?? []
    return cert ?? []
  })
  const changes: { goal: number; opinion: number; reason: string }[] = []
  const upsert = db.prepare(`INSERT INTO proofs(reviewer,goal_id,opinion,key,evidence,reason)
    VALUES (?,?,?,?,?,NULL) ON CONFLICT(reviewer,goal_id) DO UPDATE SET
    key=excluded.key, opinion=excluded.opinion, evidence=excluded.evidence, reason=NULL
    WHERE proofs.key<>excluded.key OR proofs.reason IS NOT NULL`)
  const store = (goal: number, opinion: number, entry: NonNullable<ReturnType<Beliefs['certificate']>>) =>
    Number(upsert.run(reviewer, goal, opinion, entry.key, JSON.stringify(entry.sources)).changes)
  const previous = changed ? db.prepare('SELECT * FROM proofs WHERE reviewer=?').all(reviewer) : []
  for (const row of previous) {
    const goal = Number(row.goal_id), opinion = Number(row.opinion)
    const p = graph.get(goal)
    const current = beliefs.certificate(p, true)
    if (current?.verification.reliable && current.verification.positive) {
      if (store(goal, opinion, current)) changes.push({ goal, opinion, reason: 'rebuilt' })
    } else if (!row.reason) {
      const reason = current?.verification.status === 'conflict' ? 'conflict' : 'lost_support'
      db.prepare('UPDATE proofs SET reason=? WHERE reviewer=? AND goal_id=?').run(reason, reviewer, goal)
      changes.push({ goal, opinion, reason })
    }
  }
  let adopted = 0
  for (const item of ordinary) {
    const cert = beliefs.certificate(item.goal, true)
    if (!cert?.verification.reliable || !cert.verification.positive) throw Error('收纳前提已变')
    adopted += store(graph.intern(item.goal), item.opinion, cert)
  }
  for (const key of adopt) {
    const entry = certificates.find(c => c.key === key)
    if (!entry?.verification.reliable || !entry.verification.positive) throw Error('只能收纳依据有效且无冲突的信念，请重新审查')
    const goal = graph.intern(entry.goal)
    // An explicit adopt is the agent's endorsement. Keep the shared wrapper
    // for provenance and any incoming references, never count it as evidence.
    const opinion = graph.put(reviewer, '赞同', goal, false, entry.verification.positive.confidence ?? undefined).id
    adopted += store(goal, opinion, entry)
  }
  const derived = certificates.map(({ key, goal, verification }) =>
    ({ key, kind: 'belief', groups: [], goal: describe(goal), verification }))
  // Once a reviewer is handling P2, compare its projected estimate through
  // Lean. The [1] annotations on quoted P1s do not form a second dispute.
  const reviewed = new Set<number>()
  for (const row of db.prepare(`SELECT h.opinion,p.object_prop FROM endorsements h
    JOIN propositions p ON p.id=h.opinion WHERE h.reviewer=?`).iterate(reviewer)) {
    reviewed.add(Number(row.opinion))
    reviewed.add(Number(row.object_prop))
  }
  const items = [...nominations(groups, reviewed), ...derived]
  const valid = new Set(items.map(i => i.key))
  const save = db.prepare('INSERT OR IGNORE INTO review_progress(reviewer, key) VALUES (?, ?)')
  let stored = 0
  for (const key of [...completed, ...adopt]) {
    if (!valid.has(key)) throw Error('审查项不存在或依据已变，请重新调用 Cognize')
    stored += Number(save.run(reviewer, key).changes)
  }
  const seen = db.prepare('SELECT key FROM review_progress WHERE reviewer = ? UNION SELECT key FROM proofs WHERE reviewer=? AND reason IS NULL')
    .all(reviewer, reviewer)
  const known = new Set(seen.map(r => r.key))
  const pending = items.filter(i => !known.has(i.key))
  const tasks = pending.slice(0, limit)
  const ids = new Set(tasks.flatMap(t => t.groups))
  const returned = db.prepare(`SELECT goal_id AS goal,opinion,key,evidence,reason FROM proofs
    WHERE reviewer=? AND reason IS NOT NULL ORDER BY goal_id LIMIT ?`).all(reviewer, limit)
    .map(row => ({ ...row, evidence: JSON.parse(String(row.evidence)) }))
  return {
    reviewer, stored, adopted, tasks, remaining: pending.length - tasks.length,
    proofChanges: changes, returned,
    records: groups.filter(g => ids.has(g.id)).map(g => ({ id: g.id, ...structuredClone(g.candidate) })),
  }
}
