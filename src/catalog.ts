import { key } from './beliefs.js'
import { definition, oppositeScores, type Argument, type Proposition } from './index.js'
import type { Graph } from './storage.js'

export function grams(text: string) {
  const chars = Array.from(text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''))
  return new Set(chars.length < 2 ? chars : chars.slice(1).map((c, i) => chars[i] + c))
}

type Variant = { id: number; confidence: number; negated: boolean }
export function areComplementary(relation: string, variants: Variant[]) {
  return variants.length === 2 && variants[0].negated !== variants[1].negated &&
    oppositeScores(relation, variants[0].confidence, [variants[1].confidence])[0] === 'duplicate'
}

export type Group = {
  id: number; key: string; atom: Proposition; variants: Variant[]
  complementary: boolean
  entities: string[]; text: string; signed: string
  candidate: { relation: string; args: (string | object)[]; variants: Variant[] }
}

// Preserve argument boundaries and quoted attitudes in the MCP response.
// The natural-language rendering below is only used for model input.
export function describe(arg: Proposition): object
export function describe(arg: Argument): string | object
export function describe(arg: Argument): string | object {
  if (arg.kind === 'Entity') return arg.id
  return { relation: arg.relation.id, args: arg.args.map(describe), confidence: arg.confidence,
    ...(arg.negated && { negated: true }) }
}

function render(arg: Argument): string {
  if (arg.kind === 'Entity') return arg.id
  const score = arg.confidence === 1 ? '' : '（置信度 ' + arg.confidence + '）'
  const args = arg.args.map(value => value.kind === 'Entity' ? value.id : '「' + render(value) + '」')
  const text = args[0] + ' ' + arg.relation.id + ' ' + args[1] + score
  return arg.negated ? '并非「' + text + '」' : text
}

// Propositions are immutable. Only read appended IDs and replace changed
// groups, so an in-flight model request retains its own consistent candidates.
export class Catalog {
  private last = 0
  skipped = 0
  readonly groups = new Map<string, Group>()
  readonly senses = new Set<string>()
  private readonly index = new Map<string, Set<string>>()

  private add(token: string, body: string) {
    const hits = this.index.get(token) ?? new Set<string>()
    hits.add(body)
    this.index.set(token, hits)
  }

  refresh(graph: Graph) {
    const touched = new Map<string, {atom:Proposition; variants:Variant[]}>()
    for (const row of graph.db.prepare('SELECT id FROM propositions WHERE id > ? ORDER BY id').iterate(this.last)) {
      const id = Number(row.id)
      this.last = id
      let value: Proposition
      try { value = graph.get(id) }
      catch (err) {
        if (!(err instanceof RangeError)) throw err
        this.skipped++
        continue
      }
      const body = key(value)
      const group = touched.get(body) ?? {
        atom: { ...value, confidence:1, negated:false }, variants: [...(this.groups.get(body)?.variants ?? [])],
      }
      group.variants.push({ id, negated:value.negated, confidence:value.confidence })
      touched.set(body, group)
    }
    for (const [body, {atom, variants}] of touched) {
      const text = render(atom)
      if (!this.groups.has(body)) {
        for (const token of grams(text)) this.add(token, body)
        const visit = (arg:Argument) => {
          if (arg.kind === 'Entity') this.add(':' + arg.id, body)
          else arg.args.forEach(visit)
        }
        visit(atom)
        if (definition(atom.relation.id).meaning === 'disambiguates') this.senses.add(body)
      }
      const signs = new Set(variants.map(v => v.negated))
      const complementary = areComplementary(atom.relation.id,variants)
      const signed = complementary ? text : signs.size === 2 ? text + '（同时有肯定和否定记录）'
        : signs.has(true) ? '并非「' + text + '」' : text
      this.groups.set(body, {
        id: variants[0].id, key:body, atom, variants, complementary, text, signed,
        entities: [...new Set(atom.args.flatMap(arg => arg.kind === 'Entity' ? [arg.id] : []))],
        candidate: { relation:atom.relation.id, args:atom.args.map(describe), variants },
      })
    }
    return this
  }

  candidates(search:string, hints: { entity:string }[]) {
    // Exact vector ranking still needs the entire candidate set.
    if (process.env.MEMLEAN_EMBEDDING_URL) return [...this.groups.values()]
    const hits = new Set<string>()
    for (const token of [...grams(search), ...hints.map(h => ':' + h.entity)])
      for (const body of this.index.get(token) ?? []) hits.add(body)
    return [...hits].map(k => this.groups.get(k)!).sort((a,b) => a.id - b.id)
  }
}
