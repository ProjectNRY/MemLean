import './knowledge.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { Memory } from '@nyirusu/memlean/memory'
import { decideAuthority } from '@nyirusu/memlean'

const agent = '小澄'
const reviewer = agent
const fact = (object, extra) => ({ relation: '持有', args: ['Alice', object], ...extra })
const A = fact('白卡'), B = fact('通行证'), C = fact('钥匙'), D = fact('绿卡')
const quote = (ref, score) => ({ relation:'赞同', args:[agent,{ref}], confidence:score })
const origin = { who:'小林', event:'发言001', when:'T0', what:'msg42#3', how:'口述', confidence:0.9 }
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'memlean-life-'))
  const path = join(dir,'data.sqlite')
  const m = new Memory(path)
  const db = new DatabaseSync(path)
  t.after(() => { m.close(); db.close(); rmSync(dir, {force:true, recursive:true}) })
  const put = p => m.remember({ ...p, agent }).id
  const endorse = (opinion, extra) => m.authorize({ reviewer, opinion, issuer:'甲', priority:2, time:opinion, ...extra })
  const prove = async goal => (await m.recall({ agent, query:'Alice', goal })).verification
  const consolidate = (input = {}) => m.cognize({ reviewer, limit:8, ...input })
  return { m, db, path, put, endorse, prove, consolidate }
}

test('long event names cannot push a dispute or a proved conclusion behind spelling suggestions', t => {
  const {m,put,consolidate}=setup(t)
  const source={who:'小林',event:'小林说明白卡_(北馆访谈FT-42第3段)',
    when:'2026-12-01',what:'北馆访谈原文_(FT-42第3段)',how:'口述'}
  m.remember({...A,source})
  const observed=put(A)
  const rule=put({...B,antecedent:A})
  const variants=[m.remember(C).id,m.remember({...C,negated:true}).id]
  const first=consolidate({include:[observed,rule],limit:2})
  assert.deepEqual(first.tasks.map(task=>task.kind),['opposite','belief'])
  const [dispute,proof]=first.tasks
  assert.deepEqual(dispute.variantIds,variants)
  assert.deepEqual(proof.verification.positive.steps,[observed,rule])
  assert.ok(first.remaining>0)
  const next=consolidate({completed:[dispute.key],adopt:[proof.key]})
  assert.equal(next.adopted,1)
  assert.ok(next.tasks.some(task=>task.kind==='entity'))
})

test('only the submitted P2 admits P1, with no grant required and no side effects on its source', async t => {
  const {m, db, consolidate} = setup(t)
  const input = { ...A, source:origin }
  const item = m.remember(input)
  const via = m.remember(quote(item.id,0.8)).id
  m.remember({ entity:'白卡', wiki:'Alice 持有白卡。' })
  const preview = consolidate({ reading:[item.speech,via] })
  assert.equal(preview.library,undefined)
  assert.throws(() => consolidate({ include:[item.speech] }), /前提/)
  assert.throws(() => consolidate({ include:[via], priority:9, force:true }))
  assert.throws(() => m.authorize({reviewer,opinion:item.speech,issuer:'谁',priority:1,time:0}))
  const inspect = () => m.recall({query:'Alice',agent,goal:A})
  const before = await inspect()
  assert.equal(before.verification.status,'unknown')
  assert.equal(before.readingVerification.positive.confidence,0.8)
  assert.deepEqual(before.sources.reports[0],{ speech:item.speech, content:item.id, who:'小林',
    occurrence:item.occurrence, event:origin.event, when:['T0'],what:[origin.what],how:['口述'],speechConfidence:0.9 })
  const count = () => db.prepare('SELECT count(*) AS n FROM propositions').get().n
  const total = count()
  const admitted = consolidate({include:[via]})
  assert.equal(admitted.active,1)
  assert.equal(admitted.library.entries,1)
  assert.equal((await inspect()).verification.positive.confidence,0.8)
  assert.deepEqual((await inspect()).evidence[0].issuers,[])
  for (let i=0;i<100;i++) {
    assert.equal(m.remember(input).stored,false)
    assert.equal(m.remember(quote(item.id,0.8)).id,via)
    consolidate({include:[via]})
  }
  assert.equal(count(),total)
  m.remember({...A,source:{...origin,event:'发言002',when:'T1',what:'msg55'}})
  // Occurrence, time, original, manner and the two new category records.
  assert.equal(count()-total,6)
  assert.equal((await inspect()).sources.reports.length,2)
})

