import { knowledge } from './knowledge.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { Memory } from '@nyirusu/memlean/memory'
import { entity, check, not } from '@nyirusu/memlean'
import { defineRelation } from '@nyirusu/memlean/base'

test('ordered relation signatures and Lean quotation', () => {
  const rain = defineRelation('天气', ['Entity','Entity']).apply([entity('杭州'),entity('下雨')])
  const believes = defineRelation('相信', ['Entity', 'Proposition'])
  const agent = entity('AgentA')
  const attitude = believes.apply([agent, rain], 0.95)
  assert.throws(() => believes.apply([rain, agent]), /Entity, Proposition/)
  assert.throws(() => believes.apply([agent]), /Entity, Proposition/)
  assert.throws(() => believes.apply([agent, rain], 1.1), RangeError)
  assert.equal(check([attitude], rain).status, 'unknown')
  assert.equal(check([attitude], believes.apply([agent, rain], 0.8)).status, 'unknown')
  assert.equal(check([attitude, not(attitude)], attitude).status, 'conflict')
})

async function connect(db) {
  const client = new Client({ name: 'memlean-test', version: '1' })
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: ['--env-file=.env', 'dist/mcp.js'],
    env: { MEMLEAN_KNOWLEDGE_DIR: knowledge, MEMLEAN_DB: db },
  }))
  return client
}

