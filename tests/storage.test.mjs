import { knowledge } from './knowledge.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { Memory } from '../dist/memory.js'
import { privateName } from '../dist/private.js'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'memlean-graph-'))
  const handles = new Set()
  function track(handle) {
    handles.add(handle)
    return handle
  }
  function close(handle) {
    handle.close()
    handles.delete(handle)
  }
  const prev = process.env.MEMLEAN_IMPORTS
  delete process.env.MEMLEAN_IMPORTS
  t.after(() => {
    if (prev === undefined) delete process.env.MEMLEAN_IMPORTS
    else process.env.MEMLEAN_IMPORTS = prev
    for (const handle of handles) handle.close()
    rmSync(dir, { force: true, recursive: true, maxRetries: 3 })
  })
  return { dir, path: join(dir, 'writer.sqlite'), track, close }
}

const A = { relation: '持有', args: ['小林', '白卡'] }
const B = { relation: '可进入', args: ['小林', '北馆'] }
const C = { relation: '可查阅', args: ['小林', '档案'] }
const review = { reviewer: '小澄' }
const count = (db, table) => db.prepare('SELECT count(*) n FROM ' + table).get().n

const p = { relation: '喜欢', args: ['CyanFalse', '苹果'], confidence: 1 }
const ref = (id) => ({ ref: id })
const op = (who, content, confidence) => ({ relation: '认为', args: [who, content], confidence })
const agent = review.reviewer

test('an external private Lean program can declare E and R independently of its P', t => {
  const {dir, track} = fixture(t)
  const module = privateName(agent)
  const path = join(dir, module + '.lean')
  writeFileSync(path, `import MemLean.Core.BaseLib
import Lean.Elab.Command
open MemLean MemLean.Core.BaseLib
run_cmd do
  if (← Lean.getEnv).contains \`MemLean.Core.CommonLib.library then
    throwError "BaseLib unexpectedly imported CommonLib"
def ${module}.library : Library where
  owner := ⟨"${agent}"⟩
  declaredEntities := [⟨"资料室"⟩]
  declaredRelations := [⟨"借阅"⟩, ⟨"相信"⟩]
  entries := [given "card" (.triple (.entity ⟨"Alice"⟩) ⟨"持有"⟩ (.entity ⟨"白卡"⟩))]
`)
  process.env.MEMLEAN_IMPORTS = path
  const m = track(new Memory(':memory:'))
  const {imported,records} = m.query({library:true, agent})
  assert.deepEqual(imported.entities, [agent,'资料室','Alice','白卡'])
  assert.ok(imported.relations.includes('借阅') && imported.relations.includes('持有'))
  assert.ok(imported.relations.includes('认为') && !imported.relations.includes('相信'))
  assert.equal(imported.propositions,1)
  assert.equal(records.filter(r => r.owner === agent).length,1)
  assert.equal(m.query({library:true,agent:'其他人'}).imported,undefined)
  assert.equal(m.query({library:true}).imported,undefined)
  assert.deepEqual(m.query({}).records,[])
})

test('Cognize internalizes Alice only in the owner’s Lean program alongside shared beliefs', async t => {
  const { path, track, close } = fixture(t)
  const previous = process.env.MEMLEAN_COMMONLIB
  t.after(() => {
    if (previous === undefined) delete process.env.MEMLEAN_COMMONLIB
    else process.env.MEMLEAN_COMMONLIB = previous
  })
  const alice = { relation:'喜欢吃', args:['Alice','苹果（水果）'] }
  const mac = { relation:'类别', args:['MacBook','苹果笔记本'] }
  const ask = async (db, goal, subject = agent) =>
    (await db.recall({agent:subject, goal, query:goal.args[0]})).verification
  process.env.MEMLEAN_COMMONLIB = '0'
  const empty = track(new Memory(':memory:'))
  assert.equal((await ask(empty, mac)).status,'unknown')
  assert.equal(empty.query({library:true}).common,undefined)
  delete process.env.MEMLEAN_COMMONLIB
  const m = track(new Memory(path))
  const p1 = m.remember(alice).id
  const p2 = m.remember({relation:'赞同', args:[agent,ref(p1)]}).id
  assert.equal((await ask(m,alice)).status,'unknown')
  assert.equal((await ask(m,mac)).status,'supported')
  const { library } = m.cognize({...review,include:[p2]})
  const source = readFileSync(library.path,'utf8')
  assert.match(source,/def inputs : Library/)
  assert.equal(dirname(library.path), knowledge)
  assert.equal(basename(library.path), library.module + '.lean')
  const other = track(new Memory(join(dirname(path),'second.sqlite')))
  const second = other.cognize({...review,exportLibrary:true}).library
  assert.notEqual(second.module,library.module)
  assert.equal(dirname(second.path),knowledge)
  assert.notEqual(second.path,library.path)
  assert.equal(readFileSync(library.path,'utf8'),source)
  assert.match(source,/import MemLean.Core.BaseLib/)
  assert.doesNotMatch(source,/import MemLean.Core.CommonLib/)
  assert.match(source,/喜欢吃/)
  assert.doesNotMatch(source,/赞同|MacBook|苹果公司/)
  assert.equal((await ask(m,alice)).status,'supported')
  assert.equal((await ask(m,alice, '常识')).status,'unknown')
  assert.equal((await ask(m,alice, '其他人')).status,'unknown')
  const who = {query:'谁喜欢吃苹果',pattern:{relation:'喜欢吃',args:[{var:'Who'},'苹果（水果）']}}
  assert.deepEqual((await m.recall({...who,agent})).libraryMatches.map(x=>x.binding), [{Who:'Alice'}])
  assert.deepEqual((await m.recall({...who,agent:'其他人'})).libraryMatches, [])
  const selected = m.cognize({...review, exportInputs:[]}).library
  assert.equal(selected.entries,0)
  assert.notEqual(selected.path,library.path)
  assert.equal(dirname(selected.path),knowledge)
  assert.equal(selected.module,library.module + '_export')
  assert.equal(readFileSync(library.path,'utf8'),source)
  close(m)
  const reopened = track(new Memory(path))
  const proof = await ask(reopened,alice)
  assert.equal(proof.status,'supported')
  assert.deepEqual(proof.positive.steps,[p2])
  assert.equal(proof.positive.confidence,1)
  close(reopened)
  // An active SQL marker cannot replace the verified Lean inputs.
  writeFileSync(library.path,source.replace('喜欢吃','拒绝吃'))
  const broken = track(new Memory(path))
  await assert.rejects(ask(broken,alice), /本地私人库/)
  assert.throws(()=>broken.cognize({...review}), /本地私人库/)
  broken.cognize({...review,exportLibrary:true})
  assert.equal(readFileSync(library.path,'utf8'),source)
  close(broken)
  rmSync(path)
  process.env.MEMLEAN_IMPORTS = library.path
  const imported = track(new Memory(':memory:'))
  assert.deepEqual(imported.query({}).records,[])
  assert.equal((await ask(imported,alice,'其他人')).status,'unknown')
  assert.equal((await ask(imported,alice,'常识')).status,'unknown')
  const key = 'lib:' + library.module + ':input_' + p2
  const read = await ask(imported,alice)
  assert.equal(read.status,'supported')
  assert.deepEqual(read.positive.steps,[key])
  const combined = { relation:'且', args:[alice,mac] }
  const joint = imported.check({agent, premises:[key,'lib:CommonLib:macbook'],goal:combined})
  assert.equal(joint.status,'supported')
  assert.deepEqual(new Set(joint.positive.steps),new Set([key,'lib:CommonLib:macbook']))
  assert.deepEqual(imported.query({}).records,[])
})