test('an earlier SQL opinion waits for a relevant Recall, SQL repair preserves its source and the library', async t => {
  const {m,path,put,consolidate} = setup(t)
  const old = m.remember({...A,agent,negated:true,confidence:0.3,source:origin})
  const via = put({...A,confidence:0.8})
  const admitted = consolidate({include:[via]})
  assert.deepEqual(admitted.pending,[])
  const text = readFileSync(admitted.library.path,'utf8')
  const repair = {opinion:old.id,side:'sql'}
  assert.throws(()=>consolidate({repair}),/此前已报告/)
  assert.equal((await m.recall({agent,query:'完全无关',goal:C})).findings,undefined)
  assert.deepEqual(consolidate().pending,[])
  const ask = () => m.recall({agent,goal:A,query:'完全无关',limit:1})
  const report = await ask()
  assert.deepEqual(report.findings,[{reviewer,opinion:old.id,reason:'direct_conflict',via:[via]}])
  assert.equal(report.verification.positive.confidence,0.8)
  assert.deepEqual((await ask()).findings, report.findings)
  const another = new Memory(path)
  try {
    assert.equal(another.cognize({reviewer}).pending.length,1)
    const done = another.cognize({reviewer,repair})
    assert.deepEqual(done.pending,[])
    assert.equal(done.library,undefined)
    assert.equal(done.active,1)
  } finally { another.close() }
  assert.equal(readFileSync(admitted.library.path,'utf8'),text)
  assert.equal((await ask()).findings,undefined)
  assert.equal((await m.recall({query:'来源',goal:{ref:old.id}})).sources.reports[0].what[0],origin.what)
})

test('a duplicate retires the SQL copy only, even if older, and preserves referenced IDs', async t => {
  const {m,db,put,consolidate} = setup(t)
  const early = put({...A,negated:true,confidence:0.2})
  const via = put({...A,confidence:0.8})
  consolidate({include:[via]})
  const report = await m.recall({agent,query:'白卡',goal:A})
  assert.deepEqual(report.findings,[{reviewer,opinion:early,reason:'duplicate',via:[via]}])
  assert.equal(m.query({id:early}).records.length,1)
  const done = consolidate()
  assert.deepEqual(done.duplicates,[{opinion:early,via,removed:true}])
  assert.equal(done.tasks.some(t=>t.kind==='opposite'),false)
  assert.equal(consolidate().tasks.some(t=>t.kind==='opposite'),false)
  assert.equal(done.library,undefined)
  assert.equal(m.query({id:early}).records.length,0)
  assert.throws(()=>m.check({premises:[early],goal:A}),/不存在/)
  const again = m.remember({...A,negated:true,confidence:0.2,agent,source:origin})
  assert.ok(again.id>via)
  assert.equal(again.findings[0].reason,'duplicate')
  assert.deepEqual(consolidate().duplicates,[{opinion:again.id,via,removed:false}])
  assert.equal(m.query({references:again.id}).records[0].id,again.speech)
  assert.deepEqual(consolidate().duplicates,[])
  assert.deepEqual((await m.recall({agent,query:'白卡',goal:A})).verification.positive.steps,[via])
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
})

test('the reviewer can choose after withdrawal without any grant or a second unresolved copy', async t => {
  const {put,consolidate,prove} = setup(t)
  const yes = put({...A,confidence:0.8})
  consolidate({include:[yes]})
  const no = put({...A,negated:true,confidence:0.3})
  const spill = consolidate({repair:{opinion:no,side:'lean'}})
  assert.deepEqual(spill.pending.map(p=>p.opinion),[yes,no])
  assert.equal((await prove(A)).status,'unknown')
  assert.equal(consolidate({resolve:true}).active,0)
  const choice = consolidate({include:[no]})
  assert.deepEqual(choice.pending,[])
  assert.equal((await prove(A)).negative.confidence,0.3)
  assert.deepEqual(consolidate().pending,[])
})

