// Independent normalized probability LP. The original 120 inputs and extrema
// are frozen so even the offline check uses an oracle independent of Lean.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { and, apply, entity, relation, assess, implies } from '@nyirusu/memlean'
import cases from './fixtures/distribution.json' with {type:'json'}

const highs = process.argv.includes('--highs') ? await createRequire(import.meta.url)('highs')() : null

function normalizedBounds([lo,hi], edges) {
  const n=edges.length
  const worlds=Array.from({length:2**n},(_,i)=>i)
  const bit=(world,i)=>(world >> (i%n)) & 1
  const sum=weight=>worlds.map(w=>{
    const c=weight(w)
    return !c ? '' : (c<0?' - ':' + ')+Math.abs(c)+' w'+w
  }).join('')
  const rows=[sum(()=>1)+' = 1']
  for (const [i,rate] of edges.entries()) {
    const mass=sum(w=>bit(w,i))
    rows.push(mass+' >= '+lo,mass+' <= '+hi)
    rows.push(sum(w=>bit(w,i)*(bit(w,i+1)-rate))+' = 0')
  }
  // The all-ones world is exactly the conjunction. LP variables default to >= 0.
  const results=['Minimize','Maximize'].map(dir=>highs.solve(
    [dir,' w'+worlds.at(-1),'Subject To',...rows,'End'].join('\n'),{output_flag:false}))
  if (results.every(r=>r.Status==='Infeasible')) return null
  assert.deepEqual(results.map(r=>r.Status),['Optimal','Optimal'])
  return results.map(r=>r.ObjectiveValue)
}

function compare(got, expected, index) {
  if (expected===null || got===null) return assert.equal(got,expected,'case '+index)
  assert.equal(got.length,2)
  for (const i of [0,1]) assert.ok(Math.abs(got[i]-expected[i])<=1e-9,
    'case '+index+' bound '+i+' got '+got[i]+' expected '+expected[i])
}

assert.equal(cases.length,120)
let infeasible=0
for (const [index,{range,edges,expected}] of cases.entries()) {
  if (highs) compare(normalizedBounds(range,edges),expected,index)
  const atoms=edges.map((_,i)=>apply(relation('状态'),[entity('物体'),entity(String(i))]))
  const rules=edges.map((r,i)=>implies(atoms[i],atoms[(i+1)%atoms.length],r))
  const priors=atoms.map(()=>range.map(String)).concat(rules.map(()=>undefined))
  const result=assess([...atoms,...rules],atoms.reduce((x,y)=>and(x,y)),priors).positive.distribution
  assert.equal(result.status,expected===null?'infeasible':'optimal','case '+index)
  if (expected===null) infeasible++
  else compare(result.exact.map(x=>{
    const [num,den=1]=x.split('/').map(Number)
    return num/den
  }),expected,index)
}
console.log(cases.length+' matched, '+infeasible+' infeasible, '+(cases.length-infeasible)+
  ' with both extrema checked'+(highs?' (HiGHS recomputed)':' (archived HiGHS results)'))
