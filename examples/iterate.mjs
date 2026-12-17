// Standalone offline example. Only synthetic statements are used.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Memory } from '@nyirusu/memlean/memory'

for (const key of ['BASELIB','IMPORTS','EMBEDDING_URL','DECISION_URL']) delete process.env['MEMLEAN_' + key]
const dir = mkdtempSync(join(tmpdir(), 'memlean-iterate-'))
process.env.MEMLEAN_KNOWLEDGE_DIR = join(dir, 'knowledge')
const path = join(dir, 'memory.sqlite')
const m = new Memory(path)
const db = new DatabaseSync(path)
const reviewer = '小澄'
const agent = reviewer
const card = { relation:'持有', args:['Alice','白卡'] }
const enter = { relation:'可进入', args:['Alice','北馆'] }
function interview(day) {
  const segment = 'FT-' + (42 + day) + '第3段'
  const when = new Date(Date.UTC(2026, 11, 1 + day)).toISOString().slice(0,10)
  return { ...card, source:{ who:'小林', event:'小林说明白卡_(北馆访谈' + segment + ')',
    when, what:'北馆访谈原文_(' + segment + ')', how:'口述', confidence:0.9 } }
}
const statement = interview(0)
const recall = goal => m.recall({ query:'Alice', agent, goal })
const grant = (opinion, time, force=false) => m.authorize({ reviewer, opinion, issuer:'管理员甲', priority:2, time, force })
const organize = input => m.cognize({ reviewer, ...input })
function measure(module) {
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  const tables = ['entities','relations','propositions','endorsements','proofs','review_progress']
  return { ...Object.fromEntries(tables.map(t => [t, db.prepare('SELECT count(*) AS n FROM '+t).get().n])),
    sqliteBytes:statSync(path).size, leanBytes:statSync(module).size }
}
try {
  const { id, speech, occurrence } = m.remember(statement)
  const endorse = { relation:'赞同', args:[agent,{ref:id}], confidence:0.8 }
  const via = m.remember(endorse).id
  const preview = await m.recall({ query:'白卡', agent, goal:card, reading:[via] })
  console.log('发言', { id, speech, occurrence, via, source:preview.sources.reports[0],
    current:preview.verification.status, hypothetical:preview.readingVerification.positive.confidence })
  assert.equal(organize({include:[via]}).active,1)
  const yes = m.remember({ ...enter, agent, antecedent:card, confidence:0.9 }).id
  const no = m.remember({ ...enter, agent, antecedent:{...card, negated:true}, confidence:0.1 }).id
  const include = [via,yes,no]
  include.forEach((id,i) => grant(id,i+1))
  const task = organize({include}).tasks.find(t => t.kind === 'belief' && t.goal.relation === enter.relation)
  assert.ok(task, '应当能从白卡及条件规则推出可进入北馆')
  const { library } = organize({adopt:[task.key]})
  const first = (await recall(enter)).verification.positive
  console.log('收纳', first)
  assert.equal(first.confidence,0.74)
  const before = measure(library.path)
  for (let i=0;i<100;i++) {
    m.remember(statement)
    m.remember(endorse)
    include.forEach((id,j) => grant(id,j+1))
    organize({include,adopt:[task.key],exportLibrary:true})
  }
  const after = measure(library.path)
  assert.deepEqual(after,before)
  for (let i=1;i<=100;i++) m.remember(interview(i))
  const extra = measure(library.path)
  console.table({initial:before, repeated100:after, distinct100:extra})
  // Four report links and two reusable category records per new event and original.
  assert.equal(extra.propositions-after.propositions,600)
  const report = m.remember({ ...card, negated:true, agent, confidence:0.95 })
  const denied = report.id
  grant(denied,4,true)
  console.log('发现冲突',report.findings,organize({include:[denied]}).pending)
  assert.equal((await recall(card)).verification.positive.confidence,0.8)
  const spill = organize({repair:{opinion:denied,side:'lean'}})
  console.log('选择修复私人库',spill.changes,spill.returned)
  assert.equal((await recall(card)).verification.status,'unknown')
  const settled = organize({ resolve:true })
  const current = await recall(card)
  console.log('下一轮',settled.changes,current.verification)
  assert.equal(current.verification.negative.confidence,0.95)
} finally {
  db.close()
  m.close()
  rmSync(dir,{recursive:true,force:true})
}
