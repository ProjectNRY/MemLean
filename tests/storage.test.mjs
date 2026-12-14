import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { Memory } from '../dist/memory.js'
import { apply, entity, implies, relation } from '../dist/index.js'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'memlean-graph-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const prev = process.env.MEMLEAN_IMPORTS
  delete process.env.MEMLEAN_IMPORTS
  t.after(() => {
    if (prev === undefined) delete process.env.MEMLEAN_IMPORTS
    else process.env.MEMLEAN_IMPORTS = prev
  })
  return { dir, path: join(dir, 'writer.sqlite') }
}

const A = { relation: '持有', args: ['小林', '白卡'] }
const B = { relation: '可进入', args: ['小林', '北馆'] }
const C = { relation: '可查阅', args: ['小林', '档案'] }
const review = { reviewer: '小澄' }
const count = (db, table) => db.prepare('SELECT count(*) n FROM ' + table).get().n

const p = { relation: '喜欢', args: ['CyanFalse', '苹果'], confidence: 1 }
const ref = (id) => ({ ref: id })
const op = (who, content, confidence) => ({ relation: '认为', args: [who, content], confidence })
const agent = review.reviewer
function approve(m, ids) {
  for (const opinion of ids) m.authorize({ ...review, opinion, issuer: 'fixture', priority: 1, time: opinion })
  return m.cognize({ ...review, include: ids })
}

test('event lookup, Wiki disambiguation and scoped recall share no implicit premises', async t => {
  const { path } = fixture(t)
  const db = new DatabaseSync(path)
  db.exec(`CREATE TABLE entities(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
    INSERT INTO entities VALUES (23,'Alice')`)
  t.after(() => db.close())
  const m = new Memory(path)
  t.after(() => m.close())
  const put = (relation, a, b) => m.remember({ relation, args: [a, b] }).id
  const event = { entity: 'E0', wiki: 'Alice 购买电脑事件' }
  assert.equal(m.remember(event).stored, true)
  assert.equal(m.remember(event).stored, false)
  assert.deepEqual(m.query({ entity: 'E0' }).records, [])
  const buy = put('买下', 'Alice', '电脑')
  const first = put('发生在', ref(buy), 'E0')
  const pay = put('支付', 'Alice', '5000元')
  const paid = put('发生在', ref(pay), 'E0')
  const place = put('地点', 'E0', '上海')
  const second = put('发生在', ref(buy), 'E1')
  put('发生在', ref(put('支付', 'Alice', '4200元')), 'E1')
  assert.equal(db.prepare('SELECT subject_entity FROM propositions WHERE id=?').get(buy).subject_entity, 23)
  assert.deepEqual(m.query({ references: buy, relation: '发生在' }).records.map(p => p.id), [first, second])
  const context = m.query({ entity: 'E0', depth: 1 })
  assert.deepEqual(context.records.map(p => p.id), [first, paid, place])
  assert.deepEqual(context.records[1].args[0].args, ['Alice', '5000元'])
  assert.equal(context.entityInfo.wiki, event.wiki)
  const via = m.remember(op(agent, ref(first), 0.8)).id
  assert.deepEqual(m.query({ references: first }).records.map(p => p.id), [via])
  const ask = async id => (await m.recall({ agent, reading: [via], query: 'Alice 购买电脑', goal: ref(id) })).readingVerification
  const evidence = await ask(first)
  assert.equal(evidence.positive.confidence, 0.8)
  for (const id of [second, buy, paid]) assert.equal((await ask(id)).status, 'unknown')
  m.remember({ entity: 'E0', wiki: '另一种描述' })
  assert.deepEqual(await ask(first), evidence)
  assert.equal(m.remember({ entity: 'E0', wiki: null }).stored, true)
  assert.equal(m.query({ entity: 'E0' }).entityInfo.wiki, null)
  assert.deepEqual(m.query({ entity: 'E0' }).records, context.records)
  const fruit = put('相关', '甲', '苹果（水果）')
  const firm = put('相关', '乙', '苹果（公司）')
  const total = count(db, 'propositions')
  m.remember({ entity: '苹果（水果）', wiki: '果园种植的作物' })
  m.remember({ entity: '苹果（公司）', wiki: '生产移动设备。MacBook 属于苹果笔记本。' })
  assert.throws(() => m.remember({ ...event, ...A }))
  assert.equal(count(db, 'propositions'), total)
  const goal = { relation: '属于类别', args: ['MacBook', '苹果笔记本'] }
  for (const [query, id, name] of [['果园种植', fruit, '苹果（水果）'], ['移动设备', firm, '苹果（公司）']]) {
    const result = await m.recall({ query, goal, limit: 1 })
    assert.equal(result.entityHints[0].entity, name)
    assert.equal(result.candidates[0].variants[0].id, id)
    assert.equal(result.verification.status, 'unknown')
  }
  assert.equal((await m.recall({ query: '苹果笔记本', goal })).knowledge, undefined)
})

