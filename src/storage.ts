import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { apply, entity, not, relation, type Argument, type Proposition } from './index.js'

export const schema = `
  CREATE TABLE IF NOT EXISTS entities (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, wiki TEXT);
  CREATE TABLE IF NOT EXISTS relations (id TEXT NOT NULL PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS propositions (
    id INTEGER PRIMARY KEY,
    subject_entity INTEGER REFERENCES entities(id),
    subject_prop INTEGER REFERENCES propositions(id) CHECK(subject_prop < id),
    relation_id TEXT NOT NULL REFERENCES relations(id),
    object_entity INTEGER REFERENCES entities(id),
    object_prop INTEGER REFERENCES propositions(id) CHECK(object_prop < id),
    negated INTEGER NOT NULL CHECK(negated IN (0,1)),
    confidence REAL CHECK(confidence BETWEEN 0 AND 1),
    CHECK((subject_entity IS NULL) <> (subject_prop IS NULL)),
    CHECK((object_entity IS NULL) <> (object_prop IS NULL))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS triple_identity ON propositions(
    relation_id,ifnull(subject_entity,0),ifnull(subject_prop,0),
    ifnull(object_entity,0),ifnull(object_prop,0),negated,ifnull(confidence,-1)
  );
  CREATE INDEX IF NOT EXISTS by_subject ON propositions(subject_entity);
  CREATE INDEX IF NOT EXISTS by_object ON propositions(object_entity);
  CREATE INDEX IF NOT EXISTS subject_ref ON propositions(subject_prop);
  CREATE INDEX IF NOT EXISTS object_ref ON propositions(object_prop);
  CREATE TABLE IF NOT EXISTS embedding_vectors (
    namespace TEXT NOT NULL, dimensions INTEGER NOT NULL, body TEXT NOT NULL, vector BLOB NOT NULL,
    PRIMARY KEY(namespace, dimensions, body)
  );
  CREATE TABLE IF NOT EXISTS endorsements (
    reviewer TEXT NOT NULL, opinion INTEGER NOT NULL REFERENCES propositions(id),
    issuer TEXT NOT NULL, priority INTEGER NOT NULL, time INTEGER NOT NULL,
    forced INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','active','spilled','superseded')),
    topic TEXT NOT NULL, reason TEXT,
    PRIMARY KEY(reviewer,opinion,issuer,time)
  );
  CREATE INDEX IF NOT EXISTS by_endorsement ON endorsements(reviewer,state,topic);
  CREATE TABLE IF NOT EXISTS proofs (
    reviewer TEXT NOT NULL, goal_id INTEGER NOT NULL REFERENCES propositions(id),
    opinion INTEGER NOT NULL REFERENCES propositions(id), key TEXT NOT NULL,
    evidence TEXT NOT NULL, reason TEXT, PRIMARY KEY(reviewer,goal_id)
  );
  CREATE TABLE IF NOT EXISTS library_origin (
    id INTEGER PRIMARY KEY CHECK(id=1), token TEXT NOT NULL
  );
  INSERT OR IGNORE INTO library_origin VALUES(1,lower(hex(randomblob(16))));
  CREATE TABLE IF NOT EXISTS review_inputs (
    reviewer TEXT NOT NULL, proposition_id INTEGER NOT NULL REFERENCES propositions(id),
    PRIMARY KEY(reviewer, proposition_id)
  );
  CREATE TABLE IF NOT EXISTS review_progress (
    reviewer TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY(reviewer, key)
  );
`

export function digest(key: string) {
  return createHash('sha256').update(key).digest('hex')
}

export type Term = string | number
type Stored = { id: number; left: Term; relation: string; right: Term; negated: boolean; confidence?: number }
export type Counts = { E: number; P: number; R: number }
type Result = { value: Proposition; depth: number; size: number }

export class Graph {
  private readonly read
  private readonly nodes = new Map<number, Result>()
  constructor(readonly db: DatabaseSync) {
    this.read = db.prepare(`SELECT p.*, s.name AS subject, o.name AS object
      FROM propositions p LEFT JOIN entities s ON s.id = p.subject_entity
      LEFT JOIN entities o ON o.id = p.object_entity WHERE p.id = ?`)
  }

  row(id: number): Stored {
    const p = this.read.get(id)
    if (!p) throw Error('命题 #' + id + ' 不存在')
    return { id, relation: String(p.relation_id), negated: Boolean(p.negated),
      left: (p.subject ?? p.subject_prop) as Term, right: (p.object ?? p.object_prop) as Term,
      confidence: p.confidence === null ? undefined : Number(p.confidence) }
  }

  // Query follows the two positions independently. A reference at the cut
  // remains addressable. Count occurrences, including repeated shared nodes.
  expand(id: number, depth: number) {
    let budget = 1024
    const counts: Counts = { E: 0, P: 0, R: 0 }
    const visit = (node: number, d: number): object => {
      if (--budget < 0) throw RangeError('展开超过 1024 个关系，请降低 depth 后按 ref 继续')
      const p = this.row(node)
      counts.R++
      const term = (t: Term): string | object => {
        if (typeof t === 'string') {
          counts.E++
          return t
        }
        if (d > 0) return visit(t, d - 1)
        counts.P++
        return { ref: t }
      }
      return { relation: p.relation, args: [term(p.left), term(p.right)],
        ...(p.negated && { negated: true }), confidence: p.confidence }
    }
    const expression = visit(id, depth)
    return { id, ...expression, counts }
  }

