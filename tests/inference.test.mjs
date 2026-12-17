import assert from 'node:assert/strict'
import test from 'node:test'
import { and, apply, assess, check, entity, implies, not, or, quantify, recipe, relation } from '../dist/index.js'
import { Beliefs } from '../dist/beliefs.js'
import { Memory } from '../dist/memory.js'

const fact = n => apply(relation('状态'), [entity('序列'), entity(String(n))])
const atoms = Array.from({ length: 260 }, (_, i) => fact(i))
const rules = atoms.slice(1).map((p, i) => implies(atoms[i], p))
const chain = [atoms[0], ...rules]

function incomplete(result) {
  assert.equal(result.status, 'incomplete')
  assert.equal(result.reason, 'inference_limit')
  assert.equal(result.maxInferenceSteps, 256)
  assert.equal(result.reliable, false)
  assert.equal(result.positive, null)
  assert.equal(result.negative, null)
}

test('premises are round zero and independent branches advance together', () => {
  const [a, b, c, d] = atoms
  const premises = [a, implies(a, b), implies(a, c), implies(and(b, c), d)]
  assert.equal(assess(premises, a).positive.inferenceSteps, 0)
  assert.equal(assess(premises, b).positive.inferenceSteps, 1)
  const proof = assess(premises, d).positive
  assert.equal(proof.inferenceSteps, 3)
  assert.deepEqual(proof.steps, [0, 1, 2, 3])
  assert.deepEqual(check(premises.toReversed(), d).inferenceSteps, {positive:3, negative:null})
})

test('256 rounds admit an ordered 257-premise proof and preserve its probability', () => {
  const inputs = [...chain.slice(0, 256), implies(atoms[255], atoms[256], 0.8)]
  const result = assess(inputs, atoms[256])
  assert.equal(result.status, 'supported')
  assert.equal(result.reliable, true)
  assert.equal(result.positive.inferenceSteps, 256)
  assert.deepEqual(result.positive.steps, inputs.map((_, i) => i))
  assert.deepEqual(result.positive.bounds, [0.8, 0.8])
  assert.equal(check(chain, atoms[256]).inferenceSteps.positive, 256)
  assert.equal(assess(chain, atoms[255]).positive.inferenceSteps, 255)
  assert.equal(assess(chain, fact('不相关')).status, 'unknown')
})

test('round 257 and later are incomplete, while an unseeded cycle is unknown', () => {
  incomplete(check(chain, atoms[257]))
  incomplete(assess(chain, atoms[259]))
  assert.throws(() => recipe(chain, atoms[257]), /256 inference steps/)
  const loop = [...rules, implies(atoms[259], atoms[0])]
  assert.equal(assess(loop, atoms[257]).status, 'unknown')
  assert.equal(assess([...chain, implies(atoms[0], atoms[259])], atoms[259]).positive.inferenceSteps, 1)
  const beliefs = new Beliefs()
  chain.forEach((value, i) => beliefs.add(i+1, value))
  assert.equal(beliefs.certificate(atoms[256]).sources.length, 257)
  assert.equal(beliefs.certificate(atoms[257]), undefined)
})

test('a delayed counterproof can block a direct or downstream conclusion', () => {
  const p = fact('观点'), q = fact('结论')
  const dispute = n => [...chain.slice(0, n), p, implies(p, q), implies(atoms[n-1], not(p))]
  const conflict = assess(dispute(256), p)
  assert.equal(conflict.status, 'conflict')
  assert.equal(conflict.negative.inferenceSteps, 256)
  incomplete(assess(dispute(257), p))
  incomplete(assess(dispute(257), q))
  incomplete(check(dispute(257), p))
})

