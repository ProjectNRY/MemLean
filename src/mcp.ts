import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { Memory, query, recall, remember, verify } from './memory.js'
import { cognize } from './cognize.js'

const memory = new Memory()
const server = new McpServer({ name: 'memlean', version: '0.0.1' }, {
  instructions: 'Remember 写命题，Recall 找候选，Query 精确查，Check 用 Lean 校验。用户要求整理时才调用 Cognize。候选和路径不代表逻辑推导。',
})

async function call(run: () => Record<string, unknown> | Promise<Record<string, unknown>>): Promise<CallToolResult> {
  try {
    const result = await run()
    return { structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] }
  } catch (error) {
    const text = error instanceof Error ? error.message : '操作失败'
    return { isError: true, content: [{ type: 'text', text }] }
  }
}

server.registerTool('Remember', {
  description: '记一条命题。参数可用实体名、内嵌命题或 {"ref":1}。明确否定用 negated，未提供概率时省略 confidence。表达审查者的关联意见用 {"relation":"认为","args":["AgentA",{"relation":"关联","args":[{"ref":5},{"ref":6}]}]}。',
  inputSchema: remember,
  annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
}, input => call(() => memory.remember(input)))

server.registerTool('Recall', {
  description: '自然语言召回。默认 hops=2，limit=5。指定 reviewer 可启用该审查者的关联。path.ids 仅提示两组记录值得一起看。recommendedIds 为空也要检查 candidates、variants、否定和转述。',
  inputSchema: recall,
  annotations: { readOnlyHint: true, openWorldHint: true },
}, input => call(() => memory.recall(input)))

server.registerTool('Query', {
  description: '本地按 id、外层 entity 或 relation 原文精确查询，条件取交集。用 nextAfterId 传给 afterId 翻页。空参数按编号列出记忆。',
  inputSchema: query,
  annotations: { readOnlyHint: true, openWorldHint: false },
}, input => call(() => memory.query(input)))

server.registerTool('Check', {
  description: '用 Lean 检查指定前提能否推出目标。premises 只传接受的记忆编号，goal 传 {ref:编号} 或 Remember 格式的命题。positive 和 negative 返回正反依据的原始编号。unknown 表示当前前提无法推出。',
  inputSchema: verify,
  annotations: { readOnlyHint: true, openWorldHint: false },
}, input => call(() => memory.check(input)))

server.registerTool('Cognize', {
  description: '只管理审查进度。先传 reviewer 取 tasks 和 records。新判断用 Remember 写成命题，证据不足时不必写入。处理后将已处理的 key 字符串数组作为 completed 传回，返回下一批。',
  inputSchema: cognize,
  annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
}, input => call(() => memory.cognize(input)))

server.server.onclose = () => memory.close()
process.stdin.once('end', () => void server.close())
await server.connect(new StdioServerTransport())
