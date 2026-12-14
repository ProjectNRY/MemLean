import type { DatabaseSync } from 'node:sqlite'
import { type Proposition } from './index.js'
import { Graph, type Term } from './storage.js'

// Keep ordered legacy payloads without assigning semantic roles to positional
// arguments. The arity is part of the legacy predicate for lossless recovery.
function migrateTuple(graph: Graph, terms: Term[], name: string, neg: boolean, c?: number) {
  if (terms.length === 2) return graph.put(terms[0], name, terms[1], neg, c).id
  const arity = terms.length
  const marker = '⟦legacy:unit⟧'
  const tail = terms.slice(1).reduceRight<Term>((r, l) => graph.put(l, '⟦legacy:pair⟧', r).id, marker)
  return graph.put(terms[0] ?? marker, '⟦legacy:' + arity + '⟧' + name, tail, neg, c).id
}

function migrateTree(graph: Graph, value: Proposition): number {
  if (value.kind === 'Implies') {
    const a = graph.get(migrateTree(graph, value.left))
    const b = graph.get(migrateTree(graph, value.right))
    return graph.intern({ kind: 'Implies', left: a, right: b })
  }
  const p = value.kind === 'Not' ? value.of : value
  if (p.kind !== 'Apply') throw Error('旧命题只支持关系、否定及条件规则')
  const terms = p.args.map(a => a.kind === 'Entity' ? a.id : migrateTree(graph, a))
  return migrateTuple(graph, terms, p.relation.id, value.kind === 'Not', p.confidence)
}

export function initialize(db: DatabaseSync, schema: string) {
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL')
  const table = (name: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)
  if (!table('claims')) {
    db.exec(schema)
    // Existing triple databases keep their IDs, reviews and references.
    const hasWiki = () => db.prepare("SELECT 1 FROM pragma_table_info('entities') WHERE name='wiki'").get()
    if (!hasWiki()) {
      db.exec('BEGIN IMMEDIATE')
      try {
        if (!hasWiki()) db.exec('ALTER TABLE entities ADD COLUMN wiki TEXT')
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }
    return
  }
  const path = db.location()
  if (!path) throw Error('旧版迁移需要文件数据库')
  const version = () => db.prepare('PRAGMA data_version').get()!.data_version
  const before = version()
  const backup = path + '.before-triples-' + Date.now() + '.sqlite'
  db.prepare('VACUUM INTO ?').run(backup)
  db.exec('BEGIN IMMEDIATE')
  try {
    if (version() !== before || !table('claims')) throw Error('备份期间数据库发生变化，请重试')
    const oldGraph = table('proposition_args')
    const tables = ['library_members','adopted','claims','proposition_args','propositions','relations','entities',
      'reviews','review_progress','embedding_vectors','qwen3_8b_vectors'].filter(table)
    for (const t of tables) db.exec('ALTER TABLE ' + t + ' RENAME TO old_' + t)
    db.exec(schema)
    // Migration-only lookup. Legacy IDs do not confer premise status.
    db.exec(`CREATE TABLE legacy_ids (kind TEXT, old_id INTEGER, new_id INTEGER REFERENCES propositions(id),
      PRIMARY KEY(kind,old_id))`)
    const graph = new Graph(db)
    const map = db.prepare('INSERT INTO legacy_ids VALUES (?,?,?)')
    const nodes = new Map<number, number>()
    const remap = (id: number) => {
      const value = nodes.get(id)
      if (!value) throw Error('无效的旧命题引用 #' + id)
      return value
    }
    if (oldGraph) {
      const args = db.prepare(`SELECT e.name,a.child_id FROM old_proposition_args a
        LEFT JOIN old_entities e ON e.id=a.entity_id WHERE a.proposition_id=? ORDER BY a.position`)
      for (const p of db.prepare('SELECT * FROM old_propositions ORDER BY id').iterate()) {
        let id
        if (p.relation_id === null) {
          const a = graph.get(remap(Number(p.antecedent_id)))
          const b = graph.get(remap(Number(p.consequent_id)))
          id = graph.intern({ kind: 'Implies', left: a, right: b })
        } else {
          const terms = args.all(p.id).map(t => t.name === null ? remap(Number(t.child_id)) : String(t.name))
          id = migrateTuple(graph, terms, String(p.relation_id), Boolean(p.negated),
            p.confidence === null ? undefined : Number(p.confidence))
        }
        nodes.set(Number(p.id), id)
        map.run('node', p.id, id)
      }
    }
    const roots = new Map<number, number>()
    for (const row of db.prepare('SELECT * FROM old_claims ORDER BY id').iterate()) {
      let id
      if (oldGraph) id = remap(Number(row.proposition_id))
      else {
        const atom: Proposition = JSON.parse(String(row.atom))
        id = migrateTree(graph, row.negated ? { kind: 'Not', of: atom } : atom)
      }
      roots.set(Number(row.id), id)
      map.run('record', row.id, id)
    }
    if (tables.includes('review_progress')) {
      db.exec('INSERT OR IGNORE INTO review_progress SELECT reviewer,key FROM old_review_progress')
    }
    if (tables.includes('reviews')) {
      for (const row of db.prepare("SELECT * FROM old_reviews WHERE action='link'").iterate()) {
        const [[l],[r]] = JSON.parse(String(row.evidence))
        if (!roots.has(l) || !roots.has(r)) throw Error('旧关联引用无效')
        const link = graph.put(roots.get(l)!, '关联', roots.get(r)!)
        graph.put(String(row.reviewer), '认为', link.id)
      }
    }
    // Legacy selections had no agent-scoped evidence. Keep their original
    // contents in the backup, never infer an opinion from a review action.
    for (const t of tables) db.exec('DROP TABLE old_' + t)
    if (db.prepare('PRAGMA foreign_key_check').get()) throw Error('迁移后存在无效引用')
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