test('Check, quantified Check and scoped Recall share the Lean boundary', async t => {
  const m = new Memory(':memory:')
  t.after(() => m.close())
  const agent = 'Nyirusu'
  const state = i => ({ relation:'状态', args:['序列', String(i)] })
  const ids = Array.from({ length:258 }, (_, i) => m.remember({
    agent, ...state(i), ...(i && {antecedent:state(i-1)}),
  }).id)
  const checked = m.check({ agent, premises:ids, goal:state(256) })
  assert.deepEqual(checked.positive.steps, ids.slice(0, 257))
  assert.equal(checked.positive.inferenceSteps, 256)
  const summary = m.check({ agent, premises:ids, quantifier:'forall', domain:['256', '257'],
    pattern:{relation:'状态', args:['序列', {var:'阶段'}]} })
  assert.equal(summary.status, 'incomplete')
  assert.equal(summary.reason, 'inference_limit')
  assert.equal(summary.instances[0].positive.inferenceSteps, 256)
  incomplete(summary.instances[1])
  const result = await m.recall({ agent, query:'推演边界', reading:ids, goal:state(257), limit:1 })
  incomplete(result.readingVerification)
  assert.equal(result.verification.status, 'unknown')
  assert.equal(m.cognize({reviewer:agent}).active, 0)
})

test('later evidence can establish a past condition without changing earlier premises', () => {
  const [a,b,c] = atoms
  const at = (p, time) => apply(relation('限定'), [p, entity(time)])
  const first = [at(a,'T0'), implies(at(a,'T0'), at(b,'T0'))]
  const later = [...first, implies(at(b,'T0'), at(c,'T0'))]
  assert.equal(assess(first, at(c,'T0')).status, 'unknown')
  assert.equal(assess(later, at(c,'T0')).positive.inferenceSteps, 2)
  assert.equal(assess(later, at(c,'T1')).status, 'unknown')
  assert.equal(assess(later, c).status, 'unknown')
  assert.equal(assess(first, at(c,'T0')).status, 'unknown')
})

test('an assumption opposed by CommonLib cannot supply a reliable consequence', async t => {
  const m = new Memory(':memory:')
  t.after(() => m.close())
  const agent = 'Nyirusu'
  const impossible = { relation:'等于', args:['1+1','3'] }
  const conclusion = { relation:'状态', args:['甲灯','亮'] }
  const assumption = m.remember({ agent, ...impossible }).id
  const rule = m.remember({ agent, ...conclusion, antecedent:impossible }).id
  const reading = [assumption, rule]
  const ask = goal => m.recall({ agent, reading, goal, query:'算术假设', limit:1 })
  assert.equal(m.check({ agent, premises:reading, goal:conclusion }).reliable, true)
  const conflict = await ask(impossible)
  assert.equal(conflict.verification.status, 'refuted')
  assert.equal(conflict.readingVerification.status, 'conflict')
  const result = (await ask(conclusion)).readingVerification
  assert.equal(result.status, 'supported')
  assert.equal(result.reliable, false)
  assert.deepEqual(result.positive.blockers, ['lib:CommonLib:three'])
  assert.equal((await ask({relation:'状态',args:['乙灯','亮']})).readingVerification.status, 'unknown')
  const review = m.cognize({ reviewer:agent, include:[assumption] })
  assert.equal(review.active, 0)
  assert.equal(review.blocked[0].reason, 'fixed_library')
})

test('an incomplete instance remains visible when the domain spans native batches', () => {
  // These two trees and the rule chain exceed one wire request. Each
  // single member with the same, complete premises fits independently.
  const subject = entity('序列')
  const pattern = {relation:'到达', args:[subject, null], negated:false}
  const reach = p => apply(relation('到达'), [subject, p])
  let tree = fact('占位')
  for (let i = 0; i < 9; i++) tree = apply(relation('组合'), [tree, tree])
  const end = entity('终点')
  const premises = [...chain.slice(0,257), implies(atoms[256], reach(end)), reach(entity('起点'))]
  const result = quantify(premises, [], pattern, 'exists', [entity('起点'), tree, tree, end])
  assert.equal(result.status, 'incomplete')
  assert.equal(result.maxInferenceSteps, 256)
  assert.equal(result.reliable, false)
  assert.deepEqual(result.instances.map(x => x.status), ['supported', 'unknown', 'unknown', 'incomplete'])
})

