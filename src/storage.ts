import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { apply, definition, entity, maxPropositionDepth, oppositeScores, validate, relation, type Argument, type Proposition } from './index.js'

const schema = `
  CREATE TABLE IF NOT EXISTS entities (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, wiki TEXT);
  CREATE TABLE IF NOT EXISTS relations (id TEXT NOT NULL PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS propositions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject_entity INTEGER REFERENCES entities(id),
    subject_prop INTEGER REFERENCES propositions(id) CHECK(subject_prop < id),
    relation_id TEXT NOT NULL REFERENCES relations(id),
    object_entity INTEGER REFERENCES entities(id),
    object_prop INTEGER REFERENCES propositions(id) CHECK(object_prop < id),
    negated INTEGER NOT NULL CHECK(negated IN (0,1)),
    confidence REAL NOT NULL DEFAULT 1 CHECK(confidence BETWEEN 0 AND 1),
    created_at_ms INTEGER NOT NULL,
    recorded_at_ms INTEGER,
    CHECK((subject_entity IS NULL) <> (subject_prop IS NULL)),
    CHECK((object_entity IS NULL) <> (object_prop IS NULL))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS triple_identity ON propositions(
    relation_id,ifnull(subject_entity,0),ifnull(subject_prop,0),
    ifnull(object_entity,0),ifnull(object_prop,0),negated,confidence
  );
  CREATE INDEX IF NOT EXISTS by_subject ON propositions(subject_entity);
  CREATE INDEX IF NOT EXISTS by_object ON propositions(object_entity);
  CREATE INDEX IF NOT EXISTS subject_ref ON propositions(subject_prop);
  CREATE INDEX IF NOT EXISTS object_ref ON propositions(object_prop);
  CREATE INDEX IF NOT EXISTS by_relation ON propositions(relation_id);
  CREATE INDEX IF NOT EXISTS by_opinion ON propositions(object_prop,subject_entity) WHERE negated=0;
  CREATE INDEX IF NOT EXISTS by_wiki ON entities(id) WHERE wiki IS NOT NULL;
  CREATE TABLE IF NOT EXISTS embedding_vectors (
    namespace TEXT NOT NULL, dimensions INTEGER NOT NULL, body TEXT NOT NULL, vector BLOB NOT NULL,
    PRIMARY KEY(namespace, dimensions, body)
  );
  CREATE TABLE IF NOT EXISTS endorsements (
    reviewer TEXT NOT NULL, opinion INTEGER NOT NULL REFERENCES propositions(id),
    issuer TEXT, priority INTEGER, time INTEGER,
    forced INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL CHECK(state IN ('pending','active','spilled','superseded')),
    topic TEXT NOT NULL, reason TEXT,
    CHECK((issuer IS NULL)=(priority IS NULL) AND (issuer IS NULL)=(time IS NULL)),
    PRIMARY KEY(reviewer,opinion,issuer,time)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS by_unattributed ON endorsements(reviewer,opinion) WHERE issuer IS NULL;
  CREATE INDEX IF NOT EXISTS by_endorsement ON endorsements(reviewer,state,topic);
  CREATE INDEX IF NOT EXISTS endorsement_ref ON endorsements(opinion);
  CREATE TABLE IF NOT EXISTS proofs (
    reviewer TEXT NOT NULL, goal_id INTEGER NOT NULL REFERENCES propositions(id),
    opinion INTEGER REFERENCES propositions(id), key TEXT NOT NULL,
    evidence TEXT NOT NULL, reason TEXT, PRIMARY KEY(reviewer,goal_id)
  );
  CREATE TABLE IF NOT EXISTS library_origin (
    id INTEGER PRIMARY KEY CHECK(id=1), token TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS by_proof ON proofs(reviewer,key);
  CREATE INDEX IF NOT EXISTS proof_goal ON proofs(goal_id);
  CREATE INDEX IF NOT EXISTS proof_ref ON proofs(opinion);
  INSERT OR IGNORE INTO library_origin VALUES(1,lower(hex(randomblob(16))));
  CREATE TABLE IF NOT EXISTS review_inputs (
    reviewer TEXT NOT NULL, proposition_id INTEGER NOT NULL REFERENCES propositions(id),
    PRIMARY KEY(reviewer, proposition_id)
  );
  CREATE TABLE IF NOT EXISTS review_progress (
    reviewer TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY(reviewer, key)
  );
  CREATE INDEX IF NOT EXISTS reading_ref ON review_inputs(proposition_id);
`

