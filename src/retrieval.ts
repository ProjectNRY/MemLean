import { digest } from './storage.js'
import type { DatabaseSync } from 'node:sqlite'
import { windowSize } from './cognize.js'
import { associations, isAssociation, type Pair } from './associations.js'
import { embed, embedQuery, vectorNamespace } from './models.js'
import { grams, type Group } from './catalog.js'
import { definition, vocabulary, type Argument } from './index.js'

function dot(a: Float32Array, b: Float32Array) {
  return a.reduce((sum, value, i) => sum + value * b[i], 0)
}

// Small batches bound the input sent to the embedding service. A cache key includes both signs for a path.
async function vectors(db: DatabaseSync, docs: { key: string; text: string }[], dims: number) {
  const read = db.prepare('SELECT vector FROM embedding_vectors WHERE namespace = ? AND dimensions = ? AND body = ?')
  const save = db.prepare('INSERT OR REPLACE INTO embedding_vectors VALUES (?, ?, ?, ?)')
  const result = new Map<string, Float32Array>()
  let batch: typeof docs = []
  let bytes = 0
  async function flush() {
    if (!batch.length) return
    const values = await embed(batch.map(d => d.text))
    if (values.some(v => v.length !== dims)) throw Error('查询与文档的向量维度不一致')
    for (const [i, { key }] of batch.entries()) {
      save.run(vectorNamespace, dims, digest(key), new Uint8Array(values[i].buffer))
      result.set(key, values[i])
    }
    batch = []
    bytes = 0
  }
  for (const doc of docs) {
    const cached = read.get(vectorNamespace, dims, digest(doc.key))?.vector as Uint8Array | undefined
    if (cached?.byteLength === dims * Float32Array.BYTES_PER_ELEMENT) {
      result.set(doc.key, new Float32Array(Uint8Array.from(cached).buffer))
    } else {
      const size = Buffer.byteLength(doc.text)
      if (batch.length >= 8 || bytes + size > 1500) await flush()
      batch.push(doc)
      bytes += size
    }
  }
  await flush()
  return result
}

// Search predicates independently of any particular fact. Only names, the
// BaseLib glossary and the explicit query go to the embedding service.
export async function findRelations(db: DatabaseSync, query: string, limit: number, shared: string[] = []) {
  const entries = new Set(vocabulary())
  for (const name of shared) entries.add(definition(name))
  for (const row of db.prepare('SELECT id FROM relations ORDER BY id').iterate())
    entries.add(definition(String(row.id)))

  const target = grams(query)
  const docs = Array.from(entries, d => {
    const labels = [d.id, ...d.aliases]
    const text = [...labels, d.gloss].join(' ').trim()
    const exact = d.id === query ? 'name' : d.aliases.includes(query) ? 'alias' : undefined
    const words = grams(text)
    const lexical = [...target].filter(t => words.has(t)).length / Math.sqrt(words.size * target.size || 1)
    return { d, text, key: JSON.stringify(['relation-v1', text]), exact, lexical }
  })
  // Always keep an exact hit, including when the model is offline.
  let warning: string | undefined
  let scores: number[] | undefined
  if (!(limit === 1 && docs.some(doc => doc.exact))) {
    if (!process.env.MEMLEAN_EMBEDDING_URL) warning = 'lexical_only'
    else try {
      const [q] = await embedQuery(query)
      const index = await vectors(db, docs, q.length)
      scores = docs.map(doc => dot(q, index.get(doc.key)!))
    } catch { warning = 'embedding_unavailable' }
  }
  const relations = docs.map((doc, i) => ({ ...doc, score: scores?.[i] ?? doc.lexical }))
    .filter(doc => doc.exact || doc.score > 0)
    .sort((a, b) => Number(!!b.exact) - Number(!!a.exact) || b.score - a.score || b.lexical - a.lexical)
    .slice(0, limit)
    .map(({ d, exact }) => ({
      relation: d.id, source: d.meaning !== 'opaqueRelation' ? 'BaseLib' : shared.includes(d.id) ? 'CommonLib' : 'local',
      args: [d.subject, d.object], aliases: d.aliases,
      ...(d.objectCategory && { objectCategory:d.objectCategory }),
      ...(d.gloss && { usage: d.gloss }), match: exact ?? (scores ? 'embedding' : 'lexical'),
    }))
  return { relations, ...(warning && { warnings: [warning] }) }
}