test('paper table 1: expand either endpoint, count occurrences, reuse four rows', (t) => {
  const { path } = fixture(t)
  const m = new Memory(path)
  t.after(() => m.close())
  const q = m.remember(op('Nyirusu', p, 0.8)).id
  const s = m.remember(op('AgentB', p, 0.35)).id
  const id = m.remember({ relation: '关联', args: [ref(q), ref(s)] }).id
  const at = (depth) => m.query({ id, depth }).records[0]
  assert.deepEqual(at(0).args, [ref(q), ref(s)])
  assert.deepEqual(at(0).counts, { E: 0, P: 2, R: 1 })
  assert.deepEqual(at(1).counts, { E: 2, P: 2, R: 3 })
  assert.deepEqual(at(2).counts, { E: 6, P: 0, R: 5 })
  assert.deepEqual(at(2).args[0].args[1], p)
  assert.deepEqual(at(2).args[1].args[1], p)
  assert.deepEqual(m.remember(p), { id: 1, stored: false, warnings: ['duplicate'] })
  assert.equal(m.remember(op('AgentB', ref(1), 0.35)).id, s)
  const db = new DatabaseSync(path)
  t.after(() => db.close())
  for (const table of ['entities', 'propositions']) assert.equal(count(db, table), 4)
  assert.equal(count(db, 'relations'), 3)
  const sql = readFileSync(new URL('../paper/Example.sql', import.meta.url), 'utf8')
  const counts = db.prepare(sql).all()
  assert.equal(counts.length, 3)
  for (const { depth, E, P, R, invariant } of counts) {
    assert.deepEqual({ E, P, R }, at(depth).counts)
    assert.equal(invariant, 1)
  }
  for (const table of ['claims', 'proposition_args']) {
    assert.equal(db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(table), undefined)
  }
  assert.deepEqual(
    db
      .prepare('SELECT object_prop FROM propositions WHERE relation_id=?')
      .all('认为')
      .map((v) => v.object_prop),
    [1, 1],
  )
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  assert.throws(() => db.exec('UPDATE propositions SET subject_prop=id WHERE id=4'), /CHECK/)
  assert.throws(() => db.exec('UPDATE propositions SET object_entity=1 WHERE id=4'), /CHECK/)
  assert.throws(() => db.prepare('DELETE FROM entities').run(), /FOREIGN KEY/)
  assert.equal(m.remember({ relation: '发生于', args: [ref(q), '事件001'] }).id, 5)
  assert.equal(m.remember({ relation: '关联', args: [ref(s), ref(q)] }).id, 6)
  assert.throws(() => m.remember({ relation: '关联', args: [{ ...A }, '苹果'] }), /关联/)
  assert.equal(count(db, 'propositions'), 6)
  assert.equal(count(db, 'entities'), 5)
  assert.throws(() => m.remember({ relation: '太多', args: ['一', '二', '三'] }))
})

test('bounded queries remain usable on a deeply shared graph', async (t) => {
  const m = new Memory(':memory:')
  t.after(() => m.close())
  let id = m.remember(p).id
  for (let i = 0; i < 128; i++) id = m.remember({ relation: '组合', args: [ref(id), ref(id)] }).id
  const at = (depth) => m.query({ id, depth }).records[0]
  assert.deepEqual(at(0).args, [ref(id - 1), ref(id - 1)])
  for (let i = 0; i < 9; i++) {
    const { E, P, R } = at(i).counts
    assert.equal(E + P, R + 1)
    assert.equal(R, 2 ** (i + 1) - 1)
  }
  assert.throws(() => at(64), /1024/)
  const foreign = m.remember(op('Other', ref(id), 0.9)).id
  assert.equal(m.check({ agent, premises: [id, foreign], goal: p }).status, 'unknown')
  assert.ok((await m.recall({ query: '苹果' })).warnings.includes('oversized_candidates_skipped'))
})

