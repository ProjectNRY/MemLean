import assert from 'node:assert/strict'
import test from 'node:test'
import { Memory } from '../dist/memory.js'
import { and, apply, assess, bind, check, definition, entity, equivalent, implies, not, or, readOpinion, relation, vocabulary } from '../dist/index.js'

const pair = (r,a,b) => apply(relation(r),[a,b])
const fact = x => pair('持有',entity('Alice'),entity(x))
const a = fact('白卡'), b = fact('通行证'), c = fact('钥匙')

test('unit-weight claims stay distinct from the public judgments about them', async t => {
  const m = new Memory(':memory:')
  t.after(() => m.close())
  const agent = '常识'
  const cases = [
    ['等于', '1+1', '2', 'two', 'supported'],
    ['等于', '1+1', '3', 'three', 'refuted'],
    ['升起于', '太阳', '东边', 'east', 'supported'],
    ['升起于', '太阳', '西边', 'west', 'refuted'],
    ['喜欢吃', 'Alice', '苹果（水果）', null, 'unknown'],
  ]
  const { common, records } = m.query({library:true})
  assert.equal(common.module, 'CommonLib')
  assert.equal(common.owner, agent)
  assert.equal(common.propositions, 7)
  assert.equal(records.length, common.propositions)
  assert.equal(common.entities.length, 12)
  assert.equal(common.entities.includes('Alice'), false)
  assert.deepEqual(common.relations.slice(0,vocabulary().length+2), [...vocabulary().map(d=>d.id), '等于', '升起于'])
  for (const predicate of ['年龄','职业']) {
    assert.ok(common.relations.includes(predicate))
    assert.equal(definition(predicate).meaning,'opaqueRelation')
  }
  const usage = await m.recall({relations:true,query:'升起于',limit:1})
  assert.equal(usage.relations[0].source,'CommonLib')
  const premises = records.map(r => r.id)
  for (const [relation, left, right, name, status] of cases) {
    const p = { relation, args:[left, right] }
    const { id,createdAtMs,recordedAtMs } = m.remember({ ...p, source:{who:'Bob',event:'E-' + right,what:'msg-' + right} })
    const goal = {ref:id}
    const local = m.check({premises:[id], goal, belief:true})
    assert.equal(local.status, 'supported')
    assert.equal(local.positive.confidence, 1)
    assert.equal(m.check({agent:'Bob',premises:[],goal}).status, 'unknown')
    assert.equal(m.check({agent:'Bob',premises,goal}).status, status)
    assert.equal(m.check({premises,goal,belief:true}).status, status)
    const result = await m.recall({agent,query:left,goal})
    assert.deepEqual(result.verification, m.check({agent,premises,goal}))
    assert.equal(result.verification.status, status)
    assert.deepEqual(result.sources.records, [{ id, confidence:1,createdAtMs,recordedAtMs }])
    assert.deepEqual(result.sources.reports[0].what, ['msg-' + right])
    assert.equal(result.sources.reports[0].speechConfidence, 1)
    if (name) {
      const path = status === 'supported' ? result.verification.positive : result.verification.negative
      assert.equal(path.confidence, 1)
      assert.deepEqual(path.steps, ['lib:CommonLib:' + name])
      const original = m.query({id:path.steps[0]}).records[0]
      assert.equal(original.owner, agent)
      assert.equal(original.relation, p.relation)
      assert.deepEqual(original.args, p.args)
      assert.equal(!!original.negated, status === 'refuted')
      assert.equal(result.evidence[0].owner, agent)
    }
    assert.equal(m.query({id}).records[0].confidence, 1)
  }
})

test('the Lean vocabulary supplies canonical names, signatures and searchable aliases', async t => {
  const m = new Memory(':memory:')
  t.after(() => m.close())
  assert.equal(vocabulary().length,25)
  assert.equal(vocabulary().flatMap(d=>d.aliases).length,56)
  for (const d of vocabulary()) {
    assert.ok(d.aliases.length && d.gloss)
    for (const name of [d.id, ...d.aliases]) assert.deepEqual(definition(name), d)
  }
  const args = ['甲', { relation: '处于状态', args: ['乙', '困'] }]
  const saved = m.remember({ relation: '相信', args, confidence: 0.6 })
  assert.deepEqual(saved.normalizedRelations, [{from:'处于状态',to:'状态'},{from:'相信',to:'认为'}])
  assert.equal(m.remember({ relation: '觉得', args, confidence: 0.6 }).id, saved.id)
  const [row] = m.query({relation:'觉得'}).records
  assert.equal(row.relation, '认为')
  assert.equal(row.args[1].relation, '状态')
  assert.equal(m.check({agent:'甲',premises:[saved.id],goal:args[1]}).positive.confidence, 0.6)
  assert.throws(() => m.remember({relation:'相信', args:['甲','乙']}), /Proposition/)
  assert.notEqual(m.remember({relation:'说', args}).id, saved.id)
  assert.equal(assess([pair('说',entity('甲'),a)],pair('相信',entity('甲'),a)).status,'unknown')
  assert.equal(assess([pair('推出',a,b),a],b).status,'supported')
  assert.equal(assess([pair('是其必要条件',a,b),a],b).status,'unknown')
  const byAlias = await m.recall({query:'同意', relations:true, limit:1})
  assert.equal(byAlias.relations[0].relation,'赞同')
  assert.equal(byAlias.relations[0].source,'BaseLib')
  assert.equal(byAlias.relations[0].match,'alias')
  assert.deepEqual(byAlias.relations[0].args,['Entity','Proposition'])
  await assert.rejects(m.recall({query:'甲',relations:true,goal:args[1]}),/查关系/)
})

