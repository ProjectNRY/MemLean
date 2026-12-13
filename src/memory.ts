import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { defineRelation, type Parameter } from './base.js'
import { check, entity, not, type Argument, type Proposition } from './index.js'
import { choose } from './models.js'
import { type cognize, review, reviewer } from './cognize.js'
import { isAssociation } from './associations.js'
import { migrateReviews } from './migrate.js'
import { retrieve } from './retrieval.js'

const name = z.string().min(1).max(128).regex(/^[^\p{Cc}]+$/u)
const fields = {
  relation: name,
  confidence: z.number().min(0).max(1).optional(),
  negated: z.boolean().optional(),
}
const reference = z.strictObject({ ref: z.int().positive() })
const quoted = z.strictObject({ ...fields, args: z.array(z.union([name, reference])).max(16) })
export const remember = z.strictObject({
  ...fields,
  args: z.array(z.union([name, quoted, reference])).max(16),
})
export const verify = z.strictObject({
  premises: z.array(z.int().positive()).max(128),
  goal: z.union([reference, remember]),
})
export const recall = z.strictObject({
  query: z.string().trim().min(1).max(400),
  limit: z.int().min(1).max(8).optional(),
  hops: z.int().min(1).max(2).optional(),
  reviewer: reviewer.optional(),
})
export const query = z.strictObject({
  id: z.int().positive().optional(),
  entity: name.optional(),
  relation: name.optional(),
  afterId: z.int().nonnegative().optional(),
  limit: z.int().min(1).max(32).optional(),
})

type Input = z.infer<typeof remember>
type Atom = Extract<Proposition, { kind: 'Apply' }>
type Row = { id: number; atom: string; negated: number }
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
  const atom = arg.kind === 'Not' ? arg.of : arg
  if (atom.kind !== 'Apply') throw new Error('仅支持关系应用和显式否定')
  return {
    relation: atom.relation.id,
    args: atom.args.map(describe),
    confidence: atom.confidence,
    negated: arg.kind === 'Not' || undefined,
  }
}

function render(arg: Argument): string {
  if (arg.kind === 'Entity') return arg.id
  if (arg.kind === 'Not') return '并非「' + render(arg.of) + '」'
  if (arg.kind !== 'Apply') throw new Error('仅支持关系应用和显式否定')
  const score = arg.confidence === undefined ? '' : `（置信度 ${arg.confidence}）`
  const args = arg.args.map(value => value.kind === 'Entity' ? value.id : `「${render(value)}」`)
  if (args.length === 2) return `${args[0]} ${arg.relation.id} ${args[1]}${score}`
  return `${arg.relation.id}(${args.join(', ')})${score}`
}

function proposition(row: Row): Proposition {
  const atom: Atom = JSON.parse(row.atom)
  return row.negated ? not(atom) : atom
}

export class Memory {
  private readonly db: DatabaseSync