function approve(m, ids) {
  for (const opinion of ids) m.authorize({ ...review, opinion, issuer: 'fixture', priority: 1, time: opinion })
  return m.cognize({ ...review, include: ids })
}

test('event lookup, Wiki disambiguation and scoped recall share no implicit premises', async t => {
  const { path, track } = fixture(t)
  const m = track(new Memory(path))
  const db = track(new DatabaseSync(path))
  db.exec("INSERT INTO entities(id,name) VALUES (23,'Alice')")
  const put = (relation, a, b) => m.remember({ relation, args: [a, b] }).id
  const event = { entity: 'E0', wiki: 'Alice 购买电脑事件' }
  assert.equal(m.remember(event).stored, true)
  assert.equal(m.remember(event).stored, false)
  assert.deepEqual(m.query({ entity: 'E0' }).records, [])
  const buy = put('买下', 'Alice', '电脑')
  const first = put('发生在', ref(buy), 'E0')
  const pay = put('支付', 'Alice', '5000元')
  const paid = put('发生在', ref(pay), 'E0')
  const place = put('地点', 'E0', '上海')
  const second = put('发生在', ref(buy), 'E1')
  put('发生在', ref(put('支付', 'Alice', '4200元')), 'E1')
  assert.equal(db.prepare('SELECT subject_entity FROM propositions WHERE id=?').get(buy).subject_entity, 23)
  assert.deepEqual(m.query({ references: buy, relation: '发生在' }).records.map(p => p.id), [first, second])
  const context = m.query({ entity: 'E0', depth: 1 })
  const actions = context.records.filter(p => p.relation !== '类别')
  assert.deepEqual(actions.map(p => p.id), [first, paid, place])
  assert.deepEqual(actions[1].args[0].args, ['Alice', '5000元'])
  assert.deepEqual(context.records.filter(p => p.relation === '类别').map(p => p.args), [['E0', '事件']])
  assert.equal(context.entityInfo.wiki, event.wiki)
  const via = m.remember(op(agent, ref(first), 0.8)).id
  assert.deepEqual(m.query({ references: first }).records.map(p => p.id), [via])
  const ask = async id => (await m.recall({ agent, reading: [via], query: 'Alice 购买电脑', goal: ref(id) })).readingVerification
  const evidence = await ask(first)
  assert.equal(evidence.positive.confidence, 0.8)
  for (const id of [second, buy, paid]) assert.equal((await ask(id)).status, 'unknown')
  m.remember({ entity: 'E0', wiki: '另一种描述' })
  assert.deepEqual(await ask(first), evidence)
  assert.equal(m.remember({ entity: 'E0', wiki: null }).stored, true)
  assert.equal(m.query({ entity: 'E0' }).entityInfo.wiki, null)
  assert.deepEqual(m.query({ entity: 'E0' }).records, context.records)
  const fruit = put('消歧义', '苹果', '苹果（水果）')
  const firm = put('消歧义', '苹果', '苹果公司')
  const total = count(db, 'propositions')
  m.remember({ entity: '苹果（水果）', wiki: '果园种植的作物' })
  m.remember({ entity: '苹果公司', wiki: '生产移动设备。iPhone 属于苹果手机。' })
  assert.throws(() => m.remember({ ...event, ...A }))
  assert.equal(count(db, 'propositions'), total)
  const goal = { relation: '属于类别', args: ['iPhone', '苹果手机'] }
  for (const [query, id, name] of [['果园种植', fruit, '苹果（水果）'], ['移动设备', firm, '苹果公司']]) {
    const result = await m.recall({ query, goal, limit: 1 })
    assert.equal(result.entityHints[0].entity, name)
    assert.equal(result.candidates[0].variants[0].id, id)
    assert.equal(result.verification.status, 'unknown')
  }
  assert.equal((await m.recall({ query: '苹果手机', goal })).knowledge, undefined)
  const known = await m.recall({query:'苹果笔记本', goal:{...goal, args:['MacBook','苹果笔记本']}})
  assert.deepEqual(known.verification.positive.steps, ['lib:CommonLib:macbook'])
})