function pairs(groups: Group[], singles: Map<string, Float32Array>, reviewed: ReturnType<typeof associations>) {
  const paths = []
  const byId = new Map(groups.map(g => [g.id, g]))
  const explicit = new Map<number, Group[]>()
  for (const key of reviewed.keys()) {
    const [a, b] = key.split(',').map(Number)
    if (byId.has(a) && byId.has(b)) {
      const prior = explicit.get(b) ?? []
      prior.push(byId.get(a)!)
      explicit.set(b, prior)
    }
  }
  for (const [i, b] of groups.entries()) {
    const near = []
    const previous = groups.slice(Math.max(0, i - windowSize), i)
    for (const a of new Set([...previous, ...explicit.get(b.id) ?? []])) {
      const shared = a.entities.filter(e => b.entities.includes(e))
      const proof = reviewed.get([a.id, b.id].join(','))
      if (!shared.length && !proof) continue
      near.push({
        key: JSON.stringify(['pair-v1', a.signed, b.signed]), text: a.signed + '；' + b.signed,
        a, b, shared, proof, similarity: dot(singles.get(a.key)!, singles.get(b.key)!),
      })
    }
    near.sort((x, y) => y.similarity - x.similarity)
    const direct = near.filter(p => p.shared.length).slice(0, 2)
    paths.push(...direct, ...near.filter(p => p.proof && !direct.includes(p)).slice(0, 2))
  }
  return paths
}

// Match the original question locally. No Wiki prose goes into model requests,
// vector cache keys, Lean inputs or the category expansion mechanism.
export function entityHints(db: DatabaseSync, query: string) {
  const target = grams(query)
  const hints = []
  for (const row of db.prepare('SELECT name,wiki FROM entities WHERE wiki IS NOT NULL ORDER BY id').iterate()) {
    const entity = String(row.name), wiki = String(row.wiki)
    const label = grams(entity), description = grams(wiki)
    let named = 0, extra = 0
    for (const token of target) {
      if (label.has(token)) named++
      else if (description.has(token)) extra++
    }
    if (!named && !extra) continue
    hints.push({ entity, excerpt: Array.from(wiki).slice(0, 240).join(''),
      matches: named + extra, bonus: extra / target.size })
  }
  return hints.sort((a, b) => b.matches - a.matches)
}

// Count the best matching description once, even in a shared quotation.
function wikiRank(hints: ReturnType<typeof entityHints>) {
  const scores = new Map(hints.map(h => [h.entity, h.bonus]))
  function visit(arg: Argument): number {
    if (arg.kind === 'Entity') return scores.get(arg.id) ?? 0
    return Math.max(...arg.args.map(visit))
  }
  return (g: Group) => scores.size ? visit(g.atom) : 0
}

function lexical(groups: Group[], query: string, limit: number, bonus: (g: Group) => number) {
  const target = grams(query)
  return groups.map(g => {
    const terms = grams(g.text)
    const matches = [...terms].filter(t => target.has(t)).length
    return { g, score: matches / Math.sqrt(terms.size * target.size || 1) + bonus(g) }
  }).filter(r => r.score > 0).sort((a, b) => b.score - a.score).slice(0, limit).map(r => r.g)
}

type Retrieval = {
  top: Group[]
  path?: { ids: number[]; shared: string[]; proof?: Pair }
  warnings?: string[]
}

export async function retrieve(db: DatabaseSync, all: Group[], query: string, limit: number, hops: number,
  hints: ReturnType<typeof entityHints>, reviewer?: string, reading = new Set<number>()): Promise<Retrieval> {
  const groups = all.filter(g => !isAssociation(g))
  const bonus = wikiRank(hints)
  const fallback = (warning: string) => ({ top: lexical(groups, query, limit, bonus), warnings: [warning] })
  if (!process.env.MEMLEAN_EMBEDDING_URL) return fallback('lexical_only')
  if (!groups.length) return { top: [] }
  let target: Float32Array, singles: Map<string, Float32Array>
  try {
    target = (await embedQuery(query))[0]
    singles = await vectors(db, groups, target.length)
  } catch {
    return fallback('embedding_unavailable')
  }
  const ranked = groups.map(g => ({ g, score: dot(singles.get(g.key)!, target) + bonus(g) }))
    .sort((a, b) => b.score - a.score)
  const top = ranked.slice(0, limit).map(r => r.g)
  if (hops === 1 || limit <= 3 || groups.length < 2) return { top }

  const paths = pairs(groups, singles, associations(all, reviewer, reading))
  if (!paths.length) return { top }
  let joint
  try {
    joint = await vectors(db, paths, target.length)
  } catch {
    return { top, warnings: ['path_vectors_unavailable'] }
  }
  let score = ranked[3]?.score ?? -Infinity
  let best
  for (const p of paths) {
    const sim = dot(joint.get(p.key)!, target) + Math.max(bonus(p.a), bonus(p.b))
    if (sim > score) {
      best = p
      score = sim
    }
  }
  if (!best) return { top }
  const { a, b, shared, proof } = best
  const picked = [...new Set([...top.slice(0, 3), a, b, ...top])].slice(0, limit)
  if (!picked.includes(a) || !picked.includes(b)) return { top }
  return {
    top: picked,
    path: { ids: [a.id, b.id], shared, ...(proof && { proof }) },
  }
}
