import { privateName } from '../dist/private.js'
import { knowledge } from './knowledge.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { Memory } from '../dist/memory.js'
import { and, apply, assess, check, compareInputs, entity, implies, not, relation } from '@nyirusu/memlean'

const fact = (s, c) => apply(relation('状态'), [entity('测试'),entity(s)], c)
const p = fact('P'), q = fact('Q'), r = fact('R')
const pq = implies(p, q, 0.9), qr = implies(q, r, 0.5)

test('unit scores apply to premises, never to missing or interval evidence', () => {
  assert.deepEqual(p, fact('P', 1))
  assert.equal(not(p).confidence, 1)
  assert.equal(assess([], p).status, 'unknown')
  assert.equal(assess([p, not(p)], p).status, 'conflict')
  const duplicate = assess([p, not(fact('P', 0))], p)
  assert.equal(duplicate.positive.confidence, 1)
  assert.equal(duplicate.reliable, true)
  assert.deepEqual(duplicate.duplicates, [1])
  const prior = [['0.72', '0.92']]
  assert.deepEqual(compareInputs(p, [p], prior), ['conflict'])
  assert.deepEqual(compareInputs(fact('P', 0.8), [p], prior), ['compatible'])
  assert.deepEqual(compareInputs(not(fact('P', 0.2)), [p], prior), ['compatible'])
  assert.deepEqual(compareInputs(not(p), [p], prior), ['probability_conflict'])
  assert.deepEqual(assess([p], p, prior).positive.bounds, [0.72, 0.92])
  assert.equal(assess([p], p, prior).estimateConflict, undefined)
  assert.equal(assess([p], p, prior, true).estimateConflict, true)
})

test('Lean needs an independent source and replays steps in derivation order', () => {
  const loop = [implies(r, p, 1), qr, pq, implies(p, p)]
  for (const goal of [p, q, r]) {
    assert.equal(assess(loop, goal).status, 'unknown')
    assert.equal(check([implies(q, p), implies(p, q)], goal).status, 'unknown')
  }
  const rows = [...loop, fact('P', 0.8)]
  const derived = assess(rows, r)
  assert.deepEqual(derived.positive, { steps: [4, 2, 1], inferenceSteps:2, supplemental: [], confidence: null, bounds: [0.36, 0.64], blockers: [], zero: false })
  assert.equal(derived.reliable, true)
  assert.deepEqual(assess(rows, p).positive.steps, [4])
  assert.deepEqual(assess([...rows, ...rows], r), derived)
  assert.equal(assess([p, pq], q).positive.confidence, 0.9)
  assert.equal(assess([fact('P', 0), pq], q).reliable, false)
  assert.equal(assess([fact('P', 0.8), pq, fact('Q', 0.5)], q).positive.confidence, 0.5)
  assert.deepEqual(assess([fact('P', 0.125), pq], q).positive.bounds, [0.1125, 0.9875])
  const ambiguous = assess([fact('P', 0.8), pq, implies(p, q, 0.6)], q)
  assert.equal(ambiguous.positive.confidence, null)
  assert.equal(ambiguous.reliable, false)
  assert.equal(assess([and(p, q)], p).status, 'supported')
  assert.equal(check([and(p, q)], p).status, 'supported')
})

test('the scored view preserves quotations and propagates conflict warnings', () => {
  const believes = x => apply(relation('认为'), [entity('甲'), x], 0.1)
  assert.equal(assess([believes(fact('P', 0.2))], p).status, 'unknown')
  assert.equal(assess([believes(fact('P', 0.2))], believes(p)).status, 'unknown')
  assert.equal(assess([believes(fact('P', 0.2))], believes(fact('P', 0.2))).positive.confidence, 0.1)
  assert.equal(assess([not(believes(p))], believes(not(p))).status, 'unknown')
  assert.equal(check([fact('P', 0.9)], p).status, 'unknown')
  const rows = [fact('P', 0.8), pq, qr, not(fact('Q', 0.2))]
  const conflict = assess(rows, q)
  assert.equal(conflict.status, 'conflict')
  assert.equal(conflict.negative.confidence, 0.2)
  assert.equal(conflict.reliable, false)
  const downstream = assess(rows, r)
  assert.equal(downstream.status, 'supported')
  assert.equal(downstream.reliable, false)
  assert.deepEqual(downstream.positive.blockers, [3])
  assert.equal(assess([not(p)], p).status, 'refuted')
  assert.equal(assess([p], not(p)).status, 'refuted')
  assert.equal(assess([not(p), implies(not(p), not(q))], q).status, 'refuted')
})

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'memlean-lean-'))
  const clients = []
  t.after(async () => {
    await Promise.all(clients.map(client => client.close()))
    rmSync(dir, { force: true, recursive: true, maxRetries: 3 })
  })
  return { db: join(dir, 'test.sqlite'), clients }
}