test('one-layer readings preserve attribution, negatives, and independent contexts', async (t) => {
  const { path } = fixture(t)
  const m = new Memory(path)
  t.after(() => m.close())
  const q = m.remember(op('Nyirusu', p, 0.8)).id
  const s = m.remember(op('AgentB', p, 0.35)).id
  const w = m.remember(op('AgentC', p, 0.9)).id
  const nested = m.remember(op('Nyirusu', ref(w), 0.6)).id
  const no = m.remember({ ...op('AgentC', p, 0.65), negated: true }).id
  const input = [1, q, s, nested, no]
  const ask = async (agent, reading = input, goal = p) =>
    (await m.recall({ agent, reading, goal, query: '苹果' })).readingVerification
  assert.equal((await ask('Nyirusu')).positive.confidence, 0.8)
  assert.equal((await ask('AgentB')).positive.confidence, 0.35)
  assert.equal((await ask('AgentC')).status, 'unknown')
  assert.equal((await ask('AgentC', [w])).positive.confidence, 0.9)
  assert.equal((await ask('Nyirusu', [nested])).status, 'unknown')
  assert.equal((await ask('Nyirusu', [nested], ref(w))).positive.confidence, 0.6)
  assert.equal((await ask('other')).status, 'unknown')
  const bare = m.remember(p)
  assert.equal(bare.stored, false)
  assert.equal((await m.recall({ query: '苹果', goal: p })).verification.status, 'unknown')
  assert.equal((await ask('Nyirusu', [bare.id])).status, 'unknown')
  assert.equal(m.check({ agent: 'AgentC', premises: [no], goal: p }).status, 'unknown')
  const agreed = m.remember({ relation: '赞同', args: ['AgentC', ref(1)], confidence: 0.3 }).id
  const heard = m.remember({ relation: '听说', args: ['AgentC', ref(1)], confidence: 0.3 }).id
  assert.equal((await ask('AgentC', [agreed])).positive.confidence, 0.3)
  assert.equal((await ask('AgentC', [heard])).status, 'unknown')
  assert.equal((await ask('Nyirusu', [agreed])).status, 'unknown')
  const denied = m.remember(op('AgentB', { ...p, negated: true }, 0.2)).id
  assert.equal((await ask('AgentB', [denied])).negative.confidence, 0.2)
  assert.equal((await ask('AgentB', [denied, s])).status, 'conflict')
  assert.equal((await ask('Nyirusu', [denied, s, q])).reliable, true)
  assert.equal(m.check({ premises: [bare.id], goal: p }).status, 'supported')
  assert.equal(m.check({ agent: 'Nyirusu', premises: [bare.id], goal: p }).status, 'unknown')
  await assert.rejects(m.recall({ query: '苹果', reading: [q] }), /agent/)
  assert.throws(() => m.cognize({ reviewer: 'AgentC', reading: [q], include: [q] }), /前提/)
})

function oldDatabase(path) {
  const db = new DatabaseSync(path)
  db.exec(`
    CREATE TABLE relations(id TEXT PRIMARY KEY, signature TEXT NOT NULL);
    CREATE TABLE claims(id INTEGER PRIMARY KEY, atom TEXT NOT NULL, negated INTEGER NOT NULL,
      body TEXT NOT NULL, UNIQUE(atom, negated));
    CREATE TABLE adopted(reviewer TEXT, key TEXT, goal TEXT, evidence TEXT, PRIMARY KEY(reviewer,key));
    CREATE TABLE review_progress(reviewer TEXT, key TEXT, PRIMARY KEY(reviewer,key));
  `)
  return db
}

