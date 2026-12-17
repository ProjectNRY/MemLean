import { mkdirSync, readFileSync } from 'node:fs'
import { basename, delimiter, dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { adjective, apply, bind, bindRelation, check, entity, quantify, readOpinion, relation, definition, type Pattern, type RelationPattern, type Argument,
  type Prior, type Proposition } from './index.js'
import { activeIds, authorize, describeGrant, encounter, grant, ledger, manage } from './lifecycle.js'
import { attachOriginal, provenance, recordSource, source, wikiText } from './provenance.js'
import { Relations, accepts, information } from './relations.js'
import { Beliefs, evaluate, key, mapEvidence, sharedEvidence, type Entry } from './beliefs.js'
import { choose } from './models.js'
import { clauseHints, nestClauses, type SyntaxHint } from './syntax.js'
import { cognize, review, reviewer, savedBelief } from './cognize.js'
import { isAssociation, isAttitude } from './associations.js'
import { Graph, initialize, relationFilter, type Term } from './storage.js'
import { builtInBase, builtInCommon, importModule, localProgram, programName, writeModule, type LocalProgram } from './private.js'
import { Catalog, describe } from './catalog.js'
import { entityHints, findRelations, predictionEmbeddings, retrieve } from './retrieval.js'

export type { Group } from './catalog.js'


// JSON Schema patterns cannot carry JavaScript's Unicode flag. Validate
// control characters locally so model gateways can read the tool schema.
const name = z.string().min(1).max(128).refine(s=>!/\p{Cc}/u.test(s),'名称不能含控制字符')
const fields = {
  relation: name,
  confidence: z.number().min(0).max(1).optional().describe('本层作为前提的概率，省略取 1。显式 0 保留，不按语气猜数值'),
  negated: z.boolean().optional(),
}
const recordId = z.union([z.int().positive(), z.string().regex(/^lib:[a-zA-Z0-9_-]{1,64}:[a-zA-Z0-9_-]{1,64}$/)])
const reference = z.strictObject({ ref: recordId })
const pair = <T extends z.ZodType>(t: T) => z.array(t).length(2,'args 只填 [主语,宾语] 两项，谓语单独填 relation')
  .transform(a => [a[0], a[1]] as [z.output<T>, z.output<T>])
type Ref = z.infer<typeof reference>
type TermInput = string | Ref | Inline
type Inline = z.infer<z.ZodObject<typeof fields>> & { args: [TermInput, TermInput] }
// Only the outer statement accepts agent, antecedent or source. A quotation is
// always another triple, including when it occurs in subject position.
const quoted: z.ZodType<Inline> = z.lazy(() => literal)
const literal = z.strictObject({
  ...fields, args: pair(z.union([name, reference, quoted])),
})
const target = z.union([reference, literal])
const direct = z.strictObject({
  subject: name.describe('完整被描述者，保留所属短语'),
  adjective: name.describe('性质本身，不含程度词'),
  degree: name.optional(),
})
const original = z.strictObject({name, wiki:wikiText})
const statement = literal.extend({
  source: source.optional().describe('仅有明确发言事件时给内容 P 填写。生成 (谁,说,P) 和发生在该事件的关联，勿重复包裹或推测时态'),
  original: original.optional().describe('已知原文实体名和逐字正文，直接关联根命题'),
  antecedent: target.optional().describe('仅为蕴含规则指定前件 A，生成 (A,蕴含,本句)。日期或时段请写 (完整命题,时间,时点)'),
  agent: reviewer.optional().describe('简写会额外加一层“认为”。单纯记内容、已有显式态度时省略'),
})
const trait = direct.extend({original:original.optional()})
const article = z.strictObject({ entity:name, wiki:wikiText.nullable() })

// Local names exist only within one ordered write. They are never Terms in
// Lean and cannot be used as identifiers in a later request.
const local = z.strictObject({local:name.describe('同批前面一条命题的 key')})
type BatchTerm = string | Ref | z.infer<typeof local> | BatchInline
type BatchInline = Omit<Inline,'args'> & {args:[BatchTerm,BatchTerm]}
const batchQuote: z.ZodType<BatchInline> = z.lazy(() => batchLiteral)
const batchLiteral = z.strictObject({...fields, args:pair(z.union([name,reference,local,batchQuote]))})
const itemKey = name.optional().describe('可选批内名称，供后面的 {"local":"名称"} 引用')
const batchStatement = statement.extend({
  ...batchLiteral.shape,
  antecedent:z.union([reference,local,batchLiteral]).optional().describe('仅用于蕴含规则的前件 A，生成 (A,蕴含,本句)'),
  key:itemKey,
})
const batchTrait = trait.extend({key:itemKey})
const writeItem = z.strictObject({...batchStatement.shape,...batchTrait.shape,...article.shape}).partial()
  .transform((v,ctx)=>{
    const schema = v.entity!==undefined || v.wiki!==undefined ? article :
      v.adjective!==undefined ? batchTrait : batchStatement
    const parsed = schema.safeParse(v)
    if (parsed.success) return parsed.data
    ctx.addIssue({code:'custom',message:'每项填写 relation 和 args、subject 和 adjective 或 entity 和 wiki。不要混合写法'})
    return z.NEVER
  })
type WriteItem = z.infer<typeof writeItem>
const batchOnly = (input:object) => Object.keys(input).every(k=>k==='items')
// Each MCP tool exposes one object schema. Keep a single request distinct
// from a batch, including when the single request has only optional fields.
export const remember = z.strictObject({...statement.shape,...trait.shape,...article.shape}).partial()
  .extend({items:z.array(writeItem).min(1).optional().describe('多条判断放在同一事务，按顺序写入。可混合三元组、形容词判断和 Wiki')})
  .refine(v => v.items ? batchOnly(v) : v.entity !== undefined || v.wiki !== undefined ? article.safeParse(v).success :
    v.adjective !== undefined ? trait.safeParse(v).success : statement.safeParse(v).success,
    '选择一种写法。relation 与 args、subject 与 adjective、entity 与 wiki 或单独传 items')
const draftTerm = z.union([name,reference,quoted])
const predictionFields = z.strictObject({
  subject: draftTerm.describe('被描述的完整主体，可以是实体、嵌套命题或引用'),
  object: draftTerm.optional().describe('完整宾语。形容词判断改填 adjective'),
  relation: name.optional().describe('已选谓语。省略时推荐适合两端的已有关系'),
  adjective: direct.shape.adjective.optional(), degree:direct.shape.degree,
  text: z.string().trim().min(1).max(512).optional().describe('原句，供关系推荐和可选的语法提示使用。仅给 text 可查看各分句候选，不写入'),
  agent: reviewer.optional().describe('只选择私人库，不生成态度'),
  negated: fields.negated.optional(), confidence: fields.confidence.optional(),
  limit: z.int().min(1).max(8).optional(),
})
const prediction = predictionFields.refine(v => v.adjective === undefined ? v.object !== undefined && v.degree === undefined :
  typeof v.subject === 'string' && v.object === undefined && v.relation === undefined &&
  v.negated === undefined && v.confidence === undefined, '请提供主宾两端，或单独提供主体和形容词')
const sentence = predictionFields.pick({text:true,agent:true,limit:true}).required({text:true})
const predictionRequest = z.union([prediction,sentence])
const predictionItem = predictionFields.partial({subject:true})
export const predict = predictionFields.partial()
  .extend({items:z.array(predictionItem).min(1).optional().describe('同一轮合并，每项给主宾、形容词判断或单独一句 text')})
  .refine(v=>v.items ? batchOnly(v) : predictionRequest.safeParse(v).success,
    '提供原句 text、主宾、主体与形容词，或单独传 items')
const endpoint = z.union([name, reference])
const variable = z.strictObject({ var: name.describe('要查的位置，如 Who、What、Where。变量名只用作返回值的键') })
const pattern = z.strictObject({
  relation: name, negated: z.boolean().optional(), args: pair(z.union([endpoint, variable])),
})
const lookup = z.union([pattern, pattern.extend({
  relation:variable.describe('查两端之间已记录的谓语'), args:pair(endpoint),
})])
type QueryPattern = z.infer<typeof pattern>
export const verify = z.strictObject({
  premises: z.array(z.union([recordId, savedBelief])),
  goal: target.optional(), pattern: pattern.optional(), quantifier: z.enum(['forall','exists']).optional(),
  domain: z.array(endpoint).min(1).optional(), agent: reviewer.optional(), belief: z.boolean().optional(),
})
export const recall = z.strictObject({
  query: z.string().trim().min(1).max(400),
  pattern: lookup.optional().describe('填空用 pattern。变量写成 {"var":"Who"}。只问填空时省略 goal'),
  goal: target.optional().describe('核验一条完整命题或 ref。不能包含变量'),
  relations: z.boolean().optional().describe('只查关系名、别名和用法。可搭配 agent 和 limit'),
  limit: z.int().min(1).max(8).optional(), hops: z.int().min(1).max(2).optional(),
  agent: reviewer.optional().describe('仅在需要某个主体的私人信念或假设时填写'),
  reading: z.array(z.int().positive()).max(4096).optional(),
})
const queryItem = z.strictObject({
  id: recordId.optional(), library: z.boolean().optional(), agent: reviewer.optional(),
  pattern: lookup.optional(), references: z.int().positive().optional(),
  entity: name.optional(), relation: name.optional(), depth: z.int().min(0).max(64).optional(),
  afterId: z.int().nonnegative().optional(), limit: z.int().min(1).max(32).optional(),
})
export const query = queryItem.extend({
  items:z.array(queryItem).min(1).optional().describe('批量精确查找。各项独立分页，按输入顺序返回'),
}).refine(v=>!v.items || batchOnly(v),'批量查询请将全部条件放入 items 各项中')

const slot=(a:Argument) => a.kind === 'Entity' ? 'Entity' as const : 'Proposition' as const
type Input = z.infer<typeof statement>
type Finding = NonNullable<ReturnType<typeof encounter>>
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

// Advice belongs to MemLean. The parser can only point to source spans.
// A date stays on the clause it describes, including in the subject of
// another statement. Never infer tense from an absent modifier.
function adviseClauses(book: Relations, hint?: SyntaxHint) {
  if (!hint?.syntax || hint.warning) return hint?.syntax
  const time = book.get('时间')
  return hint.syntax.map(c => {
    const value = c.timeValue ?? c.time ?? c.modifiers?.find(s=>time.suggestedValues?.includes(s))
    const result = value ? {...c, suggestedQualifiers:[{relation:time.id,value}]} : c
    if (!c.predicate || !c.subject || !c.object || c.coordinated || c.extra?.length) return result
    // Only exact declared names with the required endpoint sorts are
    // eligible for a parent. Never classify a nested clause as an entity.
    const d = book.get(c.predicate)
    const subject = c.subjectClause === undefined ? 'Entity' : 'Proposition'
    const object = c.objectClause === undefined ? 'Entity' : 'Proposition'
    if (d.source==='local') return result
    if (!accepts(d,subject,object)) return {...result,expectedArgs:[d.subject,d.object]}
    if (subject==='Entity' && object==='Entity') return result
    return {...result,suggestedRelation:d.id,usage:d.gloss}
  })
}

export class Memory {
  private readonly db: DatabaseSync
  private readonly graph: Graph
  private catalog = new Catalog()
  private dataVersion?: number
  private readonly contexts = new Map<string | undefined, Beliefs>()
  private readonly librarySenses = new Map<string, Set<string>>()
  private readonly libraries = new Map<string, { value: Proposition; prior?: Prior; owner: string; shared: boolean }>()
  private readonly books = new Map<string | undefined, Relations>()
  private readonly programs = new Map<string, LocalProgram & { version?: number }>()
  private common?: ReturnType<typeof importModule>['catalog']
  private readonly privateCatalogs = new Map<string, NonNullable<ReturnType<typeof importModule>['catalog']>>()

  constructor(path = process.env.MEMLEAN_DB || fileURLToPath(new URL('../data/memory.sqlite', import.meta.url))) {
    mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path)
    try {
      initialize(this.db)
      this.graph = new Graph(this.db)
      const register = ({owner, entries, catalog}: ReturnType<typeof importModule>, shared: boolean) => {
        if (shared) this.common = catalog
        else if (catalog) {
          const old=this.privateCatalogs.get(owner)
          this.privateCatalogs.set(owner, old ? {
            ...catalog, module:old.module + ',' + catalog.module, propositions:old.propositions+catalog.propositions,
            declarations:[...old.declarations,...catalog.declarations],
            relations:[...new Set([...old.relations,...catalog.relations])],
            entities:[...new Set([...old.entities,...catalog.entities])],
          } : catalog)
        }
        for (const { id, value, prior } of entries) {
          recordId.parse(id)
          if (this.libraries.has(id)) throw Error('重复的库编号 ' + id)
          this.libraries.set(id, { value, prior, owner, shared })
          if (!value.negated && value.relation.id === '消歧') {
            const [l,r] = value.args
            if (l.kind !== 'Entity' || r.kind !== 'Entity') continue
            const key = JSON.stringify([shared ? null : owner, l.id])
            const targets = this.librarySenses.get(key) ?? new Set<string>()
            targets.add(r.id)
            this.librarySenses.set(key, targets)
          }
        }
      }
      if (process.env.MEMLEAN_COMMONLIB !== '0') register(builtInCommon(), true)
      for (const file of process.env.MEMLEAN_IMPORTS?.split(delimiter).filter(Boolean) ?? []) {
        if (!/^Private_[0-9a-f]{24}(?:_[0-9a-f]{16}(?:_export)?)?\.lean$/.test(basename(file)))
          throw Error('私人模块缺少主体标识')
        const origin = this.db.prepare('SELECT token FROM library_origin').get()!.token
        if (readFileSync(file, 'utf8').startsWith('-- MemLean origin ' + origin + '\n'))
          throw Error('禁止把本库导出的私人快照作为自己的独立前提')
        register(importModule(file), false)
      }
      // Reject ambiguous declarations before serving any requests.
      this.relations()
      for (const owner of this.privateCatalogs.keys()) this.relations(owner)
      // A private proof may use a signature supplied by another loaded
      // module. Never silently reinterpret a compiled premise as an alias.
      const checkTerm = (book:Relations, term:Argument):void => {
        if (term.kind === 'Entity') return
        const [l,r] = term.args
        const id = book.validate(term.relation.id,slot(l),slot(r))
        if (id !== term.relation.id) throw Error('库中请使用标准关系名 ' + id)
        checkTerm(book,l)
        checkTerm(book,r)
      }
      for (const {value,owner,shared} of this.libraries.values())
        if (!shared) checkTerm(this.relations(owner),value)
    } catch (err) {
      this.db.close()
      throw err
    }
  }

  close() { this.db.close() }

  private relations(agent?: string) {
    const owner=agent && this.privateCatalogs.has(agent) ? agent : undefined
    let book=this.books.get(owner)
    if (!book) {
      book=new Relations(this.common,owner ? this.privateCatalogs.get(owner) : undefined)
      this.books.set(owner,book)
    }
    return book
  }

  private invalidate() {
    this.contexts.clear()
    this.graph.clearCache()
    this.catalog = new Catalog()
  }

  private sync() {
    const version = Number(this.db.prepare('PRAGMA data_version').get()!.data_version)
    if (version !== this.dataVersion) {
      this.invalidate()
    }
    this.dataVersion = version
  }

  private lib(id: string, agent?: string) {
    const entry = this.libraries.get(id)
    if (!entry || (!entry.shared && entry.owner !== agent)) throw Error('库未加载或主体不匹配 ' + id)
    return entry
  }

  private resolve(arg: Input | Ref, agent?: string): Proposition {
    if ('ref' in arg) return typeof arg.ref === 'string'
      ? this.lib(arg.ref, agent).value : this.graph.get(arg.ref)
    const term = (v: Input['args'][number]) => typeof v === 'string' ? entity(v) : this.resolve(v, agent)
    const a=term(arg.args[0]), b=term(arg.args[1])
    return apply(relation(this.relations(agent).validate(arg.relation,slot(a),slot(b))), [a,b], arg.confidence, arg.negated)
  }

  private template(input: QueryPattern, agent?: string) {
    const q = pattern.parse(input)
    const vars = new Set(q.args.flatMap(v => typeof v === 'object' && 'var' in v ? [v.var] : []))
    if (vars.size !== 1) throw Error('查询需要一个变量名，可在两端重复使用')
    // Check known endpoints before the SQL filter. An impossible query is
    // different from a well-formed query with no witnesses.
    const d = this.relations(agent).get(q.relation)
    const [left, right] = q.args
    const sort = (v: QueryPattern['args'][number]) =>
      typeof v === 'string' ? 'Entity' : 'ref' in v ? 'Proposition' : undefined
    const l = sort(left), r = sort(right)
    const shared = !l && !r && d.subject !== 'Either' ? d.subject : undefined
    const predicate = this.relations(agent).validate(q.relation, l ?? d.subject, r ?? shared ?? d.object)
    const term = (v: QueryPattern['args'][number]) =>
      typeof v === 'string' ? entity(v) : 'ref' in v ? this.resolve(v, agent) : null
    const wire: Pattern = { relation:predicate, negated:!!q.negated, args:[term(left), term(right)] }
    return { name: [...vars][0], wire }
  }

  private lookupTemplate(q: z.infer<typeof lookup>, agent?: string) {
    if (typeof q.relation === 'string') return this.template({...q,relation:q.relation},agent)
    const term = (value: unknown) => {
      const t = endpoint.parse(value)
      return typeof t === 'string' ? entity(t) : this.resolve(t,agent)
    }
    const wire: RelationPattern = {relation:null,negated:!!q.negated,args:[term(q.args[0]),term(q.args[1])]}
    return {name:q.relation.var,wire}
  }

  private opinionContent(id: number, agent: string) {
    // Filter by the root before touching any potentially large foreign quotation.
    const p = this.graph.row(id)
    if (p.negated || p.left !== agent || !isAttitude(p.relation) || typeof p.right !== 'number') return
    return p.right
  }

  private read(id: number, agent: string): Entry | undefined {
    if (this.opinionContent(id, agent) === undefined) return
    const opinion = this.graph.get(id)
    const value = readOpinion(agent, opinion)
    if (value) return { id, value }
  }

  // Review one side of a finding without opening a review or expanding its
  // proof. A source for the quoted content need not attest to the attitude.
  private opinionReview(id: number, agent: string) {
    const content = this.opinionContent(id, agent)
    if (content === undefined) return
    const row = ledger(this.graph, agent, id).get(id)
    return { reviewer:agent, state:row?.state ?? null, reason:row?.reason ?? null, grants:row?.grants ?? [],
      sources:provenance(this.graph, [id]), content, contentSources:provenance(this.graph, [content]) }
  }

  private selected(agent: string): number[] {
    return this.db.prepare('SELECT proposition_id FROM review_inputs WHERE reviewer = ? ORDER BY proposition_id')
      .all(agent).map(r => Number(r.proposition_id))
  }

  private librariesFor(agent?: string) {
    const beliefs = new Beliefs()
    for (const [id, entry] of this.libraries) {
      if (entry.shared || entry.owner === agent) beliefs.add(id, entry.value, entry.prior)
    }
    return beliefs
  }

  private program(agent: string, base?: Beliefs) {
    const cached = this.programs.get(agent)
    if (cached && cached.version === this.dataVersion) return cached
    // A different connection may have only added SQL memories. Reconcile
    // the active IDs before reusing any part of the previous publication.
    const rows = activeIds(this.graph, agent).map(id => {
      const entry = this.read(id, agent)
      if (!entry) throw Error('失效的私人前提 #' + id)
      return entry
    })
    if (!rows.length && !this.db.prepare('SELECT 1 FROM proofs WHERE reviewer=? AND reason IS NULL LIMIT 1').get(agent)) {
      this.programs.delete(agent)
      return
    }
    const program = localProgram(this.graph, agent, rows, base ?? this.librariesFor(agent), cached)
    this.programs.set(agent, { ...program, version:this.dataVersion })
    return program
  }

  private context(agent?: string) {
    const cached = this.contexts.get(agent)
    if (cached) return cached
    const base = this.librariesFor(agent)
    const program = agent && this.program(agent,base)
    const current = program ? base.withActive(program.inputs) : base
    if (program) current.install(program.proofs.values())
    if (!agent || program) this.contexts.set(agent, current)
    return current
  }

  private findings(agent: string, beliefs: Beliefs, touched: Iterable<number>, warnings: string[]) {
    if (beliefs.empty) return []
    const contents = new Map<number, string>()
    for (const id of touched) {
      const p = this.graph.row(id)
      contents.set(id, p.relation)
      if (p.left === agent && typeof p.right === 'number' && isAttitude(p.relation) && !contents.has(p.right))
        contents.set(p.right, this.graph.row(p.right).relation)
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
    for (const ref of selection) {
      if (typeof ref === 'object') {
        if (!belief) throw Error('引用私人信念需要 belief:true')
        const current = this.program(ref.reviewer)?.proofs.get(ref.key)
        if (!current) throw Error('信念不存在或依据已变，请重新审查')
        rows.set(current.entry.id, current.entry)
      } else if (typeof ref === 'string') {
        rows.set(ref, {id:ref, ...this.lib(ref, scope)})
      } else if (scope) {
        const row = this.read(ref, scope)
        if (row) rows.set(ref, row)
      } else {
        const value = this.graph.get(ref)
        rows.set(ref, { id: ref, value })
      }
    }
    const refine = (answer: ReturnType<typeof evaluate>, goal: Proposition) => {
      if (!scope || rows.size < 2 || !(answer.positive?.distribution || answer.negative?.distribution))
        return answer
      const evidence = sharedEvidence(rows, id => this.context(scope).entry(id))
      if (!evidence) return answer
      const joint = evaluate(evidence, goal)
      // Reopening a certificate must not introduce an unselected assertion.
      return joint.status === answer.status ? joint : answer
    }
    if (pattern || quantifier || domain) {
      if (goal || !pattern || !quantifier || !domain) throw Error('量化查询使用 pattern、quantifier 和 domain，省略 goal')
      const { name, wire } = this.template(pattern, scope)
      const values = [...rows.values()]
      const terms = domain.map(t => typeof t === 'string' ? entity(t) : this.resolve(t, scope))
      const { instances, ...summary } = quantify(values.map(v => v.value), values.map(v => v.prior), wire, quantifier, terms)
      return { ...summary, quantifier, instances: instances.map((v, i) =>
        ({ binding: { [name]: domain[i] }, ...refine(mapEvidence(values, v),
          apply(relation(wire.relation), [wire.args[0] ?? terms[i], wire.args[1] ?? terms[i]], 1, wire.negated)) })) }
    }
    if (!goal) throw Error('缺少目标命题')
    const target = this.resolve(goal, scope)
    if (belief || scope) return refine(evaluate([...rows.values()], target), target)
    const ids = [...rows.keys()]
    const { positive, negative, duplicates, association, ...summary } = check([...rows.values()].map(r => r.value), target)
    const map = (indices: readonly number[] | null) => indices?.map(i => ids[i]) ?? null
    return {
      ...summary, positive: map(positive), negative: map(negative),
      ...(duplicates && { duplicates: map(duplicates) }),
      ...(association && { association: map(association) }),
    }
  }

  // Read outgoing sense edges one level at a time. A label remains usable
  // even if it is itself an alternative under another label.
  private senses(label: string, agent?: string) {
    const names = new Set(this.librarySenses.get(JSON.stringify([null,label])))
    if (agent) for (const name of this.librarySenses.get(JSON.stringify([agent,label])) ?? []) names.add(name)
    const rel = relationFilter('消歧')
    const rows = this.db.prepare(`SELECT e.name FROM propositions p JOIN entities e ON e.id=p.object_entity
      WHERE p.subject_entity=(SELECT id FROM entities WHERE name=?) AND p.relation_id ${rel.sql}
      GROUP BY p.object_entity HAVING max(p.negated)=0 ORDER BY min(p.id)`)
    for (const row of rows.iterate(label,...rel.names)) names.add(String(row.name))
    names.delete(label)
    return Array.from(names)
  }

  private syntaxRequest(v: z.infer<typeof predictionRequest>) {
    if (!v.text || 'subject' in v) return {text:v.text ?? ''}
    const book=this.relations(v.agent)
    return {text:v.text, expectsClause:(word:string, side:'subject'|'object')=>book.get(word)[side]==='Proposition'}
  }

  /** No writes, including findings, cache entries and entity allocations. */
  predict(input: {items:z.input<typeof predictionItem>[]}): ReturnType<Memory['predictMany']>
  predict(input: z.input<typeof predictionRequest>): ReturnType<Memory['predictItem']>
  predict(input: z.input<typeof predict>): ReturnType<Memory['predictItem']> | ReturnType<Memory['predictMany']>
  async predict(input: z.input<typeof predict>) {
    this.sync()
    const v=predict.parse(input)
    if (v.items) return this.predictMany(v.items)
    const item = predictionRequest.parse(v)
    const [hint] = await clauseHints([this.syntaxRequest(item)])
    return this.predictItem(item, hint, predictionEmbeddings())
  }

  protected async predictMany(items: z.infer<typeof predictionItem>[]) {
    const encode = predictionEmbeddings()
    const results = []
    // Bound concurrent model work without imposing a limit on input length.
    for (let i=0; i<items.length; i+=8) {
      const batch = items.slice(i,i+8).map(v=>predictionRequest.safeParse(v))
      const hints = await clauseHints(batch.map(r=>r.success ? this.syntaxRequest(r.data) : {text:''}))
      const group=await Promise.allSettled(batch.map(async (parsed,i)=>{
        if (!parsed.success) throw Error(parsed.error.issues[0].message)
        const v = parsed.data
        return this.predictItem(v,hints[i],encode)
      }))
      for (const row of group) {
        if (row.status==='rejected') {
          results.push({status:'invalid' as const,stored:false as const,error:message(row.reason)})
          continue
        }
        // Avoid repeating five full declarations for every selected predicate.
        if (!('candidates' in row.value)) { results.push(row.value); continue }
        const {candidates,...result}=row.value
        results.push(candidates && result.status!=='suggested' ? {...result,candidates} : result)
      }
    }
    return {results}
  }

  protected async predictItem(v: z.infer<typeof predictionRequest>, hint: SyntaxHint | undefined,
    encode: ReturnType<typeof predictionEmbeddings>) {
    const syntax = adviseClauses(this.relations(v.agent), hint)
    if ('subject' in v) {
      const result = await this.predictOne(v,encode)
      if (hint?.warning) result.warnings.push(hint.warning)
      if (!syntax) return result
      // Avoid comparing an inner draft against an outer speaker.
      const only = syntax.length === 1 && syntax[0]
      if (only) {
        if (only.subject && typeof v.subject === 'string' && only.subject !== v.subject)
          result.warnings.push('syntax_subject_mismatch')
        if (only.object && typeof v.object === 'string' && only.object !== v.object)
          result.warnings.push('syntax_object_mismatch')
      }
      return { ...result, syntax:nestClauses(syntax) }
    }

    const base = {status:'needs_review' as const,stored:false as const}
    if (!syntax) return {...base, warnings:[hint?.warning ?? 'syntax_disabled'],
      reason:'请手动给出完整 subject 和 object，或 subject 和 adjective。'}
    const warnings = new Set<string>()
    if (hint?.warning) warnings.add(hint.warning)
    // A clause may only be quoted, requested or hypothetical. Offer a
    // relation for its endpoints, never a write-ready assertion per verb.
    const clauses = []
    for (const [index,c] of syntax.entries()) {
      if ('expectedArgs' in c) warnings.add('syntax_endpoint_type_mismatch')
      if (hint?.warning || 'expectedArgs' in c || !c.subject || !c.object || c.subjectClause !== undefined ||
          c.objectClause !== undefined || c.coordinated || c.extra?.length) {
        clauses.push(c)
        continue
      }
      const pair = prediction.safeParse({subject:c.subject,object:c.object,text:hint?.contexts?.get(index) ?? v.text,
        limit:v.limit,agent:v.agent})
      if (!pair.success) { clauses.push(c); continue }
      try {
        const advice = await this.predictOne(pair.data,encode)
        for (const w of advice.warnings) warnings.add(w)
        const suggestion = advice.status === 'suggested' && 'predicate' in advice ? advice.predicate : undefined
        clauses.push({...c, suggestedRelation:suggestion?.relation, suggestions:suggestion?.suggestions,
          senses:advice.senses, candidates:suggestion || !('candidates' in advice) ? undefined : advice.candidates?.map(p=>p.relation)})
      } catch {
        warnings.add('relation_unavailable')
        clauses.push(c)
      }
    }
    return {...base, syntax:nestClauses(clauses), warnings:[...warnings]}
  }

  protected async predictOne(v: z.infer<typeof prediction>, encode?: ReturnType<typeof predictionEmbeddings>) {
    const book=this.relations(v.agent)
    const labels=new Set<string>()
    const visit=(arg: Argument): void => {
      if (arg.kind === 'Entity') labels.add(arg.id)
      else arg.args.forEach(visit)
    }
    const term=(value: TermInput) => typeof value === 'string' ? entity(value) : this.resolve(value,v.agent)
    const left=term(v.subject), right=term(v.object ?? v.adjective!)
    visit(left)
    visit(right)
    const senses=Array.from(labels,label=>({ label, choices:this.senses(label,v.agent) })).filter(s=>s.choices.length)
    const warnings:string[]=[]
    const preview = (value: Proposition) => {
      const existing = this.graph.inspect(value)
      warnings.push(...existing.warnings)
      const verification = this.context(v.agent).verify(value)
      return { draft:describe(value), ...(existing.id && {existingId:existing.id}), verification }
    }
    const base={stored:false as const,warnings,...(senses.length && {senses})}
    if (v.adjective) {
      const value=adjective(v.subject as string,v.adjective,v.degree)
      return {...base, status:senses.length ? 'needs_review':'ready',
        predicate:information(book.get(value.relation.id)), ...preview(value)}
    }
    const fill=(id:string) => apply(relation(book.validate(id,slot(left),slot(right))),[left,right],
      v.confidence,v.negated)
    const ends={left:slot(left),right:slot(right),
      subject:left.kind==='Entity' ? left.id : undefined, object:right.kind==='Entity' ? right.id : undefined}
    if (v.relation) {
      const d=book.get(v.relation)
      const isNew=d.source === 'local' && !this.db.prepare('SELECT 1 FROM relations WHERE id=?').get(d.id)
      const value=fill(d.id)
      const alternatives=isNew && v.text ? await findRelations(this.db,v.text,v.limit ?? 5,book,ends,encode) : undefined
      warnings.push(...(alternatives?.warnings ?? []))
      return {...base, status:senses.length ? 'needs_review':isNew ? 'new':'ready',
        ...(alternatives && {candidates:alternatives.relations, reason:'新关系。请先核对已有关系能否表达原意。'}),
        predicate:information(d), ...preview(value)}
    }
    const query=v.text ?? [ends.subject,ends.object].filter(Boolean).join(' ')
    const found=await findRelations(this.db,query,v.limit ?? 5,book,ends,encode)
    warnings.push(...(found.warnings ?? []))
    const candidates=found.relations
    let selected:number|null=null
    if (!senses.length && candidates.length && v.text && process.env.MEMLEAN_DECISION_URL) {
      try {
        selected=await choose(v.text,candidates.map(c=>JSON.stringify({
          relation:c.relation, args:[v.subject,v.object], negated:v.negated, usage:c.usage,
        })), 'relation')
      } catch { warnings.push('decision_unavailable') }
    }
    if (selected===null) return {...base, status:'needs_review',candidates,args:[v.subject,v.object],
      reason:senses.length ? '先核对完整实体及义项' : '核对候选和原句。新动作可直接用动作词作 relation，args 只放主语和宾语。'}
    const predicate=candidates[selected]
    return {...base, status:'suggested',candidates,predicate,...preview(fill(predicate.relation))}
  }

  remember(input: z.infer<typeof trait>): ReturnType<Graph['put']> & {originalLink?:number}
  remember(input: Input): ReturnType<Graph['put']> & Partial<ReturnType<typeof recordSource>> &
    { findings?:Finding[]; normalizedRelations?: { from: string; to: string }[]; originalLink?:number }
  remember(input: z.infer<typeof article>): ReturnType<Graph['setWiki']>
  remember(input: {items:WriteItem[]}): {results:ReturnType<Memory['write']>[]}
  remember(input: z.infer<typeof remember>): ReturnType<Memory['write']> | {results:ReturnType<Memory['write']>[]}
  remember(input: z.infer<typeof remember>) {
    const request = remember.parse(input)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.sync()
      const locals = new Map<string,number>()
      const result = this.graph.recording(() => request.items ? {results:request.items.map((item,index) => {
        try {
          return this.write(item,locals)
        } catch (error) {
          throw Error(`items[${index}] 写入失败，已回滚整批。 ${message(error)}`,{cause:error})
        }
      })} : this.write(writeItem.parse(request),locals))
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      this.invalidate()
      throw error
    }
  }

  protected write(item: WriteItem, locals: Map<string,number>) {
    if ('entity' in item) return this.graph.setWiki(item.entity,item.wiki)
    if (item.key && locals.has(item.key)) throw Error('批内名称重复 ' + item.key)
    const parsed = 'adjective' in item
      ? {...literal.parse(describe(adjective(item.subject,item.adjective,item.degree))),original:item.original}
      : item
    const result = this.store(parsed,locals)
    if (item.key) locals.set(item.key,result.id)
    return {...result,...(item.key && {key:item.key})}
  }

  private store(parsed: Extract<WriteItem,{relation:string}>, locals: Map<string,number>) {
    const renamed = new Map<string, string>()
    const standard = (name: string, left:Term, right:Term) => {
      const id = this.relations(parsed.agent).validate(name,typeof left === 'string' ? 'Entity':'Proposition',
        typeof right === 'string' ? 'Entity':'Proposition')
      if (id !== name) renamed.set(name, id)
      return id
    }
    // Insert directly from IDs, without walking or serializing a referenced subtree.
    const put = (v: Exclude<BatchTerm,string>): number => {
      if ('local' in v) {
        const id = locals.get(v.local)
        if (id === undefined) throw Error('找不到同批前置命题 ' + v.local)
        return id
      }
      if ('ref' in v) return typeof v.ref === 'number'
        ? this.graph.row(v.ref).id : this.graph.intern(this.lib(v.ref, parsed.agent).value)
      const [l, r] = v.args.map(t => typeof t === 'string' ? t : put(t))
      return this.graph.put(l, standard(v.relation,l,r), r, v.negated, v.confidence, 'nested').id
    }
    let [l, r]: Term[] = parsed.args.map(t => typeof t === 'string' ? t : put(t))
    let predicate = standard(parsed.relation,l,r), sign = parsed.negated, c = parsed.confidence ?? 1
    if (parsed.antecedent) {
      const left = put(parsed.antecedent)
      r = this.graph.put(l, predicate, r, sign, 1, 'nested').id
      l = left
      predicate = '蕴含'
      sign = false
    }
    if (parsed.agent) {
      const rule = !sign && ['implies','requires'].includes(definition(predicate).meaning)
      // A rule carries its conditional probability. Otherwise c belongs
      // to the outer opinion, with the quoted content at unit weight.
      r = this.graph.put(l, predicate, r, sign, rule ? c : 1, 'nested').id
      l = parsed.agent
      predicate = '认为'
      sign = false
      if (rule) c = 1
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
    const { original } = parsed
    const originalLink = original && attachOriginal(this.graph, result.id, original.name, original.wiki)
    return { ...result, ...origin, ...(originalLink && { originalLink }), ...(findings.length && { findings }),
      ...(renamed.size && { normalizedRelations: Array.from(renamed, ([from, to]) => ({ from, to })) }) }
  }

  query(input: {items:z.infer<typeof queryItem>[]}): {results:(ReturnType<Memory['queryOne']>|{error:string})[]}
  query(input: z.infer<typeof queryItem> & {items?:never}): ReturnType<Memory['queryOne']>
  query(input: z.infer<typeof query>): ReturnType<Memory['queryOne']> | {results:(ReturnType<Memory['queryOne']>|{error:string})[]}
  query(input: z.infer<typeof query>) {
    const request = query.parse(input)
    this.sync()
    if (!request.items) return this.queryOne(request)
    return {results:request.items.map(item=>{
      try { return this.queryOne(item) }
      catch (error) { return {error:message(error)} }
    })}
  }

  protected queryOne({ id, library, entity, relation, references, agent, pattern, depth = 6, afterId = 0, limit = 12 }: z.infer<typeof queryItem>) {
    if (relation !== undefined) relation = this.relations(agent).get(relation).id
    const template = pattern && this.lookupTemplate(pattern, agent)
    const match = (p: Proposition) => {
      if (!template) return {}
      if (template.wire.relation === null) {
        const r = bindRelation(template.wire,p)
        return r === null ? null : {binding:{[template.name]:r}}
      }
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
        const ref = typeof item.id === 'number' ? { id:item.id, via:item.id, kind:'input', owner:agent } :
          { id:item.id, owner:this.lib(item.id, agent).owner, ...(item.prior && {bounds:item.prior.map(Number)}) }
        rows.push({ ref, value:item.value })
      }
      if (agent && id === undefined) {
        for (const proof of this.programs.get(agent)?.proofs.values() ?? []) {
          const path = proof.verification.positive!
          rows.push({
            ref:{ kind:'proof', owner:agent, reviewer:agent, key:proof.key, evidence:[...proof.sources], bounds:[...path.bounds] },
            value:proof.entry.value,
          })
        }
      }
      const matches = rows.flatMap(({ ref, value }) => {
        if (relation && value.relation.id !== relation) return []
        if (template?.wire.relation && value.relation.id !== template.wire.relation) return []
        if (entity && !value.args.some(a => a.kind === 'Entity' && a.id === entity)) return []
        const binding = match(value)
        return binding ? [{ ...ref, ...describe(value), ...binding }] : []
      })
      const end = afterId + limit
      const imported = library && !afterId && agent && this.privateCatalogs.get(agent)
      return { records: matches.slice(afterId, end), nextAfterId: matches.length > end ? end : null,
        ...(library && !afterId && { base:builtInBase().catalog }),
        ...(library && this.common && !afterId && { common:structuredClone(this.common) }),
        ...(imported && { imported:structuredClone(imported) }) }
    }
    const conditions = ['id > ?']
    const values: (number | string)[] = [afterId]
    if (id !== undefined) { conditions.push('id = ?'); values.push(id) }
    const byRelation = (name: string) => {
      const { sql, names } = relationFilter(name)
      conditions.push('relation_id ' + sql)
      values.push(...names)
    }
    if (relation !== undefined) byRelation(relation)
    const either = (slot:'prop'|'entity', ref:number) => {
      conditions.push(`id IN (SELECT id FROM propositions WHERE subject_${slot}=? AND id>?
        UNION ALL SELECT id FROM propositions WHERE object_${slot}=? AND id>?)`)
      values.push(ref, afterId, ref, afterId)
    }
    if (references !== undefined) either('prop', references)
    if (entity !== undefined) either('entity', Number(this.db.prepare('SELECT id FROM entities WHERE name=?').get(entity)?.id ?? 0))
    if (template) {
      if (template.wire.relation !== null) byRelation(template.wire.relation)
      conditions.push('negated = ?')
      values.push(Number(template.wire.negated))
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
      const review = id !== undefined && agent ? this.opinionReview(current, agent) : undefined
      records.push({ ...this.graph.expand(current, depth), ...binding, ...(review && {review}) })
    }
    if (entity === undefined) return { records, nextAfterId }
    const info = this.graph.entityInfo(entity)
    const senses = this.senses(entity, agent)
    // Synthesize the navigation section on read. Stored Wiki text, especially
    // a verbatim source, must never be rewritten when another sense appears.
    const entityInfo = senses.length ? { name:entity, wiki:info?.wiki ?? '可指 ' + senses.join('、'), senses } : info
    return { entityInfo, records, nextAfterId }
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
      // Only a deliberate rebuild can recover a missing local program from
      // its original SQL opinions. Normal reviews use compiled prior values.
      const existing = new Map((input.exportLibrary ? [] : this.program(reviewer)?.inputs ?? []).map(e => [e.id, e]))
      const { beliefs, ordinary, changes, blocked, duplicates } = manage(graph, reviewer,
        this.librariesFor(reviewer), id => existing.get(id) ?? this.read(id, reviewer),
        input.include ?? [], !!input.resolve, input.repair)
      if (duplicates.some(d => d.removed)) this.invalidate()
      const groups = [...this.catalog.refresh(this.graph).groups.values()].filter(g => !isAssociation(g))
      const changed = changes.some(r => r.state === 'active' || r.state === 'spilled')
      const result = graph.recording(() => review(graph, groups, input, beliefs, describe, ordinary, changed))
      const publish = input.exportLibrary || input.exportInputs || input.adopt?.length || changed ||
        result.proofChanges.length || result.adopted
      const published = publish ? writeModule(graph, beliefs, reviewer, input.exportInputs, this.programs.get(reviewer)) : undefined
      const state = [...ledger(graph, reviewer).values()]
      this.db.exec('COMMIT')
      if (published) {
        this.contexts.delete(reviewer)
        this.programs.set(reviewer, { ...published.program, version:this.dataVersion })
      }
      return { ...result, changes, blocked, duplicates, active: beliefs.localIds().size,
        pending: state.filter(r => r.state !== 'active' || r.reason)
          .map(({ opinion, grants, state, reason }) => ({ opinion, grants, state, reason })),
        ...(published && { library:published.library }) }
    } catch (error) {
      this.db.exec('ROLLBACK')
      this.invalidate()
      throw error
    }
  }

  recall(input: z.infer<typeof recall> & { relations: true }): ReturnType<typeof findRelations>
  recall(input: z.infer<typeof recall> & { relations?: false }): ReturnType<Memory['recallMemory']>
  recall(input: z.infer<typeof recall>): ReturnType<typeof findRelations> | ReturnType<Memory['recallMemory']>
  async recall(input: z.infer<typeof recall>) {
    if (input.relations) {
      if (Object.keys(input).some(k => !['query','limit','relations','agent'].includes(k)))
        throw TypeError('查关系只需要 query、relations 和可选的 limit、agent')
      return findRelations(this.db, input.query, input.limit ?? 3, this.relations(input.agent))
    }
    return this.recallMemory(input)
  }

  protected async recallMemory({ query, limit = 5, hops = 2, agent: scope, reading, goal, pattern }: z.infer<typeof recall>) {
    this.sync()
    const matched = pattern && this.query({ pattern, agent:scope, limit, depth:0 })
    // A quoted SQL row can differ from the owner's signed premises.
    // Keep bindings and pagination independent for the two sources.
    const priorMatches = pattern && this.query({ pattern, agent:scope, limit, library:true })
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
    const grants = this.db.prepare(`SELECT issuer,priority,time,forced FROM endorsements WHERE reviewer=?
      AND opinion=? AND state='active' AND issuer IS NOT NULL ORDER BY time,rowid`)
    for (const via of evidenceIds) {
      if (typeof via === 'string') {
        evidence.push({ via, owner:this.lib(via, scope).owner })
        continue
      }
      const content = this.graph.row(via).right
      const issuers = scope ? grants.all(scope, via).map(describeGrant) : []
      const duplicateOf = beliefs.duplicateInputs.get(via)
      evidence.push({ via, content, issuers, owner:scope, program:scope && programName(this.graph, scope), ...(duplicateOf !== undefined && { duplicateOf }),
        sources: provenance(this.graph, typeof content === 'number' ? [via, content] : [via]) })
    }
    const matches = (goal: Proposition) => {
      return query.includes(goal.relation.id) ||
        goal.args.some(a => a.kind === 'Entity' && query.includes(a.id)) ||
        (target?.relation.id === goal.relation.id && JSON.stringify(target.args) === JSON.stringify(goal.args))
    }
    const personal = []
    if (scope) for (const b of this.programs.get(scope)?.proofs.values() ?? []) {
      if (!matches(b.goal)) continue
      personal.push({ key: b.key, goal: describe(b.goal), verification: structuredClone(b.verification) })
      if (personal.length >= limit) break
    }
    const imported = [...this.libraries].filter(([, e]) => !e.shared && e.owner === scope)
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
    const requested = target?.relation.id ?? (typeof pattern?.relation==='string' ? pattern.relation : undefined)
    const declared = requested && this.relations(scope).get(requested)
    const result = { candidates,
      ...(declared && (declared.suggestions?.length || declared.related?.length) && { predicate:information(declared) }),
      ...(matched && { matches: matched.records, nextAfterId: matched.nextAfterId }),
      ...(priorMatches && { libraryMatches: priorMatches.records, nextLibraryAfterId: priorMatches.nextAfterId }),
      ...(scope && { agent: scope, readings }), ...(verification && { verification, sources }),
      ...(evidence.length && { evidence }), ...(readingVerification && { readingVerification }), ...(path && { path }),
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
