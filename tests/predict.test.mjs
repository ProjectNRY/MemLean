import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { Memory } from '../dist/memory.js'
import { privateName } from '../dist/private.js'
import samples from './fixtures/wikipedia.zh.json' with {type:'json'}

const p=(relation,...args)=>({relation,args})
const scope=(content,t)=>p('限定',content,t)
const temp=t=>{
  const dir=mkdtempSync(join(tmpdir(),'memlean-predict-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}))
  return dir
}

test('the agent names the whole referent, while an open trait and its degree are constructed by Lean',async()=>{
  const m=new Memory(':memory:')
  try {
    for(const adjective of ['笨','缜密','notched','从未登记过的性质']) {
      const direct={subject:'Alice的老师',adjective,degree:'格外'}
      const result=await m.predict(direct)
      assert.equal(result.stored,false)
      assert.equal(result.predicate.relation,'程度')
      assert.deepEqual(result.draft,{...p('程度',{...p('特征',direct.subject,adjective),confidence:1},'格外'),confidence:1})
      assert.equal(m.remember(direct).id,m.remember(result.draft).id)
    }
    assert.deepEqual(m.query({entity:'Alice'}).records,[])
    assert.equal(m.remember({subject:'甲',adjective:'专注'}).id,m.remember(p('具有特征','甲','专注')).id)
    assert.throws(()=>m.remember({sentence:'Alice很笨'}))
    await assert.rejects(m.predict({subject:'甲',object:'乙',adjective:'好'}))
  } finally {m.close()}
})

test('empty libraries supply advice without evidence and time is never invented',async()=>{
  const m=new Memory(':memory:')
  try {
    const input={subject:'Alice',relation:'年龄是',object:'20岁'}
    const r=await m.predict(input)
    assert.equal(r.status,'ready')
    assert.equal(r.predicate.source,'CommonLib')
    assert.equal(r.predicate.suggestions[0].relation,'限定')
    assert.deepEqual(r.predicate.related,['出生日期'])
    assert.deepEqual(r.draft,{...p('年龄','Alice','20岁'),confidence:1})
    assert.equal(r.verification.status,'unknown')
    assert.deepEqual(m.query({}).records,[])
    assert.equal(m.query({library:true}).records.length,7)
    const id=m.remember(scope(r.draft,'T0')).id
    for(const [goal,status] of [[scope(r.draft,'T0'),'supported'],[r.draft,'unknown'],[scope(r.draft,'T1'),'unknown']])
      assert.equal(m.check({premises:[id],goal}).status,status)
    const again=await m.predict(input)
    assert.ok(again.existingId)
    assert.ok(again.warnings.includes('duplicate'))
    assert.equal(again.verification.status,'unknown')
    const opposite=await m.predict({...input,negated:true})
    assert.ok(opposite.warnings.includes('conflict'))
    const nested=await m.predict({subject:r.draft,relation:'限定',object:'T0'})
    assert.equal(nested.existingId,id)
    assert.equal(m.query({relation:'年龄是'}).records[0].id,again.existingId)
    assert.equal((await m.recall({query:'年龄',goal:r.draft})).predicate.suggestions[0].relation,'限定')
    const teacher=await m.predict({subject:'Alice的老师',object:'医生',relation:'职业'})
    assert.deepEqual(teacher.draft.args,['Alice的老师','医生'])
    assert.equal(teacher.draft.relation,'职业是')
    assert.equal(teacher.predicate.suggestions,undefined)
    await assert.rejects(m.predict({subject:'Alice',object:'医生',relation:'限定'}),/需要/)
    await assert.rejects(m.predict({subject:{ref:999},object:'T',relation:'限定'}))
    const unknown=await m.predict({subject:'丙',relation:'校勘',object:'手稿'})
    assert.equal(unknown.status,'new')
    assert.equal(m.query({entity:'手稿'}).entityInfo,null)
    assert.equal(m.remember(unknown.draft).stored,true)
  } finally {m.close()}
})

test('private declaration, aliases and advice stay with their owner, even with no facts',async t=>{
  const owner='仓管', mod=privateName(owner), file=join(temp(t),mod+'.lean')
  const prev=process.env.MEMLEAN_IMPORTS
  t.after(()=>{if(prev===undefined) delete process.env.MEMLEAN_IMPORTS;else process.env.MEMLEAN_IMPORTS=prev})
  process.env.MEMLEAN_IMPORTS=file
  const source=`import MemLean.Core.BaseLib
open MemLean MemLean.Core.BaseLib
def ${mod}.library : Library where
  owner := ⟨"仓管"⟩
  declarations := [{
    name := "库存量", aliases := ["余量"], signature := ⟨.entity,.entity,.opaqueRelation⟩
    gloss := "盘点时的数量"
    suggestions := [⟨⟨"限定"⟩,"核对仓库及盘点时间。"⟩]
    related := [⟨"入库量"⟩]
  }]`
  writeFileSync(file,source)
  const m=new Memory(':memory:')
  try{
    const args={subject:'蓝纸',object:'7箱',relation:'余量'}
    const result=await m.predict({...args,agent:owner})
    assert.equal(result.draft.relation,'库存量')
    assert.equal(result.predicate.source,'PrivateLib')
    assert.equal(result.predicate.suggestions[0].prompt,'核对仓库及盘点时间。')
    assert.equal(result.verification.status,'unknown')
    assert.equal((await m.predict({...args,agent:'其他人'})).status,'new')
    assert.equal((await m.predict(args)).predicate.suggestions,undefined)
    assert.equal(m.query({agent:owner,library:true}).imported.propositions,0)
    assert.equal((await m.recall({query:'余量',relations:true,agent:owner})).relations[0].relation,'库存量')
    await assert.rejects(m.predict({...args,agent:owner,object:p('类别','甲','乙')}),/需要/)
    assert.deepEqual(m.query({}).records,[])
  } finally {m.close()}
  writeFileSync(file,source.replace('余量','认为'))
  assert.throws(()=>new Memory(':memory:'),/duplicate relation spelling/)
  const badEntry='\n  entries := [given "wrong" (.triple (.entity ⟨"蓝纸"⟩) ⟨"库存量"⟩ (.proposition (.triple (.entity ⟨"甲"⟩) ⟨"类别"⟩ (.entity ⟨"乙"⟩))))]'
  writeFileSync(file,source+badEntry)
  assert.throws(()=>new Memory(':memory:'),/invalid endpoints for 库存量/)
  writeFileSync(file,source+badEntry.replace('库存量','余量'))
  assert.throws(()=>new Memory(':memory:'),/use canonical relation 库存量/)
  writeFileSync(file,source+badEntry.replace('库存量','年龄'))
  assert.throws(()=>new Memory(':memory:'),/年龄 需要/)
  writeFileSync(file,source+'\n  entries := [given "paper" (sense ⟨"蓝纸"⟩ ⟨"蓝纸_(原料)"⟩)]')
  const scoped=new Memory(':memory:')
  try {
    const draft={subject:'蓝纸',object:'7箱',relation:'库存量'}
    assert.equal((await scoped.predict(draft)).senses,undefined)
    assert.deepEqual((await scoped.predict({...draft,agent:owner})).senses,
      [{label:'蓝纸',choices:['蓝纸_(原料)']}])
    assert.equal(scoped.query({entity:'蓝纸'}).entityInfo,null)
  } finally {scoped.close()}
})

test('sense hints preserve short names and never substitute an endpoint',async()=>{
  const m=new Memory(':memory:')
  try{
    const actor='苹果_(公司)', branch='苹果_(上海的实体公司)'
    assert.deepEqual(m.query({entity:'苹果'}).entityInfo.senses,['苹果_(水果)',actor])
    m.remember(p('消歧',actor,branch))
    m.remember({entity:actor,wiki:'保留原文'})
    const out=await m.predict({subject:actor,object:'iPhone',relation:'开发'})
    assert.equal(out.status,'needs_review')
    assert.deepEqual(out.senses,[{label:actor,choices:[branch]}])
    assert.equal(out.draft.args[0],actor)
    assert.equal(m.query({entity:actor}).entityInfo.wiki,'保留原文')
    assert.ok(m.remember(out.draft).id)
  } finally {m.close()}
})

test('predicate variables bind existing signed records only, independently for each query',async t=>{
  const m=new Memory(':memory:')
  t.after(()=>m.close())
  const relation={var:'R'}
  const between=(a,b)=>({pattern:{relation,args:[a,b]}})
  const who=between('Alice 的老师','医生')
  assert.deepEqual(m.query(who).records,[])
  const suggested=await m.predict({subject:'Alice 的老师',object:'医生',relation:'职业'})
  assert.equal(suggested.draft.relation,'职业是')
  assert.deepEqual(m.query(who).records,[])
  const {results}=m.remember({items:[{...suggested.draft,key:'p',confidence:0.8},
    p('兼任','Alice 的老师','医生'),{...suggested.draft,negated:true},
    p('职业是','医生','Alice 的老师'),p('曾说过','陈梨',{local:'p'})]})
  const said=between('陈梨',{ref:results[0].id})
  const response=m.query({items:[{...who,limit:1},{pattern:{...who.pattern,negated:true}},said,
    {...between('太阳','东边'),library:true},between('甲',{ref:9999}),between('甲','乙')]})
  const [positive,negative,quote,sun,missing,empty]=response.results
  assert.deepEqual(positive.records.map(r=>r.binding),[{R:'职业是'}])
  assert.equal(positive.records[0].confidence,0.8)
  assert.deepEqual(m.query({...who,afterId:positive.nextAfterId}).records.map(r=>r.binding),[{R:'兼任'}])
  assert.deepEqual(negative.records.map(r=>r.id),[results[2].id])
  assert.deepEqual(quote.records[0].binding,{R:'曾说过'})
  assert.deepEqual(sun.records.map(r=>r.binding),[{R:'升起于'}])
  assert.match(missing.error,/9999/)
  assert.deepEqual(empty.records,[])
  const read=await m.recall({query:'查陈梨和职业判断之间的关系',...said})
  assert.deepEqual(read.matches[0].binding,{R:'曾说过'})
  assert.throws(()=>m.query(between('甲',{var:'X'})))
  assert.throws(()=>m.remember(who.pattern))
  assert.throws(()=>m.query({items:[who],library:true}))
  await assert.rejects(m.predict({items:[{subject:'甲',object:'乙'}],agent:'甲'}))
})

test('ordered batch references target the returned root, preserve separate opinions and roll back on failure',t=>{
  const m=new Memory(':memory:')
  t.after(()=>m.close())
  const items=[{key:'a',subject:'小雨',adjective:'缜密',degree:'很'},
    {...p('认为','甲',{local:'a'}),key:'b',confidence:0.8},
    p('曾说过','乙',{local:'b'}),p('反对','丙',{local:'a'}),
    {...p('进入','小雨','北馆'),when:{local:'a'}},p('发生在',{local:'b'},'E0'),
    {entity:'E0',wiki:'原始记录'}]
  const {results}=m.remember({items})
  const [a,b,c,d,e,f,wiki]=results
  assert.equal(a.key,'a')
  const row=r=>m.query({id:r.id,depth:0}).records[0]
  assert.equal(row(a).relation,'程度')
  assert.deepEqual(row(b).args,['甲',{ref:a.id}])
  assert.equal(row(b).confidence,0.8)
  assert.deepEqual(row(c).args,['乙',{ref:b.id}])
  assert.deepEqual(row(d).args,['丙',{ref:a.id}])
  assert.equal(row(e).args[0].ref,a.id)
  assert.deepEqual(row(f).args,[{ref:b.id},'E0'])
  assert.equal(wiki.stored,true)
  assert.equal(m.query({relation:'且'}).records.length,0)
  assert.deepEqual(m.remember({items}).results.map(r=>r.stored),items.map(()=>false))
  const before=m.query({depth:0})
  const temp={...p('职业是','新主体','医生'),key:'tmp',original:{name:'W1',wiki:'正文'}}
  for (const bad of [
    p('赞同','甲',{local:'a'}),p('赞同','甲',{local:'later'}),
    {...p('赞同','甲',{local:'self'}),key:'self'},temp,
    p('限定','甲','乙'),p('赞同','甲',{ref:9999}),
    {...p('年龄','小雨','二十岁'),original:{name:'W1',wiki:'另一份正文'}},
  ]) {
    assert.throws(()=>m.remember({items:[{entity:'E0',wiki:'撤回'},temp,bad,{...temp,key:'later'}]}),/items\[2\]/)
    assert.deepEqual(m.query({depth:0}),before)
    assert.equal(m.query({entity:'E0'}).entityInfo.wiki,'原始记录')
    assert.equal(m.query({entity:'W1'}).entityInfo,null)
    assert.equal(m.query({entity:'新主体'}).entityInfo,null)
  }
  assert.throws(()=>m.remember({items:[]}))
  assert.throws(()=>m.remember({items,...p('年龄','小雨','二十岁')}))
  assert.throws(()=>m.remember(p('赞同','甲',{local:'a'})))
})

test('MCP Predict ranks endpoint uses, shares a batch of embeddings, handles abstention and leaves every table untouched',async t=>{
  const file=join(temp(t),'test.sqlite')
  const m=new Memory(file)
  m.remember(p('修订','前任','文稿'))
  m.remember(p('校勘','小秋','古籍'))
  m.remember({entity:'古籍',wiki:'这段原文不能进入模型'})
  m.close()
  let abstain=false, offline=false
  const seen=[]
  const server=createServer(async(req,res)=>{
    let text=''
    for await(const chunk of req) text+=chunk
    seen.push(text)
    if(offline) return res.writeHead(503).end()
    const {input,questions}=JSON.parse(text)
    if(input) return res.end(JSON.stringify({data:input.map((q,index)=>({index,embedding:
      ['古籍','孤本'].includes(q)?[1,0,0]:q==='甲校对孤本'?[0,1,0]:[0,0,1]}))}))
    const entries=Object.entries(questions.memory.criteria)
    const choice=abstain?'none':entries.find(([,v])=>v.includes('校勘'))?.[0]??'none'
    const probabilities=Object.fromEntries(entries.map(([id])=>[id,Number(id===choice)]))
    res.end(JSON.stringify({answers:{memory:{type:'choice',choice,probabilities}}}))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const url='http://127.0.0.1:'+server.address().port
  const client=new Client({name:'predict',version:'1'})
  const db=new DatabaseSync(file,{readOnly:true})
  try {
    await client.connect(new StdioClientTransport({command:process.execPath,args:['dist/mcp.js'],
      env:{MEMLEAN_DB:file,MEMLEAN_COMMONLIB:'1',MEMLEAN_IMPORTS:'',MEMLEAN_EMBEDDING_URL:url,MEMLEAN_DECISION_URL:url}}))
    const tool=(await client.listTools()).tools.find(x=>x.name==='Predict')
    assert.equal(tool.annotations.readOnlyHint,true)
    const snapshot=()=>db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all()
      .map(({name})=>[name,db.prepare('SELECT * FROM '+name).all()])
    const before=snapshot()
    const call=async args=>{
      const r=await client.callTool({name:'Predict',arguments:args})
      assert.ok(!r.isError,r.content[0].text)
      return r.structuredContent
    }
    const draft={subject:'甲',object:'孤本',text:'甲校对孤本'}
    const selected=await call(draft)
    assert.equal(selected.status,'suggested')
    assert.ok(selected.predicate.via.includes('similar_object'))
    assert.deepEqual(selected.draft,{...p('校勘','甲','孤本'),confidence:1})
    assert.equal(selected.verification.status,'unknown')
    assert.equal(seen.some(body=>body.includes('这段原文')),false)
    seen.length=0
    const predictions=await call({items:[draft,{...draft,subject:'乙',text:'乙校对孤本'},
      {subject:'甲',relation:'限定',object:'乙'},{subject:'甲',relation:'年龄',object:'二十岁'}]})
    assert.deepEqual(predictions.results.map(x=>x.status),['suggested','suggested','invalid','ready'])
    assert.equal(predictions.results[1].draft.args[0],'乙')
    assert.match(predictions.results[2].error,/需要/)
    assert.equal(predictions.results[3].predicate.suggestions[0].relation,'限定')
    const embedded=seen.flatMap(body=>JSON.parse(body).input??[])
    assert.ok(embedded.includes('孤本'))
    assert.equal(embedded.length,new Set(embedded).size)
    const proposed=await call({...draft,relation:'校对'})
    assert.equal(proposed.status,'new')
    assert.equal(proposed.draft.relation,'校对')
    assert.ok(proposed.candidates.some(d=>d.relation==='校勘'))
    abstain=true
    assert.equal((await call(draft)).draft,undefined)
    offline=true
    const fallback=await call({subject:'小秋',object:'古籍',text:'校勘'})
    assert.ok(fallback.warnings.includes('embedding_unavailable'))
    assert.ok(fallback.candidates[0].via.includes('object'))
    assert.ok(fallback.candidates[0].via.includes('subject'))
    assert.deepEqual(snapshot(),before)
    const writes=await client.callTool({name:'Remember',arguments:{items:[
      {...predictions.results[0].draft,key:'P1'},p('发生在',{local:'P1'},'E0'),
      p('曾说过','乙',{local:'P1'}),
    ]}})
    assert.ok(!writes.isError,writes.content[0].text)
    const [content,occurrence,report]=writes.structuredContent.results
    const lookup=await client.callTool({name:'Query',arguments:{items:[
      {pattern:{relation:{var:'谓语'},args:['甲','孤本']}},{references:content.id,depth:0},
    ]}})
    assert.ok(!lookup.isError,lookup.content[0].text)
    assert.equal(lookup.structuredContent.results[0].records[0].binding.谓语,'校勘')
    assert.deepEqual(lookup.structuredContent.results[1].records.map(r=>r.id),[occurrence.id,report.id])
    const written=snapshot()
    const failure=await client.callTool({name:'Remember',arguments:{items:[
      p('临时','甲','乙'),p('赞同','丙',{local:'P1'}),
    ]}})
    assert.equal(failure.isError,true)
    assert.match(failure.content[0].text,/items\[1\]/)
    const bad=await client.callTool({name:'Remember',arguments:{items:[p('临时','甲\t','乙')]}})
    assert.equal(bad.isError,true)
    assert.deepEqual(snapshot(),written)
  } finally {db.close();await client.close();server.close()}
})

test('a supplied decomposition can retain original text without inferring endorsement',async()=>{
  const m=new Memory(':memory:')
  try{
    for(const [i,row] of samples.entries()){
      if(!row.expected) continue
      const name='zhwiki-'+row.revision+'-'+i
      const {id}=m.remember({...row.expected,original:{name,wiki:row.text}})
      assert.equal(m.query({entity:name}).entityInfo.wiki,row.text)
      const result=await m.recall({query:row.page,goal:{ref:id}})
      assert.equal(result.verification.status,'unknown')
      assert.equal(result.sources.originals[0].entity,name)
      if(row.expected.relation==='且') for(const goal of row.expected.args)
        assert.equal(m.check({premises:[id],goal}).status,'supported')
      assert.throws(()=>m.remember({...p('伪造','甲','乙'),original:{name,wiki:'异文'}}),/不同正文/)
      assert.equal(m.query({entity:'甲'}).entityInfo,null)
    }
  } finally {m.close()}
})
