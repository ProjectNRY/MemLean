import type { DatabaseSync } from 'node:sqlite'
import { links, windowSize } from './cognize.js'
import { embed } from './models.js'
import type { Group } from './memory.js'

function dot(a: Float32Array, b: Float32Array) {
  return a.reduce((sum, value, i) => sum + value * b[i], 0)
}

// Small batches bound the input to llama-server. A cache key includes both signs for a path.
async function vectors(db: DatabaseSync, docs: { key: string; text: string }[]) {
  const read = db.prepare('SELECT vector FROM qwen3_8b_vectors WHERE body = ?')
  const save = db.prepare('INSERT OR IGNORE INTO qwen3_8b_vectors VALUES (?, ?)')
  const result = new Map<string, Float32Array>()
  let batch: typeof docs = []
  let bytes = 0
  async function flush() {
    if (!batch.length) return
    const values = await embed(batch.map(d => d.text))
    for (const [i, { key }] of batch.entries()) {
      save.run(key, new Uint8Array(values[i].buffer))
      result.set(key, values[i])
    }
    batch = []
    bytes = 0
  }
  for (const doc of docs) {
    const cached = read.get(doc.key)?.vector as Uint8Array | undefined
    if (cached) {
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

function pairs(groups: Group[], singles: Map<string, Float32Array>, reviewed: ReturnType<typeof links>) {
  const paths = []
  for (const [i, b] of groups.entries()) {
    const near = []
    for (let j = Math.max(0, i - windowSize); j < i; j++) {
      const a = groups[j]
      const shared = a.entities.filter(e => b.entities.includes(e))
      const decision = reviewed.get([a.id, b.id].join(','))
      if (!shared.length && !decision) continue
      near.push({
        key: JSON.stringify(['pair-v1', a.signed, b.signed]), text: a.signed + '；' + b.signed,
        a, b, shared, decision, similarity: dot(singles.get(a.key)!, singles.get(b.key)!),
      })
    }
    near.sort((x, y) => y.similarity - x.similarity)
    const direct = near.filter(p => p.shared.length).slice(0, 2)
    paths.push(...direct, ...near.filter(p => p.decision && !direct.includes(p)).slice(0, 2))
  }
  return paths
}

export async function retrieve(db: DatabaseSync, groups: Group[], query: string, limit: number, hops: number, reviewer?: string) {
  const reviewed: ReturnType<typeof links> = hops === 2 && limit > 3 && reviewer ? links(db, groups, reviewer) : new Map()
  const [target] = await embed(['Instruct: Given a question, retrieve relevant memories that answer it\nQuery: ' + query])
  const singles = await vectors(db, groups)
  const ranked = groups.map(g => ({ g, score: dot(singles.get(g.key)!, target) })).sort((a, b) => b.score - a.score)
  const top = ranked.slice(0, limit).map(r => r.g)
  if (hops === 1 || limit <= 3 || groups.length < 2) return { top }

  const paths = pairs(groups, singles, reviewed)
  if (!paths.length) return { top }
  let joint
  try {
    joint = await vectors(db, paths)
  } catch {
    return { top, warnings: ['path_vectors_unavailable'] }
  }
  let score = ranked[3]?.score ?? -Infinity
  let best
  for (const p of paths) {
    const sim = dot(joint.get(p.key)!, target)
    if (sim > score) {
      best = p
      score = sim
    }
  }
  if (!best) return { top }
  const { a, b, shared, decision } = best
  const picked = [...new Set([...top.slice(0, 3), a, b, ...top])].slice(0, limit)
  if (!picked.includes(a) || !picked.includes(b)) return { top }
  return {
    top: picked,
    path: { ids: [a.id, b.id], shared, ...(decision && { reviewer, decision }) },
  }
}
