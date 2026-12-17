import { fileURLToPath } from 'node:url'
import { isMainThread } from 'node:worker_threads'
import koffi from 'koffi'

export type Entity = { readonly kind: 'Entity'; readonly id: string }
export type Relation = { readonly kind: 'Relation'; readonly id: string }
export type Argument = Entity | Proposition

export type Pair = readonly [Argument, Argument]
export type Proposition = {
  readonly kind: 'Apply'
  readonly relation: Relation
  readonly args: Pair
  readonly negated: boolean
  readonly confidence: number
}

export type Slot = 'Entity' | 'Proposition' | 'Either'
export type Definition = {
  id: string; aliases: readonly string[]; subject: Slot; object: Slot
  objectCategory?: string; meaning: string; gloss: string
  qualifier?: 'scope' | 'time' | 'detail'
  suggestedValues?: readonly string[]
}
const definitions = new Map<string, Readonly<Definition>>()
let entries: readonly Readonly<Definition>[] | undefined

function cacheDefinition(d: Definition) {
  const known = definitions.get(d.id)
  if (known) return known
  Object.freeze(d.aliases)
  if (d.suggestedValues) Object.freeze(d.suggestedValues)
  definitions.set(d.id, Object.freeze(d))
  for (const alias of d.aliases) definitions.set(alias, d)
  return d
}

/** Discovery and validation use the same names and aliases from Lean. */
export function vocabulary() {
  return entries ??= Object.freeze(invoke<Definition[]>(encode({ vocabulary: true })).map(cacheDefinition))
}

export type Suggestion = { relation: string; prompt: string }
export type Declaration = Definition & { suggestions: Suggestion[]; related: string[] }

export type LibraryData = {
  declarations?: Declaration[]
  owner: string
  entities?: string[]
  relations?: string[]
  entries: { key: string; value: Proposition; prior?: Prior }[]
}

export function baseLibrary() {
  return invoke<LibraryData>(encode({ base: true }))
}

/** Read the same CommonLib that was compiled with this native bridge. */
export function commonLibrary() {
  return invoke<LibraryData>(encode({ common: true }))
}

/** The caller supplies the complete subject and trait. Lean constructs the two layers. */
export function adjective(subject: string, adjective: string, degree?: string) {
  return canonical(invoke<Proposition>(encode({subject:identifier(subject), adjective:identifier(adjective),
    degree:degree === undefined ? undefined : identifier(degree)})))
}

export function definition(id: string) {
  return definitions.get(id) ?? cacheDefinition(invoke<Definition>(encode({ definition: identifier(id) })))
}

export function validate(id: string, left: Slot, right: Slot) {
  const d = definition(id)
  if ((d.subject !== 'Either' && d.subject !== left) || (d.object !== 'Either' && d.object !== right))
    throw TypeError(id + ' 需要 (' + d.subject + ', ' + d.object + ')')
  return d.id
}

function identifier(id: string): string {
  if (!id.trim() || !id.isWellFormed()) throw new TypeError('Expected a nonempty Unicode identifier')
  return id
}

export function entity(id: string): Entity {
  return Object.freeze({ kind: 'Entity', id: identifier(id) })
}

export function relation(id: string): Relation {
  return Object.freeze({ kind: 'Relation', id: definition(id).id })
}

export function apply(predicate: Relation, args: Pair, confidence = 1, negated = false): Proposition {
  if (predicate.kind !== 'Relation' || args.length !== 2 ||
      args.some(a => a.kind !== 'Entity' && a.kind !== 'Apply')) throw TypeError('需要主谓宾三元组')
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1)
    throw new RangeError('Confidence must be between 0 and 1')
  const name = validate(predicate.id, args[0].kind === 'Entity' ? 'Entity' : 'Proposition',
    args[1].kind === 'Entity' ? 'Entity' : 'Proposition')
  const atom = { kind: 'Apply' as const, relation: name === predicate.id ? predicate : relation(name),
    args: Object.freeze([args[0], args[1]] as const), negated, confidence }
  return Object.freeze(atom)
}

