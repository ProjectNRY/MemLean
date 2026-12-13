import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

const version = readFileSync('lean-toolchain', 'utf8').trim().split(':v').at(-1)
const local = ['.temp/.toolchain', '.toolchain']
  .map(dir => resolve(dir, `lean-${version}-windows`, 'bin', 'lake.exe'))
  .find(path => existsSync(path))
const lake = process.platform === 'win32' ? (local ?? 'lake') : 'lake'

function run(args, capture = false) {
  const build = spawnSync(lake, args, {
    stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit'], encoding: 'utf8', windowsHide: true,
  })
  if (build.error) throw build.error
  if (build.status !== 0) process.exit(build.status ?? 1)
  return build.stdout?.trim()
}

// Lean 4.36 leanc selects Lean's shared runtime on the literal "-shared".
// Use Clang's other spelling so leanc links its static runtime into our library.
const target = {
  win32: { ext: 'dll', flags: ['--shared', '-s'] },
  linux: { ext: 'so', flags: ['--shared', '-fPIC', '-Wl,-z,defs,--exclude-libs,ALL', '-s'] },
  darwin: { ext: 'dylib', flags: ['-dynamiclib', '-Wl,-install_name,@rpath/memlean.dylib',
    '-Wl,-exported_symbol,_memlean_check'] },
}[process.platform]
if (!target) throw new Error('Unsupported platform: ' + process.platform)
if (process.platform === 'darwin') process.env.MACOSX_DEPLOYMENT_TARGET ??= '14.0'

run(['build', 'MemLean:static'])
const prefix = process.platform === 'win32' ? '' : 'lib'
const archive = resolve('.lake/build/lib', prefix + 'memlean_MemLean.a')
mkdirSync('dist', { recursive: true })
run(['env', 'leanc', ...target.flags, '-O2', '-DNDEBUG', 'native/memlean.c', archive,
  '-o', 'dist/memlean.' + target.ext])
const root = run(['env', 'lean', '--print-prefix'], true)
for (const name of ['LICENSE', 'LICENSES']) {
  copyFileSync(resolve(root, name), 'dist/LEAN-' + name)
}
