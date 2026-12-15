import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync } from 'node:fs'
import metadata from '../package.json' with { type: 'json' }
import { runtimeFiles } from './lean-runtime.mjs'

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
const leanModules = readdirSync('lean', { recursive:true })
  .filter(file => file.endsWith('.lean')).map(file => leanDir + '/' + file.slice(0,-5) + '.olean')

mkdirSync('release', { recursive: true })
execFileSync('tar', [
  '-czf', 'release/' + name,
  'README.md', 'DESIGN.md', 'paper/MemLean_zh.pdf', 'paper/MemLean_en.pdf', 'paper/Example.json', 'paper/Example.sql',
  'lean/MemLean.lean', 'lean/MemLean', 'examples/iterate.mjs',
  'package.json', 'package-lock.json', '.env.example', 'mcp.example.json',
  'skills/memlean/SKILL.md', 'knowledge/example.json', 'knowledge/Public_Devices.lean', 'knowledge/Private_fb945ea3ebee37c8f111156d.lean',
  'lean-toolchain', 'native/memlean.h',
  ...leanModules, 'dist/LEAN-LICENSE', 'dist/LEAN-LICENSES', 'dist/memlean.' + ext, ...modules,
  ...runtimeFiles.map(file => 'dist/' + file),
], { stdio: 'inherit' })
console.log('release/' + name)
