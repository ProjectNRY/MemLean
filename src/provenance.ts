import { relationFilter, type Graph } from './storage.js'
import { definition } from './index.js'
import { z } from 'zod'

const label = z.string().trim().min(1).max(128).refine(s=>!/\p{Cc}/u.test(s),'来源名称不能含控制字符')
export const wikiText = z.string().max(16384).refine(s => !!s.trim() && s.isWellFormed() && !s.includes('\0'))
export const source = z.strictObject({
  who: label, event: label, when: label.optional(), how: label.optional(),
  what: label.optional().describe('原文实体名，同一份原文复用一个名字'),
  wiki: wikiText.optional().describe('原文正文，保存在 what 指向的实体上'),
  confidence: z.number().min(0).max(1).optional(),
}).refine(v => v.wiki === undefined || v.what !== undefined, '保存原文 Wiki 需要指定 source.what')

export function attachOriginal(graph: Graph, content: number, name: string, wiki?: string) {
  const link = graph.put(content, '原文', name)
  if (wiki !== undefined) {
    const old = graph.entityInfo(name)?.wiki
    if (old != null && old !== wiki) throw Error('原文实体已有不同正文，请核对原文实体名或显式编辑 Wiki')
    graph.setWiki(name, wiki)
  }
  return link.id
}

// Each speech event can point to a shared original.
export function recordSource(graph: Graph, content: number, input: z.infer<typeof source>) {
  const speech = graph.put(input.who, '曾说过', content, false, input.confidence).id
  const occurrence = graph.put(speech, '发生在', input.event).id
  if (input.when) graph.put(input.event, '时间', input.when)
  if (input.what) attachOriginal(graph, occurrence, input.what, input.wiki)
  if (input.how) graph.put(input.event, '方式', input.how)
  return { speech, occurrence }
}

export function provenance(graph: Graph, ids: number[]) {
  const { db } = graph
  const said = relationFilter('曾说过'), occurred = relationFilter('发生在')
  const time = relationFilter('时间'), how = relationFilter('方式'), origin = relationFilter('原文')
  const speakers = db.prepare(`SELECT id FROM propositions WHERE object_prop=?
    AND relation_id ${said.sql} AND negated=0 AND subject_entity IS NOT NULL ORDER BY id LIMIT 33`)
  const events = db.prepare(`SELECT p.id,e.name FROM propositions p JOIN entities e ON p.object_entity=e.id
    WHERE subject_prop=? AND relation_id ${occurred.sql} AND negated=0 ORDER BY p.id LIMIT 33`)
  const details = db.prepare(`SELECT p.id,p.relation_id,e.name FROM propositions p
    JOIN entities e ON e.id=p.object_entity WHERE p.negated=0 AND
    ((p.subject_entity=(SELECT id FROM entities WHERE name=?) AND (p.relation_id ${time.sql} OR p.relation_id ${how.sql}))
    OR (p.subject_prop=? AND p.relation_id ${origin.sql})) ORDER BY p.id LIMIT 33`)
  const reports = []
  const originals = []
  const directSource = db.prepare(`SELECT p.id,e.name FROM propositions p JOIN entities e ON p.object_entity=e.id
    WHERE p.subject_prop=? AND p.relation_id ${origin.sql} AND p.negated=0 ORDER BY p.id LIMIT 33`)
  const seen = new Set<number>()
  let truncated = false
  const eventIds = new Set<string>()
  const records = []
  for (const id of ids.slice(0, 32)) {
    const node = graph.row(id)
    records.push({ id, confidence: node.confidence })
    for (const link of directSource.iterate(id, ...origin.names)) {
      if (originals.length >= 32) { truncated = true; break }
      originals.push({ id:Number(link.id), content:id, entity:String(link.name) })
    }
    if (node.relation === '发生在' && typeof node.right === 'string' && !node.negated) eventIds.add(node.right)
    const direct = node.relation === '曾说过' && typeof node.left === 'string' &&
      typeof node.right === 'number' && !node.negated
    if (!direct) {
      const links = events.all(id, ...occurred.names)
      if (links.length > 32) truncated = true
      for (const link of links.slice(0, 32)) eventIds.add(String(link.name))
    }
    const statements = direct ? [{ id }] : speakers.all(id, ...said.names)
    for (const item of statements) {
      const speech = Number(item.id)
      if (seen.has(speech)) continue
      seen.add(speech)
      const p = graph.row(speech)
      const links = events.all(speech, ...occurred.names)
      for (const link of links.length ? links : [null]) {
        if (reports.length >= 32) { truncated = true; break }
        const event = link?.name ?? null
        const parts = link ? details.all(event, ...time.names, ...how.names, link.id, ...origin.names) : []
        if (parts.length > 32) truncated = true
        const values = (r: string) => parts.slice(0, 32)
          .filter(d => definition(String(d.relation_id)).id === r).map(d => String(d.name))
        reports.push({ speech, content: p.right, who: p.left, occurrence: link?.id ?? null,
          event, when: values('时间'), what: values('原文'), how: values('方式'),
          speechConfidence: p.confidence })
      }
      if (truncated && reports.length >= 32) break
    }
  }
  return { records, events: [...eventIds], reports, ...(originals.length && { originals }), truncated: truncated || ids.length > 32 }
}