  constructor(path = process.env.MEMLEAN_DB || fileURLToPath(new URL('../data/memory.sqlite', import.meta.url))) {
    mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS relations (id TEXT PRIMARY KEY, signature TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS claims (
        id INTEGER PRIMARY KEY, atom TEXT NOT NULL, negated INTEGER NOT NULL, body TEXT NOT NULL,
        UNIQUE(atom, negated)
      );
      CREATE INDEX IF NOT EXISTS by_body ON claims(body);
      CREATE TABLE IF NOT EXISTS qwen3_8b_vectors (body TEXT PRIMARY KEY, vector BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS review_progress (
        reviewer TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY(reviewer, key)
      );
    `)
    try {
      migrateReviews(this.db, input => this.insert(remember.parse(input)))
    } catch (err) {
      this.db.close()
      throw err
    }
  }

  close() { this.db.close() }

  private resolve(arg: Input | z.infer<typeof reference>, register: boolean): Proposition {
    if ('ref' in arg) {
      const row = this.db.prepare('SELECT * FROM claims WHERE id = ?').get(arg.ref)
      if (!row) throw new Error(`记忆 #${arg.ref} 不存在`)
      return proposition(row as Row)
    }
    const atom = this.atom(arg, register)
    return arg.negated ? not(atom) : atom
  }

  private atom(input: Input, register: boolean): Atom {
    const args = input.args.map(value => typeof value === 'string' ? entity(value) : this.resolve(value, register))
    const signature = args.map(arg => arg.kind === 'Entity' ? 'Entity' : 'Proposition')
    if (register) this.db.prepare('INSERT OR IGNORE INTO relations VALUES (?, ?)').run(input.relation, JSON.stringify(signature))
    const saved = this.db.prepare('SELECT signature FROM relations WHERE id = ?').get(input.relation)
    const definition = defineRelation(input.relation, saved ? JSON.parse(String(saved.signature)) as Parameter[] : signature)
    return definition.apply(args, input.confidence) as Atom
  }

  check({ premises, goal }: z.infer<typeof verify>) {
    const statements = premises.map(ref => this.resolve({ ref }, false))
    const result = check(statements, this.resolve(goal, false))
    const ids = (indices: readonly number[] | null) => indices?.map(i => premises[i]) ?? null
    return {
      status: result.status, positive: ids(result.positive), negative: ids(result.negative),
      ...(result.association && { association: ids(result.association) }),
    }
  }

  remember(input: Input) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = this.insert(input)
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private insert(input: Input) {
    const atom = this.atom(input, true)
    const { confidence, ...body } = atom
    const key = JSON.stringify(body)
    if (Buffer.byteLength(render(atom)) > 1200) throw new Error('命题展开后超过 1200 字节')
    const sign = Number(input.negated ?? false)
    const encoded = JSON.stringify(atom)
    const stored = this.db.prepare('INSERT OR IGNORE INTO claims(atom, negated, body) VALUES (?, ?, ?)')
      .run(encoded, sign, key)
    const rows = this.db.prepare('SELECT id, atom, negated FROM claims WHERE body = ?').all(key) as Row[]
    const current = rows.find(row => row.atom === encoded && row.negated === sign)!
    const matching = rows.filter(row => row.atom === encoded)
    const status = check(matching.map(proposition), atom).status
    const warnings: string[] = []
    if (!stored.changes) warnings.push('duplicate')
    if (rows.some(row => row.negated === sign && row.id !== current.id)) warnings.push('different_confidence')
    if (status === 'conflict') warnings.push('conflict')
    else if (rows.some(row => row.negated !== sign)) warnings.push('opposite_with_different_confidence')
    return { id: current.id, stored: Boolean(stored.changes), warnings }
  }

  query({ id, entity, relation, afterId = 0, limit = 12 }: z.infer<typeof query>) {
    const conditions = ['id > ?']
    const values: (number | string)[] = [afterId]
    if (id !== undefined) {
      conditions.push('id = ?')
      values.push(id)
    }
    if (relation !== undefined) {
      conditions.push("json_extract(atom, '$.relation.id') = ?")
      values.push(relation)
    }
    if (entity !== undefined) {
      conditions.push(`EXISTS (SELECT 1 FROM json_each(claims.atom, '$.args') a
        WHERE json_extract(a.value, '$.kind') = 'Entity' AND json_extract(a.value, '$.id') = ?)`)
      values.push(entity)
    }
    const rows = this.db.prepare(`SELECT id, atom, negated FROM claims
      WHERE ${conditions.join(' AND ')} ORDER BY id LIMIT ?`).all(...values, limit + 1) as Row[]
    return {
      records: rows.slice(0, limit).map(row => ({ id: row.id, ...describe(proposition(row)), negated: Boolean(row.negated) })),
      nextAfterId: rows.length > limit ? rows[limit - 1].id : null,
    }
  }

  private groups(): Group[] {
    const bodies = new Map<string, Variant[]>()
    for (const row of this.db.prepare('SELECT * FROM claims ORDER BY id').iterate()) {
      const key = String(row.body)
      const variants = bodies.get(key) ?? []
      variants.push({
        id: Number(row.id), negated: Boolean(row.negated),
        confidence: JSON.parse(String(row.atom)).confidence,
      })
      bodies.set(key, variants)
    }
    return [...bodies].map(([key, variants]) => {
      const atom: Atom = JSON.parse(key)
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
  }

  cognize(input: z.infer<typeof cognize>) {
    this.db.exec(input.completed?.length ? 'BEGIN IMMEDIATE' : 'BEGIN')
    try {
      const result = review(this.db, this.groups().filter(g => !isAssociation(g)), input)
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  async recall({ query, limit = 5, hops = 2, reviewer }: z.infer<typeof recall>) {
    const groups = this.groups()
    if (!groups.length) return { recommendedIds: [], candidates: [] }
    const { top, path, warnings } = await retrieve(this.db, groups, query, limit, hops, reviewer)
    const result = { candidates: top.map(g => g.candidate), ...(path && { path }), ...(warnings && { warnings }) }
    if (!top.length) return { ...result, recommendedIds: [] }
    try {
      const selected = await choose(query, top.map(g => g.signed))
      const recommendedIds = selected === null ? [] : top[selected].variants.map(v => v.id)
      return { ...result, recommendedIds }
    } catch {
      return { ...result, recommendedIds: [], warnings: [...(warnings ?? []), 'decision_unavailable'] }
    }
  }
}