test('legacy JSON, nonbinary input and an adoption are backed up without assigning an owner', async (t) => {
  const { path, dir } = fixture(t)
  const db = oldDatabase(path)
  const a = apply(relation('持有'), A.args.map(entity), 0.8)
  const b = apply(relation('可进入'), B.args.map(entity), 0.9)
  const save = db.prepare('INSERT INTO claims VALUES (?,?,0,?)')
  save.run(9, JSON.stringify(a), 'A')
  save.run(10, JSON.stringify(implies(a, b)), 'B')
  save.run(11, JSON.stringify(apply(relation('赠送'), ['朋友', '小林', '电脑'].map(entity))), 'G')
  db.exec("INSERT INTO adopted VALUES('小澄','old','{}','{}')")
  db.close()
  for (let attempt = 0; attempt < 2; attempt++) {
    const m = new Memory(path)
    assert.equal((await m.recall({ goal: A, agent, query: '白卡' })).verification.status, 'unknown')
    m.close()
  }
  const fresh = new DatabaseSync(path)
  t.after(() => fresh.close())
  assert.equal(count(fresh, 'proofs'), 0)
  assert.equal(count(fresh, 'legacy_ids'), 3)
  assert.equal(fresh.prepare('SELECT new_id FROM legacy_ids WHERE old_id=9').get().new_id, 1)
  assert.equal(fresh.prepare("SELECT count(*) n FROM propositions WHERE relation_id='蕴含'").get().n, 1)
  assert.equal(fresh.prepare("SELECT count(*) n FROM propositions WHERE relation_id='⟦legacy:pair⟧'").get().n, 2)
  const backups = readdirSync(dir).filter((f) => f.includes('.before-triples-'))
  assert.equal(backups.length, 1)
  const backup = new DatabaseSync(join(dir, backups[0]), { readOnly: true })
  assert.equal(count(backup, 'adopted'), 1)
  backup.close()
})

test('prior graph IDs migrate to triples, quotations remain addressable without claims', async (t) => {
  const { path } = fixture(t)
  const db = new DatabaseSync(path)
  db.exec(`
    CREATE TABLE entities(id INTEGER PRIMARY KEY,name TEXT);
    CREATE TABLE relations(id TEXT PRIMARY KEY,signature TEXT);
    CREATE TABLE propositions(id INTEGER PRIMARY KEY,relation_id TEXT REFERENCES relations(id),
      negated INTEGER, confidence REAL, antecedent_id INTEGER, consequent_id INTEGER);
    CREATE TABLE proposition_args(proposition_id INTEGER REFERENCES propositions(id),
      position INTEGER,entity_id INTEGER REFERENCES entities(id),child_id INTEGER REFERENCES propositions(id));
    CREATE TABLE claims(id INTEGER PRIMARY KEY,proposition_id INTEGER REFERENCES propositions(id));
    CREATE TABLE library_members(reviewer TEXT,claim_id INTEGER REFERENCES claims(id));
    INSERT INTO entities VALUES (1,'CyanFalse'),(2,'苹果'),(3,'A');
    INSERT INTO relations VALUES ('喜欢','[]'),('认为','[]');
    INSERT INTO propositions VALUES(10,'喜欢',0,1,NULL,NULL),(11,'认为',0,0.8,NULL,NULL);
    INSERT INTO proposition_args VALUES (10,0,1,NULL),(10,1,2,NULL),(11,0,3,NULL),(11,1,NULL,10);
    INSERT INTO claims VALUES(1,11);
    INSERT INTO library_members VALUES('A',1);
  `)
  db.close()
  const m = new Memory(path)
  t.after(() => m.close())
  assert.deepEqual(m.query({ id: 2, depth: 0 }).records[0].args, ['A', ref(1)])
  assert.equal((await m.recall({ goal: p, agent: 'A', query: '苹果' })).verification.status, 'unknown')
  assert.equal(m.check({ agent: 'A', premises: [2], goal: p }).positive.confidence, 0.8)
})

test('invalid legacy data rolls back atomically', (t) => {
  const { path } = fixture(t)
  const db = oldDatabase(path)
  db.exec("INSERT INTO claims VALUES (1,'bad',0,'x')")
  db.close()
  assert.throws(() => new Memory(path), SyntaxError)
  const old = new DatabaseSync(path)
  assert.equal(old.prepare('SELECT atom FROM claims').get().atom, 'bad')
  assert.equal(old.prepare("SELECT name FROM sqlite_master WHERE name='entities'").get(), undefined)
  old.close()
})

