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

// Keep the old answer keys above for archived runs. New runs use neutral
// predicates, explicit temporal descriptions and the submitted roots.
const p = (relation,...args) => ({relation,args,confidence:1})
const job = who => p('职业',who,'医生')
const age = who => p('年龄',who,'二十岁')
const at = (body,t) => p('时间',body,t)
const past = body => at(body,'曾经')
const say = (who,body) => p('说',who,body)
const believe = (who,body) => p('认为',who,body)
const doctor = job('Alice')
const speech = say('Bob',doctor)
const date = '2024年5月1日'
const atomic = {
  endpoints: [
    job('Alice 的老师'),p('职业','宋华的导师','工程师'),at(age('唐宁'),date),age('小林'),
    p('程度',p('特征','Alice','缜密'),'很'),p('装订','乔安','手稿'),p('公证','陈梨','合同'),
    past(say('陈梨',job('唐宁的老师'))),
  ],
  attachment: [
    {...believe('Alice',job('Bob')),negated:true}, believe('Alice',{...job('Bob'),negated:true}),
    at(say('陈梨',age('唐宁')),date), past(say('陈梨',at(age('唐宁'),date))),
    past(say('陈梨',p('公证','唐宁','合同'))),past(say('陈梨',age('小林'))),
  ],
  qualifiers: [
    speech,past(speech),p('进程',speech,'进行中'),say('Bob',past(doctor)),
    at(speech,'2031年5月1日'),say('Bob',at(doctor,'2026年5月1日')),
    past(believe('Bob',doctor)),believe('Bob',past(doctor)),
  ],
}

function closure(roots) {
  const graph=[]
  function visit(node) {
    if (graph.some(r=>isDeepStrictEqual(r,node))) return
    for (const arg of node.args) if (typeof arg!=='string') visit(arg)
    graph.push(node)
  }
  roots.forEach(visit)
  return graph
}

function compare(wanted,actual) {
  const extra=[...actual], missing=[]
  for (const [i,value] of wanted.entries()) {
    const index=extra.findIndex(r=>isDeepStrictEqual(r,value))
    if (index<0) missing.push(i+1)
    else extra.splice(index,1)
  }
  return {missing,extra,exact:!missing.length && !extra.length}
}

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
  const together = ['batch','separate','together','endpoints','attachment','qualifiers'].includes(run.group)
  if ((!together && !['pre','predict','direct'].includes(run.group)) || run.cases !== (together ? 1 : expected.length) ||
      cases.length !== run.cases || cases.some((c,i)=>c.index !== i || c.group !== run.group))
    throw Error('Unexpected evaluation set in ' + path)
  const advice = cases.flatMap(c=>c.predict ?? c.pre ?? [])
  const remember = cases.flatMap(c=>c.calls ?? [])
  const calls = [...advice,...remember]
  const counts = {path,[run.group==='pre'?'pre':'predict']:advice.length,remember:remember.length,total:calls.length,
    errors:calls.filter(e=>e.status!=='completed').length}
  if (run.vocabulary==='atomic') {
    const goals=atomic[run.group] ?? atomic.endpoints
    const results=cases.map(c=>{
      const rows=c.rows ?? [], graph=expand(rows)
      const roots=(c.calls ?? []).flatMap(call=>call.roots ?? []).map(id=>
        graph[rows.findIndex(row=>row.id===id)] ?? null)
      const wanted=together ? goals : [goals[c.index]]
      const submitted=compare(wanted,roots)
      const stored=compare(closure(wanted),graph)
      const exact=c.nextAfterId===null && stored.exact && submitted.exact
      const firstWrite=exact && c.calls?.length===1 && c.calls[0].status==='completed'
      return {exact,firstWrite,rows:rows.length,matched:wanted.length-submitted.missing.length,
        ...(!exact && {submitted,stored})}
    })
    console.log(JSON.stringify({...counts, ...(together ? results[0] :
      {cases:results.length,exact:results.filter(r=>r.exact).length,mismatches:results.flatMap((r,i)=>r.exact?[]:[i+1])})}))
  } else if (together) {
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