test('a triple always has two endpoints, BaseLib defines sorts together with meaning', () => {
  assert.throws(() => apply(relation('任意'), []))
  assert.throws(() => apply(relation('任意'), [a,b,c]))
  assert.throws(() => pair('任意',a,relation('喜欢')))
  assert.throws(() => pair('说',a,b))
  assert.throws(() => pair('互斥',a,entity('条件')))
  assert.equal(definition('代号').meaning, 'opaqueRelation')
  assert.equal(definition('消歧义').meaning, 'disambiguates')
  assert.deepEqual(not(not(a)),a)
  const person = entity('小林')
  assert.deepEqual(readOpinion('小林',pair('反对',person,a)),not(a))
  assert.equal(readOpinion('小林',not(pair('认为',person,a))),null)
  assert.equal(readOpinion('小林',pair('说',person,a)),null)
  assert.equal(check([pair('适用于',a,person)],a).status,'unknown')
})

test('atomic speech, relative time and details have separate Lean signatures and preserve attachment order',async t=>{
  const m=new Memory(':memory:')
  t.after(()=>m.close())
  assert.equal(definition('说').meaning,'reports')
  for (const name of ['说过','曾说','曾说过']) assert.equal(definition(name).meaning,'opaqueRelation')
  assert.deepEqual(vocabulary().filter(d=>d.qualifier).map(d=>d.id),
    ['限定','程度','时间','进程','地点','方式','原因'])
  assert.equal(definition('前提').qualifier,undefined)
  const found=await m.recall({relations:true,query:'时间',limit:1})
  assert.equal(found.relations[0].qualifier,'time')
  assert.deepEqual(found.relations[0].suggestedValues,['曾经','现在','未来'])
  const p=(relation,...args)=>({relation,args})
  const claim=p('职业是','Alice','医生')
  const speech=p('说','Bob',claim)
  const manner=p('方式',speech,'邮件')
  const time=p('时间',speech,'昨天')
  const nested=p('时间',manner,'昨天')
  const other=p('方式',time,'邮件')
  const {results}=m.remember({items:[manner,time,nested,other]})
  assert.equal(new Set(results.map(r=>r.id)).size,4)
  assert.equal(m.query({relation:'说'}).records.length,1)
  assert.equal(m.query({relation:'职业'}).records.length,1)
  assert.equal(m.remember(nested).id,results[2].id)
  assert.equal(m.check({premises:results.slice(0,2).map(r=>r.id),goal:nested}).status,'unknown')
  assert.equal(m.check({premises:[results[2].id],goal:other}).status,'unknown')
  assert.equal((await m.recall({query:'医生',goal:claim})).sources.reports.length,0)
  assert.throws(()=>m.remember({...claim,when:time}))
  const rule=m.remember({...claim,antecedent:time})
  assert.equal(m.query({id:rule.id}).records[0].relation,'蕴含')
})

test('logical triples support conversions, directed conditions and explicit conflict', () => {
  const prerequisite = pair('前提于',a,b)
  assert.equal(prerequisite.relation.id,'前提')
  assert.equal(definition('充分条件').id,'蕴含')
  assert.deepEqual(pair('必要条件',a,b),prerequisite)
  assert.equal(definition('适用于').id,'限定')
  for (const name of ['喜欢','反感']) assert.equal(definition(name).meaning,'opaqueRelation')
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
  // Unit marginals force a unit intersection, even without independence.
  assert.equal(assess([a,b,implies(and(a,b),c)],c).positive.confidence,1)
  assert.equal(check([a,pair('说',entity('小林'),contains)],b).status,'unknown')
})