const at = (p, t, confidence = 1) => apply(relation('限定'), [p, t], confidence)
test('time follows a general rule without identifying two temporal witnesses or changing the reference', () => {
  const [a,b,c]=atoms
  const when=(p,t)=>apply(relation('时间'),[p,t])
  const past=entity('曾经')
  const anchor=name=>apply(relation('参照'),[past,entity(name)])
  const before=anchor('明天的听证会')
  const after=anchor('下月的复核')
  const rule=implies(a,b,0.8)
  for (const t of [past,before]) {
    for (const input of [[when(a,t),rule],[a,when(rule,t)]]) {
      const answer=assess(input,when(b,t))
      assert.deepEqual(answer.positive.steps,[0,1])
      assert.equal(answer.positive.confidence,0.8)
      assert.equal(check(input,when(b,t)).status,'supported')
      assert.equal(assess(input,b).status,'unknown')
      assert.equal(assess(input,when(b,after)).status,'unknown')
      assert.equal(assess(input,at(b,t)).status,'unknown')
    }
    assert.equal(assess([when(a,t),when(rule,t)],when(b,t)).status,'unknown')
    assert.equal(assess([a,rule],when(b,t)).status,'unknown')
    assert.equal(assess([at(a,t),rule],when(b,t)).status,'unknown')
    assert.equal(assess([when(a,t),rule,implies(b,c)],when(c,t)).status,'supported')
    assert.equal(assess([not(when(a,t)),rule],when(b,t)).status,'unknown')
  }
  for (const r of ['方式','进程','地点','程度','原因']) {
    const wrap=p=>apply(relation(r),[p,entity('同一取值')])
    assert.equal(assess([wrap(a),rule],wrap(b)).status,'unknown')
    assert.equal(assess([wrap(a),rule],b).status,'unknown')
  }
})

test('an opinion about a timed state can be compiled without promoting a timed opinion',async t=>{
  const m=new Memory(':memory:')
  t.after(()=>m.close())
  const reviewer='Nyirusu'
  const p=(relation,...args)=>({relation,args})
  const doctor=p('职业','Alice','医生')
  const employed=p('状态','Alice','在职')
  const dated=body=>p('时间',body,p('参照','曾经','听证会_(关于Alice任职的证词)'))
  const before=m.remember(dated(p('认为',reviewer,doctor))).id
  assert.equal(m.check({agent:reviewer,premises:[before],goal:doctor}).status,'unknown')
  assert.throws(()=>m.cognize({reviewer,include:[before]}),/前提/)
  const include=[dated(doctor),p('蕴含',doctor,employed)].map(value=>m.remember({...value,agent:reviewer}).id)
  const goal=dated(employed)
  m.remember(goal)
  const review=m.cognize({reviewer,include,limit:8})
  const task=review.tasks.find(t=>t.kind==='belief' && t.goal.relation==='时间')
  assert.ok(task)
  const result=m.cognize({reviewer,adopt:[task.key]})
  assert.equal(result.adopted,1)
  const ask=async goal=>(await m.recall({query:'Alice',agent:reviewer,goal})).verification
  const compiled=await ask(goal)
  assert.deepEqual(compiled.positive.steps,include)
  assert.equal(compiled.positive.inferenceSteps,0)
  assert.equal((await ask(employed)).status,'unknown')
  assert.equal((await ask(doctor)).status,'unknown')
  assert.equal((await ask(p('时间',employed,'曾经'))).status,'unknown')
})

test('a restricted rule or antecedent keeps its qualifier on the result', () => {
  const [a,b,d,e] = atoms
  const restricted = at(implies(a,b,0.8),d)
  for (const source of [a,at(a,d)]) {
    assert.equal(check([source,restricted],at(b,d)).status,'supported')
    const side = assess([source,restricted],at(b,d)).positive
    assert.deepEqual(side.steps,[0,1])
    assert.equal(side.confidence,0.8)
    assert.equal(assess([source,restricted],b).status,'unknown')
    assert.equal(assess([source,restricted],at(b,e)).status,'unknown')
  }
  assert.equal(assess([at(a,d),implies(a,b)],at(b,d)).status,'supported')
  assert.equal(assess([at(a,d),at(apply(relation('前提'),[b,a]),d)],at(b,d)).status,'supported')
  assert.equal(assess([a,not(restricted)],at(b,d)).status,'unknown')
  assert.equal(assess([a,apply(relation('说'),[entity('甲'),restricted])],at(b,d)).status,'unknown')
  const label = entity('试运行期')
  assert.equal(assess([at(a,label),at(implies(a,b),label)],at(b,label)).status,'supported')
  assert.equal(assess([at(a,label),at(implies(a,b),e)],at(at(b,label),e)).status,'supported')
})

