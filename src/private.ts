import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { replayProofs } from './cognize.js'
import { baseLibrary, canonical, check, commonLibrary, recipe, type LibraryData, type Proposition } from './index.js'
import { Beliefs, qualified, type Certificate, type CompiledProof, type Entry } from './beliefs.js'
import { digest, type Graph } from './storage.js'

// Lean identifiers are always generated. Only string literals contain user data.
function literal(s: string) {
  if (/\p{Cc}/u.test(s) || !s.isWellFormed()) throw Error('无效的名称')
  return JSON.stringify(s)
}

function score(s: string) {
  const [base, exponent = '0'] = s.toLowerCase().split('e')
  const [whole, frac = ''] = base.split('.')
  const n = frac.length - Number(exponent)
  const digits = BigInt(whole + frac)
  return `⟨mkRat ${digits}${'0'.repeat(Math.max(0, -n))} 1${'0'.repeat(Math.max(0, n))}, by decide⟩`
}

export function privateName(reviewer: string) {
  return 'Private_' + digest(reviewer).slice(0, 24)
}

// The file stem is also a directly importable Lean module. Give each
// database its own name so copies and separate writers cannot collide.
export function programName(graph: Graph, reviewer: string, selection = false) {
  const file = graph.db.location()
  const owner = privateName(reviewer)
  if (!file) return owner
  const origin = graph.db.prepare('SELECT token FROM library_origin').get()!.token
  return owner + '_' + digest(file + '\0' + origin).slice(0,16) + (selection ? '_export' : '')
}

type Theorem = { certificate: Certificate; sources: Entry[]; recipe: string }
type Declarations = { inputs: Entry[]; theorems: Theorem[] }
export type LocalProgram = { inputs: Entry[]; proofs: Map<string, CompiledProof> }

// Each theorem carries its complete hypotheses, including inputs that
// are not exported. This also lets Lean compile a batch of just the edits.
function declarations(graph: Graph, beliefs: Beliefs, reviewer: string, cached?: LocalProgram): Declarations {
  const inputs = [...beliefs.localIds()].map(id => beliefs.entry(id))
  const theorems = replayProofs(graph, beliefs, reviewer).map(certificate => {
    const sources = certificate.sources.map(id => beliefs.entry(id))
    const old = cached?.proofs.get(certificate.key)
    return { certificate, sources, recipe: old?.recipe ?? recipe(sources.map(s => s.value), certificate.goal) }
  })
  return { inputs, theorems }
}

function privateModule(graph: Graph, reviewer: string, rows: Declarations, selection = false) {
  const module = programName(graph, reviewer, selection)
  const origin = graph.db.prepare('SELECT token FROM library_origin').get()!.token
  const code = ['-- MemLean origin ' + origin, 'import MemLean.Core.BaseLib', '', 'open MemLean MemLean.Core.BaseLib', 'namespace ' + module,
    'set_option maxRecDepth 4096', 'set_option maxHeartbeats 2000000', '']
  const nodes = new Map<string, string>()
  const symbols = new Map<string,string>()
  function symbol(type: 'Entity' | 'Relation', id: string) {
    const key = type + ':' + id
    const existing = symbols.get(key)
    if (existing) return existing
    const local = (type === 'Entity' ? 'e' : 'r') + symbols.size
    code.push(`def ${local} : ${type} := ⟨${literal(id)}⟩`)
    symbols.set(key, local)
    return local
  }
  function term(p: Proposition): string {
    const key = JSON.stringify(p)
    const known = nodes.get(key)
    if (known) return known
    const args = p.args.map(a => a.kind === 'Entity' ? '(.entity ' + symbol('Entity', a.id) + ')' : '(.proposition ' + term(a) + ')')
    const c = p.confidence === 1 ? 'Confidence.one' : score(String(p.confidence))
    const expr = `.triple ${args[0]} ${symbol('Relation', p.relation.id)} ${args[1]} ${c} ${p.negated}`
    const name = 'p' + nodes.size
    code.push(`def ${name} : Proposition := ${expr}`)
    nodes.set(key, name)
    return name
  }
  const inputs = rows.inputs.map(({id,value}) => `given "input_${id}" ${term(value)}`)
  code.push('', 'def inputs : Library where', '  owner := ⟨' + literal(reviewer) + '⟩',
    '  entries := [' + (inputs.length ? '\n    ' + inputs.join(',\n    ') : '') + ']', '')
  const header = code.join('\n')
  const derived: string[] = []
  for (const {certificate:b, sources, recipe:expression} of rows.theorems) {
    const target = b.goal
    const goal = term(target)
    const args = sources.map(s => term(s.value))
    const context = 'sources_' + b.key
    const theorem = 'belief_' + b.key
    code.push(`def ${context} : List Proposition := [${args.join(', ')}]`)
    const scoped = qualified(target)
    const proof = expression.replace(/#(\d+)/g, (_, i) =>
      scoped ? `(Qualification.useInstance ${context} ${goal} ${i} (by decide))`
        : `(useSource ${context} ${args[Number(i)]} ${i} rfl)`)
    const hypotheses = scoped ? `Qualification.hypotheses ${context} ${goal}` : `${context}.map logical`
    code.push(`theorem ${theorem} : Derivable (${hypotheses}) (logical ${goal}) :=\n  ${proof}`)
    const priors = sources.some(s => s.prior) ? sources.map(({ prior }) =>
      prior ? `some ⟨${score(prior[0])}, ${score(prior[1])}⟩` : 'none') : []
    derived.push(`⟨"${b.key}", ${goal}, ${context}, ${theorem}, [${priors.join(', ')}]⟩`)
  }
  code.push('', 'def library : Library := ' + (derived.length ?
    '{ inputs with entries := inputs.entries ++ [\n  ' + derived.join(',\n  ') + '\n] }' :
    'inputs'), 'end ' + module, '')
  const source = code.join('\n')
  const knowledge = process.env.MEMLEAN_KNOWLEDGE_DIR || fileURLToPath(new URL('../knowledge/', import.meta.url))
  const path = graph.db.location() ? resolve(knowledge, module + '.lean') : null
  return { module, path, entries: inputs.length + derived.length, source, header }
}

