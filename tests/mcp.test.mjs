import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { entity, check, not } from '@nyirusu/memlean'
import { defineRelation } from '@nyirusu/memlean/base'

test('ordered relation signatures and Lean quotation', () => {
  const rain = defineRelation('下雨', []).apply([])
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
    env: { MEMLEAN_DB: db },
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
  assert.deepEqual(tools.tools.map(tool => tool.name).sort(), ['Check', 'Cognize', 'Query', 'Recall', 'Remember'])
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
  assert.deepEqual(await save('喜欢', args, { confidence: 0.95 }),
    { id: first.id, stored: false, warnings: ['duplicate'] })
  const second = await save('喜欢', args, { confidence: 0.8 })
  assert.deepEqual(second.warnings, ['different_confidence'])
  const opposite = await save('喜欢', args, { confidence: 0.8, negated: true })
  assert.ok(opposite.warnings.includes('conflict'))
  await assert.rejects(save('喜欢', args, { confidence: -1 }))
  await assert.rejects(save('喜欢', [{ ref: first.id }, '苹果']), /Entity, Entity/)
  await assert.rejects(save('缺失引用', [{ ref: 9999 }]), /9999/)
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
  assert.deepEqual((await call('Query', { entity: '小明' })).records, [])
  assert.deepEqual((await call('Query', { id: belief.id })).records[0].args[1], quoted)
  const conflict = (await call('Cognize', { reviewer: 'A' })).tasks[0]
  assert.equal(conflict.kind, 'opposite')
  await assert.rejects(call('Cognize', { reviewer: 'A', decisions: [
    { key: conflict.key, action: 'link', reason: '无效关联' },
  ] }), /同一组/)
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
  assert.ok(!fruit.candidates.some(c => c.args[0] === '小明'))
  const nested = (await recall('谁质疑了 AgentA？')).candidates.find(c => c.variants[0].id === challenge.id)
  assert.deepEqual(nested.args[1], { relation: '认为', args: ['AgentA', quoted] })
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

test('Cognize decisions affect retrieval only for the selected reviewer and evidence version', async t => {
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
  const before = await call('Query', {})
  const review = (decisions = [], reviewer = 'A') => call('Cognize', { reviewer, decisions })
  const { tasks } = await review()
  assert.equal(tasks.length, 1)
  assert.equal(tasks[0].kind, 'entity')
  const d = { key: tasks[0].key, action: 'link', reason: '可能是同一台，供对照' }
  await assert.rejects(review([d, { ...d, key: '0'.repeat(32) }]), /依据/)
  assert.deepEqual((await review()).tasks, tasks)
  assert.equal((await review([d])).stored, 1)
  assert.equal((await review([d])).stored, 0)
  assert.deepEqual((await review()).tasks, [])
  assert.deepEqual((await review([], 'B')).tasks, tasks)
  assert.deepEqual((await review([{ ...d, action: 'defer' }], 'B')).tasks, [])
  assert.deepEqual(await call('Query', {}), before)
  await client.close()
  client = await connect(db)
  const recall = (reviewer, hops = 2) => call('Recall', { query: '小李的笔记本电脑是谁送的？', reviewer, hops })
  assert.equal((await recall('A', 1)).path, undefined)
  assert.equal((await recall('B')).path, undefined)
  assert.deepEqual((await recall('A')).path, { ids: [1, 2], shared: [], reviewer: 'A', decision: d })
  await call('Remember', { ...owns, confidence: 0.7 })
  await assert.rejects(review([d]), /依据/)
  assert.deepEqual((await review()).tasks.map(x => x.kind), ['different_confidence', 'entity'])
  assert.equal((await recall('A')).path, undefined)
  await call('Remember', { relation: '朋友', args: ['小李', '小王'] })
  await call('Remember', { relation: '使用', args: ['小王', '小米手机'] })
  const result = await call('Recall', { query: '小李的朋友用什么手机？' })
  assert.deepEqual(result.path?.ids, [4, 5])
  assert.deepEqual(result.path?.shared, ['小王'])
  await assert.rejects(call('Recall', { query: '任意', hops: 3 }))
})
