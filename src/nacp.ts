import { NACAB } from '@nyirusu/nasdk/NACAB'
import type { AbilityProcessor } from '@nyirusu/nasdk/types'
import type { z } from 'zod'
import { Memory, query, recall, remember, verify } from './memory.js'
import { cognize } from './cognize.js'
import { vocabulary } from './index.js'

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

  register('Remember', [
    '一次写一条完整命题。每层 relation 和两个 args（主语、宾语），可用实体名、嵌套命题或 {"ref":已知编号}。相同内容自动复用。只写明示内容。每层 confidence 省略取 1，写入不会自动成为信念。默认省略 agent、source。',
    'A、B 都要写成完整命题或引用，不把整句当实体，谓语避免重复宾语。只要 A 就 B 写(A,蕴含,B)，由 A 推 B。只有 A 才 B 写(A,前提,B)，由 B 推 A。范围写(P,限定,情境)，保留整个 P。例“仅在试运行期间，小林持有白卡就能进入北馆”',
    '{"relation":"限定","args":[{"relation":"蕴含","args":[{"relation":"持有","args":["小林","白卡"]},{"relation":"可进入","args":["小林","北馆"]}]},"试运行期间"]}',
    '判断写(人,认为,完整内容)，已写态度就省略 agent。多人分别写。negated 只标被否定的层。只说过 P 用(人,曾说过,P)，有发言事件则给 P 附 source。event 是事件实体名，what 是原文实体名，wiki 可附原文正文。',
    '性质用“特征”，临时情况用“状态”，程度词写(属性命题,程度,很)。confidence 只填明确的概率。事件写(动作命题,发生在,事件编号)，时间和地点另写。',
    '优先复用已有关系，别名自动归一。不确定时可用 Recall 查关系。单独传 entity 和 wiki 写说明，null 清除。',
  ].join('\n'),
    remember, input => memory.remember(input))
  register('Recall', [
    '按 query 搜索记忆。填空只传 query 和 pattern，例如 {"query":"太阳从哪里升起","pattern":{"relation":"升起于","args":["太阳",{"var":"Where"}]}}。变量只能放在 pattern 里。',
    '按主语、宾语的顺序填 pattern。E 是实体，P 是命题，* 表示均可。' +
      Object.entries(Object.groupBy(vocabulary(), d => [d.subject,d.object].map(s => s === 'Either' ? '*' : s[0]).join('×')))
        .map(([signature, rows]) => signature + ' 用' + rows!.map(d => d.id).join('、')).join('。') + '。业务关系使用已有名称。',
    '实体名和编号要精确。事件 E0 只填 E0，本地命题 1 填 {"ref":1}。读 matches 的 binding 查本地记录，读 libraryMatches 的 binding 查常识和已生效的信念。查私人库时加 agent。',
    '核验完整命题时传 goal。verification 使用常识和指定主体的生效信念。readingVerification 是假设推演，省略 reading 沿用该主体上次选定的假设。核对 evidence、reliable 和置信区间，unknown 也报告 sources。findings 留给 Cognize。',
    'inferenceSteps 是推导深度，steps 是依据编号。incomplete 表示核验未完成。推导得到的结论不代表主体此前已经知道。',
    '只查关系用 {"query":"必要条件","relations":true}，返回短名、别名和用法，近似命中只供选择。',
  ].join('\n'),
    recall, input => memory.recall(input))
  register('Query', '按 id、外层 entity 或 relation 查命题。pattern 如 {"relation":"消歧","args":["苹果",{"var":"义项"}]}，取 records[].binding。主语和宾语都用变量时重复同一个变量名表示相等。entity 同时返回 entityInfo 和完整 Wiki。references 反查直接引用该本地命题编号的记录。用 references 和 relation 发生在 查事件，再按事件 entity 汇集记录。depth=0 返回直接引用，默认 6。counts 给出 E、P、R 出现次数。按 nextAfterId 翻页。library:true 查生效的公共先验和 agent 的私人先验。owner 是所属主体。首页 base 列出基础实体与关系，common 列出内置常识，imported 列出该主体导入的私人库。',
    query, input => memory.query(input))
  register('Check', '仅在显式 premises 下校验 goal。也可省略 goal，传 pattern（用 {"var":"x"} 标记一个未知项）、quantifier（forall 或 exists）和 domain（非空的实体名或 ref 列表，自动分批），逐项核验。未提供 agent 时检查假设，belief:true 可推演。提供 agent 时只解包该主体的直接判断及其已选前提。用 {reviewer,key} 和 belief:true 可回放私人信念。禁止混用多个主体。inferenceSteps 从前提的 0 步算起。incomplete 表示预算内无法完成核验。',
    verify, input => memory.check(input))
  register('Cognize', '按 reviewer 整理。reading 设置假设。include 提交该主体的认为、赞同或反对编号。adopt 收纳可靠的推导。重提推导产生的意见只重验依据。relation 任务的 suggestedRelation 只是待核对的标准关系，不推定等价。duplicates 优先清理 SQL 重复项。冲突先看 blocked 和 pending。下一轮用 repair 指定 opinion 和 side，sql 撤回待审意见，lean 外溢相关私人前提并重验证明。returned 列出退回的证明。遇到 repair_pending 先处理 via 指向的争议。resolve:true 仅复审已经外溢的争议。completed 只记进度。exportLibrary:true 重建私人 Lean 模块。',
    cognize, input => memory.cognize(input))

  return { processor, tools, authorize: memory.authorize.bind(memory), close: () => memory.close() }
}