test('a probability conflict leaves the library intact until Lean repair, then resolves by time', async t => {
  const {m,db,path,put,endorse,prove,consolidate} = setup(t)
  const original = m.remember({...A,source:origin})
  const a = m.remember(quote(original.id,0.8)).id
  const ab = put({...B,antecedent:A,confidence:0.9})
  const bc = put({...C,antecedent:B,confidence:0.5})
  const d = put({...D,confidence:1})
  const include = [a,ab,bc,d]
  for (const id of include) endorse(id)
  assert.equal((await prove(A)).status,'unknown')
  const items = consolidate({include}).tasks.filter(t => t.kind==='belief')
  assert.equal(items.length,2)
  const selected = consolidate({adopt:items.map(t => t.key)})
  assert.equal(selected.adopted,2)
  assert.deepEqual((await prove(C)).positive.steps,[a,ab,bc])
  const text = () => readFileSync(selected.library.path, 'utf8')
  const first = text()
  assert.match(first,/theorem belief_/)
  const rows = () => db.prepare('SELECT count(*) n FROM propositions').get().n
  const n = rows()
  for (let i=0;i<25;i++) {
    const next = consolidate({include,exportLibrary:true})
    assert.equal(next.changes.length,0)
    assert.equal(next.proofChanges.length,0)
  }
  assert.equal(text(),first)
  assert.equal(rows(),n)
  const notice = m.remember({...A,agent,negated:true,confidence:0.3})
  const denial = notice.id
  assert.equal(notice.findings[0].reason,'direct_conflict')
  assert.deepEqual(notice.findings[0].via,[a])
  endorse(denial,{ time:100 })
  const report = consolidate({include:[denial],resolve:true})
  assert.equal(report.blocked[0].reason,'direct_conflict')
  assert.equal(report.library,undefined)
  assert.deepEqual(report.changes,[])
  assert.equal(text(),first)
  assert.deepEqual((await prove(C)).positive.steps,[a,ab,bc])
  const spill = consolidate({repair:{opinion:denial,side:'lean'}})
  assert.deepEqual(spill.changes.filter(r => r.state==='spilled').map(r => r.opinion),[a])
  assert.equal(spill.returned.length,2)
  assert.equal(spill.library.entries,3)
  assert.doesNotMatch(text(),/theorem belief_/)
  for (const p of [A,B,C]) assert.equal((await prove(p)).status,'unknown')
  assert.equal((await prove(D)).status,'supported')
  assert.throws(()=>m.check({premises:[{reviewer,key:items[0].key}],goal:C,belief:true}),/信念不存在/)
  const reader = new Memory(path)
  try {
    assert.equal((await reader.recall({agent,goal:A,query:'Alice'})).verification.status,'unknown')
  } finally { reader.close() }
  const resolved = consolidate({resolve:true})
  assert.equal(resolved.returned.length,2)
  assert.equal((await prove(A)).negative.confidence,0.3)
  assert.equal((await m.recall({agent,goal:A,query:'Alice'})).sources.reports[0].what[0],origin.what)
  assert.equal((await m.recall({agent:'其他人',goal:A,query:'Alice'})).verification.status,'unknown')
  assert.equal((await prove(C)).status,'unknown')
})

test('compiled theorems start a new proof, preserve provenance and only edits reach the compiler', async t => {
  const {m,path,put,consolidate,prove} = setup(t)
  const a = put({...A,confidence:0.8})
  const ab = put({...B,antecedent:A,confidence:0.9})
  const bc = put({...C,antecedent:B,confidence:0.5})
  const first = consolidate({include:[a,ab,bc]})
  assert.deepEqual(first.library.compilation,{compiled:3,reused:0,removed:0})
  const task = first.tasks.find(t=>t.kind==='belief' && t.goal.args[1]==='通行证')
  const ref = {reviewer,key:task.key}
  const before = (await prove(C)).positive
  assert.equal(before.inferenceSteps,2)
  const admitted = consolidate({adopt:[ref.key]})
  assert.deepEqual(admitted.library.compilation,{compiled:1,reused:3,removed:0})
  const check = goal => m.check({belief:true,premises:[ref],goal})
  assert.equal(check(B).positive.inferenceSteps,0)
  assert.equal((await prove(B)).positive.inferenceSteps,0)
  assert.equal(check(A).status,'unknown') // Selecting B does not separately select A.
  const after = (await prove(C)).positive
  assert.equal(after.inferenceSteps,1)
  assert.deepEqual(after.bounds,before.bounds)
  assert.deepEqual(after.steps,[a,ab,bc])
  const reader = new Memory(path)
  try {
    const recall = async () => reader.recall({agent,goal:C,query:'Alice'})
    const reopened = await recall()
    assert.equal(reopened.verification.positive.inferenceSteps,1)
    reopened.personal[0].verification.positive.steps.length = 0
    assert.deepEqual((await recall()).personal[0].verification.positive.steps,[a,ab])
    const d = put(D)
    assert.deepEqual(consolidate({include:[d]}).library.compilation,{compiled:1,reused:4,removed:0})
    assert.deepEqual(consolidate({exportLibrary:true}).library.compilation,{compiled:0,reused:5,removed:0})
    const denial = put({...A,negated:true})
    assert.equal(consolidate({include:[denial]}).library,undefined)
    assert.equal((await prove(C)).positive.inferenceSteps,1)
    const spill = consolidate({repair:{opinion:denial,side:'lean'}})
    assert.deepEqual(spill.library.compilation,{compiled:0,reused:3,removed:2})
    assert.equal((await prove(C)).status,'unknown')
    assert.equal((await recall()).verification.status,'unknown')
  } finally { reader.close() }
  assert.throws(()=>check(B),/信念不存在/)
  assert.equal((await prove(D)).status,'supported')
})