test('Lean imports preserve the owner and selected interface without its source database', async (t) => {
  const { path, dir } = fixture(t)
  const w = new Memory(path)
  const reading = [
    { ...A, confidence: 0.8 },
    { ...B, when: A, confidence: 0.9 },
    { ...B, when: { ...A, negated: true }, confidence: 0.1 },
    { ...C, when: B, confidence: 0.5 },
  ].map((x) => w.remember({ ...x, agent }).id)
  const task = approve(w, reading).tasks.find((t) => t.goal?.relation === B.relation)
  const { library } = w.cognize({ ...review, adopt: [task.key], exportInputs: [reading[3]] })
  const source = readFileSync(library.path, 'utf8')
  assert.match(source, /theorem belief_/)
  assert.doesNotMatch(source, /\bsorry\b|\baxiom\b/)
  assert.equal(library.entries, 2)
  w.close()
  rmSync(path)
  process.env.MEMLEAN_IMPORTS = library.path
  const r = new Memory(join(dir, 'empty.sqlite'))
  t.after(() => r.close())
  assert.deepEqual(r.query({}).records, [])
  assert.deepEqual(r.query({ library: true }).records, [])
  const prefix = 'lib:' + library.module + ':'
  const prior = prefix + task.key,
    rule = prefix + 'input_' + reading[3]
  assert.deepEqual(r.query({ agent, id: prior }).records[0].bounds, [0.74, 0.74])
  const recall = async (goal, who = agent, reading) => {
    const result = await r.recall({ goal, query: '小林', agent: who, reading })
    return reading ? result.readingVerification : result.verification
  }
  assert.equal((await recall(A)).status, 'unknown')
  assert.equal((await recall(B, 'other')).status, 'unknown')
  assert.throws(() => r.check({ agent: 'other', premises: [prior], goal: B }), /主体/)
  assert.deepEqual((await recall(C)).positive.bounds, [0.37, 0.63])
  const final = r.remember({ ...C, when: { ...B, negated: true }, confidence: 0.2, agent }).id
  const v = await recall(C, agent, [final])
  assert.deepEqual(v.positive.steps, [prior, rule])
  assert.deepEqual(v.positive.supplemental, [final])
  assert.equal(v.positive.confidence, 0.422)
  assert.deepEqual(r.check({ agent, premises: [prior, rule, final], goal: C }), v)
  const denial = r.remember({ ...B, negated: true, agent }).id
  assert.equal((await recall(C, agent, [final, denial])).reliable, false)
  writeFileSync(library.path, source.replace('(.modusPonens', '(badProof'))
  assert.throws(() => new Memory(':memory:'), /导入私人库失败/)
})

test('quoted nodes, negative theorems and interval priors survive two Lean imports', async (t) => {
  const { path, dir } = fixture(t)
  const w = new Memory(path)
  const reading = [
    { ...A, confidence: 0.8 },
    { ...B, when: A, negated: true, confidence: 0.9 },
    op('某"人\\甲', C),
  ].map((x) => w.remember({ ...x, agent }).id)
  const task = approve(w, reading).tasks.find((t) => t.goal?.relation === B.relation)
  const { library } = w.cognize({ ...review, adopt: [task.key], exportInputs: [reading[2]] })
  w.close()
  process.env.MEMLEAN_IMPORTS = library.path
  const next = new Memory(join(dir, 'next.sqlite'))
  t.after(() => next.close())
  const b = (await next.recall({ agent, goal: B, query: '北馆' })).verification
  assert.equal(b.status, 'refuted')
  assert.deepEqual(b.negative.bounds, [0.72, 0.92])
  assert.equal((await next.recall({ agent, goal: C, query: '档案' })).verification.status, 'unknown')
  const { id } = next.remember({ agent, ...C, when: { ...B, negated: true }, confidence: 0.5 })
  const nextTask = approve(next, [id]).tasks.find((t) => t.goal?.relation === C.relation)
  assert.deepEqual(nextTask.verification.positive.bounds, [0.36, 0.64])
  process.env.MEMLEAN_IMPORTS = next.cognize({ ...review, adopt: [nextTask.key] }).library.path
  const last = new Memory(':memory:')
  t.after(() => last.close())
  const v = (await last.recall({ agent, goal: C, query: '档案' })).verification
  assert.deepEqual(v.positive.bounds, [0.36, 0.64])
  assert.equal(v.positive.confidence, null)
})
