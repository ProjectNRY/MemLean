// Score every stored row, including scope, quotation and any extra assertions.
// The expected graphs are independent of the tool calls and suggestions.
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'

const ref = n => ({ref:n})
const row = (id,relation,...args) => ({ id,relation,args,confidence:1 })
const expected = [
  [row(1,'职业是','Alice 的老师','医生')],
  [row(1,'职业是','宋华的导师','工程师')],
  [row(1,'年龄','唐宁','二十岁'),row(2,'限定',ref(1),'2024年5月1日')],
  [row(1,'年龄','小林','二十岁')],
  [row(1,'特征','Alice','缜密'),row(2,'程度',ref(1),'很')],
  [row(1,'装订','乔安','手稿')],
  [row(1,'公证','陈梨','合同')],
  [row(1,'职业是','唐宁的老师','医生'),row(2,'曾说过','陈梨',ref(1))],
]
const attachment = [
  [row(1,'职业是','Bob','医生'), {...row(2,'认为','Alice',ref(1)),negated:true}],
  [{...row(3,'职业是','Bob','医生'),negated:true}, row(4,'认为','Alice',ref(3))],
  [row(5,'年龄','唐宁','二十岁'),row(6,'曾说过','陈梨',ref(5)),row(7,'限定',ref(6),'2024年5月1日')],
  [row(8,'限定',ref(5),'2024年5月1日'),row(9,'曾说过','陈梨',ref(8))],
  [row(10,'公证','唐宁','合同'),row(11,'曾说过','陈梨',ref(10))],
  [row(12,'年龄','小林','二十岁'),row(13,'曾说过','陈梨',ref(12))],
]

// In a common database the agent can reorder independent writes. Resolve
// every address, then consume each row once, including quoted inner rows.
function expand(rows, graph=rows) {
  const index=new Map(graph.map(r=>[r.id,r]))
  function visit({id,...p}) {
    return {...p,args:p.args.map(t=>{
      if (typeof t==='string') return t
      if (!index.has(t.ref) || t.ref>=id) throw Error('invalid or cyclic reference')
      return visit(index.get(t.ref))
    })}
  }
  return rows.map(visit)
}

for (const path of process.argv.slice(2)) {
  const [run,...cases] = readFileSync(path,'utf8').trim().split('\n').map(s=>JSON.parse(s))
  const together = ['batch','separate','together','endpoints','attachment'].includes(run.group)
  if ((!together && !['pre','predict','direct'].includes(run.group)) || run.cases !== (together ? 1 : expected.length) ||
      cases.length !== run.cases || cases.some((c,i)=>c.index !== i || c.group !== run.group))
    throw Error('Unexpected evaluation set in ' + path)
  const advice = cases.flatMap(c=>c.predict ?? c.pre ?? [])
  const remember = cases.flatMap(c=>c.calls ?? [])
  const calls = [...advice,...remember]
  const counts = {path,[run.group==='pre'?'pre':'predict']:advice.length,remember:remember.length,total:calls.length,
    errors:calls.filter(e=>e.status!=='completed').length}
  if (together) {
    const [trial] = cases
    const extra=expand(trial.rows??[])
    const graphs = run.group==='attachment' ? attachment : expected
    const missing=graphs.flatMap((rows,i)=>expand(rows,run.group==='attachment' ? attachment.flat() : rows).flatMap(p=>{
      const at=extra.findIndex(a=>isDeepStrictEqual(a,p))
      if (at<0) return [i+1]
      extra.splice(at,1)
      return []
    }))
    const exact=trial.nextAfterId===null && !missing.length && !extra.length
    const firstWrite = exact && remember.length===1 && remember[0].status==='completed'
    console.log(JSON.stringify({...counts,exact,firstWrite,rows:trial.rows?.length,missing,extra}))
  } else {
    const failed = cases.filter(c=>c.nextAfterId !== null || !isDeepStrictEqual(c.rows,expected[c.index]))
    console.log(JSON.stringify({...counts, exact:cases.length-failed.length, cases:cases.length,
      mismatches:failed.map(c=>c.index+1)}))
  }
}
