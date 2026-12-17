import { z } from 'zod'
import { Beliefs, connective, key, type Entry } from './beliefs.js'
import { decideAuthority, type Authority, type Proposition } from './index.js'
import { digest, type Graph } from './storage.js'

// Optional host metadata. Neither a grant nor its force flag changes a belief.
export const grant = z.strictObject({
  reviewer: z.string().trim().min(1).max(128),
  opinion: z.int().positive(),
  issuer: z.string().trim().min(1).max(128),
  priority: z.int().positive(), time: z.int().nonnegative(), force: z.boolean().optional(),
})
// A host request is evidence about the origin of an opinion. It does not
// establish that the opinion was admitted or influence the authority order.
export function describeGrant(row: Record<string, unknown>): Authority & { force?: true } {
  return { issuer:String(row.issuer), priority:Number(row.priority), time:Number(row.time),
    ...(row.forced === 1 && { force:true }) }
}

type Row = {
  opinion: number; topic: string; state: 'active' | 'pending' | 'spilled' | 'superseded'
  reason: string | null; grants: ReturnType<typeof describeGrant>[]
}
type Read = (id: number) => Entry | undefined
type Repair = { opinion: number; side: 'sql' | 'lean' }

function topic(p: Proposition) {
  return digest(key(connective(p)?.right ?? p))
}

