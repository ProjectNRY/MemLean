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

  register('Remember', '写入 SQL。主体意见与生效库重复或冲突时返回 findings，留给 Cognize 复核。传 relation 和两个 args，可用实体、内嵌命题或 {"ref":1}。记录发言时传内容和 source，who 是说话人，event 是发言事件，when 为时间，what 为原文位置，how 为方式。不会自动赞同。动作 P 归入事件用 (P,发生在,E0)。“苹果”有多个义项时可用 (苹果,消歧义,苹果公司)，各义项分别写 Wiki。negated 表示显式否定。agent 简写“该主体认为此命题”。when 表达条件规则，confidence 为条件概率。单独传 entity 和 wiki 写入说明，传 null 清除。',
    remember, input => memory.remember(input))
  register('Recall', '按 query 搜索，传 agent 和 goal 时，verification 只用公共库和该主体已生效的私人依据。findings 是本次遇到并登记的重复或冲突，保留原库。核对 steps、supplemental、blockers、reliable 和置信区间。readingVerification 是加入 reading 后的假设结果，不能当作库证明。sources 给出发言事件、原文引用和标注，unknown 仍应说明来源。evidence 分列推演所用前提的授权和来源。senses 列出消歧义记录，entityHints 补充 Wiki 语境。要求主语或宾语时传 pattern 如 {"relation":"开发","args":["苹果公司",{"var":"产品"}]}，按 matches[].binding 返回匹配值。结构匹配与证明分别报告。',
    recall, input => memory.recall(input))
  register('Query', '按 id、外层 entity 或 relation 查命题。pattern 如 {"relation":"消歧义","args":["苹果",{"var":"义项"}]}，取 records[].binding。主语和宾语都用变量时重复同一个变量名表示相等。entity 同时返回 entityInfo 和完整 Wiki。references 反查直接引用该本地命题编号的记录。用 references 和 relation 发生在 查事件，再按事件 entity 汇集记录。depth=0 返回直接引用，默认 6。counts 给出 E、P、R 出现次数。按 nextAfterId 翻页。library:true 查询公共前提和 agent 对应的私人库。',
    query, input => memory.query(input))
  register('Check', '仅在显式 premises 下校验 goal。也可省略 goal，传 pattern（用 {"var":"x"} 标记一个未知项）、quantifier（forall 或 exists）和 domain（非空的实体名或 ref 列表，自动分批），逐项核验。未提供 agent 时检查假设，belief:true 可推演。提供 agent 时只解包该主体的直接判断及其已选前提。用 {reviewer,key} 和 belief:true 可回放私人信念。禁止混用多个主体。',
    verify, input => memory.check(input))
  register('Cognize', '按 reviewer 整理。reading 设置假设。include 提交该主体的认为、赞同或反对编号。adopt 收纳可靠的推导。duplicates 优先清理 SQL 重复项。冲突先看 blocked 和 pending。下一轮用 repair 指定 opinion 和 side，sql 撤回待审意见，lean 外溢相关私人前提并重验证明。returned 列出退回的证明。resolve:true 仅复审已经外溢的争议。completed 只记进度。exportLibrary:true 重建私人 Lean 模块。',
    cognize, input => memory.cognize(input))

  return { processor, tools, authorize: memory.authorize.bind(memory), close: () => memory.close() }
}