test('paper table 1: expand either endpoint, count occurrences, reuse four rows', (t) => {
  const { path, track } = fixture(t)
  const m = track(new Memory(path))
  const q = m.remember(op('Nyirusu', p, 0.8)).id
  const s = m.remember(op('AgentB', p, 0.35)).id
  const id = m.remember({ relation: '关联', args: [ref(q), ref(s)] }).id
  const at = (depth) => m.query({ id, depth }).records[0]
  assert.deepEqual(at(0).args, [ref(q), ref(s)])
  assert.deepEqual(at(0).counts, { E: 0, P: 2, R: 1 })
  assert.deepEqual(at(1).counts, { E: 2, P: 2, R: 3 })
  assert.deepEqual(at(2).counts, { E: 6, P: 0, R: 5 })
  assert.deepEqual(at(2).args[0].args[1], p)
  assert.deepEqual(at(2).args[1].args[1], p)
  const submitted = m.remember(p)
  assert.equal(submitted.id,1)
  assert.equal(submitted.stored,false)
  assert.equal(submitted.firstStandalone,true)
  assert.deepEqual(submitted.warnings,['duplicate'])
  assert.equal(m.remember(op('AgentB', ref(1), 0.35)).id, s)
  const db = track(new DatabaseSync(path))
  for (const table of ['entities', 'propositions']) assert.equal(count(db, table), 4)
  assert.equal(count(db, 'relations'), 3)
  const sql = readFileSync(new URL('../paper/Example.sql', import.meta.url), 'utf8')
  const counts = db.prepare(sql).all()
  assert.equal(counts.length, 3)
  for (const { depth, E, P, R, invariant } of counts) {
    assert.deepEqual({ E, P, R }, at(depth).counts)
    assert.equal(invariant, 1)
  }
  for (const table of ['claims', 'proposition_args']) {
    assert.equal(db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(table), undefined)
  }
  assert.deepEqual(
    db
      .prepare('SELECT object_prop FROM propositions WHERE relation_id=?')
      .all('认为')
      .map((v) => v.object_prop),
    [1, 1],
  )
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  assert.throws(() => db.exec('UPDATE propositions SET subject_prop=id WHERE id=4'), /CHECK/)
  assert.throws(() => db.exec('UPDATE propositions SET object_entity=1 WHERE id=4'), /CHECK/)
  assert.throws(() => db.prepare('DELETE FROM entities').run(), /FOREIGN KEY/)
  const occurrence = m.remember({ relation: '发生于', args: [ref(q), '事件001'] })
  assert.deepEqual(m.query({id:occurrence.id,depth:0}).records[0].args,[ref(q),'事件001'])
  assert.deepEqual(m.query({entity:'事件001',relation:'类别'}).records.map(r=>r.args),[['事件001','事件']])
  assert.equal(m.remember({ relation: '关联', args: [ref(s), ref(q)] }).stored, true)
  assert.throws(() => m.remember({ relation: '关联', args: [{ ...A }, '苹果'] }), /关联/)
  assert.equal(count(db, 'propositions'), 7)
  assert.equal(count(db, 'entities'), 6)
  assert.throws(() => m.remember({ relation: '太多', args: ['一', '二', '三'] }))
})

test('unit defaults are canonical across nesting, storage and conditional reasoning', async t => {
  const { path, track } = fixture(t)
  const m = track(new Memory(path))
  const db = track(new DatabaseSync(path))
  const apple = { relation:'喜欢吃', args:['Alice','苹果（水果）'] }
  const subject = m.remember(apple).id
  const read = m.remember({agent:'Bob', ...apple}).id
  assert.equal(m.remember(op('Bob',ref(subject))).id, read)
  assert.equal(m.query({relation:'喜欢吃'}).records.length, 1)
  const result = await m.recall({agent:'Bob',reading:[read],query:'Alice',goal:apple})
  assert.equal(result.verification.status,'unknown')
  assert.equal(result.readingVerification.status,'supported')
  assert.equal(result.readingVerification.positive.confidence,1)
  assert.deepEqual(result.readingVerification.positive.bounds,[1,1])
  assert.equal(result.sources.records[0].confidence,1)
  const certain = m.remember({...apple,confidence:1}).id
  assert.equal(certain,subject)
  assert.equal(m.remember(op('Bob',{...apple,confidence:1},1)).id,read)
  const bob = m.query({id:read}).records[0]
  assert.equal(bob.confidence,1)
  assert.equal(bob.args[1].confidence,1)
  assert.throws(() => m.remember({...apple,confidence:null}))
  assert.throws(() => db.prepare('UPDATE propositions SET confidence=NULL WHERE id=?').run(subject), /NOT NULL/)
  const schema = db.prepare('PRAGMA table_info(propositions)').all().find(row=>row.name==='confidence')
  assert.equal(schema.dflt_value,'1')
  const less = m.remember({agent:'Bob',...apple,confidence:0.8}).id
  const checked = m.check({agent:'Bob',premises:[less],goal:apple})
  assert.equal(checked.positive.confidence,0.8)
  assert.equal(checked.estimateConflict,undefined)
  assert.equal(m.query({id:less,depth:0}).records[0].args[1].ref,subject)
  const at = context => ({ relation:'限定', args:[ref(subject),context] })
  const last = m.remember({...at('去年夏天'),confidence:1}).id
  const check = (premises,goal) => m.check({premises,goal,belief:true})
  assert.equal(check([last],{...at('去年夏天'),relation:'适用于'}).positive.confidence,1)
  assert.equal(check([last],apple).status,'unknown')
  assert.equal(check([last],at('今年夏天')).status,'unknown')
  assert.equal(check([certain],at('去年夏天')).status,'unknown')
  const hungry = { relation:'状态', args:['Alice','饿'] }
  const context = m.remember(hungry).id
  const qualified = m.remember(at(hungry)).id
  assert.equal(check([qualified,context],apple).status,'unknown')
  const yes = m.remember({...apple,antecedent:hungry,confidence:0.8}).id
  const no = m.remember({...apple,antecedent:{...hungry,negated:true},confidence:0.2}).id
  assert.deepEqual(check([context,yes,no],apple).positive.bounds,[0.8,0.8])
  assert.equal(check([yes,no],apple).status,'unknown')
  const never = m.remember({...hungry,confidence:0}).id
  const zero = check([never,yes,no],apple)
  assert.equal(zero.positive.confidence,0.2)
  assert.equal(zero.reliable,false)
  const rule = m.remember({...apple,agent:'Bob',antecedent:hungry,confidence:0.8}).id
  assert.equal(m.remember(op('Bob',ref(yes))).id,rule)
})