export function authorize(graph: Graph, authorization: z.infer<typeof grant>, entry: Entry | undefined) {
  if (!entry) throw Error('授权对象须为指定主体的正向赞同或认为命题')
  const { reviewer, opinion, issuer, priority, time, force } = authorization
  const db = graph.db
  db.exec('BEGIN IMMEDIATE')
  try {
    const old = db.prepare(`SELECT state,reason,topic FROM endorsements WHERE reviewer=? AND opinion=? LIMIT 1`)
      .get(reviewer, opinion)
    const input = db.prepare(`INSERT INTO endorsements
      (reviewer,opinion,issuer,priority,time,forced,state,topic,reason)
      VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`)
      .run(reviewer, opinion, issuer, priority, time, Number(!!force),
        old?.state ?? 'pending', old?.topic ?? topic(entry.value), old?.reason ?? null)
    if (!input.changes) {
      const prev = db.prepare(`SELECT priority,forced FROM endorsements
        WHERE reviewer=? AND opinion=? AND issuer=? AND time=?`).get(reviewer, opinion, issuer, time)!
      if (prev.priority !== priority || prev.forced !== Number(!!force)) throw Error('同一授权记录不能改写')
    }
    db.prepare('DELETE FROM endorsements WHERE reviewer=? AND opinion=? AND issuer IS NULL').run(reviewer, opinion)
    db.exec('COMMIT')
    return { opinion, stored: !!input.changes }
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}

export function activeIds(graph: Graph, reviewer: string) {
  return graph.db.prepare(`SELECT DISTINCT opinion FROM endorsements
    WHERE reviewer=? AND state='active' ORDER BY opinion`).all(reviewer).map(row => Number(row.opinion))
}

export function ledger(graph: Graph, reviewer: string, only?: number) {
  const rows = new Map<number, Row>()
  // An exact lookup may inspect a retired opinion. Exclude it from Cognize.
  const selected = only === undefined
    ? graph.db.prepare(`SELECT * FROM endorsements WHERE reviewer=? AND state <> 'superseded'
        ORDER BY time,rowid`).iterate(reviewer)
    : graph.db.prepare(`SELECT * FROM endorsements WHERE reviewer=? AND opinion=?
        ORDER BY time,rowid`).iterate(reviewer, only)
  for (const r of selected) {
    const opinion = Number(r.opinion)
    const row: Row = rows.get(opinion) ?? { opinion, topic: String(r.topic), state: r.state as Row['state'],
      reason: r.reason as string | null, grants: [] }
    if (r.issuer !== null) row.grants.push(describeGrant(r))
    rows.set(opinion, row)
  }
  return rows
}

function enqueue(graph: Graph, reviewer: string, entry: Entry, reason: string | null, state: Row['state'] = 'pending') {
  graph.db.prepare(`INSERT INTO endorsements(reviewer,opinion,state,topic,reason)
    SELECT ?,?,?,?,? WHERE NOT EXISTS (
      SELECT 1 FROM endorsements WHERE reviewer=? AND opinion=?)`)
    .run(reviewer, entry.id, state, topic(entry.value), reason, reviewer, entry.id)
}

// proofs keeps one current certificate per goal. Keep the same disposition
// as an ordinary proved opinion even when another certificate replaces it.
export function recordProofOpinion(graph: Graph, reviewer: string, opinion: number, goal: Proposition) {
  enqueue(graph, reviewer, {id:opinion, value:goal}, 'proved', 'superseded')
}

// An opinion materialized by adopt is an output of the proof. Its SQL ID
// remains usable for quotation and replay, never as an input to that proof.
function proofOpinion(graph: Graph, reviewer: string, opinion: number) {
  return graph.db.prepare(`SELECT 1 FROM proofs WHERE reviewer=? AND opinion=?
    UNION ALL SELECT 1 FROM endorsements WHERE reviewer=? AND opinion=? AND reason='proved'
    LIMIT 1`).get(reviewer, opinion, reviewer, opinion) !== undefined
}

function inRepair(row: Row) {
  return row.state === 'spilled' || row.reason === 'awaiting_resolution'
}

// Only compare the touched opinion with the selected library. In particular,
// a quoted P1 or a report of P1 cannot serve as an opinion of the reviewer.
function inspect(beliefs: Beliefs, candidate: Entry) {
  const { value } = candidate
  const comparisons = beliefs.compare(value).filter(c => c.via !== candidate.id)
  const clashes = comparisons.filter(c => c.kind !== 'compatible' && c.kind !== 'duplicate')
  const duplicate = comparisons.find(c => c.kind === 'duplicate')
  if (clashes.length) return {
    reason: clashes.some(c => typeof c.via === 'string') ? 'fixed_library' : 'direct_conflict',
    via: clashes.map(c => c.via),
  }
  if (duplicate) return { reason:'duplicate', via:[duplicate.via] }
  if (connective(value)) return
  const verdict = beliefs.verify(value, { checkEstimate:true })
  if (verdict.status === 'incomplete') return
  if (verdict.negative) {
    const trial = beliefs.fork([candidate]).verify(value)
    if (trial.status !== 'incomplete' && trial.duplicates?.length)
      return { reason:'duplicate', via:trial.duplicates }
    return { reason:'inference_conflict', via:verdict.negative.steps }
  }
  if (verdict.estimateConflict && verdict.positive) return { reason:'estimate_conflict', via:verdict.positive.steps }
}

// Remember/Recall can only leave a review hint. Repeated encounters are idempotent.
// Cognize must reproduce the finding before retiring SQL or withdrawing Lean inputs.
export function encounter(graph: Graph, reviewer: string, beliefs: Beliefs, candidate: Entry) {
  const opinion = Number(candidate.id)
  const old = graph.db.prepare('SELECT state,reason FROM endorsements WHERE reviewer=? AND opinion=? LIMIT 1')
    .get(reviewer, opinion)
  if (old?.state === 'superseded' || old?.state === 'spilled' || old?.reason === 'awaiting_resolution') return
  const issue = inspect(beliefs, candidate)
  if (!issue || (old?.state === 'active' && issue.reason === 'duplicate')) return
  if (!old) enqueue(graph, reviewer, candidate, issue.reason)
  else if (old.reason !== issue.reason) graph.db.prepare(`UPDATE endorsements SET reason=?
    WHERE reviewer=? AND opinion=? AND state IN ('pending','active')`).run(issue.reason, reviewer, opinion)
  return { reviewer, opinion, ...issue }
}

// Check the proposed library, including downstream goals. The shortest
// proof can hide an independent conditional estimate, so replay without it.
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
    if (!beliefs.targets.has(key(goal))) continue
    for (const estimate of beliefs.estimates(goal)) {
      const via = beliefs.verify(estimate.value, { omitDirect:true, checkEstimate:true })
      if (via.status === 'incomplete') throw Error('无法完整核验条件概率')
      if (via.reliable && via.estimateConflict) problems.push({ goal, estimate:estimate.id, verification:via })
    }
  }
  return problems
}