test('two compiled conclusions retain their common probability constraint without granting the underlying premise', async t => {
  const {m,put,consolidate,prove} = setup(t)
  const include = [put({...A,confidence:0.6}),put({...B,antecedent:A}),put({...C,antecedent:A})]
  const adopt = consolidate({include}).tasks.filter(t=>t.kind==='belief').map(t=>t.key)
  const goal = {relation:'且',args:[B,C]}
  const before = await prove(goal)
  consolidate({adopt})
  const check = goal => m.check({belief:true,premises:adopt.map(key=>({reviewer,key})),goal})
  assert.deepEqual(before.positive.bounds,[0.6,1])
  assert.deepEqual((await prove(goal)).positive,before.positive)
  assert.deepEqual(check(goal).positive,before.positive)
  assert.equal(check(A).status,'unknown')
})

test('removing one source rebuilds an adopted proof along an independent path', async t => {
  const {put,endorse,prove,consolidate} = setup(t)
  const ids = [put(A),put({...B,antecedent:A}),put(D),put({...B,antecedent:D})]
  for (const id of ids) endorse(id)
  const task = consolidate({include:ids}).tasks.find(t=>t.kind==='belief')
  consolidate({adopt:[task.key]})
  assert.deepEqual((await prove(B)).positive.steps,ids.slice(0,2))
  const other = put({...A,negated:true})
  endorse(other,{issuer:'乙',priority:1,time:99,force:true})
  assert.deepEqual(consolidate({include:[other]}).proofChanges,[])
  const out = consolidate({repair:{opinion:other,side:'lean'}})
  assert.equal(out.proofChanges[0].reason,'rebuilt')
  assert.deepEqual(out.library.compilation,{compiled:1,reused:3,removed:2})
  assert.deepEqual((await prove(B)).positive.steps,ids.slice(2))
  assert.equal(consolidate({resolve:true}).returned.length,0)
  assert.equal((await prove(A)).status,'supported')
})

// All three rules have a separate attitude by the reviewer. Only the
// original endorsement of A can start the cycle A → B → C → A.
function adoptedCycle(t) {
  const setupResult = setup(t)
  const {put,consolidate,db} = setupResult
  const a = put(A), ab = put({...B,antecedent:A}), bc = put({...C,antecedent:B}), ca = put({...A,antecedent:C})
  const tasks = consolidate({include:[a,ab,bc,ca]}).tasks.filter(item=>item.kind==='belief')
  assert.equal(tasks.length,2)
  assert.equal(consolidate({adopt:tasks.map(item=>item.key)}).adopted,2)
  const proof = db.prepare('SELECT opinion,key,evidence FROM proofs WHERE reviewer=? ORDER BY goal_id')
  const [b,c] = proof.all(reviewer)
  assert.deepEqual(JSON.parse(b.evidence),[a,ab])
  assert.deepEqual(JSON.parse(c.evidence),[a,ab,bc])
  const denial = put({...A,negated:true,source:origin})
  return { ...setupResult, a, ab, bc, ca, b, c, denial, repair:{opinion:denial,side:'lean'} }
}