test('one recursive statement stores a shared graph and keeps each attitude in scope', async t => {
  const m = new Memory(':memory:')
  t.after(() => m.close())
  const trait = { relation:'具有特征', args:['唐宁','细心'] }
  const degree = { relation:'程度', args:[trait,'相当'] }
  const opinion = op('陈梨',degree,0.7)
  const nested = op('乔安',opinion,0.8)
  const { id } = m.remember(nested)
  assert.equal(id,4)
  assert.equal(m.remember(nested).stored,false)
  assert.equal(m.remember({relation:'且',args:[nested,nested]}).id,5)
  const rows = m.query({depth:0}).records
  assert.deepEqual(rows.map(r => r.args),[
    ['唐宁','细心'],[ref(1),'相当'],['陈梨',ref(2)],['乔安',ref(3)],[ref(4),ref(4)],
  ])
  const ask = (agent, goal) => m.check({agent,premises:[id],goal})
  assert.equal(ask('乔安',opinion).positive.confidence,0.8)
  assert.equal(ask('乔安',degree).status,'unknown')
  assert.equal(ask('陈梨',degree).status,'unknown')
  const view = await m.recall({agent:'陈梨',reading:[3],query:'唐宁',goal:degree})
  assert.equal(view.readingVerification.positive.confidence,0.7)
  assert.equal(view.verification.status,'unknown')
  assert.equal(m.check({premises:[id],goal:nested}).status,'supported')
})

test('a rejected outer relation or missing reference rolls back the entire nested write', t => {
  const {path,track}=fixture(t)
  const m=track(new Memory(path))
  const db=track(new DatabaseSync(path))
  const inner=op('陈梨',{ relation:'喜欢', args:['唐宁','滑雪'] })
  assert.throws(()=>m.remember({relation:'程度',args:[inner,inner]}),/程度/)
  assert.throws(()=>m.remember({relation:'且',args:[inner,ref(987)]}),/987/)
  assert.throws(()=>m.remember(op('乔安',{...inner,agent:'其他人'})))
  for(const table of ['entities','relations','propositions']) assert.equal(count(db,table),0)
})

test('an existing condition must match both the content and the reading of the new opinion', t => {
  const m = new Memory(':memory:')
  t.after(() => m.close())
  const has = { relation: '有', args: ['陆可', '门票'] }
  const enter = { relation: '处于状态', args: ['陆可', '可入场'] }
  const rule = m.remember(op('温岚', { relation: '蕴含', args: [has, enter] })).id
  const [condition] = m.query({ entity: '陆可', relation: '有' }).records
  const ask = (relation, content) => {
    const premise = m.remember({ relation, args: ['温岚', content] }).id
    return m.check({ agent: '温岚', premises: [rule, premise], goal: enter })
  }
  assert.equal(ask('认为', { ...has, relation: '持有' }).status, 'unknown')
  assert.equal(ask('说', ref(condition.id)).status, 'unknown')
  assert.equal(ask('认为', { ...has, negated: true }).status, 'unknown')
  assert.equal(ask('认为', ref(condition.id)).status, 'supported')
})

test('bounded queries remain usable on a deeply shared graph', async (t) => {
  const m = new Memory(':memory:')
  t.after(() => m.close())
  let id = m.remember(p).id
  for (let i = 0; i < 128; i++) id = m.remember({ relation: '组合', args: [ref(id), ref(id)] }).id
  const at = (depth) => m.query({ id, depth }).records[0]
  assert.deepEqual(at(0).args, [ref(id - 1), ref(id - 1)])
  for (let i = 0; i < 9; i++) {
    const { E, P, R } = at(i).counts
    assert.equal(E + P, R + 1)
    assert.equal(R, 2 ** (i + 1) - 1)
  }
  assert.throws(() => at(64), /1024/)
  const foreign = m.remember(op('Other', ref(id), 0.9)).id
  assert.equal(m.check({ agent, premises: [id, foreign], goal: p }).status, 'unknown')
  assert.ok((await m.recall({ query: '苹果' })).warnings.includes('oversized_candidates_skipped'))
})