export function manage(graph: Graph, reviewer: string, base: Beliefs, read: Read,
  include: number[], resolve: boolean, repair?: Repair) {
  const entries = new Map<number, Entry>()
  function entry(id: number) {
    if (!entries.has(id)) {
      const p = read(id)
      if (!p) throw Error('找不到该主体可解包的前提 #' + id)
      entries.set(id, p)
    }
    return entries.get(id)!
  }
  const requests = new Set<number>()
  const replays = new Set<number>()
  for (const opinion of new Set(include)) {
    const candidate = entry(opinion)
    if (proofOpinion(graph, reviewer, opinion)) replays.add(opinion)
    else {
      requests.add(opinion)
      enqueue(graph, reviewer, candidate, null)
    }
  }
  const rows = ledger(graph, reviewer)
  const active = new Set([...rows.values()].filter(r => r.state === 'active').map(r => r.opinion))
  const context = (omit = new Set<number>()) =>
    base.withActive([...active].filter(id => !omit.has(id)).map(entry))
  const changes: { opinion: number; state: Row['state']; reason: string | null }[] = []
  const blocked: { opinion: number; reason: string; via?: number[]; conflicts?: ReturnType<typeof checkClosure> }[] = []
  const ordinary: { opinion: number; goal: Proposition }[] = []
  const duplicates: { opinion:number; via:Entry['id']; removed:boolean }[] = []
  const transition = (row: Row, state: Row['state'], reason: string | null = null,
    group = state === 'active' ? topic(entry(row.opinion).value) : row.topic) => {
    if (row.state === state && row.reason === reason) return
    graph.db.prepare('UPDATE endorsements SET state=?, reason=?, topic=? WHERE reviewer=? AND opinion=?')
      .run(state, reason, group, reviewer, row.opinion)
    if (row.state !== state) changes.push({ opinion: row.opinion, state, reason })
    if (state === 'active') active.add(row.opinion)
    else active.delete(row.opinion)
    row.state = state
    row.topic = group
    row.reason = reason
  }

  // Only an explicit second step may alter the contested side. Simulate the
  // withdrawal first, including alternate terminal rules. Never retract a
  // shared antecedent to fix an unrelated downstream conclusion.
  if (repair) {
    const { opinion, side } = repair
    const row = rows.get(opinion)
    if (!row || !['fixed_library','direct_conflict','inference_conflict','estimate_conflict'].includes(row.reason ?? ''))
      throw Error('只能修复此前已报告的冲突')
    const candidate = entry(opinion)
    const local = row.state === 'active'
    const remove = new Set<number>()
    if (local) remove.add(opinion)
    let current = context(remove)
    let issue = inspect(current, candidate)
    const downstream = !issue && row.reason === 'inference_conflict' &&
      checkClosure(current.withActive([candidate]), candidate.value).length > 0
    if (!downstream && (!issue || issue.reason !== row.reason)) throw Error('冲突依据已变，请重新审查')
    if (side === 'sql') {
      if (local) throw Error('该冲突没有可撤销的 SQL 意见')
      transition(row, 'superseded', 'sql_repair')
    } else {
      while (!local && issue && issue.reason !== 'duplicate') {
        const last = issue.via.at(-1)
        if (typeof last !== 'number' || !active.has(last) || remove.has(last) ||
            (issue.reason !== 'direct_conflict' && topic(entry(last).value) !== row.topic)) break
        remove.add(last)
        current = context(remove)
        issue = inspect(current, candidate)
      }
      if (!local && (!remove.size || (issue && issue.reason !== 'duplicate'))) {
        blocked.push({ opinion, reason:issue?.reason ?? 'still_conflicting' })
      } else {
        // The actual set proven to conflict can include reversed endpoints
        // or distinct terminal rules. Keep those rows in one review.
        const group = digest('repair:' + opinion)
        for (const id of remove) {
          transition(rows.get(id)!, 'spilled', 'lean_repair', group)
          requests.delete(id)
        }
        if (!local) transition(row, 'pending', 'awaiting_resolution', group)
      }
    }
    requests.delete(opinion)
  }

  // A proposed input cannot implicitly decide another unresolved repair.
  // Ask Lean for a conflict involving this input. Unrelated proposals and
  // previously existing conflicts do not depend on it.
  const disputed = [...rows.values()].filter(inRepair)
  function affectedRepairs(proposed: Beliefs, row: Row) {
    const via = []
    for (const held of disputed) {
      if (!inRepair(held) || (inRepair(row) && row.topic === held.topic)) continue
      const clash = inspect(proposed, entry(held.opinion))
      if (clash && clash.reason !== 'duplicate' && clash.via.includes(row.opinion)) via.push(held.opinion)
    }
    return via
  }

  // A later include can select one alternative without host metadata.
  // Automatic arbitration requires comparable grants for the entire group.
  if (!repair && (resolve || requests.size)) {
    const groups = new Map<string, Row[]>()
    for (const row of disputed) {
      const k = row.topic
      const group = groups.get(k) ?? []
      group.push(row)
      groups.set(k, group)
    }
    for (const group of groups.values()) {
      const selected = group.filter(row => requests.delete(row.opinion))
      if (!resolve && !selected.length) continue
      const grants = group.flatMap(row => row.grants.map(grant => ({ row, grant })))
      const index = resolve && group.every(row => row.grants.length) ? decideAuthority(grants.map(g => g.grant)) : null
      const winner = resolve ? (index === null ? undefined : grants[index].row)
        : selected.length === 1 ? selected[0] : undefined
      if (!winner) {
        blocked.push({ opinion:group[0].opinion, reason:resolve ? 'authority_tie' : 'ambiguous_choice' })
        continue
      }
      const candidate = entry(winner.opinion)
      const now = context()
      const proposed = now.withActive([candidate])
      const problems = checkClosure(proposed, candidate.value)
      if (problems.length || inspect(now, candidate)) {
        blocked.push({ opinion:winner.opinion, reason:'still_conflicting', conflicts:problems })
        continue
      }
      const via = affectedRepairs(proposed, winner)
      if (via.length) {
        blocked.push({ opinion:winner.opinion, reason:'repair_pending', via })
        continue
      }
      transition(winner, 'active')
      for (const other of group) {
        if (other === winner) continue
        const extra = entry(other.opinion)
        const fresh = context()
        const added = fresh.withActive([extra])
        if (inspect(fresh, extra) || checkClosure(added, extra.value).length)
          transition(other, 'superseded', resolve ? 'authority_or_time' : 'reviewer_choice')
        else if (affectedRepairs(added, other).length) transition(other, 'pending', 'repair_pending', topic(extra.value))
        else transition(other, 'active')
      }
    }
  }

  const resolved = disputed.some(row => !inRepair(row))
  for (const row of rows.values()) {
    if (row.state !== 'pending' || replays.has(row.opinion)) continue
    if (row.reason === 'duplicate' || (resolved && row.reason === 'repair_pending')) requests.add(row.opinion)
  }
  for (const opinion of requests) {
    const row = rows.get(opinion)
    if (!row || row.state !== 'pending' || row.reason === 'awaiting_resolution') continue
    const candidate = entry(opinion)
    const { value } = candidate
    const now = context()
    const issue = inspect(now, candidate)
    if (issue?.reason === 'duplicate') {
      const removed = graph.removeDuplicate(reviewer, opinion)
      if (!removed) transition(row, 'superseded', 'duplicate')
      duplicates.push({ opinion, via:issue.via[0], removed })
      continue
    }
    // Recheck waiting inputs after a decision, but never activate them
    // just because their previous blocker disappeared.
    if (!include.includes(opinion)) {
      let reason = issue?.reason ?? null
      if (!reason && row.reason === 'repair_pending') {
        const proposed = now.withActive([candidate])
        if (affectedRepairs(proposed, row).length) continue
        if (checkClosure(proposed, value).length) reason = 'inference_conflict'
      }
      transition(row, 'pending', reason)
      continue
    }
    const proposed = now.withActive([candidate])
    const problems = checkClosure(proposed, value)
    if (issue || problems.length) {
      const reason = issue?.reason ?? 'inference_conflict'
      blocked.push({ opinion, reason, conflicts:problems })
      transition(row, row.state, reason)
      continue
    }
    // A result already obtainable from independent premises keeps its proof.
    // Only a new P2 is needed to nominate P1 as a local prior.
    const via = now.verify(value)
    if (via.status === 'incomplete') throw Error('校验预算不足，未变更私人库')
    if (!connective(value) && via.status === 'supported' && via.reliable) {
      const goal = { ...value, confidence:1 }
      ordinary.push({ opinion, goal })
      transition(row, 'superseded', 'proved')
    } else {
      const affected = affectedRepairs(proposed, row)
      if (affected.length) {
        blocked.push({ opinion, reason:'repair_pending', via:affected })
        transition(row, 'pending', 'repair_pending')
      } else transition(row, 'active')
    }
  }

  // This must run after same-call repair and resolution. The SQL proof
  // reason is still from the previous round until review() replays it.
  const beliefs = context()
  for (const opinion of replays) {
    const candidate = entry(opinion)
    const via = beliefs.verify(candidate.value, { checkEstimate:true })
    if (via.status === 'incomplete') throw Error('校验预算不足，未变更私人库')
    if (via.reliable && via.positive && !via.estimateConflict) continue
    const issue = inspect(beliefs, candidate)
    if (issue?.reason === 'duplicate') continue
    // Simulate the old premise only to explain a conflict with a correction.
    const conflicts = checkClosure(beliefs.withActive([candidate]), candidate.value)
    const reason = issue?.reason ?? (conflicts.length ? 'inference_conflict' : 'lost_support')
    blocked.push({ opinion, reason, conflicts })
  }
  return { beliefs, ordinary, changes, blocked, duplicates }
}