// Reuse only the previous successful publication for this owner and DB.
// The certificate key covers goal, proof, selected sources and prior bounds.
function compile(graph: Graph, reviewer: string, rows: Declarations, cached?: LocalProgram) {
  const previous = new Map(cached?.inputs.map(e => [e.id,e]))
  const delta = {
    inputs: rows.inputs.filter(e => JSON.stringify(previous.get(e.id)?.value) !== JSON.stringify(e.value)),
    theorems: rows.theorems.filter(t => !cached?.proofs.has(t.certificate.key)),
  }
  const compiled = delta.inputs.length + delta.theorems.length
  const reused = rows.inputs.length + rows.theorems.length - compiled
  const removed = previous.size + (cached?.proofs.size ?? 0) - reused
  const checked = new Map<string,Entry>()
  if (compiled) {
    const part = privateModule(graph, reviewer, delta)
    const replay = importModule(part.module + '.lean', part.source)
    if (replay.owner !== reviewer || replay.entries.length !== compiled) throw Error('导出的主体或条目数不一致')
    for (const e of replay.entries) checked.set(e.id.split(':')[2], e)
  }
  const inputs = rows.inputs.map(({id}) => {
    const entry = checked.get('input_' + id) ?? previous.get(id)
    if (!entry) throw Error('缺少已编译的私人前提 ' + id)
    return { id, value:entry.value }
  })
  const proofs = new Map<string,CompiledProof>()
  for (const {certificate, recipe} of rows.theorems) {
    const { key, verification } = certificate
    const row = checked.get(key) ?? cached?.proofs.get(key)?.entry
    if (!row || !verification.positive) throw Error('缺少已编译的私人定理 ' + key)
    const entry = { ...row, proof:verification.positive }
    proofs.set(key, { ...certificate, entry, recipe })
  }
  return { program:{ inputs, proofs }, compilation:{ compiled, reused, removed } }
}

// On cold start regenerate only trusted declarations, under the currently
// loaded shared/imported premises. Never run a file discovered next to SQL.
export function localProgram(graph: Graph, reviewer: string, rows: Entry[], base: Beliefs, cached?: LocalProgram): LocalProgram {
  const direct = new Beliefs().withActive(rows)
  const inputs = [...direct.localIds()].map(id => direct.entry(id))
  const expected = privateModule(graph, reviewer, {inputs, theorems:[]})
  const file = expected.path
  if (!file || !existsSync(file) || !readFileSync(file,'utf8').startsWith(expected.header))
    throw Error('本地私人库缺失或与来源不符，请核对后用 Cognize 的 exportLibrary 重建')
  const {theorems} = declarations(graph, base.withActive(inputs), reviewer, cached)
  return compile(graph, reviewer, {inputs,theorems}, cached).program
}

