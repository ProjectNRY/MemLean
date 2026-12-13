import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import metadata from '../package.json' with { type: 'json' }
import { createMemLean } from './nacp.js'

const { processor, tools, close } = createMemLean()
const server = new McpServer({ name: 'memlean', version: metadata.version }, {
  instructions: 'Remember 写命题，Recall 找候选，Query 精确查，Check 用 Lean 校验。用户要求整理时才调用 Cognize。候选和路径不代表逻辑推导。',
})

for (const { name, description, inputSchema } of tools) {
  const annotations = name === 'Remember' || name === 'Cognize'
    ? { destructiveHint: false, idempotentHint: true, openWorldHint: false }
    : { readOnlyHint: true, openWorldHint: name === 'Recall' }
  server.registerTool(name, { description, inputSchema, annotations }, (payload, { requestId }) =>
    new Promise<CallToolResult>(resolve => {
      processor.push({ target: name, payload, reqId: String(requestId) }, {
        onProcess() {},
        onResponse(result, ok, reason) {
          if (!ok) {
            const text = result?.error ?? reason ?? '操作失败'
            resolve({ isError: true, content: [{ type: 'text', text }] })
            return
          }
          resolve({ structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] })
        },
      })
    }))
}

server.server.onclose = close
process.stdin.once('end', () => void server.close())
await server.connect(new StdioServerTransport())
