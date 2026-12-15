// Keep the runtime copied by the build and the one shipped in the archive in sync.
export const runtimeFiles = {
  win32: ['libInit_shared.dll', 'libleanshared_1.dll', 'libleanshared_2.dll', 'libleanshared.dll'],
  linux: ['libleanshared.so'],
  darwin: [],
}[process.platform]
