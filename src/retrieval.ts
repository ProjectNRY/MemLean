import { digest } from './storage.js'
import type { DatabaseSync } from 'node:sqlite'
import { windowSize } from './cognize.js'
import { associations, isAssociation, type Pair } from './associations.js'
import { embed, embedQuery, vectorNamespace } from './models.js'
import { grams, type Group } from './catalog.js'
import type { Argument, Slot } from './index.js'
import { accepts, information, type Relations } from './relations.js'

function dot(a: Float32Array, b: Float32Array) {
  return a.reduce((sum, value, i) => sum + value * b[i], 0)
}

// A Predict request can use the same predicate descriptions and objects many
// times. Share vectors for identical text only within this request. Never
// retain the original sentence in the persistent vector cache.
export function predictionEmbeddings(): typeof embed {
  const cache = new Map<string,Promise<Float32Array>>()
  const pending = new Map<string,PromiseWithResolvers<Float32Array>>()
  async function flush() {
    const rows = Array.from(pending)
    pending.clear()
    for (let start = 0; start < rows.length;) {
      let end = start, bytes = 0
      while (end < rows.length && end-start < 8) {
        bytes += Buffer.byteLength(rows[end][0])
        if (end > start && bytes > 1500) break
        end++
      }
      const chunk = rows.slice(start,end)
      try {
        const vectors = await embed(chunk.map(([text])=>text))
        chunk.forEach(([,p],i)=>p.resolve(vectors[i]))
      } catch (error) {
        for (const [,p] of chunk) p.reject(error)
      }
      start = end
    }
  }
  return input => Promise.all(input.map(text => {
    const cached = cache.get(text)
    if (cached) return cached
    const next = Promise.withResolvers<Float32Array>()
    cache.set(text,next.promise)
    if (!pending.size) queueMicrotask(flush)
    pending.set(text,next)
    return next.promise
  }))
}

// Small batches bound the input sent to the embedding service. A cache key includes both signs for a path.
async function vectors(db: DatabaseSync, docs: { key: string; text: string }[], dims: number, persist = true,
  encode = embed) {
  const read = db.prepare('SELECT vector FROM embedding_vectors WHERE namespace = ? AND dimensions = ? AND body = ?')
  const save = db.prepare('INSERT OR REPLACE INTO embedding_vectors VALUES (?, ?, ?, ?)')
  const result = new Map<string, Float32Array>()
  let batch: typeof docs = []
  let bytes = 0
  async function flush() {
    if (!batch.length) return
    const values = await encode(batch.map(d => d.text))
    if (values.some(v => v.length !== dims)) throw Error('查询与文档的向量维度不一致')
    for (const [i, { key }] of batch.entries()) {
      if (persist) save.run(vectorNamespace, dims, digest(key), new Uint8Array(values[i].buffer))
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

type DraftEndpoints = {
  left: Slot; right: Slot; subject?: string; object?: string
}

// Retrieve direct uses with the endpoint indexes. Phrases held in Wiki and
// the contents of quoted propositions are never used as example values.
function examples(db: DatabaseSync, input: DraftEndpoints, names: Iterable<string>) {
  const subjects = new Set<string>(), objects = new Set<string>()
  for (const [name,field,target] of [[input.subject,'subject_entity',subjects],
    [input.object,'object_entity',objects]] as const) {
    if (name) for (const row of db.prepare(`SELECT DISTINCT relation_id FROM propositions
      WHERE ${field}=(SELECT id FROM entities WHERE name=?)`).iterate(name))
      target.add(String(row.relation_id))
  }
  const values = new Map<string,string[]>()
  if (input.object && process.env.MEMLEAN_EMBEDDING_URL) {
    const query = db.prepare(`SELECT e.name FROM propositions p JOIN entities e ON e.id=p.object_entity
      WHERE p.relation_id=? AND p.subject_entity IS NOT NULL ORDER BY p.id DESC LIMIT 4`)
    for (const id of names) values.set(id,query.all(id).map(row => String(row.name)))
  }
  return { subjects, objects, values }
}

// A plain relation lookup only sends names and usage text. Predict additionally
// ranks prior uses by the object supplied by the agent. Its vector reads
// never populate SQL, including on the first query in a new database.
export async function findRelations(db: DatabaseSync, query: string, limit: number, book: Relations,
  input?: DraftEndpoints, encode = embed) {
  const entries = book.all()
  for (const row of db.prepare('SELECT id FROM relations ORDER BY id').iterate()) {
    const d = book.get(String(row.id))
    if (!entries.has(d.id)) entries.set(d.id,d)
  }
  if (input) for (const [id,d] of entries)
    if (!accepts(d,input.left,input.right)) entries.delete(id)
  const uses = input && examples(db,input,entries.keys())
  const target = grams(query)
  const docs = Array.from(entries.values(), d => {
    const text = [d.id,...d.aliases,d.gloss].join(' ').trim()
    const exact = d.id === query ? 'name' : d.aliases.includes(query) ? 'alias' : undefined
    const words = grams(text)
    const lexical = [...target].filter(t => words.has(t)).length / Math.sqrt(words.size * target.size || 1)
    return { d, text, key: JSON.stringify(['relation-v1', text]), exact, lexical }
  })
  let warning: string | undefined
  let scores: number[] | undefined
  const similar = new Map<string,number>()
  if (query && docs.length && !(limit === 1 && docs.some(doc => doc.exact))) {
    if (!process.env.MEMLEAN_EMBEDDING_URL) warning = 'lexical_only'
    else try {
      const [q,obj] = await encode(input?.object ? [query,input.object] : [query])
      const samples = [...new Set(Array.from(uses?.values.values() ?? []).flat())]
        .map(text => ({ key:JSON.stringify(['object-v1',text]), text }))
      const index = await vectors(db, [...docs,...samples], q.length, !input, encode)
      scores = docs.map(doc => dot(q, index.get(doc.key)!))
      if (obj && uses) for (const [id,values] of uses.values) {
        const similarities = values.map(text => dot(obj,index.get(JSON.stringify(['object-v1',text]))!))
        if (similarities.length) similar.set(id,Math.max(...similarities))
      }
    } catch { warning = 'embedding_unavailable' }
  }
  const ranked = docs.map((doc, i) => {
    const id = doc.d.id
    const fromSubject = uses?.subjects.has(id), fromObject = uses?.objects.has(id)
    const semantic = similar.get(id) ?? 0
    const score = (scores?.[i] ?? doc.lexical) + (input ? 0.2 * doc.lexical + 0.5 * Math.max(0,semantic)
      + (fromSubject ? 0.12 : 0) + (fromObject ? 0.2 : 0) : 0)
    const via = [...(fromSubject ? ['subject'] : []), ...(fromObject ? ['object'] :
      semantic > 0 ? ['similar_object'] : [])]
    return { ...doc, score, via }
  }).filter(doc => doc.exact || doc.score > 0)
    .sort((a,b) => Number(!!b.exact)-Number(!!a.exact) || b.score-a.score || b.lexical-a.lexical)
  const relations = ranked.slice(0,limit).map(({d,exact,via}) => ({
    ...information(d), match:exact ?? (scores ? 'embedding' : 'lexical'), ...(via.length && {via}),
  }))
  return { relations, ...(warning && { warnings:[warning] }) }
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