export function canonical(p: Proposition): Proposition {
  const term = (a: Argument): Argument => a.kind === 'Entity' ? entity(a.id) : canonical(a)
  return apply(relation(p.relation.id), [term(p.args[0]), term(p.args[1])], p.confidence, p.negated)
}

export function not(p: Proposition): Proposition {
  return Object.freeze({ ...p, negated: !p.negated })
}

export function and(left: Proposition, right: Proposition) {
  return apply(relation('且'), [left, right])
}

export function or(left: Proposition, right: Proposition) {
  return apply(relation('或'), [left, right])
}

export function implies(left: Proposition, right: Proposition, confidence?: number) {
  return apply(relation('蕴含'), [left, right], confidence)
}

export function equivalent(left: Proposition, right: Proposition) {
  return apply(relation('等价'), [left, right])
}

export type Pattern = { relation: string; args: [Argument | null, Argument | null]; negated: boolean }
export type RelationPattern = { relation: null; args: [Argument, Argument]; negated: boolean }

export function bindRelation(pattern: RelationPattern, record: Proposition): string | null {
  return invoke<string | null>(encode({ match: pattern, record }))
}

export function bind(pattern: Pattern, record: Proposition): Argument | null {
  return invoke<Argument | null>(encode({ match: pattern, record }))
}

export function quantify(premises: Proposition[], priors: (Prior | undefined)[], pattern: Pattern,
  quantifier: 'forall' | 'exists', domain: Argument[]) {
  type Summary = SearchStatus & { reliable?: false }
  type Batch = Summary & { instances: Assessment[] }
  const instances: Assessment[] = []
  const batchStatuses: Answer['status'][] = []
  let cutoff: Summary | undefined

  // The wire budget counts expanded subtrees, so split by actual encoded
  // size. Never drop an item, split the premises, or retry a failed proof.
  function visit(terms: Argument[]): void {
    let input: string
    try {
      input = encode({ premises, priors, pattern, quantifier, domain: terms })
    } catch (error) {
      if (!(error instanceof RequestTooLarge) || terms.length < 2) throw error
      const mid = Math.floor(terms.length / 2)
      visit(terms.slice(0, mid))
      visit(terms.slice(mid))
      return
    }
    const { instances: batchInstances, ...batch } = invoke<Batch>(input)
    if (batch.status === 'incomplete') cutoff = batch
    batchStatuses.push(batch.status)
    instances.push(...batchInstances)
  }

  visit(domain)
  const status = batchStatuses.length === 1 ? batchStatuses[0]
    : invoke<Answer['status']>(encode({ quantifier, batchStatuses }))
  return { ...cutoff, status, instances }
}

interface SearchStatus {
  readonly status: 'supported' | 'refuted' | 'conflict' | 'unknown' | 'incomplete'
  readonly reason?: 'inference_limit'
  readonly maxInferenceSteps?: number
}

export interface Answer extends SearchStatus {
  readonly inferenceSteps?: { positive: number | null; negative: number | null }
  readonly reliable?: false
  /** Redundant estimates of the same probability, never additional votes. */
  readonly duplicates?: readonly number[]
  /** Zero-based premise indices for the goal, or null if no proof was found. */
  readonly positive: readonly number[] | null
  /** Independently derived evidence for the explicit negation of the goal. */
  readonly negative: readonly number[] | null
  /** Proof of the exact assertion eligible for retrieval, including any reviewer. */
  readonly association?: readonly number[]
}

type NativeCheck = (input: string, output: Buffer, capacity: number) => number
let nativeCheck: NativeCheck | undefined

function loadCheck(): NativeCheck {
  if (!isMainThread) throw new Error('MemLean requires the Node.js main thread')
  const ext = process.platform === 'win32' ? 'dll' : process.platform === 'darwin' ? 'dylib' : 'so'
  const path = fileURLToPath(new URL('./memlean.' + ext, import.meta.url))
  const library = koffi.load(path)
  return library.func('size_t memlean_check(const char *input, uint8_t *output, size_t capacity)')
}

class RequestTooLarge extends RangeError {}

