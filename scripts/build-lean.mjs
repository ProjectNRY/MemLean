import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

const version = readFileSync('lean-toolchain', 'utf8').trim().split(':v').at(-1)
const local = ['.temp/.toolchain', '.toolchain']
  .map(dir => resolve(dir, `lean-${version}-windows`, 'bin', 'lake.exe'))
  .find(path => existsSync(path))
const lake = process.platform === 'win32' ? (local ?? 'lake') : 'lake'

function run(...args) {
  const build = spawnSync(lake, args, { stdio: 'inherit', windowsHide: true })
  if (build.error) throw build.error
  if (build.status !== 0) process.exit(build.status ?? 1)
}

run('build', 'MemLean:static')
const windows = process.platform === 'win32'
const ext = windows ? 'dll' : process.platform === 'darwin' ? 'dylib' : 'so'
const archive = resolve('.lake/build/lib', (windows ? '' : 'lib') + 'memlean_MemLean.a')
mkdirSync('dist', { recursive: true })
// On Windows resolve Lean symbols from the toolchain archives before
// leanc appends its DLL import libraries. Node needs only the resulting DLL.
const flags = windows
  ? ['-Wl,--start-group', '-lleancpp', '-lLean', '-lStd', '-lInit', '-lleanrt', '-Wl,--end-group']
  : ['-fPIC']
run('env', 'leanc', '-shared', '-O2', '-DNDEBUG', 'native/memlean.c', archive,
  ...flags, '-o', 'dist/memlean.' + ext)