async function connect(t, env = {}, { db, clients } = workspace(t)) {
  const client = new Client({ name: 'memlean-lean-test', version: '1' })
  clients.push(client)
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: ['dist/mcp.js'],
    env: { MEMLEAN_KNOWLEDGE_DIR: knowledge, MEMLEAN_DB: db, MEMLEAN_EMBEDDING_URL: '', MEMLEAN_DECISION_URL: '', ...env },
  }))
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args })
    if (result.isError) throw Error(result.content[0].text)
    return result.structuredContent
  }
  call.approve = async (ids, force = false) => {
    const host = new Memory(db)
    try {
      for (const opinion of ids) host.authorize({ reviewer:'A', opinion, priority: 1, issuer:'fixture', time:opinion, force })
    } finally { host.close() }
    return call('Cognize', { reviewer:'A', include:ids })
  }
  return call
}

const A = { relation: '持有', args: ['小林', '白卡'] }
const B = { relation: '可进入', args: ['小林', '北馆'] }
const C = { relation: '可查阅', args: ['小林', '北馆档案'] }
test('MCP checks scoped inputs beyond rank, detects cycles and reopens invalidated reviews', async t => {
  const call = await connect(t)
  const agent = 'A', reading = []
  const record = async row => {
    const { id } = await call('Remember', { ...row, agent })
    reading.push(id)
    return id
  }
  const recall = goal => call('Recall', { agent, reading, query: '不相干的关键词', goal, hops: 1, limit: 1 })
  const bc = await record({ ...C, antecedent: B, confidence: 0.5 })
  const ab = await record({ ...B, antecedent: A, confidence: 0.9 })
  const ca = await record({ ...A, antecedent: C, confidence: 1 })
  assert.equal((await recall(C)).verification.status, 'unknown')
  const rule = (await call('Query', { id: ab, depth: 0 })).records[0].args[1].ref
  const row = (await call('Query', { id: rule })).records[0]
  assert.deepEqual(row.args, [A, B].map(v => ({ ...v, confidence:1 })))
  assert.equal(row.relation, '蕴含')
  assert.equal(row.confidence, 0.9)
  const nested = await call('Remember', { ...A, antecedent: { ref: rule } })
  assert.equal((await call('Check', { premises:[nested.id], goal:A })).status,'unknown')
  const a = await record({ ...A, confidence: 0.8 })
  const hypothetical = await recall(C)
  assert.equal(hypothetical.verification.status, 'unknown')
  assert.deepEqual(hypothetical.readingVerification.positive.steps, [a, ab, bc])
  await call.approve(reading)
  const result = await recall(C)
  assert.equal(result.candidates.length, 0)
  assert.deepEqual(result.verification.positive.steps, [a, ab, bc])
  assert.deepEqual(result.verification.positive.bounds, [0.36, 0.64])
  const verify = premises => call('Check', { agent, goal: C, premises, belief: true })
  assert.deepEqual(await verify([ab, a, bc]), result.verification)
  assert.equal((await verify([bc, ab, ca])).status, 'unknown')
  assert.deepEqual((await call('Check', { premises: [a], goal: { ref: a } })),
    { status: 'supported', positive: [a], negative: null, inferenceSteps:{positive:0,negative:null} })
  const review = completed => call('Cognize', { reviewer: agent, reading, completed, limit: 8 })
  const { tasks } = await review([])
  const task = tasks.find(item => item.kind === 'belief' && item.goal.relation === C.relation)
  assert.deepEqual(task.verification, result.verification)
  const total = (await call('Query', { limit: 32 })).records.length
  assert(!(await review([task.key])).tasks.some(item => item.key === task.key))
  assert.equal((await call('Query', { limit: 32 })).records.length, total)
  const denial = await record({ ...A, negated: true, confidence: 0.15 })
  assert.deepEqual((await recall(C)).readingVerification.positive.blockers, [denial])
  assert.equal((await recall(A)).readingVerification.status, 'conflict')
  assert.equal((await recall(A)).verification.status, 'supported')
  const pending = await call.approve([denial], true)
  assert.deepEqual(pending.changes, [])
  assert.equal((await recall(A)).findings[0].opinion, denial)
  const spill = await call('Cognize', {reviewer:agent,repair:{opinion:denial,side:'lean'}})
  assert.deepEqual(spill.changes.filter(r => r.state === 'spilled').map(r=>r.opinion), [a])
  await assert.rejects(review([task.key]), /依据/)
  assert.equal((await recall(A)).verification.status, 'unknown')
  assert.deepEqual((await recall(A)).warnings, ['lexical_only'])
})