test('sequential scopes intersect without silently ignoring an exclusion', () => {
  const [a,b,c,d,e] = atoms
  const input = [a, at(implies(a,b),d), at(implies(b,c),e)]
  for (const guard of [and(d,e),and(e,d)]) {
    const v = assess(input,at(c,guard))
    assert.deepEqual(v.positive.steps,[0,1,2])
    assert.equal(v.positive.inferenceSteps,2)
    assert.deepEqual(check(input,at(c,guard)).positive,[0,1,2])
    assert.equal(assess([...input,apply(relation('互斥'),[e,d])],at(c,guard)).status,'unknown')
  }
  for (const g of [c,at(c,d),at(c,e),at(c,or(d,e))]) assert.equal(assess(input,g).status,'unknown')
  assert.equal(assess([at(a,d),at(implies(a,b),not(d))],at(b,and(d,not(d)))).status,'unknown')
})

test('the union of two scopes needs both proofs and grants no global conclusion', () => {
  const [a,b,c,d,e] = atoms
  const input=[a,at(implies(a,b),d),c,at(implies(c,b),e)]
  const goal=at(b,or(d,e))
  assert.equal(assess(input.slice(0,3),goal).status,'unknown')
  const result=assess(input,goal)
  assert.equal(result.reliable,true)
  assert.deepEqual(result.positive.steps,[0,1,2,3])
  assert.equal(result.positive.confidence,null)
  assert.deepEqual(check(input,goal).positive,[0,1,2,3])
  assert.equal(assess(input,b).status,'unknown')
  assert.equal(assess([at(implies(a,b),d),at(implies(b,a),d)],at(b,d)).status,'unknown')
})

test('conditional complements must keep the same qualifier and table of sources', () => {
  const [a,b,d,e] = atoms
  const ps = [at(a,d,0.8), at(implies(a,b,0.9),d)]
  const no = implies(not(a),b,0.1)
  const goal = at(b,d)
  const v = assess([...ps,at(no,d)],goal)
  assert.equal(v.positive.confidence,0.74)
  assert.deepEqual(v.positive.steps,[0,1])
  assert.deepEqual(v.positive.supplemental,[2])
  assert.deepEqual(assess([...ps,at(no,e)],goal).positive.bounds,[0.72,0.92])
  assert.deepEqual(assess([a,at(implies(a,b,0.9),d,0.6)],goal).positive.bounds,[0,1])
  assert.equal(assess([a,at(implies(a,b,0.9),d,0)],goal).reliable,false)
})

test('a denial of the original input or rule follows its specialization', () => {
  const [a,b,c,d,e] = atoms
  const rule = at(implies(a,b),d)
  const challenged = [a,rule,not(rule)]
  const v = assess(challenged,at(b,d))
  assert.equal(v.reliable,false)
  assert.deepEqual(v.positive.blockers,[2])
  const replacement = assess([...challenged,c,at(implies(c,b),d)],at(b,d))
  assert.equal(replacement.reliable,true)
  assert.deepEqual(replacement.positive.steps,[3,4])
  const zero = assess([a,at(implies(a,b,0),d),c,at(implies(c,b),d)],at(b,d))
  assert.equal(zero.reliable,true)
  assert.deepEqual(zero.positive.steps,[2,3])
  const narrowed = assess([at(a,d),not(at(a,d)),at(implies(a,b),e)],at(b,and(d,e)))
  assert.equal(narrowed.reliable,false)
  assert.deepEqual(narrowed.positive.blockers,[1])
})

test('an uncontested alternative can replace a disputed intermediate in either order', () => {
  const [a,b,c,d] = atoms
  for (const order of [[a,d],[d,a]]) {
    const input=[a,d,not(a),...order.map(from=>implies(from,b)),implies(b,c)]
    const result=assess(input,c)
    assert.equal(result.reliable,true)
    assert.deepEqual(result.positive.steps,[1,3+order.indexOf(d),5])
    assert.equal(assess(input,a).status,'conflict')
    assert.equal(assess([...input,not(c)],c).status,'conflict')
  }
})

