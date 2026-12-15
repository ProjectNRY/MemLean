import assert from 'node:assert/strict'
import test from 'node:test'
import { Memory } from '../dist/memory.js'
import { and, apply, assess, bind, check, definition, entity, equivalent, implies, not, or, readOpinion, relation } from '../dist/index.js'

const pair = (r,a,b) => apply(relation(r),[a,b])
const fact = x => pair('持有',entity('Alice'),entity(x))
const a = fact('白卡'), b = fact('通行证'), c = fact('钥匙')

test('a triple always has two endpoints, BaseLib defines sorts together with meaning', () => {
  assert.throws(() => apply(relation('任意'), []))
  assert.throws(() => apply(relation('任意'), [a,b,c]))
  assert.throws(() => pair('任意',a,relation('喜欢')))
  assert.throws(() => pair('曾说过',a,b))
  assert.throws(() => pair('互斥',a,entity('条件')))
  assert.equal(definition('代号').meaning, 'opaqueRelation')
  assert.equal(definition('消歧义').meaning, 'disambiguates')
  assert.deepEqual(not(not(a)),a)
  const person = entity('小林')
  assert.deepEqual(readOpinion('小林',pair('反对',person,a)),not(a))
  assert.equal(readOpinion('小林',not(pair('认为',person,a))),null)
  assert.equal(readOpinion('小林',pair('曾说过',person,a)),null)
  assert.equal(check([pair('适用于',a,person)],a).status,'unknown')
})

test('logical triples support conversions, directed conditions and explicit conflict', () => {
  const prerequisite = pair('前提于',a,b)
  const excluded = pair('互斥',b,a)
  const contains = pair('包含',a,b)
  assert.equal(check([prerequisite],pair('成立需要',b,a)).status,'supported')
  assert.equal(check([a,prerequisite],b).status,'unknown')
  assert.equal(check([b,prerequisite],a).status,'supported')
  assert.equal(check([a,excluded],b).status,'refuted')
  assert.equal(check([excluded],pair('互斥',a,b)).status,'supported')
  assert.equal(check([contains,excluded],contains).status,'conflict')
  assert.equal(assess([contains,excluded],excluded).status,'conflict')
  assert.equal(assess([a,contains,excluded],b).status,'conflict')
  assert.equal(assess([a,contains,excluded],c).status,'unknown')
  assert.equal(check([a,equivalent(a,b)],b).status,'supported')
  assert.equal(check([b,equivalent(a,b)],a).status,'supported')
  assert.equal(check([a],or(a,b)).status,'supported')
  assert.equal(check([or(a,b)],a).status,'unknown')
  assert.equal(check([a,b,implies(and(a,b),c)],c).status,'supported')
  assert.equal(check([a,implies(and(a,b),c)],c).status,'unknown')
  assert.equal(assess([a,b,implies(and(a,b),c)],c).positive.confidence,null)
  assert.equal(check([a,pair('曾说过',entity('小林'),contains)],b).status,'unknown')
})

test('variable binding keeps name, sense and requested value separate', async t => {
  const m = new Memory(':memory:')
  t.after(()=>m.close())
  const x = {var:'x'}
  const put = (relation, ...args) => m.remember({relation,args}).id
  put('消歧义','苹果','苹果公司')
  put('消歧义','苹果','苹果（水果）')
  const dev = put('开发','苹果公司','MacBook')
  put('发生在',{ref:dev},'E0')
  const senses = {relation:'消歧义',args:['苹果',x]}
  const first = m.query({pattern:senses,limit:1})
  assert.equal(first.records[0].binding.x,'苹果公司')
  assert.equal(m.query({pattern:senses,afterId:first.nextAfterId}).records[0].binding.x,'苹果（水果）')
  assert.equal(m.query({pattern:{relation:'开发',args:['苹果',x]}}).records.length,0)
  assert.equal(m.query({pattern:{relation:'发生在',args:[x,'E0']}}).records[0].binding.x.relation,'开发')
  const result = await m.recall({query:'不相关', pattern:{relation:'开发',args:['苹果公司',x]}})
  assert.equal(result.matches[0].binding.x,'MacBook')
  assert.equal(result.matches[0].id,dev)
  assert.equal(bind({relation:'持有',args:[null,null],negated:false},a),null)
  assert.throws(()=>m.remember({relation:'持有',args:['Alice',x]}))
})

