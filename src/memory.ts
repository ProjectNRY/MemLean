import { mkdirSync, readFileSync } from 'node:fs'
import { basename, delimiter, dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { apply, bind, check, entity, implies, quantify, readOpinion, relation, definition, type Pattern,
  type Prior, type Proposition } from './index.js'
import { activeIds, authorize, encounter, grant, ledger, manage } from './lifecycle.js'
import { provenance, recordSource, source } from './provenance.js'
import { Beliefs, evaluate, key, mapEvidence, type Entry } from './beliefs.js'
import { choose } from './models.js'
import { cognize, review, reviewer, saved, savedBelief } from './cognize.js'
import { isAssociation, isAttitude } from './associations.js'
import { Graph, digest, initialize, type Term } from './storage.js'
import { importModule, privateModule, writeModule } from './private.js'
import { Catalog, describe } from './catalog.js'
import { entityHints, retrieve } from './retrieval.js'

export type { Group } from './catalog.js'

const name = z.string().min(1).max(128).regex(/^[^\p{Cc}]+$/u)
const fields = {
  relation: name,
  confidence: z.number().min(0).max(1).optional(),
  negated: z.boolean().optional(),
}
const symbol = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const axiom = z.strictObject({ ...fields, args: z.tuple([name, name]) })
const baseLib = z.strictObject({
  name: symbol,
  axioms: z.array(axiom.extend({ id: symbol, when: axiom.optional() })).max(128),
})
const recordId = z.union([z.int().positive(), z.string().regex(/^lib:[a-zA-Z0-9_-]{1,64}:[a-zA-Z0-9_-]{1,64}$/)])
const reference = z.strictObject({ ref: recordId })
const pair = <T extends z.ZodType>(t: T) => z.array(t).length(2).transform(a => [a[0], a[1]] as [z.output<T>, z.output<T>])
const quoted = z.strictObject({ ...fields, args: pair(z.union([name, reference])) })
const literal = z.strictObject({
  ...fields, args: pair(z.union([name, quoted, reference])),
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
const endpoint = z.union([name, reference])
const variable = z.strictObject({ var: name })
const pattern = z.strictObject({
  relation: name, negated: z.boolean().optional(), args: pair(z.union([endpoint, variable])),
})
type QueryPattern = z.infer<typeof pattern>
export const verify = z.strictObject({
  premises: z.array(z.union([recordId, savedBelief])).max(128),
  goal: target.optional(), pattern: pattern.optional(), quantifier: z.enum(['forall','exists']).optional(),
  domain: z.array(endpoint).min(1).optional(), agent: reviewer.optional(), belief: z.boolean().optional(),
})
export const recall = z.strictObject({
  goal: target.optional(), query: z.string().trim().min(1).max(400),
  limit: z.int().min(1).max(8).optional(), hops: z.int().min(1).max(2).optional(),
  agent: reviewer.optional(), pattern: pattern.optional(),
  reading: z.array(z.int().positive()).max(4096).optional(),
})
export const query = z.strictObject({
  id: recordId.optional(), library: z.boolean().optional(), agent: reviewer.optional(),
  pattern: pattern.optional(), references: z.int().positive().optional(),
  entity: name.optional(), relation: name.optional(), depth: z.int().min(0).max(64).optional(),
  afterId: z.int().nonnegative().optional(), limit: z.int().min(1).max(32).optional(),
})

type Input = z.infer<typeof statement>
type Ref = z.infer<typeof reference>
type Finding = NonNullable<ReturnType<typeof encounter>>

export class Memory {
  private readonly db: DatabaseSync
  private readonly graph: Graph
  private catalog = new Catalog()
  private dataVersion?: number
  private readonly contexts = new Map<string | undefined, Beliefs>()
  private readonly libraries = new Map<string, { value: Proposition; prior?: Prior; owner?: string }>()

  constructor(path = process.env.MEMLEAN_DB || fileURLToPath(new URL('../data/memory.sqlite', import.meta.url))) {
    mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path)
    try {
      initialize(this.db)
      this.graph = new Graph(this.db)
      if (process.env.MEMLEAN_BASELIB?.endsWith('.lean')) {
        const path = process.env.MEMLEAN_BASELIB
        if (!/^Public_[a-zA-Z0-9_]+\.lean$/.test(basename(path))) throw Error('公共模块须命名为 Public_*.lean')
        for (const { id, value, prior } of importModule(path)) {
          recordId.parse(id)
          if (this.libraries.has(id)) throw Error('重复公理编号 ' + id)
          this.libraries.set(id, { value, prior })
        }
      } else if (process.env.MEMLEAN_BASELIB) {
        const lib = baseLib.parse(JSON.parse(readFileSync(process.env.MEMLEAN_BASELIB, 'utf8')))
        for (const input of lib.axioms) {
          const id = 'lib:' + lib.name + ':' + input.id
          if (this.libraries.has(id)) throw Error('重复公理编号 ' + id)
          const atom = this.resolve(input)
          const value = input.when ? implies(this.resolve(input.when), this.resolve({ ...input, confidence: undefined }), input.confidence) : atom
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

  private invalidate() {
    this.contexts.clear()
    this.graph.clearCache()
    this.catalog = new Catalog()
  }

  private sync() {
    const version = Number(this.db.prepare('PRAGMA data_version').get()!.data_version)
    if (version !== this.dataVersion) this.invalidate()
    this.dataVersion = version
  }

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
      ? this.lib(arg.ref, agent).value : this.graph.get(arg.ref)
    const term = (v: Input['args'][number]) => typeof v === 'string' ? entity(v) : this.resolve(v, agent)
    return apply(relation(arg.relation), [term(arg.args[0]), term(arg.args[1])], arg.confidence, arg.negated)
  }

  private template(input: QueryPattern, agent?: string) {
    const q = pattern.parse(input)
    const vars = new Set(q.args.flatMap(v => typeof v === 'object' && 'var' in v ? [v.var] : []))
    if (vars.size !== 1) throw Error('查询需要一个变量名，可在两端重复使用')
    const term = (v: QueryPattern['args'][number]) =>
      typeof v === 'string' ? entity(v) : 'ref' in v ? this.resolve(v, agent) : null
    const wire: Pattern = { relation:q.relation, negated:!!q.negated, args:[term(q.args[0]), term(q.args[1])] }
    return { name: [...vars][0], wire }
  }

  private read(id: number, agent: string): Entry | undefined {
    // Filter by the root before touching any potentially large foreign quotation.
    const p = this.graph.row(id)
    if (p.negated || p.left !== agent || !isAttitude(p.relation) || typeof p.right !== 'number') return
    const opinion = this.graph.get(id)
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
    const cached = this.contexts.get(agent)
    if (cached) return cached
    const beliefs = this.librariesFor(agent)
    const current = agent ? beliefs.withActive(activeIds(this.graph, agent).map(id => {
      const entry = this.read(id, agent)
      if (!entry) throw Error('失效的私人前提 #' + id)
      return entry
    })) : beliefs
    if (!agent || current.localIds().size) this.contexts.set(agent, current)
    return current
  }

  private findings(agent: string, beliefs: Beliefs, touched: Iterable<number>, warnings: string[]) {
    if (beliefs.empty) return []
    const contents = new Set<number>()
    for (const id of touched) {
      const p = this.graph.row(id)
      contents.add(id)
      if (p.left === agent && typeof p.right === 'number' && isAttitude(p.relation)) contents.add(p.right)
    }
    const found: Finding[] = []
    for (const id of this.graph.opinions(agent, contents)) {
      try {
        const candidate = this.read(id, agent)
        if (!candidate) continue
        const issue = encounter(this.graph, agent, beliefs, candidate)
        if (issue) found.push(issue)
      } catch (err) {
        // A large quotation remains addressable even if Lean cannot inspect
        // it in a single request. Never nominate truncated material.
        if (!(err instanceof RangeError)) throw err
        if (!warnings.includes('review_incomplete')) warnings.push('review_incomplete')
      }
    }
    return found
  }

  /** Trusted host API. This method is deliberately absent from the MCP tool list. */
  authorize(input: z.infer<typeof grant>) {
    this.sync()
    const data = grant.parse(input)
    return authorize(this.graph, data, this.read(data.opinion, data.reviewer))
  }

  check(input: z.infer<typeof verify>) {
    this.sync()
    const { premises: selection, goal, belief, agent, pattern, quantifier, domain } = verify.parse(input)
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
        rows.set(ref, { id: ref, value })
      }
    }
    if (rows.size > 128) throw Error('展开后前提超过 128 条')
    if (pattern || quantifier || domain) {
      if (goal || !pattern || !quantifier || !domain) throw Error('量化查询使用 pattern、quantifier 和 domain，省略 goal')
      const { name, wire } = this.template(pattern, scope)
      const values = [...rows.values()]
      const result = quantify(values.map(v => v.value), values.map(v => v.prior), wire, quantifier,
        domain.map(t => typeof t === 'string' ? entity(t) : this.resolve(t, scope)))
      return { status: result.status, quantifier, instances: result.instances.map((v, i) =>
        ({ binding: { [name]: domain[i] }, ...mapEvidence(values, v) })) }
    }
    if (!goal) throw Error('缺少目标命题')
    const target = this.resolve(goal, scope)
    if (belief || scope) return evaluate([...rows.values()], target)
    const ids = [...rows.keys()]
    const result = check([...rows.values()].map(r => r.value), target)
    const map = (indices: readonly number[] | null) => indices?.map(i => ids[i]) ?? null
    return {
      status: result.status, positive: map(result.positive), negative: map(result.negative),
      ...(result.duplicates && { duplicates: map(result.duplicates) }),
      ...(result.association && { association: map(result.association) }),
    }
  }

  remember(input: Input): ReturnType<Graph['put']> & Partial<ReturnType<typeof recordSource>> & { findings?:Finding[] }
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
      this.sync()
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
        r = this.graph.put(l, predicate, r, sign).id
        l = left
        predicate = '蕴含'
        sign = false
      }
      if (parsed.agent) {
        const rule = !sign && ['implies','requires'].includes(definition(predicate).meaning)
        r = this.graph.put(l, predicate, r, sign, rule ? c : 1).id
        l = parsed.agent
        predicate = '认为'
        sign = false
        c = rule ? 1 : c
      }
      const result = this.graph.put(l, predicate, r, sign, c)
      let findings: Finding[] = []
      if (!sign && typeof l === 'string' && typeof r === 'number' && isAttitude(predicate)) {
        const projected = this.graph.opinionWarnings(result.id, predicate, r, c)
        findings = this.findings(l, this.context(l), [result.id], result.warnings)
        result.warnings = [...new Set([...result.warnings, ...projected,
          ...findings.map(f => f.reason === 'duplicate' ? 'duplicate' : 'conflict')])]
      }
      const origin = parsed.source && recordSource(this.graph, result.id, parsed.source)
      this.db.exec('COMMIT')
      return { ...result, ...origin, ...(findings.length && { findings }) }
    } catch (error) {
      this.db.exec('ROLLBACK')
      this.invalidate()
      throw error
    }
  }

  query({ id, library, entity, relation, references, agent, pattern, depth = 6, afterId = 0, limit = 12 }: z.infer<typeof query>) {
    this.sync()
    const template = pattern && this.template(pattern, agent)
    const match = (p: Proposition) => {
      if (!template) return {}
      const x = bind(template.wire, p)
      if (!x) return null
      return { binding: { [template.name]: x.kind === 'Entity' ? x.id : describe(x) } }
    }
    if (library || typeof id === 'string') {
      if (references !== undefined) throw Error('references 只支持本地命题编号')
      const beliefs = this.context(agent)
      const rows: { ref: object; value: Proposition }[] = []
      for (const item of beliefs.entries()) {
        if (id !== undefined && id !== item.id) continue
        const ref = typeof item.id === 'number' ? { id:item.id, via:item.id, kind:'input' } :
          { id:item.id, ...(item.prior && {bounds:item.prior.map(Number)}) }
        rows.push({ ref, value:item.value })
      }
      if (agent && id === undefined) {
        for (const proof of saved(this.graph, beliefs, agent)) {
          rows.push({ref:{ kind:'proof', reviewer:agent, key:proof.key, evidence:proof.sources }, value:proof.goal})
        }
      }
      const matches = rows.flatMap(({ ref, value }) => {
        if (relation && value.relation.id !== relation) return []
        if (entity && !value.args.some(a => a.kind === 'Entity' && a.id === entity)) return []
        const binding = match(value)
        return binding ? [{ ...ref, ...describe(value), ...binding }] : []
      })
      const end = afterId + limit
      return { records: matches.slice(afterId, end), nextAfterId: matches.length > end ? end : null }
    }
    const conditions = ['id > ?']
    const values: (number | string)[] = [afterId]
    if (id !== undefined) { conditions.push('id = ?'); values.push(id) }
    if (relation !== undefined) { conditions.push('relation_id = ?'); values.push(relation) }
    const either = (slot:'prop'|'entity', ref:number) => {
      conditions.push(`id IN (SELECT id FROM propositions WHERE subject_${slot}=? AND id>?
        UNION ALL SELECT id FROM propositions WHERE object_${slot}=? AND id>?)`)
      values.push(ref, afterId, ref, afterId)
    }
    if (references !== undefined) either('prop', references)
    if (entity !== undefined) either('entity', Number(this.db.prepare('SELECT id FROM entities WHERE name=?').get(entity)?.id ?? 0))
    if (template) {
      conditions.push('relation_id = ? AND negated = ?')
      values.push(template.wire.relation, Number(template.wire.negated))
      for (const [i,t] of pattern!.args.entries()) {
        const side = i ? 'object' : 'subject'
        if (typeof t === 'string') {
          conditions.push(side + '_entity = (SELECT id FROM entities WHERE name = ?)')
          values.push(t)
        } else if ('ref' in t && typeof t.ref === 'number') {
          conditions.push(side + '_prop = ?')
          values.push(t.ref)
        }
      }
    }
    const rows = this.db.prepare(`SELECT id FROM propositions WHERE ${conditions.join(' AND ')} ORDER BY id`)
    const records = []
    let nextAfterId: number | null = null
    for (const row of rows.iterate(...values)) {
      const current = Number(row.id)
      const binding = template ? match(this.graph.get(current)) : {}
      if (!binding) continue
      if (records.length === limit) {
        nextAfterId = records[limit - 1].id
        break
      }
      records.push({ ...this.graph.expand(current, depth), ...binding })
    }
    return { ...(entity !== undefined && { entityInfo: this.graph.entityInfo(entity) }), records, nextAfterId }
  }

  cognize(input: z.infer<typeof cognize>) {
    input = cognize.parse(input)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.sync()
      if (input.reading) {
        this.db.prepare('DELETE FROM review_inputs WHERE reviewer = ?').run(input.reviewer)
        const add = this.db.prepare('INSERT OR IGNORE INTO review_inputs VALUES (?,?)')
        for (const id of input.reading) {
          this.graph.row(id)
          add.run(input.reviewer, id)
        }
      }
      const { reviewer } = input
      const graph = new Graph(this.db)
      const { beliefs, ordinary, changes, blocked, duplicates } = manage(graph, reviewer,
        this.librariesFor(reviewer), id => this.read(id, reviewer), input.include ?? [], !!input.resolve, input.repair)
      if (duplicates.some(d => d.removed)) this.invalidate()
      const groups = [...this.catalog.refresh(this.graph).groups.values()].filter(g => !isAssociation(g))
      const changed = changes.some(r => r.state === 'active' || r.state === 'spilled')
      const result = review(graph, groups, input, beliefs, describe, ordinary, changed)
      const publish = input.exportLibrary || input.exportInputs || input.adopt?.length || changed ||
        result.proofChanges.length || result.adopted
      const library = publish && writeModule(privateModule(graph, beliefs, reviewer, input.exportInputs))
      const state = [...ledger(graph, reviewer).values()]
      this.db.exec('COMMIT')
      if (changed) this.contexts.delete(reviewer)
      return { ...result, changes, blocked, duplicates, active: beliefs.localIds().size,
        pending: state.filter(r => r.state !== 'active' || r.reason)
          .map(({ opinion, grants, state, reason }) => ({ opinion, grants, state, reason })),
        ...(library && { library }) }
    } catch (error) {
      this.db.exec('ROLLBACK')
      this.invalidate()
      throw error
    }
  }

  async recall({ query, limit = 5, hops = 2, agent: scope, reading, goal, pattern }: z.infer<typeof recall>) {
    this.sync()
    const matched = pattern && this.query({ pattern, agent:scope, limit, depth:0 })
    const input = reading ?? (scope ? this.selected(scope) : undefined)
    if (reading && !scope) throw Error('reading 需要 agent')
    const catalog = this.catalog.refresh(this.graph)
    const beliefs = this.context(scope)
    const opinions = scope ? [...new Set(input)].flatMap(id => this.read(id, scope) ?? []) : []
    const scenario = scope && input?.length ? beliefs.fork(opinions) : undefined
    const target = goal && this.resolve(goal, scope)
    const verification = target && beliefs.verify(target)
    const readingVerification = target && scenario?.verify(target)
    const goalGroup = target && catalog.groups.get(key(target))
    const goalIds = target && (goal && 'ref' in goal && typeof goal.ref === 'number'
      ? [goal.ref] : goalGroup?.variants.filter(v => v.negated === target.negated).map(v => v.id) ?? [])
    const sources = goalIds && provenance(this.graph, goalIds)
    // Evidence has its own origin. A report about an antecedent must never
    // be presented as a report about the conclusion.
    const evidenceIds = new Set((verification && verification.status !== 'incomplete' ?
      [verification.positive, verification.negative] : []).flatMap(side =>
      side ? [...side.steps, ...side.supplemental, ...side.blockers] : []))
    if (verification && verification.status !== 'incomplete')
      for (const id of verification.duplicates ?? []) evidenceIds.add(id)
    for (const [id, via] of beliefs.duplicateInputs) if (evidenceIds.has(via)) evidenceIds.add(id)
    const evidence = []
    const grants = this.db.prepare(`SELECT issuer,priority,time FROM endorsements WHERE reviewer=?
      AND opinion=? AND state='active' AND issuer IS NOT NULL ORDER BY time,rowid`)
    for (const via of evidenceIds) {
      if (typeof via === 'string') {
        evidence.push({ via })
        continue
      }
      const content = this.graph.row(via).right
      const issuers = scope ? grants.all(scope, via).map(({issuer, priority, time}) => ({issuer, priority, time})) : []
      const duplicateOf = beliefs.duplicateInputs.get(via)
      evidence.push({ via, content, issuers, ...(duplicateOf !== undefined && { duplicateOf }),
        sources: provenance(this.graph, typeof content === 'number' ? [via, content] : [via]) })
    }
    const matches = (goal: Proposition) => {
      return query.includes(goal.relation.id) ||
        goal.args.some(a => a.kind === 'Entity' && query.includes(a.id)) ||
        (target?.relation.id === goal.relation.id && JSON.stringify(target.args) === JSON.stringify(goal.args))
    }
    const personal = scope ? saved(this.graph, beliefs, scope, undefined, matches, limit)
      .map(b => ({ key: b.key, goal: describe(b.goal), verification: b.verification })) : []
    const imported = [...this.libraries].filter(([, e]) => e.owner && this.accessible(e.owner, scope))
      .map(([id]) => beliefs.entry(id)).filter(b => matches(b.value))
      .slice(0, limit).map(b => ({ id: b.id, goal: describe(b.value), verification: beliefs.verify(b.value) }))
    const knowledge = beliefs.expand(query)
    const search = [query, ...knowledge.map(hint => hint.item)].join(' ')
    const senses = new Map<string, { label:string; entity:string; via:number|string }>()
    const suggest = (p: Proposition, via: number|string) => {
      if (p.negated || definition(p.relation.id).meaning !== 'disambiguates') return
      const [label, item] = p.args
      if (label.kind !== 'Entity' || item.kind !== 'Entity' || !query.includes(label.id)) return
      const k = JSON.stringify([label.id,item.id])
      if (label.id !== item.id && !senses.has(k)) senses.set(k,{label:label.id,entity:item.id,via})
    }
    for (const entry of beliefs.entries()) suggest(entry.value, entry.id)
    for (const k of catalog.senses) {
      const group = catalog.groups.get(k)!
      const variants = group.variants
      if (!variants.some(v => v.negated)) suggest(group.atom, group.id)
    }
    const hints = entityHints(this.db, query)
    const groups = catalog.candidates(search, hints)
    const { top, path, warnings = [] } = await retrieve(this.db, groups, search, limit, hops, hints, scope, beliefs.localIds())
    if (catalog.skipped) warnings.push('oversized_candidates_skipped')
    const touched = new Set([...top.map(g => g.id), ...opinions.map(e => Number(e.id))])
    for (const id of evidenceIds) if (typeof id === 'number') touched.add(id)
    if (goalGroup) touched.add(goalGroup.id)
    for (const row of matched?.records ?? []) if ('id' in row && typeof row.id === 'number') touched.add(row.id)
    const findings = scope ? this.findings(scope, beliefs, touched, warnings) : []
    const disputed = new Set<string>()
    for (const f of findings) if (f.reason !== 'duplicate') disputed.add(key(this.read(f.opinion, f.reviewer)!.value))
    if (disputed.size) warnings.push('conflict')
    const candidates = top.map(g => ({ ...structuredClone(g.candidate), verification: beliefs.verify(g.atom),
      sources: provenance(this.graph, g.variants.map(v => v.id)),
      ...(scenario && { readingVerification: scenario.verify(g.atom) }) }))
    const readings = opinions.flatMap(({id, value}) => {
      const p = this.graph.row(Number(id))
      return matches(value) ? [{ via: id, content: p.right, confidence: p.confidence }] : []
    }).slice(0, limit)
    const result = { candidates, ...(matched && { matches: matched.records, nextAfterId: matched.nextAfterId }), ...(scope && { agent: scope, readings }), ...(verification && { verification, sources }), ...(evidence.length && { evidence }), ...(readingVerification && { readingVerification }), ...(path && { path }),
      ...(senses.size && { senses: [...senses.values()].slice(0,32) }),
      ...(hints.length && { entityHints: hints.slice(0, limit).map(({ entity, excerpt }) => ({ entity, excerpt })) }),
      ...(personal.length && { personal }), ...(imported.length && { imported }),
      ...(findings.length && { findings }), ...(knowledge.length && { knowledge }), ...(warnings.length && { warnings }) }
    // Unscoped recommendations identify matching records only. They never provide proof.
    const eligible = top.filter((g, i) => !disputed.has(g.key) && (candidates[i].verification.reliable ||
      (!scope && candidates[i].verification.status === 'unknown' && (g.variants.length === 1 || g.complementary))))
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
