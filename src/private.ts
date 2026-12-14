import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { saved } from './cognize.js'
import { apply, check, entity, implies, not, relation, type Prior, type Proposition } from './index.js'
import type { Beliefs } from './beliefs.js'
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

// Generate a DAG of Lean definitions, one named proof per accepted
// derivation, and a public list of the chosen priors and ground rules.
export function privateModule(graph: Graph, beliefs: Beliefs, reviewer: string, exportInputs?: number[]) {
  const module = 'Private_' + digest(reviewer).slice(0, 24)
  const origin = graph.db.prepare('SELECT token FROM library_origin').get()!.token
  const code = ['-- MemLean origin ' + origin, 'import MemLean.PrivateLib', '', 'open MemLean MemLean.PrivateLib', 'namespace ' + module,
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
    let expr
    if (p.kind === 'Implies') expr = `.implies ${term(p.left)} ${term(p.right)}`
    else if (p.kind === 'Not') expr = '.neg ' + term(p.of)
    else if (p.kind === 'Apply') {
      const args = p.args.map(a => a.kind === 'Entity' ? '.inl ' + symbol('Entity', a.id) : '.inr ' + term(a))
      const c = p.confidence === undefined ? 'none' : `(some ${score(String(p.confidence))})`
      expr = `Relation.apply ${symbol('Relation', p.relation.id)} [${args.join(', ')}] ${c}`
    } else throw Error('私人库不支持该命题')
    const name = 'p' + nodes.size
    code.push(`def ${name} : Proposition := ${expr}`)
    nodes.set(key, name)
    return name
  }
  const entries: string[] = []
  const active = beliefs.localIds()
  const selection = exportInputs ? new Set(exportInputs) : active
  for (const id of selection) {
    if (!active.has(id)) throw Error('只能导出已生效的授权前提')
    entries.push(`given "input_${id}" ${term(beliefs.entry(id).value)}`)
  }
  for (const b of saved(graph, beliefs, reviewer)) {
    const side = b.verification.positive ?? b.verification.negative!
    const goal = term(b.verification.positive ? b.goal : not(b.goal))
    const sources = b.sources.map(id => beliefs.entry(id))
    const args = sources.map(s => term(s.value))
    const context = 'sources_' + b.key
    const theorem = 'belief_' + b.key
    code.push(`def ${context} : List Proposition := [${args.join(', ')}]`)
    const proof = side.steps.map(id => {
      const i = b.sources.indexOf(id)
      return `(useSource ${context} ${args[i]} ${i} rfl)`
    }).reduce((prev, next) => `(.modusPonens ${next} ${prev})`)
    code.push(`theorem ${theorem} : Derivable (${context}.map logical) (logical ${goal}) :=\n  ${proof}`)
    const priors = sources.some(s => s.prior) ? sources.map(({ prior }) =>
      prior ? `some ⟨${score(prior[0])}, ${score(prior[1])}⟩` : 'none') : []
    entries.push(`⟨"${b.key}", ${goal}, ${context}, ${theorem}, [${priors.join(', ')}]⟩`)
  }
  code.push('', 'def library : List Entry := [', '  ' + entries.join(',\n  '), ']', 'end ' + module, '')
  const source = code.join('\n')
  const file = graph.db.location()
  return { module, path: file ? join(file + '.lean', module + '.lean') : null, entries: entries.length, source }
}

export function writeModule({ source, ...info }: ReturnType<typeof privateModule>) {
  const { path } = info
  if (path && existsSync(path) && readFileSync(path, 'utf8') === source) return info
  // Check the actual Lean module and recompute numerical proofs before publication.
  const replay = importModule(info.module + '.lean', source)
  if (replay.length !== info.entries) throw Error('导出的条目数不一致')
  if (!path) return { ...info, source }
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

// Convert the Lean wire format back to canonical JS property order for indices.
function proposition(p: Proposition): Proposition {
  if (p.kind === 'Not') return not(proposition(p.of))
  if (p.kind === 'Implies') return implies(proposition(p.left), proposition(p.right))
  if (p.kind !== 'Apply') throw Error('私人库包含不支持的命题')
  return apply(relation(p.relation.id), p.args.map(a => a.kind === 'Entity' ? entity(a.id) : proposition(a)), p.confidence)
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
    if (generated === undefined) copyFileSync(path, join(tmp, name))
    else writeFileSync(join(tmp, name), generated)
    copyFileSync(pin, join(tmp, 'lean-toolchain'))
    const env: NodeJS.ProcessEnv = { ...process.env, LEAN_PATH: [join(root, '.lake/build/lib/lean'), tmp].join(delimiter) }
    delete env.MEMLEAN_MODEL_KEY
    const run = (...args: string[]) => execFileSync(lean, args, {
      cwd: tmp, env, windowsHide: true, timeout: 60000, encoding: 'utf8', maxBuffer: 16 << 20, stdio: 'pipe',
    })
    run('-o', module + '.olean', name)
    writeFileSync(join(tmp, 'Load.lean'), `import ${module}\ndef main : IO Unit := MemLean.PrivateLib.emit ${module}.library\n`)
    const data: { key: string; value: Proposition; prior?: Prior }[] = JSON.parse(run('--run', 'Load.lean'))
    return data.map(row => {
      const value = proposition(row.value)
      check([], value)
      return { id: 'lib:' + module + ':' + row.key, value, prior: row.prior }
    })
  } catch (err) {
    const detail = err as { stdout?: string; message: string }
    throw Error('导入私人库失败 ' + module + '。请检查 Lean ' + version + ' 和模块定义。' + (detail.stdout || detail.message))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
