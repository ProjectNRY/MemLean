import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync } from 'node:fs'
import metadata from '../package.json' with { type: 'json' }

const { version } = metadata
if (process.env.GITHUB_REF_TYPE === 'tag' && process.env.GITHUB_REF_NAME !== 'v' + version) {
  throw new Error('Expected release tag v' + version)
}
const [platform, ext] = {
  win32: ['windows', 'dll'], linux: ['linux', 'so'], darwin: ['macos', 'dylib'],
}[process.platform]
const name = `memlean-${version}-${platform}-${process.arch}.tar.gz`
const modules = readdirSync('src').filter(file => file.endsWith('.ts')).flatMap(file => {
  const base = 'dist/' + file.slice(0, -3)
  return [base + '.js', base + '.d.ts']
})

const leanDir = '.lake/build/lib/lean'
const leanModules = [leanDir + '/MemLean.olean', ...readdirSync(leanDir + '/MemLean')
  .filter(file => file.endsWith('.olean')).map(file => leanDir + '/MemLean/' + file)]

mkdirSync('release', { recursive: true })
execFileSync('tar', [
  '-czf', 'release/' + name,
  'README.md', 'DESIGN.md', 'paper/MemLean_zh.pdf', 'paper/MemLean_en.pdf', 'paper/Example.json', 'paper/Example.sql',
  'lean/MemLean.lean', 'lean/MemLean', 'examples/iterate.mjs', 'goal/0.0.3.md',
  'goal/0.0.3.deepseek.jsonl', 'goal/0.0.3.events.jsonl', 'goal/0.0.3.events-initial.jsonl',
  'goal/0.0.3.deepseek-repeat.jsonl', 'goal/0.0.3.logic.jsonl',
  'package.json', 'package-lock.json', '.env.example', 'mcp.example.json',
  'skills/memlean/SKILL.md', 'knowledge/example.json', 'knowledge/Private_fb945ea3ebee37c8f111156d.lean',
  'lean-toolchain', 'native/memlean.h',
  ...leanModules, 'dist/LEAN-LICENSE', 'dist/LEAN-LICENSES', 'dist/memlean.' + ext, ...modules,
  ...(process.platform === 'linux' ? ['dist/libleanshared.so'] : []),
], { stdio: 'inherit' })
console.log('release/' + name)