/** Matches parseProposition in the Lean bridge, including quoted content. */
export const maxPropositionDepth = 64

// The wire format is a tree. Count repeated subexpressions as they are
// serialized, before they can grow into an unbounded string or native stack.
function encode(request: object): string {
  const depths = new WeakMap<object, number>()
  let remaining = 8192
  return JSON.stringify(request, function (_, value: unknown) {
    if (typeof value === 'object' && value !== null) {
      if (--remaining < 0) throw new RequestTooLarge('MemLean request exceeds 8192 objects and arrays')
      const depth = (depths.get(this) ?? 0) + 1
      // Each Apply can add an args array. Allow the request, premises and final entity.
      if (depth > 2 * maxPropositionDepth + 3) throw new RangeError('MemLean request is nested too deeply')
      depths.set(value, depth)
    }
    return value
  })
}

/** Check the goal and its explicit negation against exactly these premises. */
export function check(premises: readonly Proposition[], goal: Proposition): Answer {
  return invoke<Answer>(encode({ premises, goal }))
}

export interface EvidencePath {
  distribution?: {status:'optimal'; exact:[string,string]} | {status:'infeasible'|'budget'}
  /** First the source, then the rules in order. Zero-based premise indices. */
  steps: number[]
  /** Longest chain of rule applications. Input premises have depth zero. */
  inferenceSteps: number
  supplemental: number[]
  bounds: [number, number]
  confidence: number | null
  blockers: number[]
  zero: boolean
}

export interface Assessment extends SearchStatus {
  duplicates?: number[]
  reliable: boolean
  estimateConflict?: true
  probabilityConflict?: true
  membership?: { item: string; category: string }
  positive: EvidencePath | null
  negative: EvidencePath | null
}

/** Exact decimal endpoints supplied by an imported Lean module. */
export type Prior = readonly [string, string]

/** Evaluate signed atoms and ground implications. Preserve quoted scores. */
export function assess(premises: readonly Proposition[], goal: Proposition,
  priors?: readonly (Prior | undefined)[], checkEstimate = false): Assessment {
  return invoke<Assessment>(encode({ premises, goal, belief: true, priors, checkEstimate }))
}

/** Read one attributed attitude using the BaseLib definition. */
export function readOpinion(agent: string, opinion: Proposition): Proposition | null {
  const out = invoke<Proposition | null>(encode({ agent: identifier(agent), opinion }))
  if (!out) return null
  return canonical(out)
}

export function recipe(premises: Proposition[], goal: Proposition) {
  return invoke<string>(encode({ premises, goal, recipe: true }))
}

export type Authority = { issuer: string; priority: number; time: number }

export function decideAuthority(authorities: Authority[]) {
  return invoke<number | null>(encode({ authorities }))
}

export function incompatible(compare: Proposition, others: Proposition[]) {
  return invoke<boolean[]>(encode({ compare, others }))
}

type Opposite = 'duplicate' | 'probability_conflict' | 'opposite'
export function compareInputs(compare: Proposition, others: Proposition[], priors?: (Prior | undefined)[]) {
  return invoke<(Opposite | 'compatible' | 'conflict')[]>(encode({ compare, others, priors, details:true }))
}

// The database has matched the predicate and both endpoints by ID.
// No need to expand a possibly large quoted subtree to compare its annotations.
export function oppositeScores(relation: string, score: number, others: number[]) {
  if (!others.length) return []
  return invoke<Opposite[]>(encode({ oppositeScores:relation, score, others }))
}

function invoke<T>(input: string): T {
  const call = nativeCheck ??= loadCheck()
  let output = Buffer.alloc(4096)
  let size = call(input, output, output.length)
  if (size > output.length) {
    output = Buffer.alloc(size)
    size = call(input, output, output.length)
  }
  if (size === 0 || size > output.length) throw new Error('MemLean native call failed')
  const result: T | { error: string } = JSON.parse(output.toString('utf8', 0, size - 1))
  if (result && typeof result === 'object' && 'error' in result) throw new TypeError(String(result.error))
  return result as T
}
