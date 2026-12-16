import { createHash } from 'node:crypto'
import { assess, compareInputs, definition, type Assessment, type EvidencePath, type Prior, type Proposition } from './index.js'

export type Entry = { id: number | string; value: Proposition; prior?: Prior }

export function compareEntries(candidate: Proposition, entries: Entry[]) {
  return compareInputs(candidate, entries.map(e => e.value),
    entries.some(e => e.prior) ? entries.map(e => e.prior) : undefined)
}

// Ignore polarity and only the outer score when looking up BOTH sides.
// Quotes are opaque. The index only selects premises, Lean derives all answers.
function subject(value: Proposition): Proposition {
  return { ...value, confidence:1, negated:false }
}

export function connective(value: Proposition) {
  const [left, right] = value.args
  if (value.negated || left.kind === 'Entity' || right.kind === 'Entity') return
  const m = definition(value.relation.id).meaning
  if (m === 'requires') return { kind:'implies', left:right, right:left }
  if (['implies', 'equivalent', 'excludes', 'conjunction', 'disjunction'].includes(m)) return { kind:m, left, right }
}

// Scope inspection is for candidate selection only. Include the body,
// possible scoped rules and exclusions on the guards. Do not open quotations.
function qualified(p: Proposition) {
  const [body, guard] = p.args
  if (definition(p.relation.id).meaning === 'qualifies' && body.kind === 'Apply') return { body, guard }
}

function* components(p: Proposition): Generator<Proposition> {
  yield p
  const scope = qualified(p)
  if (scope) {
    yield* components(scope.body)
    if (scope.guard.kind === 'Apply') yield* components(scope.guard)
    return
  }
  const link = connective(p)
  if (!link) return
  yield* components(link.left)
  yield* components(link.right)
}

export function key(value: Proposition) {
  return JSON.stringify(subject(value))
}

export function evaluate(rows: Entry[], goal: Proposition, checkEstimate = false) {
  const answer = assess(rows.map(r => r.value), goal, rows.some(r => r.prior) ? rows.map(r => r.prior) : undefined, checkEstimate)
  return mapEvidence(rows, answer)
}

export function mapEvidence(rows: Entry[], answer: Assessment) {
  const id = (i: number) => rows[i].id
  const path = (side: EvidencePath | null) => side && ({
    ...side, steps: side.steps.map(id), supplemental: side.supplemental.map(id), blockers: side.blockers.map(id),
  })
  const { duplicates, ...result } = answer
  return { ...result, positive: path(answer.positive), negative: path(answer.negative),
    ...(duplicates?.length && { duplicates: duplicates.map(id) }) }
}

export class Beliefs {
  private readonly byId = new Map<Entry['id'], Entry>()
  private readonly index = new Map<string, Entry[]>()
  readonly targets = new Map<string, Proposition>()
  private readonly categories = new Map<string, Proposition>()
  readonly duplicateInputs = new Map<number, Entry['id']>()

  entries() { return [...this.byId.values()] }
  get empty() { return !this.byId.size }

  fork(extra: Entry[]) {
    const next = new Beliefs()
    for (const { id, value, prior } of [...this.entries(), ...extra]) next.add(id, value, prior)
    for (const [id, via] of this.duplicateInputs) next.duplicateInputs.set(id, via)
    return next
  }

  // The incoming opinion is always compared to the existing representative.
  // A reverse exclusion can concern either endpoint of a rule.
  compare(value: Proposition) {
    const link = connective(value)
    const rows = new Set(this.index.get(key(value)))
    if (link) for (const term of [link.left, link.right]) {
      for (const entry of this.index.get(key(term)) ?? []) {
        if (connective(entry.value)) rows.add(entry)
      }
    }
    if (!rows.size) return []
    const entries = [...rows]
    return compareEntries(value, entries).map((kind, i) => ({ kind, via: entries[i].id }))
  }

  duplicateOf(value: Proposition) {
    const other = (this.index.get(key(value)) ?? []).filter(e => key(e.value) === key(value))
    if (!other.length) return
    const matches = compareEntries(value, other)
    return other.find((_, i) => matches[i] === 'duplicate')?.id
  }

  withActive(entries: Entry[]) {
    const next = this.fork([])
    for (const { id, value } of entries.toSorted((a,b) => Number(a.id) - Number(b.id))) {
      if (typeof id !== 'number') throw Error('本地意见需要命题编号')
      const via = next.duplicateOf(value)
      if (via === undefined) next.add(id, value)
      else next.duplicateInputs.set(id, via)
    }
    return next
  }