test('repair cannot bootstrap A from its own adopted B or C before resolution, even across restart', async t => {
  const {m,path,a,b,c,denial,repair,consolidate,prove} = adoptedCycle(t)
  const spill = consolidate({repair,include:[b.opinion]})
  assert.equal(spill.active,3)
  assert.deepEqual(spill.blocked.map(x=>[x.opinion,x.reason]),[[b.opinion,'lost_support']])
  assert.deepEqual(spill.pending.map(x=>x.opinion),[a,denial])
  assert.deepEqual(spill.returned.map(x=>x.reason),['lost_support','lost_support'])
  assert.doesNotMatch(readFileSync(spill.library.path,'utf8'),/theorem belief_/)
  const other = new Memory(path)
  try {
    const again = other.cognize({reviewer,include:[c.opinion,b.opinion]})
    assert.deepEqual(again.blocked.map(x=>x.reason),['lost_support','lost_support'])
    assert.deepEqual(again.returned,spill.returned)
    assert.equal(again.library,undefined)
    assert.equal((await prove(A)).status,'unknown')
    assert.throws(()=>m.check({belief:true,premises:[{reviewer,key:b.key}],goal:A}),/信念不存在/)
    const corrected = other.cognize({reviewer,include:[denial]})
    assert.deepEqual(corrected.blocked,[])
    assert.deepEqual(corrected.pending,[])
    assert.deepEqual(corrected.returned,spill.returned)
  } finally { other.close() }
  assert.equal((await prove(A)).status,'refuted')
  assert.equal((await prove(B)).status,'unknown')
  const retry = consolidate({include:[b.opinion]})
  assert.equal(retry.blocked[0].reason,'inference_conflict')
  assert.deepEqual(retry.blocked[0].conflicts[0].verification.negative.steps,[denial])
  assert.equal((await prove(A)).status,'refuted')
})

test('a pending correction cannot be preempted by another spelling or a new route to A', async t => {
  const {a,b,denial,repair,consolidate,put,prove} = adoptedCycle(t)
  consolidate({repair})
  const another = put(B)
  assert.notEqual(another,b.opinion)
  const d = put(D), db = put({...B,antecedent:D})
  const next = consolidate({include:[another,d,db]})
  assert.deepEqual(next.blocked.map(x=>[x.opinion,x.reason]),[[another,'repair_pending'],[db,'repair_pending']])
  assert.deepEqual(next.blocked.map(x=>x.via),[[denial],[denial]])
  assert.deepEqual(next.changes.map(x=>x.opinion),[d])
  assert.equal((await prove(A)).status,'unknown')
  assert.equal((await prove(D)).status,'supported')
  const fixed = consolidate({include:[b.opinion,denial]})
  assert.equal(fixed.changes.find(x=>x.opinion===a).state,'superseded')
  assert.equal(fixed.blocked[0].reason,'inference_conflict')
  assert.deepEqual(fixed.pending.map(x=>[x.opinion,x.reason]),[[another,'inference_conflict'],[db,'inference_conflict']])
  assert.deepEqual((await prove(A)).negative.steps,[denial])
})

test('reinstating the original root replays derived opinions without making them inputs', async t => {
  const {m,a,ab,bc,b,c,denial,repair,consolidate,prove,endorse} = adoptedCycle(t)
  endorse(a,{priority:3})
  endorse(denial)
  consolidate({repair})
  const restored = consolidate({resolve:true,include:[b.opinion,c.opinion]})
  assert.deepEqual(restored.blocked,[])
  assert.deepEqual(restored.returned,[])
  assert.equal(restored.active,4)
  assert.deepEqual((await prove(C)).positive.steps,[a,ab,bc])
  assert.deepEqual(m.check({belief:true,premises:[{reviewer,key:b.key}],goal:B}).positive.steps,[a,ab])
})

