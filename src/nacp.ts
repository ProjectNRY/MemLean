import { NACAB } from '@nyirusu/nasdk/NACAB'
import type { AbilityProcessor } from '@nyirusu/nasdk/types'
import type { z } from 'zod'
import { Memory, query, recall, remember, verify } from './memory.js'
import { cognize } from './cognize.js'

/** Bind processor to an NApp with app.bindProcessor('ability', processor). */
export function createMemLean(path?: string) {
  const memory = new Memory(path)
  const processor: AbilityProcessor = new NACAB().nacpAdaptor
  const tools: { name: string; description: string; inputSchema: z.ZodObject }[] = []

  function register<S extends z.ZodObject>(
    name: string, description: string, inputSchema: S, run: (input: z.output<S>) => unknown,
  ) {
    processor.register({ name, description, execute: input => run(inputSchema.parse(input)) })
    tools.push({ name, description, inputSchema })
  }

  register('Remember', '记一条命题。参数可用实体名、内嵌命题或 {"ref":1}。明确否定用 negated，未提供概率时省略 confidence。用「认为(主体, 关联(命题, 命题))」记录主体的关联判断。',
    remember, input => memory.remember(input))
  register('Recall', '按自然语言召回候选。默认 hops=2，limit=5。指定 reviewer 可使用该主体的关联。即使 recommendedIds 为空，也要核对 candidates 和 variants 中的否定与转述。',
    recall, input => memory.recall(input))
  register('Query', '按 id、外层 entity 或 relation 原文精确查询，条件取交集。用 nextAfterId 传给 afterId 翻页。空参数按编号列出记忆。',
    query, input => memory.query(input))
  register('Check', '用 Lean 检查指定前提能否推出目标。premises 只传接受的记忆编号，goal 传 {"ref":1} 或 Remember 格式的命题。positive 和 negative 返回正反依据的原始编号。',
    verify, input => memory.check(input))
  register('Cognize', '传 reviewer 取待审的 tasks 和 records。新判断用 Remember 写成命题。处理后将已处理的 key 数组作为 completed 传回，返回下一批。',
    cognize, input => memory.cognize(input))

  return { processor, tools, close: () => memory.close() }
}