test('one-layer readings preserve attribution, negatives, and independent contexts', async (t) => {
  const { path, track } = fixture(t)
  const m = track(new Memory(path))
  const q = m.remember(op('Nyirusu', p, 0.8)).id
  const s = m.remember(op('AgentB', p, 0.35)).id
  const w = m.remember(op('AgentC', p, 0.9)).id
  const nested = m.remember(op('Nyirusu', ref(w), 0.6)).id
  const no = m.remember({ ...op('AgentC', p, 0.65), negated: true }).id
  const input = [1, q, s, nested, no]
  const ask = async (agent, reading = input, goal = p) =>
    (await m.recall({ agent, reading, goal, query: '苹果' })).readingVerification
  assert.equal((await ask('Nyirusu')).positive.confidence, 0.8)
  assert.equal((await ask('AgentB')).positive.confidence, 0.35)
  assert.equal((await ask('AgentC')).status, 'unknown')
  assert.equal((await ask('AgentC', [w])).positive.confidence, 0.9)
  assert.equal((await ask('Nyirusu', [nested])).status, 'unknown')
  assert.equal((await ask('Nyirusu', [nested], ref(w))).positive.confidence, 0.6)
  assert.equal((await ask('other')).status, 'unknown')
  const bare = m.remember(p)
  assert.equal(bare.stored, false)
  assert.equal((await m.recall({ query: '苹果', goal: p })).verification.status, 'unknown')
  assert.equal((await ask('Nyirusu', [bare.id])).status, 'unknown')
  assert.equal(m.check({ agent: 'AgentC', premises: [no], goal: p }).status, 'unknown')
  const agreed = m.remember({ relation: '赞同', args: ['AgentC', ref(1)], confidence: 0.3 }).id
  const heard = m.remember({ relation: '听说', args: ['AgentC', ref(1)], confidence: 0.3 }).id
  assert.equal((await ask('AgentC', [agreed])).positive.confidence, 0.3)
  assert.equal((await ask('AgentC', [heard])).status, 'unknown')
  assert.equal((await ask('Nyirusu', [agreed])).status, 'unknown')
  const denied = m.remember(op('AgentB', { ...p, negated: true }, 0.2)).id
  assert.equal((await ask('AgentB', [denied])).negative.confidence, 0.2)
  assert.equal((await ask('AgentB', [denied, s])).status, 'conflict')
  assert.equal((await ask('Nyirusu', [denied, s, q])).reliable, true)
  assert.equal(m.check({ premises: [bare.id], goal: p }).status, 'supported')
  assert.equal(m.check({ agent: 'Nyirusu', premises: [bare.id], goal: p }).status, 'unknown')
  await assert.rejects(m.recall({ query: '苹果', reading: [q] }), /agent/)
  assert.throws(() => m.cognize({ reviewer: 'AgentC', reading: [q], include: [q] }), /前提/)
})

test('Lean imports preserve the owner and selected interface without its source database', async (t) => {
  const { path, dir, track, close } = fixture(t)
  const w = track(new Memory(path))
  const reading = [
    { ...A, confidence: 0.8 },
    { ...B, antecedent: A, confidence: 0.9 },
    { ...B, antecedent: { ...A, negated: true }, confidence: 0.1 },
    { ...C, antecedent: B, confidence: 0.5 },
  ].map((x) => w.remember({ ...x, agent }).id)
  const task = approve(w, reading).tasks.find((t) => t.goal?.relation === B.relation)
  const { library } = w.cognize({ ...review, adopt: [task.key], exportInputs: [reading[3]] })
  const live = w.query({ agent, library:true }).records.find(r => r.key === task.key)
  assert.equal(live.confidence, 0.74)
  assert.deepEqual(live.bounds, [0.74, 0.74])
  const source = readFileSync(library.path, 'utf8')
  assert.match(source, /theorem belief_/)
  assert.doesNotMatch(source, /\bsorry\b|\baxiom\b/)
  assert.equal(library.entries, 2)
  close(w)
  rmSync(path)
  process.env.MEMLEAN_IMPORTS = library.path
  const r = track(new Memory(join(dir, 'empty.sqlite')))
  assert.deepEqual(r.query({}).records, [])
  assert.deepEqual(r.query({library:true}).records.map(row=>row.owner),Array(7).fill('常识'))
  const prefix = 'lib:' + library.module + ':'
  const prior = prefix + task.key,
    rule = prefix + 'input_' + reading[3]
  const imported = r.query({ agent, id: prior }).records[0]
  assert.equal(imported.confidence, live.confidence)
  assert.deepEqual(imported.bounds, live.bounds)
  const recall = async (goal, who = agent, reading) => {
    const result = await r.recall({ goal, query: '小林', agent: who, reading })
    return reading ? result.readingVerification : result.verification
  }
  assert.equal((await recall(A)).status, 'unknown')
  assert.equal((await recall(B, 'other')).status, 'unknown')
  assert.throws(() => r.check({ agent: 'other', premises: [prior], goal: B }), /主体/)
  assert.deepEqual((await recall(C)).positive.bounds, [0.37, 0.63])
  const final = r.remember({ ...C, antecedent: { ...B, negated: true }, confidence: 0.2, agent }).id
  const v = await recall(C, agent, [final])
  assert.deepEqual(v.positive.steps, [prior, rule])
  assert.deepEqual(v.positive.supplemental, [final])
  assert.equal(v.positive.confidence, 0.422)
  assert.deepEqual(r.check({ agent, premises: [prior, rule, final], goal: C }), v)
  const denial = r.remember({ ...B, negated: true, agent }).id
  assert.equal((await recall(C, agent, [final, denial])).reliable, false)
  writeFileSync(library.path, source.replace('(.modusPonens', '(badProof'))
  assert.throws(() => new Memory(':memory:'), /导入私人库失败/)
})