test('Recall, Cognize and a compiled private module use the original qualified sources',async t=>{
  const m=new Memory(':memory:')
  t.after(()=>m.close())
  const reviewer='Nyirusu'
  const [a,b,c,d,e]=[1,2,3,4,5].map(n=>({relation:'状态',args:['序列', String(n)]}))
  const q=(body,guard)=>({relation:'限定',args:[body,guard]})
  const link=(x,y,relation='蕴含')=>({relation,args:[x,y]})
  const inputs=[a,q(link(a,b),d),q(link(b,c),e)]
  const include=inputs.map(p=>m.remember({...p,agent:reviewer}).id)
  const intersection=q(c,link(d,e,'且'))
  m.remember(intersection)
  const ask=async goal=>(await m.recall({agent:reviewer,goal,query:'序列'})).verification
  const review=m.cognize({reviewer,include,limit:8})
  const tasks=review.tasks.filter(t=>t.kind==='belief' && t.goal.relation==='限定')
  const task=tasks.find(t=>t.goal.args[0].args[1]==='2')
  const both=tasks.find(t=>t.goal.args[0].args[1]==='3')
  assert.ok(task && both)
  const adopted=m.cognize({reviewer,adopt:[task.key,both.key]})
  assert.equal(adopted.adopted,2)
  assert.deepEqual(m.check({premises:[{reviewer,key:task.key}],belief:true,goal:q(b,d)}).positive.steps,include.slice(0,2))
  assert.deepEqual(m.check({premises:[{reviewer,key:both.key}],belief:true,goal:intersection}).positive.steps,include)
  assert.deepEqual((await ask(intersection)).positive.steps,include)
  assert.equal((await ask(c)).status,'unknown')
  const extra=m.remember({agent:reviewer,...link(d,e,'互斥')}).id
  const revised=m.cognize({reviewer,include:[extra]})
  assert.ok(revised.proofChanges.some(p=>p.reason==='lost_support'))
  assert.equal((await ask(intersection)).status,'unknown')
})

test('a proof by coverage survives private replay without a point estimate', t => {
  const m = new Memory(':memory:')
  t.after(() => m.close())
  const reviewer = 'Nyirusu'
  const [b,d,e] = [2,4,5].map(n => ({relation:'状态',args:['序列',String(n)]}))
  const q = guard => ({relation:'限定',args:[b,guard]})
  const goal = q({relation:'或',args:[d,e]})
  m.remember(goal)
  const include = [d,e].map(g => m.remember({...q(g),agent:reviewer}).id)
  const task = m.cognize({reviewer,include,limit:8}).tasks.find(t => t.kind==='belief')
  assert.deepEqual(task.verification.positive.steps, include)
  assert.equal(m.cognize({reviewer,adopt:[task.key]}).adopted,1)
  const proof = m.check({premises:[{reviewer,key:task.key}],belief:true,goal})
  assert.deepEqual(proof.positive.steps, include)
  assert.equal(proof.positive.confidence,null)
})

test('six observations support fifteen pairs, withdrawal leaves ten, restoration recovers all', async t => {
  const m = new Memory(':memory:')
  t.after(() => m.close())
  const reviewer = 'Nyirusu'
  const lamp = i => ({relation:'状态',args:['Lamp '+i,'on']})
  const include = [1,2,3,4,5,6].map(i => m.remember({agent:reviewer,...lamp(i),
    source:{who:'Observer',event:'reading-'+i,what:'message-'+i}}).id)
  async function countPairs() {
    let supported = 0
    for (let i=1; i<=6; i++) for (let j=i+1; j<=6; j++) {
      const goal = {relation:'且',args:[lamp(i),lamp(j)]}
      const {verification:v} = await m.recall({agent:reviewer,query:'Lamp',goal,limit:1})
      if (v.status === 'unknown') {
        assert.equal(i,1)
        continue
      }
      assert.equal(v.status,'supported')
      assert.equal(v.reliable,true)
      assert.deepEqual(v.positive.steps,[include[i-1],include[j-1]])
      assert.equal(v.positive.inferenceSteps,1)
      supported++
    }
    return supported
  }
  assert.equal(m.cognize({reviewer,include}).active,6)
  assert.equal(await countPairs(),15)
  const opposite = m.remember({agent:reviewer,...lamp(1),negated:true}).id
  assert.equal(m.cognize({reviewer,repair:{opinion:opposite,side:'lean'}}).active,5)
  assert.equal(await countPairs(),10)
  assert.equal(m.cognize({reviewer,include:[include[0]]}).active,6)
  assert.equal(await countPairs(),15)
})
