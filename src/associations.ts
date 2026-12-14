import { check, not, type Proposition } from './index.js'
import type { Group } from './memory.js'

type Assertion = { id: number; value: Proposition }
export type Pair = { ids: [number, number]; reviewer?: string; evidence: number[] }

// Candidate lookup only. Lean decides whether the exact statement has usable evidence.
export function isAttitude(predicate: string) {
  return predicate === '认为' || predicate === '赞同'
}

function unpack({ atom }: Group) {
  if (atom.relation.id === '关联') return { relation: atom, reviewer: undefined }
  const [agent, opinion] = atom.args
  if (!isAttitude(atom.relation.id) || atom.args.length !== 2 || agent.kind !== 'Entity') return
  const relation = opinion.kind === 'Not' ? opinion.of : opinion
  if (relation.kind === 'Apply' && relation.relation.id === '关联') return { relation, reviewer: agent.id }
}

export function isAssociation(group: Group) {
  return !!unpack(group)
}

function assertions(g: Group): Assertion[] {
  return g.variants.map(({ id, confidence, negated }) => {
    const p = confidence === undefined ? g.atom : { ...g.atom, confidence }
    return { id, value: negated ? not(p) : p }
  })
}

export function associations(groups: Group[], reviewer?: string, reading = new Set<number>()) {
  const index = new Map<string, { id: number; group: number }>()
  for (const g of groups) {
    for (const row of assertions(g)) index.set(JSON.stringify(row.value), { id: row.id, group: g.id })
  }
  const scopes = new Map<string, { pair: Pair; rows: Assertion[]; key: string }>()
  for (const g of groups) {
    const entry = unpack(g)
    if (!entry || !reviewer || entry.reviewer !== reviewer) continue
    const [left, right] = entry.relation.args.map(arg => index.get(JSON.stringify(arg)))
    if (!left || !right || left.group === right.group) continue
    const ids: [number, number] = [left.id, right.id]
    const scope = JSON.stringify([entry.reviewer, ...ids])
    const key = [left.group, right.group].sort((a, b) => a - b).join(',')
    const pair = { ids, reviewer: entry.reviewer, evidence: [] }
    const pending = scopes.get(scope) ?? { pair, rows: [] as Assertion[], key }
    pending.rows.push(...assertions(g).filter(r => reading.has(r.id)))
    scopes.set(scope, pending)
  }
  const active = new Map<string, Pair>()
  for (const { pair, rows, key } of scopes.values()) {
    const premises = rows.map(r => r.value)
    for (const goal of premises) {
      const { association } = check(premises, goal)
      if (!association?.length) continue
      pair.evidence = association.map(i => rows[i].id)
      if (!active.has(key) || pair.reviewer !== undefined) active.set(key, pair)
      break
    }
  }
  return active
}