test('stdio Remember and Recall across sessions with real model services', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memlean-test-'))
  const db = join(dir, 'test.sqlite')
  let client
  t.after(async () => {
    await client?.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  client = await connect(db)
  const tools = await client.listTools()
  assert.deepEqual(tools.tools.map(tool => tool.name).sort(), ['Check', 'Cognize', 'Predict', 'Query', 'Recall', 'Remember'])
  async function call(name, args) {
    const result = await client.callTool({ name, arguments: args })
    if (result.isError) throw new Error(result.content[0].text)
    return result.structuredContent
  }
  const save = (relation, args, options = {}) => call('Remember', { relation, args, ...options })
  const recall = (query, limit = 5) => call('Recall', { query, limit })
  assert.deepEqual((await recall('空库')).candidates, [])
  const args = ['CyanFalse', '苹果']
  const first = await save('喜欢', args, { confidence: 0.95 })
  assert.ok(Number.isSafeInteger(first.createdAtMs))
  assert.equal(first.createdAtMs,first.recordedAtMs)
  assert.deepEqual(await save('喜欢', args, { confidence: 0.95 }),
    { ...first, stored: false, warnings: ['duplicate'] })
  const second = await save('喜欢', args, { confidence: 0.8 })
  assert.deepEqual(second.warnings, ['different_confidence'])
  const opposite = await save('喜欢', args, { confidence: 0.8, negated: true })
  assert.ok(opposite.warnings.includes('opposite'))
  await assert.rejects(save('喜欢', args, { confidence: -1 }))
  await assert.rejects(save('喜欢', ['苹果']))
  await assert.rejects(save('缺失引用', [{ ref: 9999 }, '苹果']), /9999/)
  const translated = await save('喜欢', ['CyanFalse', 'Apple'])
  const english = await save('Like', ['CyanFalse', 'Apple'])
  assert.deepEqual(translated.warnings, [])
  assert.deepEqual(english.warnings, [])
  const dev = await save('开发了', ['苹果公司', 'iPhone'])
  const release = await save('发布了', ['苹果公司', 'iPad'])
  const quoted = { relation: '喜欢', args: ['小明', '梨'], confidence: 0.8 }
  const belief = await save('认为', ['AgentA', quoted])
  const other = await save('认为', ['AgentA', { ...quoted, confidence: 0.95 }])
  assert.deepEqual(other.warnings, [])
  const challenge = await save('质疑', ['AgentB', { ref: belief.id }])
  const page = await call('Query', { entity: 'CyanFalse', relation: '喜欢', limit: 2 })
  assert.equal(page.nextAfterId, second.id)
  assert.deepEqual(page.records.map(r => r.id), [first.id, second.id])
  const rest = await call('Query', { entity: 'CyanFalse', relation: '喜欢', afterId: page.nextAfterId })
  assert.deepEqual(rest.records.map(r => r.id), [opposite.id, translated.id])
  assert.equal(rest.records[0].negated, true)
  assert.equal(rest.nextAfterId, null)
  assert.equal((await call('Query', { entity: '小明' })).records.length, 2)
  assert.deepEqual((await call('Query', { id: belief.id })).records[0].args[1], quoted)
  const conflict = (await call('Cognize', { reviewer: 'A' })).tasks[0]
  assert.equal(conflict.kind, 'opposite')
  assert.deepEqual(await call('Check', {
    premises: [second.id, opposite.id], goal: { ref: second.id },
  }), { status: 'conflict', positive: [second.id], negative: [opposite.id], inferenceSteps:{positive:0,negative:0} })
  await client.close()
  client = await connect(db)

  const fruit = await recall('CyanFalse喜欢什么水果？', 8)
  assert.equal(fruit.candidates.length, 8)
  const variants = fruit.candidates.find(c => c.variants[0].id === first.id).variants
  assert.deepEqual(variants.map(v => [v.id, v.confidence, v.negated]), [
    [first.id, 0.95, false], [second.id, 0.8, false], [opposite.id, 0.8, true],
  ])
  assert.ok(fruit.candidates.some(c => c.variants[0].id === english.id))
  assert.ok(fruit.candidates.some(c => c.variants[0].id === translated.id))
  assert.ok(fruit.candidates.every(c => c.verification.status === 'unknown'))
  const nested = (await recall('谁质疑了 AgentA？')).candidates.find(c => c.variants[0].id === challenge.id)
  assert.deepEqual(nested.args[1], { relation: '认为', args: ['AgentA', quoted], confidence: 1 })
  for (const [query, expected] of [
    ['苹果开发了哪些产品？', [dev.id]],
    ['苹果公司发布了什么？', [release.id]],
    ['火星有哪些卫星？', []],
  ]) {
    const result = await recall(query)
    assert.equal(result.warnings, undefined)
    assert.deepEqual(result.recommendedIds, expected, query)
  }
})

test('association paths require Lean evidence and survive independently of review progress', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memlean-review-'))
  const db = join(dir, 'test.sqlite')
  let client = await connect(db)
  t.after(async () => {
    await client.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  async function call(name, args) {
    const r = await client.callTool({ name, arguments: args })
    if (r.isError) throw Error(r.content[0].text)
    return r.structuredContent
  }
  const owns = { relation: '拥有', args: ['小李', '笔记本电脑'] }
  await call('Remember', owns)
  await call('Remember', { relation: '赠送', args: ['朋友', '小李的笔记本电脑'] })
  const review = (completed = []) => call('Cognize', { reviewer: 'A', completed })
  const { tasks } = await review()
  const key = tasks[0].key
  await assert.rejects(review([key, '0'.repeat(32)]), /依据/)
  assert.equal((await review([key])).stored, 1)
  assert.equal((await review([key])).stored, 0)
  const recall = reviewer => call('Recall', { query: '小李的笔记本电脑是谁送的？', agent:reviewer })
  assert.equal((await recall('A')).path, undefined)

  const relation = { relation: '关联', args: [{ ref: 1 }, { ref: 2 }] }
  const opinion = { relation: '认为', args: ['A', relation] }
  const { id } = await call('Remember', opinion)
  const host = new Memory(db)
  host.authorize({ reviewer:'A', opinion:id, issuer:'fixture', priority:1, time:1 })
  host.close()
  await call('Cognize', {reviewer:'A', include:[id]})
  await client.close()
  client = await connect(db)
  assert.equal((await call('Check', { premises: [id], goal: relation })).status, 'unknown')
  assert.equal((await recall('B')).path, undefined)
  assert.deepEqual((await recall('A')).path.proof, { ids: [1, 2], reviewer: 'A', evidence: [id] })
  // A believes ¬R. This is different from ¬(A believes R).
  const denial = await call('Remember', { relation:'认为', args:['A', { ...relation, negated:true }] })
  const owner = new Memory(db)
  owner.authorize({ reviewer:'A', opinion:denial.id, issuer:'fixture', priority:1, time:2, force:true })
  owner.close()
  await call('Cognize', {reviewer:'A', include:[denial.id]})
  assert.deepEqual((await recall('A')).path.proof.evidence,[id])
  await call('Cognize', {reviewer:'A', repair:{opinion:denial.id,side:'lean'}})
  const conflict = await call('Check', { premises: [id, denial.id], agent:'A', goal: relation })
  assert.equal(conflict.status,'conflict')
  assert.deepEqual(conflict.positive.steps,[id])
  assert.deepEqual(conflict.negative.steps,[denial.id])
  assert.equal((await recall('A')).path, undefined)
  await call('Remember', { ...owns, confidence: 0.7 })
  await assert.rejects(review([key]), /依据/)
  assert.deepEqual((await review()).tasks.map(x => x.kind), ['different_confidence', 'entity'])
})
