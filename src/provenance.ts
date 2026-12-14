import type { Graph } from './storage.js'
import { z } from 'zod'

const label = z.string().trim().min(1).max(128).regex(/^[^\p{Cc}]+$/u)
export const source = z.strictObject({
  who: label, event: label, when: label.optional(), what: label.optional(), how: label.optional(),
  confidence: z.number().min(0).max(1).optional(),
})

// All source data is ordinary graph content. Only the pointer to the original
// message belongs here. Distinct speech events may reuse the same quotation.
export function recordSource(graph: Graph, content: number, input: z.infer<typeof source>) {
  const speech = graph.put(input.who, '曾说过', content, false, input.confidence).id
  const occurrence = graph.put(speech, '发生在', input.event).id
  if (input.when) graph.put(input.event, '时间', input.when)
  if (input.what) graph.put(occurrence, '原文来自', input.what)
  if (input.how) graph.put(input.event, '方式', input.how)
  return { speech, occurrence }
}

export function provenance(graph: Graph, ids: number[]) {
  const { db } = graph
  const speakers = db.prepare(`SELECT id FROM propositions WHERE object_prop=?
    AND relation_id='曾说过' AND negated=0 AND subject_entity IS NOT NULL ORDER BY id LIMIT 33`)
  const events = db.prepare(`SELECT p.id,e.name FROM propositions p JOIN entities e ON p.object_entity=e.id
    WHERE subject_prop=? AND relation_id='发生在' AND negated=0 ORDER BY p.id LIMIT 33`)
  const details = db.prepare(`SELECT p.id,p.relation_id,e.name FROM propositions p
    JOIN entities e ON e.id=p.object_entity WHERE p.negated=0 AND
    ((p.subject_entity=(SELECT id FROM entities WHERE name=?) AND p.relation_id IN ('时间','方式'))
    OR (p.subject_prop=? AND p.relation_id='原文来自')) ORDER BY p.id LIMIT 33`)
  const reports = []
  const seen = new Set<number>()
  let truncated = false
  const eventIds = new Set<string>()
  const records = []
  for (const id of ids.slice(0, 32)) {
    const node = graph.row(id)
    records.push({ id, confidence: node.confidence ?? null })
    if (node.relation === '发生在' && typeof node.right === 'string' && !node.negated) eventIds.add(node.right)
    const direct = node.relation === '曾说过' && typeof node.left === 'string' &&
      typeof node.right === 'number' && !node.negated
    if (!direct) {
      const links = events.all(id)
      if (links.length > 32) truncated = true
      for (const link of links.slice(0, 32)) eventIds.add(String(link.name))
    }
    const statements = direct ? [{ id }] : speakers.all(id)
    for (const item of statements) {
      const speech = Number(item.id)
      if (seen.has(speech)) continue
      seen.add(speech)
      const p = graph.row(speech)
      const links = events.all(speech)
      for (const link of links.length ? links : [null]) {
        if (reports.length >= 32) { truncated = true; break }
        const event = link?.name ?? null
        const parts = link ? details.all(event, link.id) : []
        if (parts.length > 32) truncated = true
        const values = (r: string) => parts.slice(0, 32).filter(d => d.relation_id === r).map(d => String(d.name))
        reports.push({ speech, content: p.right, who: p.left, occurrence: link?.id ?? null,
          event, when: values('时间'), what: values('原文来自'), how: values('方式'),
          speechConfidence: p.confidence ?? null })
      }
      if (truncated && reports.length >= 32) break
    }
  }
  return { records, events: [...eventIds], reports, truncated: truncated || ids.length > 32 }
}