test('quoted nodes, negative theorems and interval priors survive two Lean imports', async (t) => {
  const { path, dir, track, close } = fixture(t)
  const w = track(new Memory(path))
  const reading = [
    { ...A, confidence: 0.8 },
    { ...B, antecedent: A, negated: true, confidence: 0.9 },
    op('某"人\\甲', C),
  ].map((x) => w.remember({ ...x, agent }).id)
  const task = approve(w, reading).tasks.find((t) => t.goal?.relation === B.relation)
  const { library } = w.cognize({ ...review, adopt: [task.key], exportInputs: [reading[2]] })
  assert.deepEqual(w.query({relation:'赞同'}).records, [])
  assert.deepEqual(w.query({agent,library:true}).records.find(r => r.key === task.key).bounds, [0.72,0.92])
  close(w)
  process.env.MEMLEAN_IMPORTS = library.path
  const next = track(new Memory(join(dir, 'next.sqlite')))
  const b = (await next.recall({ agent, goal: B, query: '北馆' })).verification
  assert.equal(b.status, 'refuted')
  assert.deepEqual(b.negative.bounds, [0.72, 0.92])
  assert.equal((await next.recall({ agent, goal: C, query: '档案' })).verification.status, 'unknown')
  const { id } = next.remember({ agent, ...C, antecedent: { ...B, negated: true }, confidence: 0.5 })
  const nextTask = approve(next, [id]).tasks.find((t) => t.goal?.relation === C.relation)
  assert.deepEqual(nextTask.verification.positive.bounds, [0.36, 0.64])
  process.env.MEMLEAN_IMPORTS = next.cognize({ ...review, adopt: [nextTask.key] }).library.path
  const last = new Memory(':memory:')
  t.after(() => last.close())
  const v = (await last.recall({ agent, goal: C, query: '档案' })).verification
  assert.deepEqual(v.positive.bounds, [0.36, 0.64])
  assert.equal(v.positive.confidence, null)
})

test('speech requires an independently recorded occurrence or original, even when the whole link is quoted', async t => {
  const {path,track,close}=fixture(t)
  const m=track(new Memory(path))
  const speech = {relation:'说',args:['Alice',A]}
  const occurrence = {relation:'发生在',args:[speech,'白卡办理说明会']}
  const citation = {relation:'原文',args:[speech,'说明会逐字稿']}
  const plan = value => ({relation:'计划',args:['Bob',value]})
  const sources = async (db,goal=A) => (await db.recall({query:'白卡',goal})).sources
  assert.throws(()=>m.remember({...speech,source:{who:'Alice',event:'重复包裹'}}),/同一人/)
  assert.deepEqual(m.query({}).records,[])
  m.remember(plan(speech))
  const [s] = m.query({relation:'说'}).records
  assert.deepEqual((await sources(m)).reports,[])
  assert.deepEqual((await sources(m,ref(s.id))).reports,[])
  m.remember(speech)
  m.remember({relation:'时间',args:[speech,'未来']})
  m.remember(plan(occurrence))
  m.remember(plan(citation))
  m.remember(plan({relation:'时间',args:['白卡办理说明会','明天']}))
  m.remember({...occurrence,negated:true})
  m.remember({...citation,negated:true})
  m.remember({relation:'发生在',args:[{...speech,negated:true},'取消的说明会']})
  const [link] = m.query({relation:'发生在'}).records
  assert.deepEqual((await sources(m)).reports,[])
  assert.deepEqual((await sources(m,ref(s.id))).events,[])
  assert.deepEqual((await sources(m,ref(link.id))).events,[])
  assert.deepEqual((await sources(m,ref(s.id))).originals,undefined)
  assert.throws(()=>m.remember({items:[occurrence,{relation:'且',args:['甲','乙']}]}),/回滚/)
  assert.deepEqual((await sources(m)).reports,[])
  const documented=m.remember(occurrence)
  assert.equal(documented.id,link.id)
  assert.equal(documented.firstStandalone,true)
  assert.equal(m.remember(occurrence).firstStandalone,undefined)
  m.remember(plan(occurrence))
  close(m)
  const reloaded=track(new Memory(path))
  const [actual]= (await sources(reloaded)).reports
  assert.equal(actual.speech,s.id)
  assert.equal(actual.occurrence,link.id)
  assert.deepEqual(actual.when,[])
  assert.deepEqual(actual.what,[])
  assert.deepEqual((await sources(reloaded,ref(link.id))).events,['白卡办理说明会'])
  reloaded.remember({...A,source:{who:'Alice',event:'补充答疑',where:'北馆',when:'周五',how:'视频'}})
  const reports=(await sources(reloaded)).reports
  assert.equal(reports.length,2)
  assert.deepEqual(reports[0],actual)
  assert.deepEqual(reports[1].where,['北馆'])
  assert.deepEqual(reports[1].when,['周五'])
  assert.deepEqual(reports[1].how,['视频'])
})

test('historical and quoted opinions do not nominate current conflicts without an independent submission',async t=>{
  const m=new Memory(':memory:')
  t.after(()=>m.close())
  const reviewer='Nyirusu'
  const opinion={relation:'赞同',args:[reviewer,A]}
  m.remember({relation:'时间',args:[opinion,'曾经']})
  m.remember(op('Bob',opinion))
  const [inner]=m.query({relation:'赞同'}).records
  const now=m.remember({relation:'反对',args:[reviewer,A]})
  assert.deepEqual(now.warnings,[])
  // Explicit hypothetical use still selects the exact requested node.
  assert.equal(m.check({agent:reviewer,premises:[inner.id],goal:A}).status,'supported')
  assert.equal(m.cognize({reviewer,include:[now.id]}).active,1)
  const recall=()=>m.recall({agent:reviewer,query:'白卡',goal:A})
  const before=await recall()
  assert.equal(before.verification.status,'refuted')
  assert.equal(before.findings,undefined)
  const submitted=m.remember(opinion)
  assert.equal(submitted.id,inner.id)
  assert.equal(submitted.stored,false)
  assert.ok(submitted.warnings.includes('conflict'))
  assert.deepEqual((await recall()).findings,[{reviewer,opinion:inner.id,reason:'direct_conflict',via:[now.id]}])
})

