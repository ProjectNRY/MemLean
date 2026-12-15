import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
  assert.equal(count()-total,4)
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
  const ab = put({...B,when:A,confidence:0.9})
  const bc = put({...C,when:B,confidence:0.5})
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

test('removing one source rebuilds an adopted proof along an independent path', async t => {
  const {put,endorse,prove,consolidate} = setup(t)
  const ids = [put(A),put({...B,when:A}),put(D),put({...B,when:D})]
  for (const id of ids) endorse(id)
  const task = consolidate({include:ids}).tasks.find(t=>t.kind==='belief')
  consolidate({adopt:[task.key]})
  assert.deepEqual((await prove(B)).positive.steps,ids.slice(0,2))
  const other = put({...A,negated:true})
  endorse(other,{issuer:'乙',priority:1,time:99,force:true})
  assert.deepEqual(consolidate({include:[other]}).proofChanges,[])
  const out = consolidate({repair:{opinion:other,side:'lean'}})
  assert.equal(out.proofChanges[0].reason,'rebuilt')
  assert.deepEqual((await prove(B)).positive.steps,ids.slice(2))
  assert.equal(consolidate({resolve:true}).returned.length,0)
  assert.equal((await prove(A)).status,'supported')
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
  const ab = put({...B,when:A,confidence:0.9})
  const ba = put({...B,when:{...A,negated:true},confidence:0.1})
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
  assert.deepEqual(m.query({library:true,agent:'其他人'}).records,[])
})

test('explicit Lean repair of a derived goal releases terminal steps and leaves shared antecedents intact', async t => {
  const {put,endorse,consolidate,prove} = setup(t)
  const inputs = [put(A),put({...B,when:A}),put(D),put({...B,when:D}),put({...C,when:A})]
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
    const rule = put({...B,when:A,confidence:0.9})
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
  const {path,put,endorse,consolidate} = setup(t)
  const a = put(A)
  endorse(a)
  const {library} = consolidate({include:[a]})
  const old = { ...process.env }
  try {
    process.env.MEMLEAN_IMPORTS = library.path
    assert.throws(()=>new Memory(path),/独立前提/)
    delete process.env.MEMLEAN_IMPORTS
    const lib = path+'.json'
    writeFileSync(lib,JSON.stringify({ name:'test', axioms:[{id:'opposite',...A,negated:true}] }))
    process.env.MEMLEAN_BASELIB = lib
    const fresh = new Memory(path)
    try {
      assert.equal(fresh.cognize({reviewer,resolve:true}).active,1)
      const conflict = await fresh.recall({agent,goal:A,query:'Alice'})
      assert.equal(conflict.findings[0].reason,'fixed_library')
      assert.equal(conflict.verification.status,'conflict')
      const result = fresh.cognize({reviewer,repair:{opinion:a,side:'lean'}})
      assert.equal(result.active,0)
      assert.equal(result.pending[0].reason,'lean_repair')
      assert.equal(result.library.entries,0)
      assert.equal((await fresh.recall({agent,goal:A,query:'Alice'})).verification.status,'refuted')
    } finally { fresh.close() }
  } finally {
    for (const k of ['MEMLEAN_BASELIB','MEMLEAN_IMPORTS']) {
      if (old[k]===undefined) delete process.env[k]
      else process.env[k]=old[k]
    }
  }
})