test('MCP keeps negative conclusions and fails closed on oversized evidence', async t => {
  const call = await connect(t)
  const agent = 'A', reading = []
  const add = async p => reading.push((await call('Remember', { ...p, agent })).id)
  await add(A)
  await add({ ...B, antecedent: A, negated: true })
  const rule = (await call('Query', { id: reading[1] })).records[0].args[1]
  assert.equal(rule.args[1].negated, true)
  const recall = () => call('Recall', { agent, reading, query: '持有', goal: B })
  assert.equal((await recall()).readingVerification.status, 'refuted')
  assert.equal((await recall()).verification.status, 'unknown')
  for (let i = 0; i < 127; i++) await add({ ...A, confidence: i / 128 })
  const disputed = (await recall()).readingVerification
  assert.equal(disputed.status,'refuted')
  assert.equal(disputed.reliable,false)
  // A few shared graphs fit in SQLite but exceed the wire budget when expanded.
  let ref = (await call('Remember', A)).id
  for (let i = 0; i < 7; i++) ref = (await call('Remember', { relation:'组合',args:[{ref},{ref}] })).id
  for (let i = 0; i < 9; i++) await add({ ...B, antecedent:{relation:'涉及', args:[{ref},'记录'+i]} })
  assert.deepEqual((await recall()).readingVerification, { status:'incomplete', reason:'request_limit', reliable:false })
})