test('Cognize compares only independently recorded variants, even after catalog refresh',t=>{
  const m=new Memory(':memory:')
  t.after(()=>m.close())
  const reviewer='Nyirusu'
  const disputes=()=>m.cognize({reviewer,limit:8}).tasks.filter(task=>
    task.kind==='opposite'||task.kind==='different_confidence')
  const P={relation:'职业',args:['Alice','医生'],confidence:0.8}
  const past={relation:'时间',args:[P,'曾经']}
  const neg={...P,negated:true,confidence:0.2}
  const quoted={...P,negated:true,confidence:0.3}
  const id=m.remember(past).id
  const body=m.query({id,depth:0}).records[0].args[0].ref
  const other=m.remember(neg).id
  m.remember(op('Bob',quoted))
  assert.deepEqual(disputes(),[])
  // Promoting the cached subexpression adds only a complementary estimate.
  assert.equal(m.remember(P).id,body)
  assert.deepEqual(disputes(),[])
  const third=m.remember(quoted)
  assert.equal(third.firstStandalone,true)
  const [conflict]=disputes()
  assert.equal(conflict.kind,'opposite')
  assert.deepEqual(conflict.variantIds,[body,other,third.id])
  m.cognize({reviewer,completed:[conflict.key]})
  m.remember(op('Phoebe',{...P,confidence:0.1}))
  assert.deepEqual(disputes(),[])
})

test('past and current statements are separate even when their unqualified signs disagree',t=>{
  const m=new Memory(':memory:')
  t.after(()=>m.close())
  const reviewer='Nyirusu'
  const P={relation:'职业',args:['Alice','医生']}
  m.remember({relation:'时间',args:[P,'曾经']})
  const current=m.remember({...P,negated:true})
  const audit=()=>m.cognize({reviewer}).tasks.filter(task=>task.kind==='opposite')
  assert.deepEqual(audit(),[])
  const direct=m.remember(P)
  assert.equal(direct.firstStandalone,true)
  assert.deepEqual(audit().map(task=>task.variantIds),[[direct.id,current.id]])
})

test('opening a pre-timestamp file never fabricates submission times or rewrites its graph',t=>{
  const {path,track,close}=fixture(t)
  const db=track(new DatabaseSync(path))
  db.exec('CREATE TABLE propositions(id INTEGER PRIMARY KEY); INSERT INTO propositions VALUES (1); PRAGMA user_version = 6')
  close(db)
  const original=readFileSync(path)
  assert.throws(()=>new Memory(path),/新的 MEMLEAN_DB/)
  assert.deepEqual(readFileSync(path),original)
})

test('first creation and independent submission use stable batch times, without rewriting event or valid time',async t=>{
  const {path,track,close}=fixture(t)
  const m=track(new Memory(path))
  const first=Date.UTC(2026,11,17,10)
  const next=first + 90_000
  const now=t.mock.method(Date,'now',()=>first)
  const opinion=op('Nyirusu',A)
  const yesterday={relation:'时间',args:[opinion,'昨天']}
  const batch=m.remember({items:[yesterday,{...B,source:{who:'Bob',event:'纸质登记',when:'2025年春节'}}]})
  const [record,entry]=batch.results
  assert.equal(record.createdAtMs,first)
  assert.equal(record.recordedAtMs,first)
  assert.equal(entry.recordedAtMs,first)
  const lookup=(db,id)=>db.query({id,depth:0}).records[0]
  const child=lookup(m,record.id).args[0].ref
  assert.equal(lookup(m,child).createdAtMs,first)
  assert.equal(lookup(m,child).recordedAtMs,null)
  assert.equal(lookup(m,entry.occurrence).recordedAtMs,first)
  assert.equal(lookup(m,entry.speech).recordedAtMs,null)
  now.mock.mockImplementation(()=>next)
  assert.equal(m.remember(yesterday).recordedAtMs,first)
  assert.throws(()=>m.remember({items:[opinion,{relation:'且',args:['甲','乙']}]}),/回滚/)
  assert.equal(lookup(m,child).recordedAtMs,null)
  const independent=m.remember(opinion)
  assert.equal(independent.id,child)
  assert.equal(independent.createdAtMs,first)
  assert.equal(independent.recordedAtMs,next)
  close(m)
  now.mock.mockImplementation(()=>Date.UTC(2031,0,1))
  const again=track(new Memory(path))
  assert.equal(again.remember(opinion).recordedAtMs,next)
  assert.equal(lookup(again,record.id).args[1],'昨天')
  const answer=await again.recall({query:'北馆',goal:B})
  assert.deepEqual(answer.sources.reports[0].when,['2025年春节'])
  assert.equal(answer.sources.records[0].recordedAtMs,first)
  assert.equal(again.query({relation:'时间'}).records.length,2)
})

