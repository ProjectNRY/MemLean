import { z } from 'zod'
import { Beliefs, connective, key, type Entry } from './beliefs.js'
import { decideAuthority, incompatible, type Proposition } from './index.js'
import { digest, type Graph } from './storage.js'

// Host-only. An MCP caller cannot supply authority or request a forced insertion.
export const grant = z.strictObject({
  reviewer: z.string().trim().min(1).max(128),
  opinion: z.int().positive(),
  issuer: z.string().trim().min(1).max(128),
  priority: z.int().positive(), time: z.int().nonnegative(), force: z.boolean().optional(),
})
type Row = Omit<z.infer<typeof grant>, 'force'> & {
  rowid: number; topic: string; forced: number; state: 'active' | 'pending' | 'spilled' | 'superseded'
  reason: string | null
}
type Read = (id: number) => Entry | undefined

function topic(p: Proposition) {
  // A direct fact and a rule ending in its opposite can enter the same
  // dispute. The grouping key nominates candidates, only Lean rejects one.
  return digest(key(connective(p)?.right ?? p))
}

export function authorize(graph: Graph, authorization: z.infer<typeof grant>, entry: Entry | undefined) {
  if (!entry) throw Error('授权对象须为指定主体的正向赞同或认为命题')
  const { reviewer, opinion, issuer, priority, time, force } = authorization
  const input = graph.db.prepare(`INSERT INTO endorsements
    (reviewer,opinion,issuer,priority,time,forced,state,topic)
    VALUES(?,?,?,?,?,?,'pending',?) ON CONFLICT DO NOTHING`)
    .run(reviewer, opinion, issuer, priority, time, Number(!!force), topic(entry.value))
  if (!input.changes) {
    const old = graph.db.prepare(`SELECT priority,forced FROM endorsements
      WHERE reviewer=? AND opinion=? AND issuer=? AND time=?`).get(reviewer, opinion, issuer, time)!
    if (old.priority !== priority || old.forced !== Number(!!force)) throw Error('同一授权记录不能改写')
  }
  return { opinion, stored: !!input.changes }
}

export function activeIds(graph: Graph, reviewer: string) {
  return graph.db.prepare(`SELECT DISTINCT opinion FROM endorsements
    WHERE reviewer=? AND state='active' ORDER BY opinion`).all(reviewer).map(row => Number(row.opinion))
}

export function ledger(graph: Graph, reviewer: string) {
  return graph.db.prepare(`SELECT rowid,* FROM endorsements WHERE reviewer=? AND state <> 'superseded'
    ORDER BY time, rowid`).all(reviewer) as unknown as Row[]
}

// Compare the new closure with Lean, including downstream goals that were
// consistent before the change. Incomplete searches cannot authorize a write.
function checkClosure(beliefs: Beliefs, value: Proposition) {
  const goals = new Map(beliefs.targets)
  goals.set(key(value), value)
  const problems = []
  for (const goal of goals.values()) {
    const result = beliefs.verify(goal)
    if (result.status === 'incomplete') throw Error('校验预算不足，未变更私人库')
    if (result.status === 'conflict' || (result.status !== 'unknown' && !result.reliable)) {
      problems.push({ goal, verification: result })
      continue
    }
    // The shortest proof may be the direct assertion itself. Compare its
    // estimate to an independent derivation, in either insertion order.
    if (!beliefs.targets.has(key(goal))) continue
    for (const estimate of beliefs.estimates(goal)) {
      const via = beliefs.verify(estimate.value, true)
      if (via.status === 'incomplete') throw Error('无法完整核验条件概率')
      if (via.reliable && via.estimateConflict) {
        problems.push({ goal, estimate:estimate.id, verification:via })
      }
    }
  }
  return problems
}

