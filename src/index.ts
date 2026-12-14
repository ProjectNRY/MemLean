import { fileURLToPath } from 'node:url'
import { isMainThread } from 'node:worker_threads'
import koffi from 'koffi'

export type Entity = { readonly kind: 'Entity'; readonly id: string }
export type Relation = { readonly kind: 'Relation'; readonly id: string }
export type Argument = Entity | Proposition

export type Proposition =
  | {
      readonly kind: 'Apply'
      readonly relation: Relation
      readonly args: readonly Argument[]
      readonly confidence?: number
    }
  | { readonly kind: 'Not'; readonly of: Proposition }
  | { readonly kind: 'And' | 'Or' | 'Implies'; readonly left: Proposition; readonly right: Proposition }

function identifier(id: string): string {
  if (!id.trim() || !id.isWellFormed()) throw new TypeError('Expected a nonempty Unicode identifier')
  return id
}

export function entity(id: string): Entity {
  return Object.freeze({ kind: 'Entity', id: identifier(id) })
}

export function relation(id: string): Relation {
  return Object.freeze({ kind: 'Relation', id: identifier(id) })
}

export function apply(relation: Relation, args: readonly Argument[] = [], confidence?: number): Proposition {
  if (confidence !== undefined && (!Number.isFinite(confidence) || confidence < 0 || confidence > 1)) {
    throw new RangeError('Confidence must be between 0 and 1')
  }
  const atom = { kind: 'Apply' as const, relation, args: Object.freeze([...args]) }
  return Object.freeze(confidence === undefined ? atom : { ...atom, confidence })
}

export function not(of: Proposition): Proposition {
  return Object.freeze({ kind: 'Not', of })
}

export function and(left: Proposition, right: Proposition): Proposition {
  return Object.freeze({ kind: 'And', left, right })
}

export function or(left: Proposition, right: Proposition): Proposition {
  return Object.freeze({ kind: 'Or', left, right })
}

export function implies(left: Proposition, right: Proposition): Proposition {
  return Object.freeze({ kind: 'Implies', left, right })
}

export function equivalent(p: Proposition, q: Proposition): Proposition {
  return and(implies(p, q), implies(q, p))
}

export interface Answer {
  readonly status: 'supported' | 'refuted' | 'conflict' | 'unknown'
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

// The wire format is a tree. Count repeated subexpressions as they are
// serialized, before they can grow into an unbounded string or native stack.
function encode(request: object): string {
  const depths = new WeakMap<object, number>()
  let remaining = 8192
  return JSON.stringify(request, function (_, value: unknown) {
    if (typeof value === 'object' && value !== null) {
      if (--remaining < 0) throw new RangeError('MemLean request exceeds 8192 objects and arrays')
      const depth = (depths.get(this) ?? 0) + 1
      // Each Apply can add an args array. Allow the request, premises and final entity.
      if (depth > 2 * 64 + 3) throw new RangeError('MemLean request is nested too deeply')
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
  /** First the source, then the rules in order. Zero-based premise indices. */
  steps: number[]
  supplemental: number[]
  bounds: [number, number]
  confidence: number | null
  blockers: number[]
  zero: boolean
}

export interface Assessment {
  status: Answer['status']
  reliable: boolean
  estimateConflict?: true
  membership?: { item: string; category: string }
  positive: EvidencePath | null
  negative: EvidencePath | null
}

/** Exact decimal endpoints supplied by an imported Lean module. */
export type Prior = readonly [string, string]

/** Evaluate signed atoms and ground implications. Preserve quoted scores. */
export function assess(premises: readonly Proposition[], goal: Proposition,
  priors?: readonly (Prior | undefined)[]): Assessment {
  return invoke<Assessment>(encode({ premises, goal, belief: true, priors }))
}

/** Open exactly one positive 认为 or 赞同 attributed to agent, as checked in Lean. */
export function readOpinion(agent: string, opinion: Proposition): Proposition | null {
  const out = invoke<Proposition | null>(encode({ agent: identifier(agent), opinion }))
  if (!out) return null
  function canonical(p: Proposition): Proposition {
    if (p.kind === 'Not') return not(canonical(p.of))
    if (p.kind === 'Implies') return implies(canonical(p.left), canonical(p.right))
    if (p.kind !== 'Apply') throw Error('unsupported reading')
    return apply(relation(p.relation.id), p.args.map(a => a.kind === 'Entity' ? entity(a.id) : canonical(a)), p.confidence)
  }
  return canonical(out)
}

export type Authority = { issuer: string; priority: number; time: number }

export function decideAuthority(authorities: Authority[]) {
  return invoke<number | null>(encode({ authorities }))
}

export function incompatible(compare: Proposition, others: Proposition[]) {
  return invoke<boolean[]>(encode({ compare, others }))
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
