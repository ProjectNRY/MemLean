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

mkdirSync('release', { recursive: true })
execFileSync('tar', [
  '-czf', 'release/' + name,
  'README.md', 'package.json', 'package-lock.json', '.env.example', 'mcp.example.json',
  'skills/memlean/SKILL.md', 'lean-toolchain', 'native/memlean.h',
  'dist/LEAN-LICENSE', 'dist/LEAN-LICENSES', 'dist/memlean.' + ext, ...modules,
  ...(process.platform === 'linux' ? ['dist/libleanshared.so'] : []),
], { stdio: 'inherit' })
console.log('release/' + name)