test('replacement of a proof opinion does not turn the previous output into a new root', async t => {
  const {put,consolidate,prove,db,endorse} = setup(t)
  const a = put(A), ab = put({...B,antecedent:A})
  const task = consolidate({include:[a,ab]}).tasks.find(t=>t.kind==='belief')
  consolidate({adopt:[task.key]})
  const saved = db.prepare('SELECT opinion FROM proofs WHERE reviewer=?')
  const old = saved.get(reviewer).opinion
  const current = put(B)
  assert.equal(consolidate({include:[current]}).adopted,1)
  assert.notEqual(old,current)
  assert.equal(saved.get(reviewer).opinion,current)
  const denial = put({...A,negated:true})
  consolidate({repair:{opinion:denial,side:'lean'}})
  consolidate({include:[denial]})
  endorse(old,{force:true})
  const replays = consolidate({include:[old,current]})
  assert.deepEqual(replays.blocked.map(x=>x.reason),['lost_support','lost_support'])
  assert.equal((await prove(B)).status,'unknown')
  const d = put(D), dbRule = put({...B,antecedent:D})
  const rebuilt = consolidate({include:[old,d,dbRule]})
  assert.deepEqual(rebuilt.blocked,[])
  assert.deepEqual(rebuilt.returned,[])
  assert.deepEqual((await prove(B)).positive.steps,[d,dbRule])
})

test('resolving another dispute cannot restore a contested root indirectly', async t => {
  const {put,consolidate,prove} = setup(t)
  const a = put(A), d = put(D)
  consolidate({include:[a,d]})
  const noA = put({...A,negated:true}), noD = put({...D,negated:true})
  consolidate({repair:{opinion:noA,side:'lean'}})
  consolidate({repair:{opinion:noD,side:'lean'}})
  const rule = put({...A,antecedent:D})
  assert.equal(consolidate({include:[rule]}).active,1)
  const blocked = consolidate({include:[d]})
  assert.deepEqual(blocked.blocked,[{opinion:d,reason:'repair_pending',via:[noA]}])
  assert.equal((await prove(A)).status,'unknown')
  assert.deepEqual(consolidate({include:[noA,noD]}).pending,[])
  assert.equal((await prove(A)).status,'refuted')
  assert.equal((await prove(D)).status,'refuted')
})

test('Lean arbitrates within an issuer, across levels, and leaves peers unresolved', () => {
  const a = {issuer:'甲',priority:3,time:1}
  assert.equal(decideAuthority([a,{...a,time:2}]),1)
  assert.equal(decideAuthority([a,{...a,issuer:'乙',time:2}]),null)
  assert.equal(decideAuthority([a,{...a,issuer:'乙',time:2,priority:2}]),0)
})

test('ordinary acceptance verifies both the proof and the proposed probability, and reports origins', async t => {
  const {m,put,endorse,consolidate,prove} = setup(t)
  const original = m.remember({...A,source:origin})
  const a = m.remember(quote(original.id,0.8)).id
  const ab = put({...B,antecedent:A,confidence:0.9})
  const ba = put({...B,antecedent:{...A,negated:true},confidence:0.1})
  for (const id of [a,ab,ba]) endorse(id)
  consolidate({include:[a,ab,ba]})
  const b = m.remember(B).id
  const wrong = m.remember(quote(b,0.99)).id
  const right = m.remember(quote(b,0.74)).id
  assert.equal(consolidate({include:[wrong]}).blocked[0].reason,'estimate_conflict')
  assert.equal(consolidate({include:[right]}).adopted,1)
  const result = await m.recall({agent,query:'Alice',goal:B})
  assert.deepEqual(result.sources.reports,[])
  const evidence = result.evidence.find(r => r.via===a)
  assert.deepEqual(evidence.issuers,[{issuer:'甲',priority:2,time:a}])
  assert.equal(evidence.sources.reports[0].what[0],'msg42#3')
  assert.deepEqual(result.verification.positive.steps,[a,ab])
  assert.deepEqual(result.verification.positive.supplemental,[ba])
  assert.equal((await prove(B)).positive.confidence,0.74)
  const library = m.query({library:true,agent}).records
  assert.equal(library.filter(row=>row.kind==='input').length,3)
  assert.equal(library.find(row=>row.kind==='proof').key,result.personal[0].key)
  assert.deepEqual(m.query({library:true,agent:'其他人'}).records,m.query({library:true}).records)
})