test('bounded quantifiers preserve unknowns, explicit witnesses and counterexamples', t => {
  const m = new Memory(':memory:')
  t.after(()=>m.close())
  const pattern = { relation:'持有', args:[{var:'人'},'白卡'] }
  const yes = m.remember({relation:'持有',args:['Alice','白卡']}).id
  const no = m.remember({relation:'持有',args:['Bob','白卡'],negated:true}).id
  const run = (quantifier,domain,premises=[yes,no]) => m.check({premises,pattern,quantifier,domain})
  assert.equal(run('forall',['Alice','Eve']).status,'unknown')
  assert.equal(run('forall',['Alice']).status,'supported')
  assert.equal(run('exists',['Bob','Eve']).status,'unknown')
  assert.equal(run('exists',['Bob']).status,'refuted')
  assert.equal(run('exists',['Alice','Bob']).status,'supported')
  assert.equal(run('forall',['Alice','Bob']).status,'refuted')
  assert.deepEqual(run('exists',['Alice']).instances[0].positive.steps,[yes])
  assert.equal(run('exists',['Alice'],[]).status,'unknown')
  assert.throws(()=>run('forall',[]))
})

test('public Lean entries separate directed senses from category evidence', async t => {
  const prev = process.env.MEMLEAN_BASELIB
  process.env.MEMLEAN_BASELIB = 'knowledge/Public_Devices.lean'
  t.after(() => {
    if (prev === undefined) delete process.env.MEMLEAN_BASELIB
    else process.env.MEMLEAN_BASELIB = prev
  })
  const m = new Memory(':memory:')
  t.after(()=>m.close())
  const out = await m.recall({query:'苹果笔记本', goal:{relation:'属于类别',args:['苹果','苹果笔记本']}})
  assert.deepEqual(out.senses.map(s=>s.entity),['苹果（水果）','苹果公司'])
  assert.equal(out.knowledge[0].item,'MacBook')
  assert.equal(out.verification.status,'unknown')
  assert.deepEqual(m.query({}).records,[])
})

test('Cognize compiles a conjunction proof and blocks conflicting relation declarations', async t => {
  const m = new Memory(':memory:')
  t.after(()=>m.close())
  const agent='审阅者'
  const put = (relation, ...args) => ({ref:m.remember({relation,args}).id})
  const grant = p => {
    const opinion = put('赞同',agent,p).ref
    m.authorize({reviewer:agent,opinion,issuer:'fixture',priority:1,time:opinion})
    return opinion
  }
  const p = put('持有','小林','白卡'), q = put('持有','小林','门票'), r = put('进入','小林','北馆')
  const rule = put('蕴含',put('且',p,q),r)
  const entries = [p,q,rule].map(grant)
  const task = m.cognize({reviewer:agent,include:entries}).tasks.find(t=>t.kind==='belief')
  assert.deepEqual(task.verification.positive.steps,entries)
  const out = m.cognize({reviewer:agent,adopt:[task.key]})
  assert.match(out.library.source,/andIntro/)
  const x = put('状态','灯','亮'), y = put('状态','灯','灭')
  const exclude = grant(put('互斥',y,x))
  const accept = grant(put('包含',x,y))
  const result = m.cognize({reviewer:agent,include:[exclude,accept]})
  assert.equal(result.blocked[0].opinion,accept)
  const view = await m.recall({query:'灯',agent,goal:y,reading:[accept,exclude]})
  assert.equal(view.verification.status,'unknown')
  m.authorize({reviewer:agent,opinion:accept,issuer:'fixture',priority:2,time:accept+1,force:true})
  assert.deepEqual(m.cognize({reviewer:agent,include:[accept]}).changes,[])
  const withdrawn = m.cognize({reviewer:agent,repair:{opinion:accept,side:'lean'}})
  assert.deepEqual(withdrawn.changes.filter(c=>c.state==='spilled').map(c=>c.opinion),[exclude])
  const resolved = m.cognize({reviewer:agent,resolve:true})
  assert.ok(resolved.changes.some(c=>c.opinion===accept && c.state==='active'))
  assert.ok(resolved.changes.some(c=>c.opinion===exclude && c.state==='superseded'))
})