  localIds() {
    return new Set([...this.byId.keys()].filter(id => typeof id === 'number'))
  }

  entry(id: number | string) {
    const row = this.byId.get(id)
    if (!row) throw Error('缺少前提 ' + id)
    return row
  }

  add(id: number | string, value: Proposition, prior?: Prior) {
    if (this.byId.has(id)) return
    const row = { id, value, prior }
    this.byId.set(id, row)
    const link = connective(value)
    const add = (p: Proposition, target: boolean) => {
      const atom = subject(p)
      const k = key(atom)
      if (target) this.targets.set(k, atom)
      if (definition(atom.relation.id).meaning === 'membership') this.categories.set(k, atom)
      const rows = this.index.get(k) ?? []
      if (!rows.includes(row)) rows.push(row)
      this.index.set(k, rows)
    }
    const scope = qualified(value)
    // A later premise may complete a path to an existing scoped conclusion.
    add(value, !!scope)
    if (scope && !value.negated) {
      for (const p of components(scope.body)) add(p, false)
      const rule = connective(scope.body)
      if (rule?.kind === 'implies') {
        add({ ...value, args:[rule.right, scope.guard] }, true)
      }
    }
    if (link) {
      for (const p of components(link.right)) add(p, true)
      if (link.kind !== 'implies') for (const p of components(link.left)) add(p, true)
    }
  }

  // A private belief is a reproducible selection of evidence. Include the
  // content in the digest in case an axiom file is replaced under the same name.
  certificate(goal: Proposition, direct = false) {
    const verification = this.verify(goal)
    if (verification.status === 'incomplete') return
    const sides = [verification.positive, verification.negative]
    if (!sides.some(p => p && p.steps.length >= (direct ? 1 : 2))) return
    const sources = [...new Set(sides.flatMap(s => s ? [...s.steps, ...s.supplemental, ...s.blockers] : []))]
    // Depth is derived from the same proof. Adding its display field must
    // not invalidate previously selected proofs or their review keys.
    const key = createHash('sha256').update(JSON.stringify([
      'belief-v1', goal, verification, sources.map(id => {
        const row = this.entry(id)
        return row.prior ? [row.value, row.prior] : row.value
      }),
    ], (field, value) => field === 'inferenceSteps' ? undefined : value)).digest('hex').slice(0, 32)
    return { key, goal, verification, sources }
  }

  // Candidate lookup only. Lean checks the direction, evidence and blockers.
  expand(query: string) {
    const hints = []
    for (const target of this.categories.values()) {
      const category = target.args[1]
      if (category?.kind !== 'Entity' || !query.includes(category.id)) continue
      const v = this.verify(target)
      if (v.status !== 'incomplete' && v.membership) {
        hints.push({ ...v.membership, evidence: v.positive })
        if (hints.length >= 8) break
      }
    }
    return hints
  }

  estimates(goal: Proposition) {
    const k = key(goal)
    return (this.index.get(k) ?? []).filter(({value, prior}) =>
      key(value) === k && !connective(value) && (!prior || prior[0] === prior[1]))
  }

  // Include counterevidence at every step, independent of retrieval rank or hops.
  // A partial proof could conceal a contradiction, so never truncate premises.
  verify(goal: Proposition, { omitDirect = false, checkEstimate = false } = {}) {
    const first = key(goal)
    const needed = new Set([...components(goal)].map(key))
    const visited = new Set<Entry>()
    const rows: Entry[] = []
    for (const target of needed) {
      for (const row of this.index.get(target) ?? []) {
        if (visited.has(row)) continue
        visited.add(row)
        const link = connective(row.value)
        if (omitDirect && key(row.value) === first && !link) continue
        rows.push(row)
        if (link || qualified(row.value)) for (const p of components(row.value)) needed.add(key(p))
      }
    }
    try {
      rows.sort(({ id: a }, { id: b }) => {
        if (typeof a === 'number') return typeof b === 'number' ? a - b : -1
        return typeof b === 'number' ? 1 : a < b ? -1 : a > b ? 1 : 0
      })
      return evaluate(rows, goal, checkEstimate)
    } catch (error) {
      if (!(error instanceof RangeError)) throw error
      return { status: 'incomplete', reason: 'request_limit', reliable: false } as const
    }
  }
}