export function manage(graph: Graph, reviewer: string, base: Beliefs, read: Read,
  include: number[], resolve: boolean) {
  const rows = ledger(graph, reviewer)
  const entries = new Map<number, Entry>()
  function entry(id: number) {
    if (!entries.has(id)) {
      const p = read(id)
      if (!p) throw Error('找不到该主体可解包的前提 #' + id)
      entries.set(id, p)
    }
    return entries.get(id)!
  }
  const context = () => base.fork(rows.filter(r => r.state === 'active').map(r => entry(r.opinion)))
  const write = graph.db.prepare('UPDATE endorsements SET state=?, reason=? WHERE rowid=?')
  const changes: { opinion: number; state: Row['state']; reason: string | null }[] = []
  const blocked: { opinion: number; reason: string; conflicts?: ReturnType<typeof checkClosure> }[] = []
  const transition = (row: Row, state: Row['state'], reason: string | null = null) => {
    if (row.state === state && row.reason === reason) return
    write.run(state, reason, row.rowid)
    row.state = state
    row.reason = reason
    changes.push({ opinion: row.opinion, state, reason })
  }
  const fixedByTopic = new Map<string, Proposition[]>()
  for (const {value} of base.entries()) {
    const k = topic(value)
    const items = fixedByTopic.get(k) ?? []
    items.push(value)
    fixedByTopic.set(k, items)
  }
  const fixedConflict = (candidate: Entry) => {
    const link = connective(candidate.value)
    const topics = [topic(candidate.value)]
    if (link) topics.push(digest(key(link.left)))
    return topics.some(t => {
      const fixed = fixedByTopic.get(t)
      return !!fixed && incompatible(candidate.value, fixed).some(Boolean)
    })
  }
  const groups = new Map<string, Row[]>()
  for (const row of rows) {
    const members = groups.get(row.topic) ?? []
    members.push(row)
    groups.set(row.topic, members)
  }

  // (B excludes A) can clash with (A implies B) despite being indexed
  // under A. Join the two review groups only on a Lean-confirmed clash.
  for (const row of rows) {
    const value = entry(row.opinion).value
    const link = connective(value)
    if (!link) continue
    const same = groups.get(row.topic)!
    const reverse = groups.get(digest(key(link.left)))
    if (!reverse || same === reverse) continue
    const choices = reverse.map(r => entry(r.opinion).value).filter(v => connective(v))
    if (!choices.length || !incompatible(value, choices).some(Boolean)) continue
    same.push(...reverse)
    for (const r of reverse) groups.set(r.topic, same)
  }

  const oldSpills = new Set(rows.filter(r => r.state === 'spilled'))
  // A host may have replaced a read-only library between sessions.
  for (const row of rows) {
    if (row.state === 'active' && fixedConflict(entry(row.opinion))) {
      transition(row, 'spilled', 'fixed_library')
    }
  }
  // Only resolve spill sets that existed at the start of this round.
  if (resolve) for (const group of new Set(groups.values())) {
    const spill = group.filter(r => r.state === 'spilled')
    if (spill.some(r => !oldSpills.has(r))) continue
    if (!spill.length) continue
    const index = decideAuthority(spill.map(({ issuer, priority, time }) => ({ issuer, priority, time })))
    if (index === null && new Set(spill.map(r => r.opinion)).size > 1) {
      blocked.push({ opinion: spill[0].opinion, reason: 'authority_tie' })
      continue
    }
    const winner = spill[index ?? 0]
    const candidate = entry(winner.opinion)
    const before = context()
    const problems = checkClosure(before.fork([candidate]), candidate.value)
    if (problems.length || fixedConflict(candidate)) {
      blocked.push({ opinion: winner.opinion, reason: 'still_conflicting', conflicts: problems })
      continue
    }
    transition(winner, 'active')
    // Restore compatible evidence too, e.g. a second route to the winning side.
    for (const other of spill) {
      if (other === winner) continue
      const extra = entry(other.opinion)
      const active = group.filter(r => r.state === 'active')
      const clashes = incompatible(extra.value, active.map(r => entry(r.opinion).value)).some(Boolean)
      if (clashes || fixedConflict(extra) || checkClosure(context().fork([extra]), extra.value).length)
        transition(other, 'superseded', 'authority_or_time')
      else transition(other, 'active')
    }
  }

  const requests = new Set(include)
  const pending = rows.filter(r => r.state === 'pending' && requests.has(r.opinion))
  for (const next of pending) {
    if (pending.some(r => r.opinion === next.opinion && r.issuer === next.issuer &&
        r.priority === next.priority && r.time > next.time)) {
      transition(next, 'superseded', 'newer_request')
      continue
    }
    const candidate = entry(next.opinion)
    const group = groups.get(next.topic)!
    if (group.some(r => r.state === 'spilled')) {
      if (next.forced) transition(next, 'spilled', 'pending_conflict')
      else blocked.push({ opinion: next.opinion, reason: 'pending_conflict' })
      continue
    }
    const active = group.filter(r => r.state === 'active')
    const collisions = incompatible(candidate.value, active.map(r => entry(r.opinion).value))
    const fixed = fixedConflict(candidate)
    const problems = checkClosure(context().fork([candidate]), candidate.value)
    if (!fixed && !collisions.some(Boolean) && !problems.length) {
      transition(next, 'active')
      continue
    }
    const reason = fixed ? 'fixed_library' : collisions.some(Boolean) ? 'direct_conflict' : 'inference_conflict'
    blocked.push({ opinion: next.opinion, reason, conflicts: problems })
    if (!next.forced) continue
    for (const [i,r] of active.entries()) if (collisions[i]) transition(r, 'spilled', reason)
    transition(next, 'spilled', reason)
    // If the opposing conclusion was derived, withdraw only a private
    // terminal step for this very target. Retry to detect alternative paths.
    // Do not guess which unrelated upstream fact to retract.
    const goal = connective(candidate.value)?.right ?? candidate.value
    while (true) {
      const current = context().fork([candidate])
      const trial = current.verify(goal)
      if (trial.status === 'incomplete') throw Error('无法完整复查冲突')
      let last = trial.status === 'conflict' ? trial.negative?.steps.at(-1) : undefined
      if (last === undefined) {
        const mismatch = checkClosure(current, candidate.value)
          .find(p => p.estimate !== undefined && key(p.goal) === key(goal))
        if (!mismatch) break
        last = mismatch.estimate === next.opinion ? mismatch.verification.positive?.steps.at(-1) : mismatch.estimate
      }
      const competing = group.filter(r => r.state === 'active' && r.opinion === last)
      if (!competing.length) break
      for (const r of competing) transition(r, 'spilled', 'inference_conflict')
    }
  }
  const beliefs = context()
  const ordinary: { opinion: number; goal: Proposition }[] = []
  for (const opinion of requests) {
    if (rows.some(r => r.opinion === opinion)) continue
    const { value } = entry(opinion)
    if (connective(value)) {
      blocked.push({ opinion, reason: 'rule_requires_authorization' })
      continue
    }
    const verdict = beliefs.verify(value)
    if (verdict.status !== 'supported' || !verdict.reliable) {
      blocked.push({ opinion, reason: verdict.status === 'supported' ? 'unreliable' : verdict.status })
      continue
    }
    if (verdict.estimateConflict) {
      blocked.push({ opinion, reason: 'estimate_conflict' })
      continue
    }
    const { confidence: _, ...goal } = value
    ordinary.push({ opinion, goal })
  }
  return { beliefs, ordinary, changes, blocked }
}
