import { createHash } from 'node:crypto'
import { assess, type EvidencePath, type Prior, type Proposition } from './index.js'

export type Entry = { id: number | string; value: Proposition; prior?: Prior }

// Ignore polarity and only the outer score when looking up BOTH sides.
// Quotes are opaque. The index only selects premises, Lean derives all answers.
function subject(value: Proposition) {
  const atom = value.kind === 'Not' ? value.of : value
  if (atom.kind !== 'Apply') throw Error('信念校验的目标和规则两端必须是关系命题或其显式否定')
  const { confidence, ...body } = atom
  return body
}

export function key(value: Proposition) {
  return JSON.stringify(subject(value))
}

export function evaluate(rows: Entry[], goal: Proposition) {
  const answer = assess(rows.map(r => r.value), goal, rows.some(r => r.prior) ? rows.map(r => r.prior) : undefined)
  const id = (i: number) => rows[i].id
  const path = (side: EvidencePath | null) => side && ({
    ...side, steps: side.steps.map(id), supplemental: side.supplemental.map(id), blockers: side.blockers.map(id),
  })
  return { ...answer, positive: path(answer.positive), negative: path(answer.negative) }
}

export class Beliefs {
  private readonly byId = new Map<Entry['id'], Entry>()
  private readonly index = new Map<string, Entry[]>()
  readonly targets = new Map<string, Proposition>()
  private readonly categories = new Map<string, Proposition>()

  entries() { return [...this.byId.values()] }

  fork(extra: Entry[]) {
    const next = new Beliefs()
    for (const { id, value, prior } of [...this.entries(), ...extra]) next.add(id, value, prior)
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
    const atom = subject(value.kind === 'Implies' ? value.right : value)
    const target = JSON.stringify(atom)
    if (value.kind === 'Implies') this.targets.set(target, atom)
    if (atom.relation.id === '属于类别') this.categories.set(target, atom)
    const rows = this.index.get(target) ?? []
    rows.push(row)
    this.index.set(target, rows)
  }

  // A private belief is a reproducible selection of evidence. Include the
  // content in the digest in case an axiom file is replaced under the same name.
  certificate(goal: Proposition, direct = false) {
    const verification = this.verify(goal)
    if (verification.status === 'incomplete') return
    const sides = [verification.positive, verification.negative]
    if (!sides.some(p => p && p.steps.length >= (direct ? 1 : 2))) return
    const sources = [...new Set(sides.flatMap(s => s ? [...s.steps, ...s.supplemental, ...s.blockers] : []))]
    const key = createHash('sha256').update(JSON.stringify([
      'belief-v1', goal, verification, sources.map(id => {
        const row = this.entry(id)
        return row.prior ? [row.value, row.prior] : row.value
      }),
    ])).digest('hex').slice(0, 32)
    return { key, goal, verification, sources }
  }

  // Candidate lookup only. Lean checks the direction, evidence and blockers.
  expand(query: string) {
    const hints = []
    for (const target of this.categories.values()) {
      if (target.kind !== 'Apply') continue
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
    return (this.index.get(key(goal)) ?? []).filter(({value}) => {
      const p = value.kind === 'Not' ? value.of : value
      return p.kind === 'Apply' && p.confidence !== undefined
    })
  }

  // Include counterevidence at every step, independent of retrieval rank or hops.
  // A partial proof could conceal a contradiction, so never truncate premises.
  verify(goal: Proposition, omitDirect = false) {
    const first = key(goal)
    const needed = new Set([first])
    const rows: Entry[] = []
    for (const target of needed) {
      for (const row of this.index.get(target) ?? []) {
        if (omitDirect && target === first && row.value.kind !== 'Implies') continue
        if (rows.length >= 128) return { status: 'incomplete', reliable: false } as const
        rows.push(row)
        if (row.value.kind === 'Implies') needed.add(key(row.value.left))
      }
    }
    try {
      rows.sort(({ id: a }, { id: b }) => {
        if (typeof a === 'number') return typeof b === 'number' ? a - b : -1
        return typeof b === 'number' ? 1 : a < b ? -1 : a > b ? 1 : 0
      })
      return evaluate(rows, goal)
    } catch (error) {
      if (!(error instanceof RangeError)) throw error
      return { status: 'incomplete', reliable: false } as const
    }
  }
}
