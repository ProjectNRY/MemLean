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
  assert.deepEqual(m.remember(p), { id: 1, stored: false, warnings: ['duplicate'] })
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
  const yes = m.remember({...apple,when:hungry,confidence:0.8}).id
  const no = m.remember({...apple,when:{...hungry,negated:true},confidence:0.2}).id
  assert.deepEqual(check([context,yes,no],apple).positive.bounds,[0.8,0.8])
  assert.equal(check([yes,no],apple).status,'unknown')
  const never = m.remember({...hungry,confidence:0}).id
  const zero = check([never,yes,no],apple)
  assert.equal(zero.positive.confidence,0.2)
  assert.equal(zero.reliable,false)
  const rule = m.remember({...apple,agent:'Bob',when:hungry,confidence:0.8}).id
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
  assert.equal(ask('曾说过', ref(condition.id)).status, 'unknown')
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
    { ...B, when: A, confidence: 0.9 },
    { ...B, when: { ...A, negated: true }, confidence: 0.1 },
    { ...C, when: B, confidence: 0.5 },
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
  const final = r.remember({ ...C, when: { ...B, negated: true }, confidence: 0.2, agent }).id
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
    { ...B, when: A, negated: true, confidence: 0.9 },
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
  const { id } = next.remember({ agent, ...C, when: { ...B, negated: true }, confidence: 0.5 })
  const nextTask = approve(next, [id]).tasks.find((t) => t.goal?.relation === C.relation)
  assert.deepEqual(nextTask.verification.positive.bounds, [0.36, 0.64])
  process.env.MEMLEAN_IMPORTS = next.cognize({ ...review, adopt: [nextTask.key] }).library.path
  const last = new Memory(':memory:')
  t.after(() => last.close())
  const v = (await last.recall({ agent, goal: C, query: '档案' })).verification
  assert.deepEqual(v.positive.bounds, [0.36, 0.64])
  assert.equal(v.positive.confidence, null)
})

test('BaseLib classifies events and originals and the Wiki preserves a shared quotation', async t => {
  const { path, track, close } = fixture(t)
  const m = track(new Memory(path))
  const db = track(new DatabaseSync(path))
  const base = m.query({library:true}).base
  assert.deepEqual(base.entities, ['BaseLib','事件','原文'])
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
