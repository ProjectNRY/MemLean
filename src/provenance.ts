import { relationFilter, type Graph } from './storage.js'
import { definition } from './index.js'
import { z } from 'zod'

const label = z.string().trim().min(1).max(128).refine(s=>!/\p{Cc}/u.test(s),'来源名称不能含控制字符')
const relativeTime = z.strictObject({value:label,reference:label})
export const wikiText = z.string().max(16384).refine(s => !!s.trim() && s.isWellFormed() && !s.includes('\0'))
export const source = z.strictObject({
  who: label, event: label, where: label.optional(), how: label.optional(),
  when: z.union([label,relativeTime]).optional().describe('该次发言的时间。相对时间若有明确参照，可填 {value,reference}'),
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
  const target = graph.row(content)
  if (target.relation === '说' && target.left === input.who && !target.negated)
    throw Error('source 会再包一层同一人的发言。普通引语请移除 source。有明确发言事件时把 source 放在所说内容上。确实转述本人发言时请显式嵌套。')
  const speech = graph.put(input.who, '说', content, false, input.confidence, 'nested').id
  const occurrence = graph.put(speech, '发生在', input.event).id
  if (input.when) {
    const time = typeof input.when === 'string' ? input.when :
      graph.put(input.when.value,'参照',input.when.reference,false,1,'nested').id
    graph.put(input.event, '时间', time)
  }
  if (input.where) graph.put(input.event, '地点', input.where)
  if (input.what) attachOriginal(graph, occurrence, input.what, input.wiki)
  if (input.how) graph.put(input.event, '方式', input.how)
  return { speech, occurrence }
}

export function provenance(graph: Graph, ids: number[]) {
  const { db } = graph
  const said = relationFilter('说'), occurred = relationFilter('发生在')
  const time = relationFilter('时间'), place = relationFilter('地点'), how = relationFilter('方式')
  const origin = relationFilter('原文')
  // Qualify speakers before the limit. A long list of plans or quotations
  // cannot crowd a documented utterance out of the result.
  const speakers = db.prepare(`SELECT s.id FROM propositions s WHERE s.object_prop=?
    AND s.relation_id ${said.sql} AND s.negated=0 AND s.subject_entity IS NOT NULL
    AND EXISTS (SELECT 1 FROM propositions a WHERE a.subject_prop=s.id AND a.recorded_at_ms IS NOT NULL
      AND a.negated=0 AND (a.relation_id ${occurred.sql} OR a.relation_id ${origin.sql}))
    ORDER BY s.id LIMIT 33`)
  const events = db.prepare(`SELECT p.id,e.name FROM propositions p JOIN entities e ON p.object_entity=e.id
    WHERE subject_prop=? AND relation_id ${occurred.sql} AND negated=0 AND recorded_at_ms IS NOT NULL ORDER BY p.id LIMIT 33`)
  const details = db.prepare(`SELECT p.id,p.relation_id,p.object_prop,e.name FROM propositions p
    LEFT JOIN entities e ON e.id=p.object_entity WHERE p.negated=0 AND p.recorded_at_ms IS NOT NULL AND
    ((p.subject_entity=(SELECT id FROM entities WHERE name=?) AND
        (p.relation_id ${time.sql} OR p.relation_id ${place.sql} OR p.relation_id ${how.sql}))
    OR (p.subject_prop=? AND p.relation_id ${origin.sql})) ORDER BY p.id LIMIT 33`)
  const reports = []
  const originals = []
  const directSource = db.prepare(`SELECT p.id,e.name FROM propositions p JOIN entities e ON p.object_entity=e.id
    WHERE p.subject_prop=? AND p.relation_id ${origin.sql} AND p.negated=0 AND p.recorded_at_ms IS NOT NULL ORDER BY p.id LIMIT 33`)
  const seen = new Set<number>()
  let truncated = false
  const eventIds = new Set<string>()
  const records = []
  for (const id of ids.slice(0, 32)) {
    const node = graph.row(id)
    records.push({ id, confidence: node.confidence, createdAtMs:node.createdAtMs, recordedAtMs:node.recordedAtMs })
    for (const link of directSource.iterate(id, ...origin.names)) {
      if (originals.length >= 32) { truncated = true; break }
      originals.push({ id:Number(link.id), content:id, entity:String(link.name) })
    }
    if (node.recordedAtMs !== null && node.relation === '发生在' && typeof node.right === 'string' && !node.negated)
      eventIds.add(node.right)
    const direct = node.relation === '说' && typeof node.left === 'string' &&
      typeof node.right === 'number' && !node.negated
    const occurrences = events.all(id, ...occurred.names)
    if (occurrences.length > 32) truncated = true
    for (const link of occurrences.slice(0, 32)) eventIds.add(String(link.name))
    const statements = speakers.all(id, ...said.names, ...occurred.names, ...origin.names)
    if (statements.length > 32) truncated = true
    if (direct) statements.unshift({id})
    for (const item of statements) {
      const speech = Number(item.id)
      if (seen.has(speech)) continue
      seen.add(speech)
      const p = graph.row(speech)
      const links = speech === id ? occurrences : events.all(speech, ...occurred.names)
      // A direct citation belongs to the speech, not to some other occasion
      // on which the same person may have repeated it.
      const cited = directSource.all(speech, ...origin.names)
      if (cited.length > 32 || links.length > 32) truncated = true
      if (cited.length && reports.length < 32) reports.push({ speech, content:p.right, who:p.left,
        occurrence:null, event:null, when:[], what:cited.slice(0,32).map(d=>String(d.name)), how:[],
        speechConfidence:p.confidence })
      else if (cited.length) truncated = true
      for (const link of links) {
        if (reports.length >= 32) { truncated = true; break }
        const event = String(link.name)
        const parts = details.all(event, ...time.names, ...place.names, ...how.names, link.id, ...origin.names)
        if (parts.length > 32) truncated = true
        const selected = (r: string) => parts.slice(0, 32)
          .filter(d => definition(String(d.relation_id)).id === r)
        const values = (r: string) => selected(r).map(d => String(d.name))
        const when = selected('时间').map(d=>{
          if (d.object_prop === null) return String(d.name)
          const t = graph.row(Number(d.object_prop))
          if (t.relation === '参照' && !t.negated && t.confidence === 1 && typeof t.right === 'string')
            return {value:t.left,reference:t.right}
          return {ref:t.id}
        })
        const where = values('地点')
        reports.push({ speech, content: p.right, who: p.left, occurrence: link.id,
          event, when, what: values('原文'), how: values('方式'),
          ...(where.length && {where}),
          speechConfidence: p.confidence })
      }
      if (truncated && reports.length >= 32) break
    }
  }
  return { records, events: [...eventIds], reports, ...(originals.length && { originals }), truncated: truncated || ids.length > 32 }
}
