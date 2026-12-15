import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { runtimeFiles } from './lean-runtime.mjs'

const version = readFileSync('lean-toolchain', 'utf8').trim().split(':v').at(-1)
const platform = process.platform === 'win32' ? 'windows' : process.platform
const arch = process.arch === 'arm64' ? '_aarch64' : ''
const lake = ['.temp/.toolchain', '.toolchain']
  .map(dir => resolve(dir, `lean-${version}-${platform}${arch}`, 'bin', platform === 'windows' ? 'lake.exe' : 'lake'))
  .find(path => existsSync(path)) ?? 'lake'

function run(args, capture = false) {
  const build = spawnSync(lake, args, {
    stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit'], encoding: 'utf8', windowsHide: true,
  })
  if (build.error) throw build.error
  if (build.status !== 0) process.exit(build.status ?? 1)
  return build.stdout?.trim()
}

// Lean 4.36 selects its shared runtime on the literal "-shared". With "--shared"
// the static Windows runtime crashes Node 24 inside koffi.load(). On Linux the
// static runtime uses local-exec TLS.
const target = {
  win32: { ext: 'dll', flags: ['-shared', '-s'] },
  linux: { ext: 'so', flags: ['-shared', '-fPIC', '-Wl,-z,defs,--exclude-libs,ALL,-rpath,$ORIGIN',
    '-lleanshared', '-s'] },
  darwin: { ext: 'dylib', flags: ['-dynamiclib', '-Wl,-install_name,@rpath/memlean.dylib',
    '-Wl,-exported_symbol,_memlean_check'] },
}[process.platform]
if (!target) throw new Error('Unsupported platform: ' + process.platform)
if (process.platform === 'darwin') process.env.MACOSX_DEPLOYMENT_TARGET ??= '15.0'

run(['build', 'MemLean:static'])
const prefix = process.platform === 'win32' ? '' : 'lib'
const archive = resolve('.lake/build/lib', prefix + 'memlean_MemLean.a')
mkdirSync('dist', { recursive: true })
// Do not truncate a shared object while a long-running MCP process has it
// mapped. Build next to the destination, then publish by rename on Linux.
const library = 'dist/memlean.' + target.ext
const output = process.platform === 'linux' ? library + '.' + process.pid : library
run(['env', 'leanc', '-O2', '-DNDEBUG', 'native/memlean.c', archive,
  ...target.flags, '-o', output])
const root = run(['env', 'lean', '--print-prefix'], true)
const runtimeDir = process.platform === 'win32' ? 'bin' : 'lib/lean'
for (const name of runtimeFiles) {
  const runtime = 'dist/' + name
  const staged = runtime + '.' + process.pid
  copyFileSync(resolve(root, runtimeDir, name), staged)
  renameSync(staged, runtime)
}
if (output !== library) renameSync(output, library)
for (const name of ['LICENSE', 'LICENSES']) {
  copyFileSync(resolve(root, name), 'dist/LEAN-' + name)
}
