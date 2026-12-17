import { NACAB } from '@nyirusu/nasdk/NACAB'
import type { AbilityProcessor } from '@nyirusu/nasdk/types'
import type { z } from 'zod'
import { Memory, predict, query, recall, remember, verify } from './memory.js'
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

  register('Predict', [
    '补谓语用 Predict。查询已记录的谓语用 Query。照录完整指称，保留名称内部的空格和大小写。',
    ...(process.env.MEMLEAN_SYNTAX_URL ? [
      '需要判断主宾、转述或修饰范围时，一次给本轮原句 {"items":[{"text":"小林的导师是画家。"},{"text":"小雨十八岁。"}]}。',
      'syntax 的 subject 和 object 都能嵌套分句。数组表示同一处的多个候选，不能自动转成「且」「或」。syntax_partial 只保留局部提示，回看原句核对从句归属。核对 MemLean 推荐的 suggestedRelation。extra 或 coordinated 需核对角色和名称。转述、请求中的动作不能直接当成已发生。没有 syntax 时自行选两端。',
      'predicatePhrase 是本层谓词和修饰语的原文。modifiers 只修饰本层 predicate。例“甲不认为乙持有白卡”只标一次否定 {"relation":"认为","negated":true,"args":["甲",{"relation":"持有","args":["乙","白卡"]}]}。',
      'time 属于哪层就用限定包住该层，时间实体可参考 timeValue。例 {"relation":"限定","args":[{"relation":"曾说过","args":["甲",{"relation":"持有","args":["乙","白卡"]}]},"去年"]}。不再填 when 或 source。',
    ] : [
      '语法服务未启用，须给两端或主体和形容词。把本轮所有省略谓语或“是”含糊的判断合并，只取转述里面的判断。附原句 text。明确的动作直接 Remember。',
    ]),
    '已知两端可传 {"items":[{"subject":"小林的导师","object":"画家","text":"小林的导师是画家。"},{"subject":"小雨","object":"十八岁","text":"小雨十八岁。"}]}',
    '单条可直接传一项。批量只传 items，其他字段放到每项里。已选谓语可填 relation 核对。agent 只选择私人库。依次读 results 的 draft、predicate.suggestions、related、senses、warnings。未选中时看 candidates，可新建谓语。核对否定、方向和限定后再 Remember。建议不写入，也不能充当证据。',
  ].join('\n'), predict, input => memory.predict(input))
  register('Remember', [
    '同一轮确认的多条判断用 items 一次写入，逐项读 results。每项独立。单条可直接传一项。保留完整主语，如“甲的同事”。实体按原名匹配，内部空格和大小写也要保留。谓语不明的判断一起 Predict。核对 draft 后，按原句补回时间和转述。',
    '每层 relation 填动作或关系，args 只填 [主语,宾语]。把字句、被动句写成谁做了什么。仅在原文给出事件时写(动作命题,发生在,事件实体名)。',
    '同名实体在全库复用。同一事件沿用原名。新事件用简短描述，重名时加已知出处，如 Alice购买电脑_(星河商城订单SH-7K4M)。事件与原文分别命名。不要用会话内流水号或编造出处。',
    '{"items":[{"relation":"借阅","args":["甲","图书"]},{"relation":"限定","args":[{"relation":"居住于","args":["乙","杭州"]},"去年"]},{"relation":"曾说过","args":["丙",{"relation":"持有","args":["丁","白卡"]}]}]}',
    '主宾可为实体名、嵌套命题或 {"ref":已知编号}。重复嵌套相同内容会自动复用。只有 items 的前项根命题可加 key，后项用 {"local":"前项的key"}。任一项非法会整批回滚，修正后重交整批。',
    '性质可直接传 {"subject":"小雨","adjective":"细心","degree":"很"}，任意性质词均可，程度可省略。嵌套时写(人,特征,性质)再写(属性命题,程度,很)。临时情况用状态。',
    '判断写(人,认为,完整内容)。只说过用曾说过。否定只给该层加 negated:true。confidence 只填明示概率，省略取 1。不要补态度或重复传 agent。相同内容自动复用，写入不会成为信念。',
    '日期或情境写(P,限定,日期或情境)，不要填 when，不要补时间。只要 A 就 B 写(A,蕴含,B)，只有 A 才 B 写(A,前提,B)。',
    '普通引语只写一次(人,曾说过,P)。时间限定发言就包在曾说过外，限定内容就包在 P 外。不要编造事件或原文实体。只有给出具体发言事件时才给内容 P 填 source，它自动添加曾说过。直接附原文可用 original:{name,wiki}。单独传 entity 和 wiki 写说明，null 清除。',
  ].join('\n'),
    remember, input => memory.remember(input))
  register('Recall', [
    '按 query 搜索记忆。填空只传 query 和 pattern，例如 {"query":"太阳从哪里升起","pattern":{"relation":"升起于","args":["太阳",{"var":"Where"}]}}。变量只能放在 pattern 里，已知两端时可查询谓语。',
    '按主语、宾语的顺序填 pattern。E 是实体，P 是命题，* 表示均可。' +
      Object.entries(Object.groupBy(vocabulary(), d => [d.subject,d.object].map(s => s === 'Either' ? '*' : s[0]).join('×')))
        .map(([signature, rows]) => signature + ' 用' + rows!.map(d => d.id).join('、')).join('。') + '。业务关系使用已有名称。',
    '按存储的完整实体名引用事件，保留消歧后缀。本地命题 1 填 {"ref":1}。读 matches 的 binding 查本地记录，读 libraryMatches 的 binding 查常识和已生效的信念。查私人库时加 agent。',
    '核验完整命题时传 goal。verification 使用常识和指定主体的生效信念。readingVerification 是假设推演，省略 reading 沿用该主体上次选定的假设。核对 evidence、reliable 和置信区间，unknown 也报告 sources。findings 留给 Cognize。',
    'inferenceSteps 是推导深度，steps 是依据编号。incomplete 表示核验未完成。推导得到的结论不代表主体此前已经知道。',
    '只查关系用 {"query":"必要条件","relations":true}，可加 agent 选择私人库。核对 suggestions、related 和端点类型，提示不能作证。',
  ].join('\n'),
    recall, input => memory.recall(input))
  register('Query', '精确查已有记录，未命中返回空。建议新表述用 Predict。多项查找一次传 {"items":[{"entity":"甲"},{"id":1}]}，逐项读 results。按 id、外层 entity 或 relation 查命题。查两端间已有谓语用 {"pattern":{"relation":{"var":"R"},"args":["甲","乙"]}}，读 records[].binding.R。查宾语用 {"pattern":{"relation":"消歧","args":["苹果",{"var":"义项"}]}}。两端重复同一变量表示相等。entity 返回完整 Wiki。references 反查引用该本地编号的记录。depth=0 返回直接引用，默认 6。counts 为 E、P、R 出现次数。按 nextAfterId 翻页。library:true 查公共和 agent 私人先验。owner 是所属主体。首页含 base、common 和 imported 词表。' +
    '复审 findings 时将 opinion 和 via 编号分项查询，每项传 id 和对应的 agent。读 records[].review 的 state、grants、意见出处 sources 和内容出处 contentSources。force:true 只表示宿主提出了强制请求，生效与否看 state。',
    query, input => memory.query(input))
  register('Check', '仅在显式 premises 下校验 goal。也可省略 goal，传 pattern（用 {"var":"x"} 标记一个未知项）、quantifier（forall 或 exists）和 domain（非空的实体名或 ref 列表，自动分批），逐项核验。未提供 agent 时检查假设，belief:true 可推演。提供 agent 时只解包该主体的直接判断及其已选前提。用 {reviewer,key} 和 belief:true 可回放私人信念。禁止混用多个主体。inferenceSteps 从前提的 0 步算起。incomplete 表示预算内无法完成核验。',
    verify, input => memory.check(input))
  register('Cognize', '按 reviewer 整理。reading 设置假设。include 提交该主体的认为、赞同或反对编号。adopt 收纳可靠的推导。重提推导产生的意见只重验依据。relation 任务的 suggestedRelation 只是待核对的标准关系，不推定等价。duplicates 优先清理 SQL 重复项。冲突先看 blocked 和 pending。下一轮用 repair 指定 opinion 和 side，sql 撤回待审意见，lean 外溢相关私人前提并重验证明。returned 列出退回的证明。遇到 repair_pending 先处理 via 指向的争议。resolve:true 仅复审已经外溢的争议。completed 只记进度。exportLibrary:true 重建私人 Lean 模块。',
    cognize, input => memory.cognize(input))

  return { processor, tools, authorize: memory.authorize.bind(memory), close: () => memory.close() }
}
