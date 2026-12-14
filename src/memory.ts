import { mkdirSync, readFileSync } from 'node:fs'
import { delimiter, dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { apply, check, entity, implies, not, readOpinion, relation,
  type Argument, type Prior, type Proposition } from './index.js'
import { activeIds, authorize, grant, ledger, manage } from './lifecycle.js'
import { provenance, recordSource, source } from './provenance.js'
import { Beliefs, evaluate, key, type Entry } from './beliefs.js'
import { choose } from './models.js'
import { cognize, review, reviewer, saved, savedBelief } from './cognize.js'
import { isAssociation, isAttitude } from './associations.js'
import { initialize } from './migrate.js'
import { Graph, digest, schema, type Term } from './storage.js'
import { importModule, privateModule, writeModule } from './private.js'
import { entityHints, retrieve } from './retrieval.js'

const name = z.string().min(1).max(128).regex(/^[^\p{Cc}]+$/u)
const fields = {
  relation: name,
  confidence: z.number().min(0).max(1).optional(),
  negated: z.boolean().optional(),
}
const symbol = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const axiom = z.strictObject({ ...fields, args: z.array(name).length(2) })
const baseLib = z.strictObject({
  name: symbol,
  axioms: z.array(axiom.extend({ id: symbol, when: axiom.optional() })).max(128),
})
const recordId = z.union([z.int().positive(), z.string().regex(/^lib:[a-zA-Z0-9_-]{1,64}:[a-zA-Z0-9_-]{1,64}$/)])
const reference = z.strictObject({ ref: recordId })
const quoted = z.strictObject({ ...fields, args: z.array(z.union([name, reference])).length(2) })
const literal = z.strictObject({
  ...fields, args: z.array(z.union([name, quoted, reference])).length(2),
})
const target = z.union([reference, literal])
const statement = literal.extend({ source: source.optional(), when: target.optional(), agent: reviewer.optional() })
const article = z.strictObject({
  entity: name,
  wiki: z.string().max(16384).refine(s => !!s.trim() && s.isWellFormed() && !s.includes('\0')).nullable(),
})
// MCP requires an object schema. Each write must still match exactly one form.
export const remember = z.strictObject({ ...statement.shape, ...article.shape }).partial()
  .refine(v => v.entity === undefined && v.wiki === undefined
    ? v.relation !== undefined && v.args !== undefined
    : v.entity !== undefined && v.wiki !== undefined && Object.keys(v).length === 2,
  '请提供 relation 和 args，或单独提供 entity 和 wiki')
export const verify = z.strictObject({
  premises: z.array(z.union([recordId, savedBelief])).max(128),
  goal: target, agent: reviewer.optional(), belief: z.boolean().optional(),
})
export const recall = z.strictObject({
  goal: target.optional(), query: z.string().trim().min(1).max(400),
  limit: z.int().min(1).max(8).optional(), hops: z.int().min(1).max(2).optional(),
  reviewer: reviewer.optional(), agent: reviewer.optional(),
  reading: z.array(z.int().positive()).max(4096).optional(),
})
export const query = z.strictObject({
  id: recordId.optional(), library: z.boolean().optional(), agent: reviewer.optional(),
  references: z.int().positive().optional(),
  entity: name.optional(), relation: name.optional(), depth: z.int().min(0).max(64).optional(),
  afterId: z.int().nonnegative().optional(), limit: z.int().min(1).max(32).optional(),
})

type Input = z.infer<typeof statement>
type Ref = z.infer<typeof reference>
type Atom = Extract<Proposition, { kind: 'Apply' }>
type Variant = { id: number; confidence?: number; negated: boolean }
export type Group = {
  id: number; key: string; atom: Atom; variants: Variant[]
  entities: string[]; text: string; signed: string
  candidate: { relation: string; args: (string | object)[]; variants: Variant[] }
}

// Preserve argument boundaries and quoted attitudes in the MCP response.
// The natural-language rendering below is only used for model input.
function describe(arg: Proposition): object
function describe(arg: Argument): string | object
function describe(arg: Argument): string | object {
  if (arg.kind === 'Entity') return arg.id
  if (arg.kind === 'Implies') return { ...describe(arg.right), when: describe(arg.left) }
  const atom = arg.kind === 'Not' ? arg.of : arg
  if (atom.kind !== 'Apply') throw new Error('仅支持关系应用和显式否定')
  return {
    relation: atom.relation.id,
    args: atom.args.map(describe),
    confidence: atom.confidence,
    ...(arg.kind === 'Not' && { negated: true }),
  }
}

function render(arg: Argument): string {
  if (arg.kind === 'Entity') return arg.id
  if (arg.kind === 'Implies') return '若「' + render(arg.left) + '」则「' + render(arg.right) + '」'
  if (arg.kind === 'Not') return '并非「' + render(arg.of) + '」'
  if (arg.kind !== 'Apply') throw new Error('仅支持关系应用和显式否定')
  const score = arg.confidence === undefined ? '' : `（置信度 ${arg.confidence}）`
  const args = arg.args.map(value => value.kind === 'Entity' ? value.id : `「${render(value)}」`)
  if (args.length === 2) return `${args[0]} ${arg.relation.id} ${args[1]}${score}`
  return `${arg.relation.id}(${args.join(', ')})${score}`
}

// Lower the explicit triple into the existing Lean rule calculus only in
// premise position. A quoted rule cannot fire while it is a child.
function premise(p: Proposition): Proposition {
  if (p.kind !== 'Apply' || p.relation.id !== '蕴含') return p
  const [a, b] = p.args
  if (a.kind === 'Entity' || b.kind === 'Entity') throw Error('蕴含需要两个命题')
  const atom = b.kind === 'Not' ? b.of : b
  if (atom.kind !== 'Apply' || atom.relation.id === '蕴含' ||
      (a.kind === 'Apply' && a.relation.id === '蕴含')) throw Error('推演仅支持单前提原子规则')
  const right = apply(atom.relation, atom.args, p.confidence)
  return implies(a, b.kind === 'Not' ? not(right) : right)
}

function asTriple(value: Proposition): Proposition {
  if (value.kind !== 'Implies') return value
  const right = value.right.kind === 'Not' ? value.right.of : value.right
  if (right.kind !== 'Apply') throw Error('规则后件需要原子命题')
  const { confidence, ...body } = right
  return apply(relation('蕴含'), [value.left, value.right.kind === 'Not' ? not(body) : body], confidence)
}

export class Memory {
  private readonly db: DatabaseSync
  private readonly graph: Graph
  private readonly libraries = new Map<string, { value: Proposition; prior?: Prior; owner?: string }>()

  constructor(path = process.env.MEMLEAN_DB || fileURLToPath(new URL('../data/memory.sqlite', import.meta.url))) {
    mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path)
    try {
      initialize(this.db, schema)
      this.graph = new Graph(this.db)
      if (process.env.MEMLEAN_BASELIB) {
        const lib = baseLib.parse(JSON.parse(readFileSync(process.env.MEMLEAN_BASELIB, 'utf8')))
        for (const input of lib.axioms) {
          const id = 'lib:' + lib.name + ':' + input.id
          if (this.libraries.has(id)) throw Error('重复公理编号 ' + id)
          const atom = this.resolve(input)
          const value = input.when ? implies(this.resolve(input.when), atom) : premise(atom)
          check([], value)
          this.libraries.set(id, { value })
        }
      }
      for (const file of process.env.MEMLEAN_IMPORTS?.split(delimiter).filter(Boolean) ?? []) {
        const origin = this.db.prepare('SELECT token FROM library_origin').get()!.token
        if (readFileSync(file, 'utf8').startsWith('-- MemLean origin ' + origin + '\n')) {
          throw Error('禁止把本库导出的私人快照作为自己的独立前提')
        }
        for (const { id, value, prior } of importModule(file)) {
          recordId.parse(id)
          const owner = id.split(':')[1]
          if (!/^Private_[0-9a-f]{24}$/.test(owner)) throw Error('私人模块缺少主体标识')
          if (this.libraries.has(id)) throw Error('重复的库编号 ' + id)
          this.libraries.set(id, { value, prior, owner })
        }
      }
    } catch (err) {
      this.db.close()
      throw err
    }
  }

  close() { this.db.close() }

  private accessible(owner?: string, agent?: string) {
    return !owner || (!!agent && owner === 'Private_' + digest(agent).slice(0, 24))
  }

  private lib(id: string, agent?: string) {
    const entry = this.libraries.get(id)
    if (!entry || !this.accessible(entry.owner, agent)) throw Error('库未加载或主体不匹配 ' + id)
    return entry
  }

  private resolve(arg: Input | Ref, agent?: string): Proposition {
    if ('ref' in arg) return typeof arg.ref === 'string'
      ? asTriple(this.lib(arg.ref, agent).value) : this.graph.get(arg.ref)
    const args = arg.args.map(v => typeof v === 'string' ? entity(v) : this.resolve(v, agent))
    const atom = apply(relation(arg.relation), args, arg.confidence)
    return arg.negated ? not(atom) : atom
  }

  // Supply an inner rule to Lean only when it is the object being read.
  private read(id: number, agent: string): Entry | undefined {
    // Filter by the root before touching any potentially large foreign quotation.
    const p = this.graph.row(id)
    if (p.negated || p.left !== agent || !isAttitude(p.relation) || typeof p.right !== 'number') return
    const content = premise(this.graph.get(p.right))
    const opinion = apply(relation(p.relation), [entity(p.left), content], p.confidence)
    const value = readOpinion(agent, opinion)
    if (value) return { id, value }
  }

  private selected(agent: string): number[] {
    return this.db.prepare('SELECT proposition_id FROM review_inputs WHERE reviewer = ? ORDER BY proposition_id')
      .all(agent).map(r => Number(r.proposition_id))
  }

  private librariesFor(agent?: string) {
    const beliefs = new Beliefs()
    for (const [id, entry] of this.libraries) {
      if (this.accessible(entry.owner, agent)) beliefs.add(id, entry.value, entry.prior)
    }
    return beliefs
  }

  private context(agent?: string) {
    const beliefs = this.librariesFor(agent)
    if (agent) for (const id of activeIds(this.graph, agent)) {
      const entry = this.read(id, agent)
      if (!entry) throw Error('失效的授权前提 #' + id)
      beliefs.add(id, entry.value)
    }
    return beliefs
  }

  /** Trusted host API. This method is deliberately absent from the MCP tool list. */
  authorize(input: z.infer<typeof grant>) {
    const data = grant.parse(input)
    return authorize(this.graph, data, this.read(data.opinion, data.reviewer))
  }

  check({ premises: selection, goal, belief, agent }: z.infer<typeof verify>) {
    const rows = new Map<number | string, Entry>()
    const owners = new Set(selection.flatMap(s => typeof s === 'object' ? [s.reviewer] : []))
    if (agent) owners.add(agent)
    if (owners.size > 1) throw Error('不能混用不同主体的私人信念')
    const scope = [...owners][0]
    let snapshot: Beliefs | undefined
    for (const ref of selection) {
      if (typeof ref === 'object') {
        if (!belief) throw Error('引用私人信念需要 belief:true')
        snapshot ??= this.context(scope)
        const [current] = saved(this.graph, snapshot, ref.reviewer, ref.key)
        if (!current) throw Error('信念不存在或依据已变，请重新审查')
        for (const id of current.sources) rows.set(id, snapshot.entry(id))
      } else if (typeof ref === 'string') {
        rows.set(ref, { id: ref, ...this.lib(ref, scope) })
      } else if (scope) {
        const row = this.read(ref, scope)
        if (row) rows.set(ref, row)
      } else {
        const value = this.graph.get(ref)
        rows.set(ref, { id: ref, value: belief ? premise(value) : value })
      }
    }
    if (rows.size > 128) throw Error('展开后前提超过 128 条')
    const target = this.resolve(goal, scope)
    if (belief || scope) return evaluate([...rows.values()], target)
    const ids = [...rows.keys()]
    const result = check([...rows.values()].map(r => asTriple(r.value)), target)
    const map = (indices: readonly number[] | null) => indices?.map(i => ids[i]) ?? null
    return {
      status: result.status, positive: map(result.positive), negative: map(result.negative),
      ...(result.association && { association: map(result.association) }),
    }
  }

  remember(input: Input): ReturnType<Graph['put']> & Partial<ReturnType<typeof recordSource>>
  remember(input: z.infer<typeof article>): ReturnType<Graph['setWiki']>
  remember(input: z.infer<typeof remember>): ReturnType<Graph['put']> | ReturnType<Graph['setWiki']>
  remember(input: z.infer<typeof remember>) {
    if (input.entity !== undefined || input.wiki !== undefined) {
      const { entity, wiki } = article.parse(input)
      return this.graph.setWiki(entity, wiki)
    }
    const parsed = statement.parse(input)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      // Insert directly from IDs, without walking or serializing a referenced subtree.
      const put = (v: Input | Ref): number => {
        if ('ref' in v) return typeof v.ref === 'number'
          ? this.graph.row(v.ref).id : this.graph.intern(this.lib(v.ref, parsed.agent).value)
        const [l, r] = v.args.map(t => typeof t === 'string' ? t : put(t))
        return this.graph.put(l, v.relation, r, v.negated, v.confidence).id
      }
      let [l, r]: Term[] = parsed.args.map(t => typeof t === 'string' ? t : put(t))
      let predicate = parsed.relation, sign = parsed.negated, c = parsed.confidence
      if (parsed.when) {
        const left = put(parsed.when)
        if (this.graph.row(left).relation === '蕴含') throw Error('规则前提不能引用另一条规则')
        r = this.graph.put(l, predicate, r, sign).id
        l = left
        predicate = '蕴含'
        sign = false
      }
      if (parsed.agent) {
        const rule = predicate === '蕴含'
        r = this.graph.put(l, predicate, r, sign, rule ? c : 1).id
        l = parsed.agent
        predicate = '认为'
        sign = false
        c = rule ? 1 : c
      }
      const result = this.graph.put(l, predicate, r, sign, c)
      const origin = parsed.source && recordSource(this.graph, result.id, parsed.source)
      this.db.exec('COMMIT')
      return origin ? { ...result, ...origin } : result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  query({ id, library, entity, relation, references, agent, depth = 6, afterId = 0, limit = 12 }: z.infer<typeof query>) {
    if (library || typeof id === 'string') {
      if (references !== undefined) throw Error('references 只支持本地命题编号')
      const beliefs = this.context(agent)
      const rows: { ref: object; value: Proposition }[] = []
      for (const item of beliefs.entries()) {
        if (id !== undefined && id !== item.id) continue
        const ref = typeof item.id === 'number' ? { id:item.id, via:item.id, kind:'input' } :
          { id:item.id, ...(item.prior && {bounds:item.prior.map(Number)}) }
        rows.push({ ref, value:asTriple(item.value) })
      }
      if (agent && id === undefined) {
        for (const proof of saved(this.graph, beliefs, agent)) {
          rows.push({ref:{ kind:'proof', reviewer:agent, key:proof.key, evidence:proof.sources }, value:proof.goal})
        }
      }
      const matches = rows.filter(({value}) => {
        const atom = value.kind === 'Not' ? value.of : value
        if (relation && (atom.kind !== 'Apply' || atom.relation.id !== relation)) return false
        return !entity || (atom.kind === 'Apply' && atom.args.some(a => a.kind === 'Entity' && a.id === entity))
      })
      const end = afterId + limit
      return {
        records: matches.slice(afterId, end).map(({ ref, value }) => ({ ...ref, ...describe(value) })),
        nextAfterId: matches.length > end ? end : null,
      }
    }
    const conditions = ['id > ?']
    const values: (number | string)[] = [afterId]
    if (id !== undefined) { conditions.push('id = ?'); values.push(id) }
    if (relation !== undefined) { conditions.push('relation_id = ?'); values.push(relation) }
    if (references !== undefined) {
      conditions.push('(subject_prop = ? OR object_prop = ?)')
      values.push(references, references)
    }
    if (entity !== undefined) {
      conditions.push('EXISTS (SELECT 1 FROM entities e WHERE e.id IN (subject_entity,object_entity) AND e.name = ?)')
      values.push(entity)
    }
    const rows = this.db.prepare(`SELECT id FROM propositions WHERE ${conditions.join(' AND ')}
      ORDER BY id LIMIT ?`).all(...values, limit + 1)
    return {
      ...(entity !== undefined && { entityInfo: this.graph.entityInfo(entity) }),
      records: rows.slice(0, limit).map(row => this.graph.expand(Number(row.id), depth)),
      nextAfterId: rows.length > limit ? rows[limit - 1].id : null,
    }
  }

  private snapshot() {
    let skipped = 0
    const bodies = new Map<string, { atom: Atom; variants: Variant[] }>()
    for (const row of this.db.prepare("SELECT id FROM propositions WHERE relation_id <> '蕴含' ORDER BY id").iterate()) {
      let value: Proposition
      try {
        value = this.graph.get(Number(row.id))
      } catch (err) {
        if (!(err instanceof RangeError)) throw err
        skipped++
        continue
      }
      const atom = value.kind === 'Not' ? value.of : value
      if (atom.kind !== 'Apply') continue
      const { confidence, ...body } = atom
      const key = JSON.stringify(body)
      const group = bodies.get(key) ?? { atom: body, variants: [] as Variant[] }
      group.variants.push({ id: Number(row.id), negated: value.kind === 'Not', confidence })
      bodies.set(key, group)
    }
    const groups: Group[] = [...bodies].map(([key, { atom, variants }]) => {
      const text = render(atom)
      const signs = new Set(variants.map(v => v.negated))
      const signed = signs.size === 2 ? text + '（同时有肯定和否定记录）'
        : signs.has(true) ? '并非「' + text + '」' : text
      return {
        id: variants[0].id, key, atom, variants, text, signed,
        entities: [...new Set(atom.args.flatMap(arg => arg.kind === 'Entity' ? [arg.id] : []))],
        candidate: { relation: atom.relation.id, args: atom.args.map(describe), variants },
      }
    })
    return { groups, skipped }
  }

  cognize(input: z.infer<typeof cognize>) {
    input = cognize.parse(input)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (input.reading) {
        this.db.prepare('DELETE FROM review_inputs WHERE reviewer = ?').run(input.reviewer)
        const add = this.db.prepare('INSERT OR IGNORE INTO review_inputs VALUES (?,?)')
        for (const id of input.reading) {
          this.graph.row(id)
          add.run(input.reviewer, id)
        }
      }
      const { reviewer } = input
      const { groups } = this.snapshot()
      const graph = new Graph(this.db)
      const { beliefs, ordinary, changes, blocked } = manage(graph, reviewer,
        this.librariesFor(reviewer), id => this.read(id, reviewer), input.include ?? [], !!input.resolve)
      const result = review(graph, groups.filter(g => !isAssociation(g)), input, beliefs, describe, ordinary)
      const publish = input.exportLibrary || input.exportInputs || input.adopt?.length || changes.length ||
        result.proofChanges.length || result.adopted
      const library = publish && writeModule(privateModule(graph, this.context(reviewer), reviewer, input.exportInputs))
      const state = ledger(graph, reviewer)
      this.db.exec('COMMIT')
      return { ...result, changes, blocked, active: beliefs.localIds().size,
        pending: state.filter(r => r.state === 'pending' || r.state === 'spilled')
          .map(({ opinion, issuer, priority, time, state, reason }) => ({ opinion, issuer, priority, time, state, reason })),
        ...(library && { library }) }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  async recall({ query, limit = 5, hops = 2, reviewer, agent, reading, goal }: z.infer<typeof recall>) {
    if (agent && reviewer && agent !== reviewer) throw Error('agent 与 reviewer 必须指同一主体')
    const scope = agent ?? reviewer
    const input = reading ?? (scope ? this.selected(scope) : undefined)
    if (reading && !scope) throw Error('reading 需要 agent 或 reviewer')
    const { groups, skipped } = this.snapshot()
    const beliefs = this.context(scope)
    const opinions = scope ? [...new Set(input)].flatMap(id => this.read(id, scope) ?? []) : []
    const scenario = scope && input?.length ? beliefs.fork(opinions) : undefined
    const target = goal && this.resolve(goal, scope)
    const verification = target && beliefs.verify(target)
    const readingVerification = target && scenario?.verify(target)
    const goalIds = target && (goal && 'ref' in goal && typeof goal.ref === 'number'
      ? [goal.ref] : groups.filter(g => g.key === key(target)).flatMap(g =>
          g.variants.filter(v => v.negated === (target.kind === 'Not')).map(v => v.id)))
    const sources = goalIds && provenance(this.graph, goalIds)
    // Evidence has its own origin. A report about an antecedent must never
    // be presented as a report about the conclusion.
    const evidenceIds = new Set((verification && verification.status !== 'incomplete' ?
      [verification.positive, verification.negative] : []).flatMap(side =>
      side ? [...side.steps, ...side.supplemental, ...side.blockers] : []))
    const evidence = []
    const grants = scope && evidenceIds.size ? ledger(this.graph, scope) : []
    for (const via of evidenceIds) {
      if (typeof via === 'string') {
        evidence.push({ via })
        continue
      }
      const content = this.graph.row(via).right
      const issuers = grants.filter(r => r.state === 'active' && r.opinion === via)
        .map(({ issuer, priority, time }) => ({ issuer, priority, time }))
      evidence.push({ via, content, issuers,
        sources: provenance(this.graph, typeof content === 'number' ? [via, content] : [via]) })
    }
    const matches = (goal: Proposition) => {
      const atom = goal.kind === 'Not' ? goal.of : goal
      const explicit = target?.kind === 'Not' ? target.of : target
      return atom.kind === 'Apply' && (query.includes(atom.relation.id) ||
        atom.args.some(a => a.kind === 'Entity' && query.includes(a.id)) ||
        (explicit?.kind === 'Apply' && explicit.relation.id === atom.relation.id &&
          JSON.stringify(explicit.args) === JSON.stringify(atom.args)))
    }
    const personal = scope ? saved(this.graph, beliefs, scope).filter(b => matches(b.goal))
      .slice(0, limit).map(b => ({ key: b.key, goal: describe(b.goal), verification: b.verification })) : []
    const imported = [...this.libraries].filter(([, e]) => e.owner && this.accessible(e.owner, scope))
      .map(([id]) => beliefs.entry(id)).filter(b => matches(b.value))
      .slice(0, limit).map(b => ({ id: b.id, goal: describe(b.value), verification: beliefs.verify(b.value) }))
    const knowledge = beliefs.expand(query)
    const search = [query, ...knowledge.map(hint => hint.item)].join(' ')
    const hints = entityHints(this.db, query)
    const { top, path, warnings = [] } = await retrieve(this.db, groups, search, limit, hops, hints, scope, beliefs.localIds())
    if (skipped) warnings.push('oversized_candidates_skipped')
    const candidates = top.map(g => ({ ...g.candidate, verification: beliefs.verify(g.atom),
      sources: provenance(this.graph, g.variants.map(v => v.id)),
      ...(scenario && { readingVerification: scenario.verify(g.atom) }) }))
    const readings = opinions.flatMap(({id, value}) => {
      const p = this.graph.row(Number(id))
      return matches(value) ? [{ via: id, content: p.right, confidence: p.confidence }] : []
    }).slice(0, limit)
    const result = { candidates, ...(scope && { agent: scope, readings }), ...(verification && { verification, sources }), ...(evidence.length && { evidence }), ...(readingVerification && { readingVerification }), ...(path && { path }),
      ...(hints.length && { entityHints: hints.slice(0, limit).map(({ entity, excerpt }) => ({ entity, excerpt })) }),
      ...(personal.length && { personal }), ...(imported.length && { imported }),
      ...(knowledge.length && { knowledge }), ...(warnings.length && { warnings }) }
    // Unscoped recommendations identify matching records only. They never provide proof.
    const eligible = top.filter((g, i) => candidates[i].verification.reliable ||
      (!scope && candidates[i].verification.status === 'unknown' && g.variants.length === 1))
    if (!eligible.length || !process.env.MEMLEAN_DECISION_URL) return { ...result, recommendedIds: [] }
    try {
      const selected = await choose(query, eligible.map(g => g.signed))
      const recommendedIds = selected === null ? [] : eligible[selected].variants.map(v => v.id)
      return { ...result, recommendedIds }
    } catch {
      return { ...result, recommendedIds: [], warnings: [...(warnings ?? []), 'decision_unavailable'] }
    }
  }
}
