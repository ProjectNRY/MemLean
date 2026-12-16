import assert from 'node:assert/strict'
import test from 'node:test'
import { and, or, apply, relation, entity, not, implies, assess } from '@nyirusu/memlean'
import { Memory } from '@nyirusu/memlean/memory'
import { describe } from '../dist/catalog.js'
const atom = (name,c=1) => apply(relation('状态'),[entity('灯'),entity(name)],c)
const [a,b,c,d,e] = [...'ABCDE'].map(k=>atom(k))
const split = (x,y,u,v) => [implies(x,y,u),implies(not(x),y,v)]
const fork = [atom('A',0.5), ...split(a,b,0.8,0.2), ...split(a,c,0.8,0.2)]
const diamond = [...fork,...split(b,d,0.9,0.1),...split(c,d,0.1,0.9)]
const ids = s => [...new Set([...s.steps,...s.supplemental])].sort((x,y)=>x-y)

test('Fréchet bounds do not assume independence and a shared partition tightens both connectives',()=>{
  for (const input of [fork,fork.toReversed()]) {
    for (const [goal,bounds] of [[and(b,c),[0.3,0.5]],[and(c,b),[0.3,0.5]],[or(b,c),[0.5,0.7]]]) {
      const out=assess(input,goal)
      assert.equal(out.reliable,true)
      assert.deepEqual(out.positive.bounds,bounds)
      assert.deepEqual(ids(out.positive),[0,1,2,3,4])
      assert.equal(out.positive.confidence,null)
    }
    const rule=implies(and(b,c),d,0.8)
    assert.deepEqual(assess([...input,rule],d).positive.bounds,[0.24,0.94])
  }
  const independentOfGraph=[atom('B',0.7),atom('C',0.6)]
  assert.deepEqual(assess(independentOfGraph,and(b,c)).positive.bounds,[0.3,0.6])
  assert.deepEqual(assess(independentOfGraph,or(b,c)).positive.bounds,[0.7,1])
  assert.deepEqual(assess(fork,and(b,b)).positive.bounds,[0.5,0.5])
  assert.equal(assess(fork.slice(0,3),and(b,c)).status,'unknown')
  assert.deepEqual(assess(fork.slice(0,3),or(b,c)).positive.bounds,[0,1])
  assert.deepEqual(assess([atom('A',0.8),implies(a,b),implies(a,c)],and(b,c)).positive.bounds,[0.8,1])
})

test('equal path estimates can be jointly impossible and cannot support a later step',()=>{
  for (const branch of [diamond.slice(5,7),diamond.slice(7)]) {
    assert.equal(assess([...fork,...branch],d).positive.confidence,0.5)
  }
  for (const ps of [diamond,diamond.toReversed()]) {
    const v = assess(ps,d)
    assert.equal(v.status,'supported')
    assert.equal(v.probabilityConflict,true)
    assert.equal(v.negative,null)
    assert.equal(v.reliable,false)
    assert.equal(v.positive.confidence,null)
    assert.deepEqual(v.positive.blockers.toSorted((a,b)=>a-b),ps.map((_,i)=>i))
    const downstream=assess([...ps,...split(d,e,0.7,0.7)],e)
    assert.equal(downstream.reliable,false)
    assert.equal(downstream.probabilityConflict,true)
    assert.equal(assess([...ps,e],e).reliable,true)
    assert.equal(assess(ps,e).status,'unknown')
  }
})

test('zero conditional mass constrains another route but never proves a positive conclusion',()=>{
  // B and C coincide almost surely. One route requires D on their entire
  // intersection, the other rules D out there, despite equal marginals.
  const same=[atom('A',0.5),...split(a,b,1,0),...split(a,c,1,0)]
  const routes=[...split(b,d,1,0),...split(c,d,0,1)]
  for (const ps of [[...same,...routes],[...same,...routes].toReversed()]) {
    const result=assess(ps,d)
    assert.equal(result.probabilityConflict,true)
    assert.equal(result.reliable,false)
    assert.equal(result.positive.confidence,null)
    assert.equal(result.negative,null)
  }
  const onlyZero=assess([...same,...split(c,d,0,1)],d)
  assert.equal(onlyZero.positive.zero,true)
  assert.equal(onlyZero.reliable,false)
  // Without the shared parent B and C can be disjoint.
  const possible=assess([atom('B',0.5),atom('C',0.5),...routes],d)
  assert.equal(possible.reliable,true)
  assert.equal(possible.positive.confidence,0.5)
})

test('two valid routes constrain one estimate, including a replayed interval',()=>{
  const paths=[atom('B',0.5),atom('C',0.5),implies(b,d,0.9),implies(c,d,0.1)]
  const result=assess(paths,d)
  assert.equal(result.reliable,true)
  assert.deepEqual(result.positive.bounds,[0.45,0.55])
  assert.deepEqual(ids(result.positive),[0,1,2,3])
  assert.deepEqual(assess(paths,d,[['0.4','0.5'],undefined,undefined,undefined]).positive.bounds,[0.36,0.55])
  const mismatch=[...fork,...split(b,d,0.9,0.1),...split(c,d,0.9,0.5)]
  assert.equal(assess(mismatch,d).probabilityConflict,true)
  const compatible=[...fork,...split(b,d,0.9,0.1),...split(c,d,0.9,0.1)]
  assert.equal(assess(compatible,d).positive.confidence,0.5)
  assert.equal(assess(compatible,d).reliable,true)
})