test('time references survive a restart as ordinary triples and stay with the right occurrence',async t=>{
  const {path,track,close}=fixture(t)
  const m=track(new Memory(path))
  const source={who:'Bob',event:'白卡办理说明会',when:{value:'昨天',reference:'首次接待日'}}
  const later={...source,event:'白卡办理复核会',when:{value:'昨天',reference:'第二次接待日'}}
  const first=m.remember({...A,source})
  const second=m.remember({...A,source:later})
  assert.equal(first.speech,second.speech)
  assert.notEqual(first.occurrence,second.occurrence)
  assert.deepEqual(m.query({relation:'时间'}).records.map(r=>r.args[1].args),
    [['昨天','首次接待日'],['昨天','第二次接待日']])
  const embedded=m.remember({relation:'时间',args:[source.event,B]})
  const timeRef=m.query({id:embedded.id,depth:0}).records[0].args[1]
  close(m)
  const db=track(new Memory(path))
  const {sources}=await db.recall({query:'白卡',goal:ref(first.speech)})
  assert.deepEqual(sources.events,[source.event,later.event])
  assert.deepEqual(sources.reports.map(r=>r.when),[[source.when,timeRef],[later.when]])
  assert.equal(db.query({id:timeRef.ref}).records[0].relation,B.relation)
})

test('a future reference inside an utterance does not create any reported inner occurrences',async t=>{
  const m=new Memory(':memory:')
  t.after(()=>m.close())
  const p=(relation,...args)=>({relation,args})
  const speech=p('说','Bob',A)
  const count=event=>p('次数',p('时间',speech,p('参照','曾经',p('参照','明天',event))),'两次')
  const event='Bob在北馆的预告_(采访记录B7)'
  const content=count(event)
  const item=m.remember({...content,source:{who:'Bob',event}})
  const goal=(value)=>m.recall({goal:value,query:'白卡'})
  assert.deepEqual((await goal(A)).sources.reports,[])
  assert.deepEqual((await goal(speech)).sources.reports,[])
  assert.equal((await goal(content)).sources.reports[0].occurrence,item.occurrence)
  assert.equal(m.query({relation:'发生在'}).records.length,1)
  assert.equal(m.check({premises:[item.id],goal:count('另一场采访')}).status,'unknown')
  const {E,P,R}=m.query({id:item.id,depth:2}).records[0].counts
  assert.equal(E+P,R+1)
})

test('a direct original attests only the exact speech it cites, not its content or a nested speaker',async t=>{
  const m=new Memory(':memory:')
  t.after(()=>m.close())
  const say=(speaker,p)=>({relation:'说',args:[speaker,p]})
  const inner=say('Alice',A)
  const ask=async goal=>(await m.recall({query:'白卡',agent:'Alice',goal})).sources.reports
  m.remember({...A,original:{name:'通行办法',wiki:'小林持有白卡。'}})
  m.remember({...say('Bob',inner),original:{name:'Bob的转述',wiki:'Alice 说小林持有白卡。'}})
  assert.deepEqual((await ask(inner)).map(r=>r.who),['Bob'])
  assert.deepEqual(await ask(A),[])
  for (let i=0;i<35;i++) m.remember(say('讲者'+i,A))
  const cited=m.remember({...say('CyanFalse',A),original:{name:'白卡记录',wiki:'小林持有白卡。'}})
  const [report]=await ask(A)
  assert.equal(report.speech,cited.id)
  assert.equal(report.event,null)
  assert.deepEqual(report.what,['白卡记录'])
  assert.deepEqual((await ask(ref(cited.id))).map(r=>r.speech),[cited.id])
  assert.equal((await m.recall({query:'白卡',agent:'CyanFalse',goal:A})).verification.status,'unknown')
})

test('BaseLib classifies events and originals and the Wiki preserves a shared quotation', async t => {
  const { path, track, close } = fixture(t)
  const m = track(new Memory(path))
  const db = track(new DatabaseSync(path))
  const base = m.query({library:true}).base
  assert.deepEqual(base.entities, ['BaseLib','事件','原文','曾经','现在','未来'])
  assert.equal(base.propositions, 0)
  const wiki = ' 2026 年 12 月 1 日\n小林持有白卡，可进入北馆。  '
  const source = {who:'前台',event:'发言001',what:'通知001',wiki}
  const speech = m.remember({...A,source})
  m.remember({...B,source})
  const total = count(db,'propositions')
  assert.deepEqual(m.query({entity:'通知001',relation:'类别'}).records.map(p=>p.args), [['通知001','原文']])
  assert.deepEqual(m.query({entity:'发言001',relation:'类别'}).records.map(p=>p.args), [['发言001','事件']])
  assert.equal(m.query({entity:'通知001',relation:'原文'}).records.length,2)
  const lookup = await m.recall({query:'原文',relations:true,limit:1})
  assert.equal(lookup.relations[0].objectCategory,'原文')
  assert.equal(m.cognize({reviewer:agent}).tasks.some(t=>t.kind==='entity_relation'),false)
  assert.equal(m.remember({...A,source}).occurrence,speech.occurrence)
  assert.throws(()=>m.remember({...C,source:{...source,event:'发言002',wiki:'改写'}}),/不同正文/)
  assert.throws(()=>m.remember({...C,source:{who:'前台',event:'发言002',wiki}}),/source.what/)
  assert.equal(count(db,'propositions'),total)
  assert.equal(m.query({entity:'发言002'}).entityInfo,null)
  close(m)
  const reloaded = track(new Memory(path))
  const answer = await reloaded.recall({query:'小林',agent,goal:A})
  assert.equal(answer.verification.status,'unknown')
  const [what] = answer.sources.reports[0].what
  assert.equal(reloaded.query({entity:what}).entityInfo.wiki,wiki)
  const link = reloaded.remember({relation:'原文来自',args:[ref(speech.id),what]})
  const again = await reloaded.recall({query:'小林',agent,goal:A})
  assert.deepEqual(again.sources.originals,[{id:link.id,content:speech.id,entity:what}])
  assert.equal(again.verification.status,'unknown')
  reloaded.remember({entity:what,wiki:null})
  assert.equal(reloaded.query({entity:what}).entityInfo.wiki,null)
  assert.equal(reloaded.query({id:link.id}).records[0].args[1],what)
})
