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
      '对照原文检查 predicatePhrase、modifiers 和未归位的片段 unassigned。例“甲不认为乙持有白卡”只否定外层 {"relation":"认为","negated":true,"args":["甲",{"relation":"持有","args":["乙","白卡"]}]}。',
      'suggestedQualifiers 只建议修饰当前层。timeValue 保留日期。例“甲去年说乙持有白卡”写 {"relation":"时间","args":[{"relation":"说","args":["甲",{"relation":"持有","args":["乙","白卡"]}]},"去年"]}。若是“甲说乙去年持有白卡”，时间只包内层持有。',
    ] : [
      '语法服务未启用，须给两端或主体和形容词。把本轮所有省略谓语或“是”含糊的判断合并，只取转述里面的判断。附原句 text。明确的动作直接 Remember。',
    ]),
    '已知两端可传 {"items":[{"subject":"小林的导师","object":"画家","text":"小林的导师是画家。"},{"subject":"小雨","object":"十八岁","text":"小雨十八岁。"}]}',
    '单条可直接传一项。批量只传 items，其他字段放到每项里。已选谓语可填 relation 核对。agent 只选择私人库。依次读 results 的 draft、predicate.suggestions、related、senses、warnings。未选中时看 candidates，可新建谓语。核对否定、方向和限定后再 Remember。建议不写入，也不能充当证据。',
  ].join('\n'), predict, input => memory.predict(input))
  register('Remember', [
    '先在每句话内部从里到外组装完整命题，保留否定、转述和定语。每个独立判断只提交最外层一次，内层会自动保存。全部组装好后用 items 一次写入。单条可直接传一项。保留完整主语，如“甲的同事”。照录空格和大小写。',
    '每层 relation 只填一个原子关系，args 只填 [主语,宾语]。先找谁对什么做了什么，保留完整端点，再核对时间、地点、方式、原因和适用条件。把字句、被动句写成施事在前。仅在原文给出事件时写(动作命题,发生在,事件实体名)。',
    '同名实体在全库复用。同一事件沿用原名。新事件用简短描述，重名时加已知出处，如 Alice购买电脑_(星河商城订单SH-7K4M)。事件与原文分别命名。不要用会话内流水号或编造出处。',
    '按 Predict 的 suggestedRelation 选关系，把 subject 和 object 放进同一对 args。例“甲借阅图书。乙说过丙持有白卡。”',
    '{"items":[{"relation":"借阅","args":["甲","图书"]},{"relation":"时间","args":[{"relation":"说","args":["乙",{"relation":"持有","args":["丙","白卡"]}]},"曾经"]}]}',
    '主宾可为实体名、嵌套命题或 {"ref":已知编号}。重复嵌套自动复用。不要为引用而拆出中间项，每项都会单独记下。只有前一项本身就是独立判断时才加 key，后项用 {"local":"前项的key"}。任一项非法会整批回滚，修正后重交整批。',
    '性质可直接传 {"subject":"小雨","adjective":"细心","degree":"很"}，任意性质词均可，程度可省略。嵌套时写(人,特征,性质)再写(属性命题,程度,很)。临时情况用状态。',
    '判断写(人,认为,完整内容)。逐层核对该层的修饰语。同一个否定只标一次 negated:true，不能复制到被引用的子句。confidence 只填明示概率，省略取 1。不要补态度或重复传 agent。相同内容自动复用，写入不会成为信念。',
    '时间用(P,时间,取值)，情境用(P,限定,条件)。有明确相对参照时，时间的宾语写(时间值,参照,原文指定的事件或时点)。不要猜日期。只要 A 就 B 写(A,蕴含,B)，只有 A 才 B 写(A,前提,B)。',
    '发言 S=(人,说,P)。普通“说”不加时间。“曾说过”表示过去时写(S,时间,曾经)，有具体日期就以日期代替曾经。“正在说”写(S,进程,进行中)。时间修饰内容就包 P，不要包 S。外层与内层可各有时间。',
    '只有给出具体发言事件时才给内容 P 填 source，它自动添加说和发生在。直接附原文可用 original:{name,wiki}。单独传 entity 和 wiki 写说明，null 清除。不要编造事件、来源或时间。',
  ].join('\n'),
    remember, input => memory.remember(input))
  register('Recall', [
    '按 query 搜索记忆。填空只传 query 和 pattern，例如 {"query":"太阳从哪里升起","pattern":{"relation":"升起于","args":["太阳",{"var":"Where"}]}}。变量只能放在 pattern 里，已知两端时可查询谓语。',
    '按主语、宾语的顺序填 pattern。E 是实体，P 是命题，* 表示均可。' +
      Object.entries(Object.groupBy(vocabulary(), d => [d.subject,d.object].map(s => s === 'Either' ? '*' : s[0]).join('×')))
        .map(([signature, rows]) => signature + ' 用' + rows!.map(d => d.id).join('、')).join('。') + '。业务关系使用已有名称。',
    '按存储的完整实体名引用事件，保留消歧后缀。本地命题 1 填 {"ref":1}。读 matches 的 binding 查本地记录，读 libraryMatches 的 binding 查常识和已生效的信念。查私人库时加 agent。',
    '核验完整命题时传 goal。verification 使用常识和指定主体的生效信念。readingVerification 是假设推演，省略 reading 沿用该主体上次选定的假设。核对 evidence、reliable 和置信区间，unknown 也报告 sources。findings 留给 Cognize。',
    'inferenceSteps 是推导深度，steps 是依据编号。incomplete 表示核验未完成。推导得到的结论不代表主体此前已经知道。sources.reports 只列有独立事件或原文关联的发言。转述结构可用 Query 查，不能据此假定实际发生或赞同。',
    '只查关系用 {"query":"必要条件","relations":true}，可加 agent 选择私人库。核对 suggestions、related 和端点类型，提示不能作证。',
  ].join('\n'),
    recall, input => memory.recall(input))
  register('Query', '精确查已有记录，未命中返回空。建议新表述用 Predict。多项查找一次传 {"items":[{"entity":"甲"},{"id":1}]}，逐项读 results。按 id、外层 entity 或 relation 查命题。查两端间已有谓语用 {"pattern":{"relation":{"var":"R"},"args":["甲","乙"]}}，读 records[].binding.R。查宾语用 {"pattern":{"relation":"消歧","args":["苹果",{"var":"义项"}]}}。两端重复同一变量表示相等。entity 返回完整 Wiki。references 反查引用该本地编号的记录。depth=0 返回直接引用，默认 6。counts 为 E、P、R 出现次数。按 nextAfterId 翻页。library:true 查公共和 agent 私人先验。owner 是所属主体。首页含 base、common 和 imported 词表。' +
    '本地命题的 createdAtMs 是首次入库时间，recordedAtMs 是首次独立记录时间，只有嵌套引用时后者为 null。两者均为 Unix 毫秒，事件时间另查时间关系。' +
    '复审 findings 时将 opinion 和 via 编号分项查询，每项传 id 和对应的 agent。读 records[].review 的 state、grants、意见出处 sources 和内容出处 contentSources。force:true 只表示宿主提出了强制请求，生效与否看 state。',
    query, input => memory.query(input))
  register('Check', '仅在显式 premises 下校验 goal。也可省略 goal，传 pattern（用 {"var":"x"} 标记一个未知项）、quantifier（forall 或 exists）和 domain（非空的实体名或 ref 列表，自动分批），逐项核验。未提供 agent 时检查假设，belief:true 可推演。提供 agent 时只解包该主体的直接判断及其已选前提。用 {reviewer,key} 和 belief:true 可回放私人信念。禁止混用多个主体。inferenceSteps 从前提的 0 步算起。incomplete 表示预算内无法完成核验。',
    verify, input => memory.check(input))
  register('Cognize', '按 reviewer 整理。reading 设置假设。include 提交该主体的认为、赞同或反对编号。adopt 收纳可靠的推导。重提推导产生的意见只重验依据。relation 任务的 suggestedRelation 只是待核对的标准关系，不推定等价。duplicates 优先清理 SQL 重复项。冲突先看 blocked 和 pending。下一轮用 repair 指定 opinion 和 side，sql 撤回待审意见，lean 外溢相关私人前提并重验证明。returned 列出退回的证明。遇到 repair_pending 先处理 via 指向的争议。resolve:true 仅复审已经外溢的争议。completed 只记进度。exportLibrary:true 重建私人 Lean 模块。',
    cognize, input => memory.cognize(input))

  return { processor, tools, authorize: memory.authorize.bind(memory), close: () => memory.close() }
}