test('explicit Lean repair of a derived goal releases terminal steps and leaves shared antecedents intact', async t => {
  const {put,endorse,consolidate,prove} = setup(t)
  const inputs = [put(A),put({...B,antecedent:A}),put(D),put({...B,antecedent:D}),put({...C,antecedent:A})]
  for (const id of inputs) endorse(id)
  const task = consolidate({include:inputs}).tasks.find(t => t.kind==='belief' && t.goal.args[1]==='通行证')
  consolidate({adopt:[task.key]})
  const denial = put({...B,negated:true})
  endorse(denial,{issuer:'乙',priority:2,time:200,force:true})
  assert.deepEqual(consolidate({include:[denial]}).changes,[])
  const spill = consolidate({repair:{opinion:denial,side:'lean'}})
  assert.deepEqual(spill.pending.map(x=>x.opinion),[inputs[1],inputs[3],denial])
  assert.equal(spill.returned[0].reason,'lost_support')
  assert.equal((await prove(B)).status,'unknown')
  assert.equal((await prove(C)).status,'supported')
  assert.equal(consolidate({resolve:true}).blocked[0].reason,'authority_tie')
  endorse(denial,{issuer:'丙',priority:3,time:99,force:true})
  consolidate({resolve:true})
  assert.equal((await prove(B)).status,'refuted')
  assert.equal((await prove(C)).status,'supported')
})

test('attesting a report only attests the report, scoped occurrences remain separate', async t => {
  const {m,endorse,prove,consolidate} = setup(t)
  const fact = m.remember({...A,source:origin})
  const heard = m.remember(quote(fact.speech,1)).id
  endorse(heard)
  consolidate({include:[heard]})
  assert.equal((await prove({ref:fact.speech})).status,'supported')
  assert.equal((await prove(A)).status,'unknown')
  const event = id => ({relation:'发生在',args:[{ref:fact.id},id]})
  const first = m.remember(event('E0')).id
  const via = m.remember(quote(first,0.6)).id
  endorse(via)
  consolidate({include:[via]})
  assert.equal((await prove(event('E0'))).positive.confidence,0.6)
  assert.equal((await prove(event('E1'))).status,'unknown')
  assert.equal((await prove(A)).status,'unknown')
})

test('authorized estimates cannot conceal an incompatible conditional derivation in either insertion order', async t => {
  for (const reverse of [false,true]) {
    const {put,endorse,prove,consolidate} = setup(t)
    const root = put({...A,confidence:0.8})
    const rule = put({...B,antecedent:A,confidence:0.9})
    const direct = put({...B,confidence:0.99})
    const include = reverse ? [root,direct,rule] : [root,rule,direct]
    include.forEach((id,i)=>endorse(id,{time:i+1}))
    const check = consolidate({include})
    assert.equal(check.blocked.length,1)
    assert.equal(check.blocked[0].opinion,include[2])
    const mismatch = check.blocked[0].conflicts.find(p=>p.estimate===direct)
    assert.equal(mismatch.verification.estimateConflict,true)
    assert.deepEqual(mismatch.verification.positive.bounds,[0.72,0.92])
    const old = (await prove(B)).positive
    assert.deepEqual(old.steps,reverse ? [direct] : [root,rule])
  }
})

test('a changed public premise is reported on contact and stays read-only through repair', async t => {
  const old = { ...process.env }
  try {
    process.env.MEMLEAN_COMMONLIB = '0'
    const {path,put,endorse,consolidate} = setup(t)
    const west = { relation:'升起于', args:['太阳','西边'] }
    const a = put(west)
    endorse(a)
    const {library} = consolidate({include:[a]})
    process.env.MEMLEAN_IMPORTS = library.path
    assert.throws(()=>new Memory(path),/独立前提/)
    delete process.env.MEMLEAN_IMPORTS
    delete process.env.MEMLEAN_COMMONLIB
    const fresh = new Memory(path)
    try {
      assert.equal(fresh.cognize({reviewer,resolve:true}).active,1)
      const conflict = await fresh.recall({agent,goal:west,query:'太阳'})
      assert.equal(conflict.findings[0].reason,'fixed_library')
      assert.equal(conflict.verification.status,'conflict')
      const result = fresh.cognize({reviewer,repair:{opinion:a,side:'lean'}})
      assert.equal(result.active,0)
      assert.equal(result.pending[0].reason,'lean_repair')
      assert.equal(result.library.entries,0)
      assert.equal((await fresh.recall({agent,goal:west,query:'太阳'})).verification.status,'refuted')
    } finally { fresh.close() }
  } finally {
    for (const k of ['MEMLEAN_COMMONLIB','MEMLEAN_IMPORTS']) {
      if (old[k]===undefined) delete process.env[k]
      else process.env[k]=old[k]
    }
  }
})
