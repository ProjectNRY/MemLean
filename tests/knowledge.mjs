import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after } from 'node:test'

// The host and its MCP child must share the same isolated program directory.
const root = mkdtempSync(join(tmpdir(), 'memlean-programs-'))
const old = process.env.MEMLEAN_KNOWLEDGE_DIR
export const knowledge = join(root, 'knowledge')
process.env.MEMLEAN_KNOWLEDGE_DIR = knowledge
after(() => {
  if (old === undefined) delete process.env.MEMLEAN_KNOWLEDGE_DIR
  else process.env.MEMLEAN_KNOWLEDGE_DIR = old
  rmSync(root, {recursive:true, force:true, maxRetries:3})
})