  // Native requests use a bounded tree. Truncation is only allowed for
  // structural Query results, never for premises sent to Lean.
  private build(id: number, remaining: number): Result {
    if (remaining < 1) throw RangeError('命题超出推演深度，请使用 Query.depth')
    const cached = this.nodes.get(id)
    if (cached) return cached
    const p = this.row(id)
    let size = 1, depth = 1
    const term = (t: Term): Argument => {
      if (typeof t === 'string') return entity(t)
      const child = this.build(t, remaining - 1)
      size += child.size
      depth = Math.max(depth, child.depth + 1)
      return child.value
    }
    const atom = apply(relation(p.relation), [term(p.left), term(p.right)], p.confidence)
    if (size > 512 || depth > 30) throw RangeError('命题超出推演预算，请使用 Query.depth')
    const result = { value: p.negated ? not(atom) : atom, size, depth }
    this.nodes.set(id, result)
    return result
  }

  get(id: number) { return this.build(id, 30).value }

  // Descriptions belong to the entity. They never enter a proposition,
  // the native representation, or the identity of an existing term.
  setWiki(name: string, wiki: string | null) {
    entity(name)
    const write = wiki === null
      ? this.db.prepare('UPDATE entities SET wiki = NULL WHERE name = ? AND wiki IS NOT NULL').run(name)
      : this.db.prepare(`INSERT INTO entities(name,wiki) VALUES (?,?)
          ON CONFLICT(name) DO UPDATE SET wiki = excluded.wiki WHERE wiki IS NOT excluded.wiki`).run(name, wiki)
    return { entity: name, stored: !!write.changes }
  }

  entityInfo(name: string) {
    const row = this.db.prepare('SELECT name, wiki FROM entities WHERE name = ?').get(name)
    return row ? { name: String(row.name), wiki: row.wiki as string | null } : null
  }

  private endpoint(t: Term): [number | null, number | null] {
    if (typeof t === 'number') {
      this.row(t)
      return [null, t]
    }
    entity(t)
    this.db.prepare('INSERT OR IGNORE INTO entities(name) VALUES (?)').run(t)
    return [Number(this.db.prepare('SELECT id FROM entities WHERE name = ?').get(t)!.id), null]
  }

  put(left: Term, predicate: string, right: Term, negated = false, confidence?: number) {
    relation(predicate)
    if ((predicate === '关联' || predicate === '蕴含') &&
        (typeof left !== 'number' || typeof right !== 'number')) throw Error(predicate + ' 需要两个命题')
    const [se, sp] = this.endpoint(left)
    const [oe, op] = this.endpoint(right)
    this.db.prepare('INSERT OR IGNORE INTO relations VALUES (?)').run(predicate)
    const where = `relation_id = ? AND subject_entity IS ? AND subject_prop IS ?
      AND object_entity IS ? AND object_prop IS ?`
    const rows = this.db.prepare('SELECT id,negated,confidence FROM propositions WHERE ' + where)
      .all(predicate, se, sp, oe, op)
    const sign = Number(negated), score = confidence ?? null
    const same = rows.find(r => r.negated === sign && r.confidence === score)
    const warnings: string[] = []
    if (same) warnings.push('duplicate')
    if (rows.some(r => r.negated === sign && r.confidence !== score)) warnings.push('different_confidence')
    if (rows.some(r => r.negated !== sign && r.confidence === score)) warnings.push('opposite')
    else if (rows.some(r => r.negated !== sign)) warnings.push('opposite_with_different_confidence')
    if (same) return { id: Number(same.id), stored: false, warnings }
    const insert = this.db.prepare(`INSERT INTO propositions
      (subject_entity,subject_prop,relation_id,object_entity,object_prop,negated,confidence)
      VALUES (?,?,?,?,?,?,?)`).run(se, sp, predicate, oe, op, sign, score)
    return { id: Number(insert.lastInsertRowid), stored: true, warnings }
  }

  intern(value: Proposition): number {
    if (value.kind === 'Implies') {
      const right = value.right.kind === 'Not' ? value.right.of : value.right
      if (right.kind !== 'Apply') throw Error('规则后件必须是有符号的原子命题')
      const { confidence, ...body } = right
      return this.put(this.intern(value.left), '蕴含',
        this.intern(value.right.kind === 'Not' ? not(body) : body), false, confidence).id
    }
    const p = value.kind === 'Not' ? value.of : value
    if (p.kind !== 'Apply' || p.args.length !== 2) throw Error('需要主谓宾三元组')
    const term = (a: Argument) => a.kind === 'Entity' ? a.id : this.intern(a)
    return this.put(term(p.args[0]), p.relation.id, term(p.args[1]), value.kind === 'Not', p.confidence).id
  }
}