test('synthetic embedding/decision responses cannot promote a contradicted candidate', async t => {
  let decisions = 0
  const server = createServer(async (req, res) => {
    let text = ''
    for await (const chunk of req) text += chunk
    const body = JSON.parse(text)
    res.setHeader('content-type', 'application/json')
    if (req.url === '/v1/embeddings') {
      res.end(JSON.stringify({ data: body.input.map((_, index) => ({ index, embedding: Array(4096).fill(1) })) }))
    } else {
      decisions++
      res.end(JSON.stringify({ answers: { memory: { type:'choice', choice:'A', probabilities:{A:0.99,none:0.01} } } }))
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const url = 'http://127.0.0.1:' + server.address().port
  const call = await connect(t, { MEMLEAN_EMBEDDING_URL: url, MEMLEAN_DECISION_URL: url })
  const agent = 'A'
  const reading = [(await call('Remember', { ...A, confidence: 0.1, agent })).id]
  const recall = () => call('Recall', { query: '持有', agent, reading, limit: 1 })
  assert.deepEqual((await recall()).recommendedIds, [])
  await call.approve(reading)
  const before = await recall()
  assert.equal(before.candidates[0].verification.positive.confidence, 0.1)
  assert.deepEqual(before.recommendedIds, [1])
  reading.push((await call('Remember', { ...A, negated: true, confidence: 0.2, agent })).id)
  await call.approve([reading[1]], true)
  assert.deepEqual((await recall()).recommendedIds, [])
  assert.equal(decisions, 1)
})

test('MCP searches relation names separately and never promotes a vector hit to an alias', async t => {
  const sent = []
  let offline = false
  const server = createServer(async (req, res) => {
    let text = ''
    for await (const chunk of req) text += chunk
    const { input } = JSON.parse(text)
    if (!input || offline) return res.writeHead(503).end()
    sent.push(input)
    res.end(JSON.stringify({ data: input.map((label, index) => ({
      index, embedding: ['买下','购入'].includes(label) ? [1,0] : [0,1],
    })) }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const url = 'http://127.0.0.1:' + server.address().port
  const call = await connect(t, { MEMLEAN_EMBEDDING_URL:url, MEMLEAN_DECISION_URL:url })
  const args = ['私有主体','私有商品']
  const { id } = await call('Remember', {relation:'买下',args})
  const search = query => call('Recall', {query,relations:true,limit:1})
  assert.equal((await search('觉得')).relations[0].relation,'认为')
  assert.equal(sent.length,0)
  const hit = await search('购入')
  assert.equal(hit.relations[0].relation,'买下')
  assert.equal(hit.relations[0].source,'local')
  assert.equal(hit.relations[0].match,'embedding')
  assert.equal(hit.verification,undefined)
  assert.ok(sent.flat().some(s => s.includes('认为') && s.includes('觉得')))
  assert.ok(sent.flat().every(s => !s.includes('私有')))
  sent.length = 0
  await search('购入')
  assert.deepEqual(sent,[['购入']])
  const goal = {relation:'购入',args}
  assert.equal((await call('Check',{premises:[id],goal})).status,'unknown')
  assert.notEqual((await call('Remember',goal)).id,id)
  offline = true
  const fallback = await search('发言')
  assert.deepEqual(fallback.warnings,['embedding_unavailable'])
  assert.equal(fallback.relations[0].match,'lexical')
  assert.equal(fallback.relations[0].relation,'说')
})

test('Lean computes marginals only when conditional branches determine them', () => {
  const a = fact('P', 0.8)
  const all = [a, pq, qr, implies(not(p), q, 0.1), implies(not(q), r, 0.2)]
  const partial = assess([a, pq], q).positive
  assert.equal(partial.confidence, null)
  assert.deepEqual(partial.bounds, [0.72, 0.92])
  assert.equal(assess(all, q).positive.confidence, 0.74)
  const result = assess(all, r)
  assert.deepEqual(result.positive.steps, [0, 1, 2])
  assert.deepEqual(result.positive.supplemental, [3, 4])
  assert.equal(result.positive.confidence, 0.422)
  assert.equal(assess([fact('P', 1), pq], q).positive.confidence, 0.9)
  assert.deepEqual(assess([p, pq, all[3]], q).positive.bounds, [0.9, 0.9])
  assert.deepEqual(assess([p, pq, all[3]], q, [['0', '1'], undefined, undefined]).positive.bounds, [0.1, 0.9])
  assert.equal(assess([p, pq, implies(not(p), q, 0.9)], q).positive.confidence, 0.9)
  const opinion = apply(relation('赞同'), [entity('甲'), fact('P', 1)], 0.35)
  assert.equal(assess([opinion], opinion).positive.confidence, 0.35)
  assert.equal(assess([opinion], p).status, 'unknown')
})

test('the common program is built-in, directed, replayable and subject to counterevidence', async t => {
  const call = await connect(t)
  const id = 'lib:CommonLib:macbook'
  const goal = { relation: '属于类别', args: ['MacBook', '苹果笔记本'] }
  assert.equal((await call('Query', { library: true, relation:'类别' })).records[0].id, id)
  assert.equal((await call('Query', {})).records.length, 0)
  assert.equal((await call('Check', { premises: [], goal, belief: true })).status, 'unknown')
  assert.deepEqual((await call('Check', { premises: [id], goal, belief: true })).positive.steps, [id])
  assert.equal((await call('Check', { premises: [id], goal: { ...goal, args: [...goal.args].reverse() }, belief: true })).status, 'unknown')
  await call('Remember', { relation: '赠送', args: ['朋友', 'MacBook'] })
  const recall = () => call('Recall', { query: '苹果笔记本的来源' })
  assert.deepEqual((await recall()).knowledge[0].evidence.steps, [id])
  assert.equal((await recall()).candidates[0].variants[0].id, 1)
  assert.equal((await call('Recall', { query: 'MacBook' })).knowledge, undefined)
  await call('Remember', { relation: '认为', args: ['甲', goal] })
  const denial = await call('Remember', { ...goal, agent: '甲', negated: true, confidence: 0.8 })
  const hypothetical = await call('Recall', { query: '苹果笔记本的来源', agent: '甲', reading: [denial.id], goal })
  assert.equal(hypothetical.readingVerification.status, 'conflict')
  assert.equal(hypothetical.verification.status, 'supported')
  assert.ok(hypothetical.knowledge)
  assert.ok((await recall()).knowledge)
})

test('private beliefs persist by reviewer, replay original axioms, and go stale', async t => {
  const root = mkdtempSync(join(tmpdir(), 'memlean-private-'))
  const path = join(root, 'test.sqlite')
  const module = privateName('A')
  const lib = join(root, module + '.lean')
  const prev = process.env.MEMLEAN_IMPORTS
  t.after(() => {
    if (prev === undefined) delete process.env.MEMLEAN_IMPORTS
    else process.env.MEMLEAN_IMPORTS = prev
    rmSync(root, { recursive: true, force: true })
  })
  writeFileSync(lib, `import MemLean.Core.BaseLib
open MemLean MemLean.Core.BaseLib
def ${module}.library : Library where
  owner := ⟨"A"⟩
  entries := [
    given "card" (.triple (.entity ⟨"小林"⟩) ⟨"持有"⟩ (.entity ⟨"白卡"⟩) ⟨mkRat 8 10, by decide⟩)]
`)
  process.env.MEMLEAN_IMPORTS = lib
  let m = new Memory(path)
  try {
    const agent = 'A'
    const yes = m.remember({ agent, ...B, antecedent: A, confidence: 0.9 }).id
    const no = m.remember({ agent, ...B, antecedent: { ...A, negated: true }, confidence: 0.1 }).id
    for (const opinion of [yes, no]) m.authorize({ reviewer: agent, opinion, issuer:'fixture', priority: 1, time: 1 })
    const task = m.cognize({ reviewer: agent, include: [yes, no] }).tasks.find(t => t.kind === 'belief')
    const ref = { reviewer: 'A', key: task.key }
    assert.equal(m.cognize({ reviewer: 'A', completed: [ref.key] }).adopted, 0)
    assert.throws(() => m.check({ premises: [ref], goal: B, belief: true }), /信念不存在/)
    assert.equal(m.cognize({ reviewer: 'A', adopt: [ref.key] }).adopted, 1)
    assert.equal(m.cognize({ reviewer: 'A', adopt: [ref.key] }).adopted, 0)
    m.close()
    m = new Memory(path)
    assert.equal((await m.recall({ query: '小林可进入北馆吗', agent: 'A' })).personal[0].key, ref.key)
    assert.equal((await m.recall({ query: '小林可进入北馆吗', agent: 'B' })).personal, undefined)
    const { id } = m.remember({ agent, ...C, antecedent: B, confidence: 0.5 })
    const checkSaved = () => m.check({ premises: [ref, ref, id], goal: C, belief: true })
    assert.deepEqual(checkSaved().positive.steps, ['lib:' + module + ':card', yes, id])
    assert.deepEqual(checkSaved().positive.supplemental, [no])
    assert.deepEqual(checkSaved().positive.bounds, [0.37, 0.63])
    assert.equal(m.query({ relation: '认为' }).records.length, 3)
    m.close()
    delete process.env.MEMLEAN_IMPORTS
    m = new Memory(path)
    assert.throws(checkSaved, /信念不存在/)
    assert.equal(m.query({ relation: '认为' }).records.length, 3)
    m.close()
    process.env.MEMLEAN_IMPORTS = lib
    m = new Memory(path)
    const denial = m.remember({ agent, ...A, negated: true })
    m.cognize({ reviewer: agent, reading: [yes, no, denial.id] })
    assert.equal(checkSaved().status, 'supported')
    m.authorize({reviewer: agent, opinion: denial.id, issuer:'fixture',priority:2,time:3,force:true})
    const blocked = m.cognize({ reviewer: agent, include:[denial.id] })
    assert.equal(blocked.blocked[0].reason, 'fixed_library')
    assert.equal(checkSaved().status, 'supported')
  } finally { m.close() }
})

test('gateway selects configured models, isolates vector caches and keeps Jev separate from proof', async t => {
  const shared = workspace(t)
  const requests = []
  let dimensions = 3
  let answer = { choice: 'B', probabilities: { A: 0.01, B: 0.98, none: 0.01 } }
  const server = createServer(async (req, res) => {
    let text = ''
    for await (const chunk of req) text += chunk
    const body = JSON.parse(text)
    requests.push({ path: req.url, body, auth: req.headers.authorization })
    res.setHeader('content-type', 'application/json')
    if (req.url === '/v1/embeddings') {
      const data = body.input.map((value, index) => ({
        index, embedding: [Number(!value.includes('绿卡')), Number(value.includes('绿卡')), ...Array(dimensions - 2).fill(0)],
      }))
      res.end(JSON.stringify({ data: data.reverse() }))
    } else if (req.url === '/v1/decisions') {
      res.end(JSON.stringify({ answers: { memory: { type: 'choice', confidence: 0.99, ...answer } } }))
    } else {
      res.writeHead(404)
      res.end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port
  const open = model => connect(t, {
    MEMLEAN_MODEL_KEY: 'synthetic', MEMLEAN_EMBEDDING_URL: base + '/v1/',
    MEMLEAN_EMBEDDING_MODEL: model, MEMLEAN_DECISION_URL: base, MEMLEAN_DECISION_MODEL: 'jev-1.13',
  }, shared)
  const client = await open('text-embedding-3-small')
  await client('Remember', { ...A, confidence: 0.4 })
  await client('Remember', { relation: '持有', args: ['小张', '绿卡'], confidence: 0.3 })
  const recall = call => call('Recall', { query: '谁有白卡？', limit: 2 })
  const first = await recall(client)
  assert.equal(first.warnings, undefined)
  assert.equal(requests[0].body.model, 'text-embedding-3-small')
  assert.deepEqual(requests[0].body.input, ['谁有白卡？'])
  assert.equal(requests[2].body.model, 'jev-1.13')
  assert.deepEqual(Object.keys(requests[2].body.questions.memory.criteria), ['A', 'B', 'none'])
  assert(requests.every(r => r.auth === 'Bearer synthetic'))
  assert.deepEqual(first.recommendedIds, [2])
  assert.equal(first.candidates[1].variants[0].confidence, 0.3)
  assert.equal(first.candidates[1].verification.status, 'unknown')
  const batches = () => requests.filter(r => r.body.input?.length === 2).length
  answer = { choice: 'none', probabilities: { A: 0, B: 0, none: 1 } }
  assert.deepEqual((await recall(client)).recommendedIds, [])
  assert.equal(batches(), 1)
  const other = await open('alternate-embedding')
  await recall(other)
  assert.equal(batches(), 2)
  dimensions = 6
  await recall(other)
  assert.equal(batches(), 3)
  answer = { choice: 'A', probabilities: { A: 0.45, B: 0.4, none: 0.15 } }
  assert.deepEqual((await recall(other)).recommendedIds, [])
  answer = { choice: 'Z', probabilities: { Z: 1 } }
  const invalid = await recall(other)
  assert.deepEqual(invalid.warnings, ['decision_unavailable'])
  assert.deepEqual(invalid.recommendedIds, [])
  assert.equal(invalid.candidates[0].variants[0].confidence, 0.4)
  assert.equal(invalid.candidates[0].verification.status, 'unknown')
})