test('one distribution constrains all three pairs even when their rules are outside the proof',()=>{
  const goal=and(and(a,b),c)
  const cases=(p,q)=>[...['A','B','C'].map(k=>atom(k,p)),implies(a,b,q),implies(b,c,q),implies(c,a,q)]
  // All three pairs have joint mass .3. Inclusion-exclusion caps the triple at .1.
  const ok=cases(0.6,0.5)
  for (const input of [ok,ok.toReversed()]) {
    const v=assess(input,goal)
    assert.equal(v.reliable,true)
    assert.deepEqual(v.positive.bounds,[0,0.1])
    assert.deepEqual(v.positive.distribution,{status:'optimal',exact:['0/1','1/10']})
    assert.deepEqual(ids(v.positive),[0,1,2,3,4,5])
    // One premise suffices for the logical disjunction. All three are
    // needed to bound its mass, even when no proof mentions the other two.
    const union=assess(input,or(or(a,b),c)).positive
    assert.deepEqual(union.bounds,[0.9,1])
    assert.equal(union.steps.length,1)
    assert.deepEqual(ids(union),[0,1,2,3,4,5])
    assert.deepEqual(assess(input,or(and(a,b),c)).positive.bounds,[0.8,0.9])
  }
  const bad=cases(0.5,0)
  for(const pair of [and(a,b),and(b,c),and(c,a)]) {
    const v=assess(bad,pair)
    assert.equal(v.positive.distribution.status,'optimal')
    assert.deepEqual(v.positive.bounds,[0,0])
    assert.equal(v.positive.zero,true)
    assert.equal(v.reliable,false)
    assert.equal(v.negative,null)
  }
  // Three disjoint halves cannot fit in a unit-mass distribution.
  const v=assess(bad,goal)
  assert.equal(v.positive.distribution.status,'infeasible')
  assert.equal(v.status,'supported')
  assert.equal(v.probabilityConflict,true)
  assert.equal(v.reliable,false)
  assert.equal(v.positive.confidence,null)
  assert.equal(v.negative,null)
  assert.deepEqual(v.positive.blockers.toSorted((x,y)=>x-y),[0,1,2,3,4,5])
  assert.equal(assess(bad,d).status,'unknown')
  assert.equal(assess([...bad,d],d).reliable,true)
})

test('rational extrema survive decimal interchange and budget exhaustion keeps the local bounds',()=>{
  const input=[a,atom('B',0.6),...split(a,b,0.8,0.5)]
  const out=assess(input,and(a,b),[['0','1'],undefined,undefined,undefined])
  assert.deepEqual(out.positive.distribution,{status:'optimal',exact:['4/15','4/15']})
  assert.deepEqual(out.positive.bounds,[0.266666666666666,0.266666666666667])
  assert.equal(out.positive.confidence,null)
  const many=Array.from({length:11},(_,i)=>atom('event'+i,0.8))
  const result=assess(many,many.reduce((x,y)=>and(x,y)))
  assert.deepEqual(result.positive.distribution,{status:'budget'})
  assert.deepEqual(result.positive.bounds,[0,1])
  assert.equal(result.probabilityConflict,undefined)
})

test('compatible eight-outcome distributions keep their observed marginals inside the bounds',()=>{
  // Each bit is one equiprobable outcome. Balanced A, B and C make every
  // conditional exact in decimal and binary, including 0 and 1.
  const size=mask=>mask.toString(2).replaceAll('0','').length
  const halves=Array.from({length:256},(_,i)=>i).filter(mask=>size(mask)===4)
  const edges=(from,to,X,Y)=>split(from,to,size(X&Y)/4,size(~X&Y)/4)
  const A=0b00001111
  for (let i=0;i<512;i++) {
    const B=halves[(13*i+1)%halves.length]
    const C=halves[(31*i+Math.floor(i/halves.length))%halves.length]
    const D=(197*i+3)%256
    const ps=[atom('A',0.5),...edges(a,b,A,B),...edges(a,c,A,C),...edges(b,d,B,D),...edges(c,d,C,D)]
    if (i%2) ps.reverse()
    for (const [goal,mask] of [[d,D],[and(b,c),B&C],[or(b,c),B|C]]) {
      const result=assess(ps,goal)
      const [lo,hi]=result.positive.bounds
      const actual=size(mask)/8
      assert.ok(!result.probabilityConflict && lo<=actual && actual<=hi,JSON.stringify({A,B,C,D,mask,result}))
    }
  }
})

test('Cognize blocks the conflicting branch and preserves its SQL source',async t=>{
  const m=new Memory(':memory:')
  t.after(()=>m.close())
  const reviewer='Nyirusu'
  const include=diamond.map((value,i)=>m.remember({...describe(value),agent:reviewer,
    source:{who:'输入者',event:'E'+i,what:'W'+i}}).id)
  const trial=m.check({agent:reviewer,premises:include,goal:describe(d)})
  assert.equal(trial.probabilityConflict,true)
  assert.deepEqual(ids(trial.positive),include)
  assert.equal(m.cognize({reviewer,include:include.slice(0,5)}).active,5)
  const r=m.cognize({reviewer,include:include.slice(5)})
  assert.ok(r.blocked.some(item=>item.conflicts?.some(c=>c.verification.probabilityConflict)))
  assert.ok(r.blocked.every(item=>m.query({id:item.opinion}).records.length===1))
  const v=(await m.recall({agent:reviewer,query:'灯',goal:describe(d)})).verification
  assert.equal(v.reliable,true)
  assert.equal(v.positive.confidence,0.5)
})
