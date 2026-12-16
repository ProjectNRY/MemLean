import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import metadata from '../package.json' with { type: 'json' }
import { createMemLean } from './nacp.js'

const { processor, tools, close } = createMemLean()
const server = new McpServer({ name: 'memlean', version: metadata.version }, {
  instructions: 'MemLean 负责形式化记忆。Query 精确查已有记录。Predict 建议谓语与限定。Remember 写入已确认的判断。三者均支持 items 批量调用，已明确的谓语可直接写入。发言不自动产生赞同。Recall 用 agent 和 goal 独立核验，报告 sources 和 verification。Remember 和 Recall 在 findings 标出待复审的重复或冲突。readingVerification 与 Check 是假设推演。仅在用户要求整理时调用 Cognize。',
})

for (const { name, description, inputSchema } of tools) {
  const annotations = ['Query', 'Check', 'Predict'].includes(name)
    ? { readOnlyHint: true, openWorldHint: name === 'Predict' }
    : { destructiveHint:name === 'Cognize', idempotentHint:name !== 'Cognize', openWorldHint:name === 'Recall' }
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