export function initialize(db: DatabaseSync) {
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON')
  const version = db.prepare('PRAGMA user_version').get()!.user_version
  if (version !== 7 && (version !== 0 || db.prepare("SELECT 1 FROM sqlite_master WHERE type='table'").get()))
    throw Error('数据库格式不匹配，请为本开发版指定新的 MEMLEAN_DB')
  db.exec('PRAGMA journal_mode = WAL')
  if (version === 0) db.exec('BEGIN IMMEDIATE;' + schema + 'PRAGMA user_version = 7; COMMIT')
}

export function digest(key: string) {
  return createHash('sha256').update(key).digest('hex')
}

export type Term = string | number
// New triples use the BaseLib name. Also match earlier spellings using the
// relation index, keeping original IDs and references intact.
export function relationFilter(name: string) {
  const { id, aliases } = definition(name)
  const names = [id, ...aliases]
  return { names, sql: aliases.length ? 'IN (' + names.map(() => '?').join(',') + ')' : '= ?' }
}

type Stored = {
  id: number; left: Term; relation: string; right: Term; negated: boolean; confidence: number
  createdAtMs: number; recordedAtMs: number | null
}
export type Counts = { E: number; P: number; R: number }
type Result = { value: Proposition; depth: number; size: number }

export class Graph {
  private readonly read
  private readonly nodes = new Map<number, Result>()
  private writeTime?: number
  constructor(readonly db: DatabaseSync) {
    this.read = db.prepare(`SELECT p.*, s.name AS subject, o.name AS object
      FROM propositions p LEFT JOIN entities s ON s.id = p.subject_entity
      LEFT JOIN entities o ON o.id = p.object_entity WHERE p.id = ?`)
  }

  row(id: number): Stored {
    const p = this.read.get(id)
    if (!p) throw Error('命题 #' + id + ' 不存在')
    return { id, relation: definition(String(p.relation_id)).id, negated: Boolean(p.negated),
      left: (p.subject ?? p.subject_prop) as Term, right: (p.object ?? p.object_prop) as Term,
      confidence: Number(p.confidence), createdAtMs:Number(p.created_at_ms), recordedAtMs:p.recorded_at_ms as number|null }
  }

  // One host timestamp for a synchronous write, including its subexpressions
  // and provenance. It never becomes the valid time of a proposition.
  recording<T>(write:()=>T): T {
    const previous = this.writeTime
    this.writeTime ??= Date.now()
    try { return write() } finally { this.writeTime = previous }
  }

  // Query follows the two positions independently. A reference at the cut
  // remains addressable. Count occurrences, including repeated shared nodes.
  expand(id: number, depth: number) {
    let budget = 1024
    const counts: Counts = { E: 0, P: 0, R: 0 }
    const visit = (p: Stored, d: number): object => {
      if (--budget < 0) throw RangeError('展开超过 1024 个关系，请降低 depth 后按 ref 继续')
      counts.R++
      const term = (t: Term): string | object => {
        if (typeof t === 'string') {
          counts.E++
          return t
        }
        if (d > 0) return visit(this.row(t), d - 1)
        counts.P++
        return { ref: t }
      }
      return { relation: p.relation, args: [term(p.left), term(p.right)],
        ...(p.negated && { negated: true }), confidence: p.confidence }
    }
    const root = this.row(id)
    const expression = visit(root, depth)
    return { id, ...expression, counts, createdAtMs:root.createdAtMs, recordedAtMs:root.recordedAtMs }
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
    const atom = apply(relation(p.relation), [term(p.left), term(p.right)], p.confidence, p.negated)
    if (size > 512 || depth > maxPropositionDepth) throw RangeError('命题超出推演预算，请使用 Query.depth')
    const result = { value: atom, size, depth }
    this.nodes.set(id, result)
    return result
  }

  get(id: number) { return this.build(id, maxPropositionDepth).value }

  clearCache() { this.nodes.clear() }