function publish({ source, header, ...info }: ReturnType<typeof privateModule>) {
  const { path } = info
  if (!path) return { ...info, source }
  if (existsSync(path) && readFileSync(path, 'utf8') === source) return info
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const stage = path + '.' + process.pid + '.tmp'
  try {
    writeFileSync(stage, source, { flag: 'wx', mode: 0o600 })
    renameSync(stage, path)
  } finally {
    rmSync(stage, { force: true })
  }
  return info
}

export function writeModule(graph: Graph, beliefs: Beliefs, reviewer: string, exportInputs?: number[], cached?:LocalProgram) {
  const rows = declarations(graph, beliefs, reviewer, cached)
  const selection = exportInputs && new Set(exportInputs)
  const inputs = selection && rows.inputs.filter(e => selection.has(Number(e.id)))
  if (selection && inputs?.length !== selection.size) throw Error('只能导出已生效的私人前提')
  const {program, compilation} = compile(graph, reviewer, rows, cached)
  // Portable files remain standalone, even after a deletion-only update.
  const selected = inputs && publish(privateModule(graph, reviewer, {...rows,inputs}, true))
  const full = publish(privateModule(graph, reviewer, rows))
  return { library:{ ...(selected ?? full), compilation }, program }
}

function readLibrary(module: string, data: LibraryData) {
  const owner = data.owner
  if (!owner.trim() || owner.length > 128 || /\p{Cc}/u.test(owner)) throw Error('库缺少主体')
  if (module.startsWith('Private_') && !module.startsWith(privateName(owner))) throw Error('私人模块与主体不匹配')
  const entries = data.entries.map(row => {
    const value = canonical(row.value)
    check([], value)
    return { id: 'lib:' + module + ':' + row.key, value, prior: row.prior }
  })
  const catalog = data.entities && data.relations && {
    module, owner, entities:data.entities, relations:data.relations, declarations:data.declarations ?? [], propositions:entries.length,
  }
  return { owner, entries, catalog }
}

export function builtInBase() {
  return readLibrary('BaseLib', baseLibrary())
}

export function builtInCommon() {
  return readLibrary('CommonLib', commonLibrary())
}

// Only operator-configured, trusted Lean source files can be compiled.
// No MCP parameter is ever interpreted as a path, module name or Lean code.
export function importModule(path: string, generated?: string) {
  const module = basename(path, '.lean')
  if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(module) || !path.endsWith('.lean')) throw Error('无效的 Lean 库名')
  const root = fileURLToPath(new URL('../', import.meta.url))
  const pin = join(root, 'lean-toolchain')
  const version = readFileSync(pin, 'utf8').trim().split(':v').at(-1)
  const platform = process.platform === 'win32' ? 'windows' : process.platform
  const folder = 'lean-' + version + '-' + platform + (process.arch === 'arm64' ? '_aarch64' : '')
  const lean = ['.toolchain', '.temp/.toolchain'].map(dir =>
    join(root, dir, folder, 'bin', process.platform === 'win32' ? 'lean.exe' : 'lean')).find(existsSync) ?? 'lean'
  const tmp = mkdtempSync(join(tmpdir(), 'memlean-import-'))
  try {
    const name = module + '.lean'
    copyFileSync(pin, join(tmp, 'lean-toolchain'))
    const env: NodeJS.ProcessEnv = { ...process.env, LEAN_PATH: [join(root, '.lake/build/lib/lean'), tmp].join(delimiter) }
    delete env.MEMLEAN_MODEL_KEY
    const run = (...args: string[]) => execFileSync(lean, args, {
      cwd: tmp, env, windowsHide: true, timeout: 60000, encoding: 'utf8', maxBuffer: 16 << 20, stdio: 'pipe',
    })
    // Local declarations are generated here. Check them and emit the
    // verified priors in one Lean invocation. Keep operator modules separate
    // so their own imports, namespaces or main cannot alter the loader.
    let source = generated
    if (source === undefined) {
      copyFileSync(path, join(tmp, name))
      run('-o', module + '.olean', name)
      source = 'import ' + module
    }
    writeFileSync(join(tmp, 'Load.lean'), `${source}\ndef main : IO Unit := MemLean.Core.BaseLib.Library.emit ${module}.library ${generated === undefined}\n`)
    return readLibrary(module, JSON.parse(run('--run', 'Load.lean')))
  } catch (err) {
    const detail = err as { stdout?: string; message: string }
    throw Error('导入私人库失败 ' + module + '。请检查 Lean ' + version + ' 和模块定义。' + (detail.stdout || detail.message))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