test('a domain predicate can have explicit rules without becoming a connective', () => {
  const alice = entity('Alice'), fruit = entity('苹果（水果）')
  const likes = pair('喜欢',alice,fruit), dislikes = pair('厌恶',alice,fruit)
  const agrees = apply(relation('赞同'),[entity('Bob'),likes],0.8)
  assert.equal(definition('厌恶').meaning,'opaqueRelation')
  assert.equal(definition('赞同').meaning,'agrees')
  assert.equal(assess([agrees],likes).status,'unknown')
  assert.equal(readOpinion('Bob',agrees).confidence,0.8)
  assert.equal(readOpinion('Alice',agrees),null)
  assert.equal(check([likes],dislikes).status,'unknown')
  assert.equal(check([not(likes)],dislikes).status,'unknown')
  const exclusive = pair('互斥',likes,dislikes)
  assert.equal(check([likes,exclusive],dislikes).status,'refuted')
  assert.equal(check([not(likes),exclusive],dislikes).status,'unknown')
})

test('a condition can limit a rule without putting that rule in force everywhere', () => {
  const scope = entity('试运行期间')
  const forward = pair('蕴含',a,b)
  const reverse = pair('前提',a,b)
  const limited = pair('限定',forward,scope)
  assert.equal(check([a,forward],b).status,'supported')
  assert.equal(check([b,forward],a).status,'unknown')
  assert.equal(check([b,reverse],a).status,'supported')
  assert.equal(check([a,reverse],b).status,'unknown')
  assert.equal(check([a,limited],b).status,'unknown')
  assert.equal(check([limited],forward).status,'unknown')
  assert.equal(check([limited],pair('限定',forward,entity('正式运行期间'))).status,'unknown')
  // Applying the same condition to each side is explicit and local.
  const left = pair('限定',a,scope), right = pair('限定',b,scope)
  const local = implies(left,right)
  assert.equal(check([left,local],right).status,'supported')
  assert.equal(check([left,local],b).status,'unknown')
  assert.equal(check([a,local],right).status,'unknown')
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

test('a direction witnesses sunrise without making short verb spellings logical aliases', t => {
  const m = new Memory(':memory:')
  t.after(() => m.close())
  const pattern = {relation:'升起于', args:['太阳',{var:'方向'}]}
  const east = 'lib:CommonLib:east', west = 'lib:CommonLib:west'
  const premises = [east,west]
  assert.deepEqual(m.query({library:true,pattern}).records.map(r=>r.binding), [{方向:'东边'}])
  const exists = m.check({premises,pattern,quantifier:'exists',domain:['东边','西边']})
  assert.equal(exists.status,'supported')
  assert.deepEqual(exists.instances[0].positive.steps,[east])
  assert.deepEqual(exists.instances[1].negative.steps,[west])
  const noWitness = m.check({premises:[west],pattern,quantifier:'exists',domain:['东边','西边']})
  assert.equal(noWitness.status,'unknown')
  const goal = {relation:'升起',args:['太阳','东边']}
  assert.equal(m.check({premises,goal,belief:true}).status,'unknown')
})

test('named holes preserve speech, context, signed library bindings and missing reasons', async t => {
  const m = new Memory(':memory:')
  t.after(() => m.close())
  const report = m.remember({relation:'升起于', args:['太阳','西边'],
    source:{who:'Bob',event:'E0',when:'周一',what:'msg-1',how:'口述'}})
  const pattern = {relation:'升起于',args:['太阳',{var:'Where'}]}
  const from = await m.recall({query:'太阳从哪里升起',pattern,goal:{ref:report.id}})
  assert.deepEqual(from.matches.map(x=>x.binding), [{Where:'西边'}])
  assert.deepEqual(from.libraryMatches.map(x=>[x.binding,x.owner,x.id]), [[{Where:'东边'},'常识','lib:CommonLib:east']])
  assert.deepEqual(from.verification.negative.steps, ['lib:CommonLib:west'])
  const find = (relation,...args) => m.query({pattern:{relation,args}}).records.map(r=>r.binding)
  assert.deepEqual(find('说',{var:'Who'},{ref:report.id}), [{Who:'Bob'}])
  assert.throws(()=>find('说',{ref:report.id},{var:'Who'}), /Entity, Proposition/)
  assert.throws(()=>find('说',{var:'x'},{var:'x'}), /Entity, Proposition/)
  assert.equal(find('说','Bob',{var:'What'})[0].What.relation,'升起于')
  assert.deepEqual(find('时间','E0',{var:'When'}), [{When:'周一'}])
  assert.deepEqual(find('方式','E0',{var:'How'}), [{How:'口述'}])
  assert.deepEqual(find('原文',{ref:report.occurrence},{var:'What'}), [{What:'msg-1'}])
  assert.deepEqual(find('原因','E0',{var:'Why'}), [])
  assert.throws(()=>m.remember(pattern))
  assert.deepEqual(m.query({entity:'Where'}).entityInfo, null)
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
  const m = new Memory(':memory:')
  t.after(()=>m.close())
  const out = await m.recall({query:'苹果笔记本', goal:{relation:'属于类别',args:['苹果','苹果笔记本']}})
  assert.deepEqual(out.senses.map(s=>s.entity),['苹果_(水果)','苹果_(公司)'])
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