  // Only collect an unreferenced SQL opinion. An event, quote, grant, reading
  // or proof using the old ID pins it. Never delete the shared content.
  removeDuplicate(reviewer: string, id: number) {
    const marker = this.db.prepare(`DELETE FROM endorsements AS h WHERE reviewer=? AND opinion=?
      AND issuer IS NULL AND state='pending'
      AND NOT EXISTS (SELECT 1 FROM propositions WHERE subject_prop=h.opinion)
      AND NOT EXISTS (SELECT 1 FROM propositions WHERE object_prop=h.opinion)
      AND NOT EXISTS (SELECT 1 FROM endorsements x WHERE x.opinion=h.opinion AND x.rowid<>h.rowid)
      AND NOT EXISTS (SELECT 1 FROM proofs WHERE goal_id=h.opinion)
      AND NOT EXISTS (SELECT 1 FROM proofs WHERE opinion=h.opinion)
      AND NOT EXISTS (SELECT 1 FROM review_inputs WHERE proposition_id=h.opinion)`).run(reviewer, id)
    if (!marker.changes) return false
    this.db.prepare('DELETE FROM propositions WHERE id=?').run(id)
    this.nodes.delete(id)
    return true
  }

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

  // Keep both signs and every outer score. Match the prefix of triple_identity
  // then follow the inverse object edge for one reviewer only.
  opinions(reviewer: string, contents: ReadonlyMap<number, string>) {
    const ids = new Set<number>()
    const reads = new Map<string, ReturnType<DatabaseSync['prepare']>>()
    for (const [id, name] of contents) {
      const { sql, names } = relationFilter(name)
      const read = reads.get(sql) ?? this.db.prepare(`SELECT a.id FROM propositions p
        JOIN propositions c ON c.relation_id ${sql}
          AND ifnull(c.subject_entity,0)=ifnull(p.subject_entity,0)
          AND ifnull(c.subject_prop,0)=ifnull(p.subject_prop,0)
          AND ifnull(c.object_entity,0)=ifnull(p.object_entity,0)
          AND ifnull(c.object_prop,0)=ifnull(p.object_prop,0)
        JOIN propositions a ON a.object_prop=c.id AND a.subject_entity=(SELECT id FROM entities WHERE name=?)
        WHERE p.id=? AND a.negated=0 AND a.recorded_at_ms IS NOT NULL`)
      reads.set(sql, read)
      for (const row of read.iterate(...names, reviewer, id)) ids.add(Number(row.id))
    }
    return ids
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

  // A read-only lookup follows the same canonical keys and warning rules as put.
  inspect(p: Proposition): { id?:number; warnings:string[] } {
    const address = (a:Argument): [number|null,number|null] | undefined => {
      if (a.kind === 'Apply') {
        const id=this.inspect(a).id
        return id === undefined ? undefined : [null,id]
      }
      const existing=this.db.prepare('SELECT id FROM entities WHERE name=?').get(a.id)
      return existing ? [Number(existing.id),null] : undefined
    }
    const l=address(p.args[0]), r=address(p.args[1])
    if (!l || !r) return {warnings:[]}
    const {same,warnings}=this.compare(...l,...r,p.relation.id,p.negated,p.confidence)
    return { ...(same && {id:Number(same.id)}), warnings }
  }

  private compare(se:number|null,sp:number|null,oe:number|null,op:number|null,
    predicate:string,negated:boolean,score:number) {
    // Match the leading expressions of triple_identity even with nullable endpoints.
    const { sql, names } = relationFilter(predicate)
    const where = `relation_id ${sql} AND ifnull(subject_entity,0) = ? AND ifnull(subject_prop,0) = ?
      AND ifnull(object_entity,0) = ? AND ifnull(object_prop,0) = ?`
    const rows = this.db.prepare('SELECT id,negated,confidence,created_at_ms,recorded_at_ms FROM propositions WHERE ' + where)
      .all(...names, se ?? 0, sp ?? 0, oe ?? 0, op ?? 0)
    const sign = Number(negated)
    const same = rows.find(r => r.negated === sign && r.confidence === score)
    const warnings: string[] = []
    if (same) warnings.push('duplicate')
    // A subexpression can be reused by identity. Its other versions may
    // occur only in a quotation, temporal restriction or hypothetical.
    if (rows.some(r => r.recorded_at_ms !== null && r.negated === sign && r.confidence !== score)) warnings.push('different_confidence')
    const opposite = rows.filter(r => r.recorded_at_ms !== null && r.negated !== sign)
    const kinds = oppositeScores(predicate, score, opposite.map(r => Number(r.confidence)))
    if (!same && kinds.includes('duplicate')) warnings.push('duplicate')
    if (kinds.includes('probability_conflict')) warnings.push('conflict')
    if (opposite.some((r, i) => kinds[i] !== 'duplicate' && r.confidence === score)) warnings.push('opposite')
    else if (kinds.includes('opposite')) warnings.push('opposite_with_different_confidence')
    return {same,warnings}
  }

  // A link submitted independently can document an occurrence. The same
  // link inside a plan is only a subexpression. Neither timestamp is part
  // of identity, confidence, or admission to any library.
  put(left: Term, predicate: string, right: Term, negated = false, score = 1, mode: 'root' | 'nested' = 'root') {
    predicate = validate(predicate, typeof left === 'number' ? 'Proposition' : 'Entity',
      typeof right === 'number' ? 'Proposition' : 'Entity')
    // Endpoint roles are declared in BaseLib. Intern the ordinary category
    // triple once even if several statements refer to the same event or text.
    const category = definition(predicate).objectCategory
    if (category && typeof right === 'string') this.put(right, '类别', category, false, 1, mode)
    const [se, sp] = this.endpoint(left)
    const [oe, op] = this.endpoint(right)
    const {same,warnings} = this.compare(se,sp,oe,op,predicate,negated,score)
    const sign = Number(negated)
    const now = this.writeTime ?? Date.now()
    const recordedAtMs = mode === 'root' ? now : null
    if (same) {
      const promoted = same.recorded_at_ms === null && mode === 'root'
      if (promoted)
        this.db.prepare('UPDATE propositions SET recorded_at_ms=? WHERE id=? AND recorded_at_ms IS NULL').run(now,same.id)
      return { id: Number(same.id), stored: false, warnings, ...(promoted && {firstStandalone:true}),
        createdAtMs:Number(same.created_at_ms),
        recordedAtMs:same.recorded_at_ms === null ? recordedAtMs : Number(same.recorded_at_ms) }
    }
    this.db.prepare('INSERT OR IGNORE INTO relations VALUES (?)').run(predicate)
    const insert = this.db.prepare(`INSERT INTO propositions
      (subject_entity,subject_prop,relation_id,object_entity,object_prop,negated,confidence,created_at_ms,recorded_at_ms)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(se, sp, predicate, oe, op, sign, score, now, recordedAtMs)
    return { id: Number(insert.lastInsertRowid), stored: true, warnings, createdAtMs:now, recordedAtMs }
  }

  // Compare direct opinions about the same body without expanding the quotation.
  // Keep the original direction and row ID for attribution and later references.
  opinionWarnings(id: number, predicate: string, content: number, confidence: number) {
    const relation = this.row(content).relation
    const { sql, names } = relationFilter(relation)
    const rows = this.db.prepare(`SELECT a.relation_id, a.confidence, c.negated, p.negated AS original
      FROM propositions mine JOIN propositions p ON p.id=mine.object_prop
      JOIN propositions c ON c.relation_id ${sql}
        AND ifnull(c.subject_entity,0)=ifnull(p.subject_entity,0)
        AND ifnull(c.subject_prop,0)=ifnull(p.subject_prop,0)
        AND ifnull(c.object_entity,0)=ifnull(p.object_entity,0)
        AND ifnull(c.object_prop,0)=ifnull(p.object_prop,0)
      CROSS JOIN propositions a ON a.object_prop=c.id AND a.subject_entity=mine.subject_entity
      WHERE mine.id=? AND a.negated=0 AND a.recorded_at_ms IS NOT NULL AND a.id<>mine.id AND NOT EXISTS (
        SELECT 1 FROM endorsements h WHERE h.opinion=a.id AND h.state='superseded'
      )`).all(...names, id)
    const oppose = definition(predicate).meaning === 'opposes'
    const others = rows.flatMap(row => {
      const meaning = definition(String(row.relation_id)).meaning
      if (meaning !== 'agrees' && meaning !== 'opposes') return []
      const ownNegative = Boolean(row.original) !== oppose
      const otherNegative = Boolean(row.negated) !== (meaning === 'opposes')
      if (ownNegative === otherNegative) return []
      return [Number(row.confidence)]
    })
    const kinds = oppositeScores(relation, confidence, others)
    return [...(kinds.includes('duplicate') ? ['duplicate'] : []),
      ...(kinds.includes('probability_conflict') ? ['conflict'] : [])]
  }

  intern(p: Proposition): number {
    const term = (a: Argument) => a.kind === 'Entity' ? a.id : this.intern(a)
    return this.put(term(p.args[0]), p.relation.id, term(p.args[1]), p.negated, p.confidence, 'nested').id
  }
}
