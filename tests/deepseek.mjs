// Opt-in live benchmark. Only synthetic data in a fresh DB. Each question
// gets its own OpenCode session and must actually call the MCP tool.
import { execFile } from 'node:child_process'
import { promisify, isDeepStrictEqual, parseEnv } from 'node:util'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Memory, remember } from '../dist/memory.js'

const dir = mkdtempSync(join(tmpdir(), 'memlean-eval-'))
process.env.MEMLEAN_KNOWLEDGE_DIR = join(dir, 'knowledge')
const db = join(dir, 'eval.sqlite')
// Pass the file path to the MCP child. Never copy credentials into OpenCode's
// config, command-line arguments or evaluation output.
const envFile = fileURLToPath(new URL('../.env', import.meta.url))
const configFile = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {}
const model = process.env.MEMLEAN_EVAL_MODEL || configFile.MEMLEAN_EVAL_MODEL || 'bmb/deepseek-v4.1-flash'
const useEnv = !process.argv.includes('--lexical') && existsSync(envFile)
const settings = useEnv ? configFile : {}
const envArgs = useEnv ? ['--env-file=' + envFile] : []
const mcpEnv = path => ({
  MEMLEAN_DB: path, MEMLEAN_KNOWLEDGE_DIR: process.env.MEMLEAN_KNOWLEDGE_DIR, MEMLEAN_COMMONLIB: '1', MEMLEAN_IMPORTS: '',
  ...(!useEnv && { MEMLEAN_EMBEDDING_URL: '', MEMLEAN_DECISION_URL: '' }),
})
const config = {
  permission: { '*': 'deny', memlean_Recall: 'allow' },
  mcp: {
    ...JSON.parse(process.env.OPENCODE_CONFIG_CONTENT || '{}').mcp,
    memlean: { type: 'local', enabled: true, environment: mcpEnv(db),
      command: [process.execPath, ...envArgs, fileURLToPath(new URL('../dist/mcp.js', import.meta.url))] },
  },
}
const reviewer = '小澄'
// Compare normalized defaults at every level, including quoted statements.
const canonicalGoal = goal => JSON.parse(JSON.stringify(goal, (key, v) =>
  (key === 'negated' && v === false) || (key === 'confidence' && v === 1) ? undefined : v))
const sameGoal = (actual, expected) => !!actual &&
  isDeepStrictEqual(canonicalGoal(actual), canonicalGoal(expected))
const ids = [null]
const atom = (relation, ...args) => ({ relation, args })
const card = atom('持有', '小林', '白卡')
const enter = atom('可进入', '小林', '北馆')
const read = atom('可查阅', '小林', '北馆档案')
const x = atom('状态', '乙室', '亮灯')
const y = atom('状态', '乙室', '通电')
const like = atom('喜欢', '小荷', '梨')
const coffee = atom('喜欢', '小青', '咖啡')
const suit = atom('适合', '小青', '咖啡体验课')
const closed = atom('状态', '南馆', '开放')
const opinion = atom('赞同', '小白', { ...like, confidence: 1 })
const facts = [
  atom('喜欢', '林晓', '苹果'), atom('工作于', '陈云', '西安'), atom('养了', '阿青', '仓鼠'),
  atom('接收者', atom('赠送','小周','相机'), '小林'), atom('喜欢', '小林', '柑橘'), atom('工作于', '陈雨', '宁波'),
  atom('养了', '阿宁', '鹦鹉'), atom('接收者', atom('赠送','朋友','MacBook'), '小林'), atom('位于', '夏季书展', '东厅'),
  atom('出行方式', '春游', '渡轮'), atom('开发', '苹果公司', 'iPhone'), atom('收藏', '小周', '邮票'),
  atom('位于', '冬季书展', '西厅'), atom('出行方式', '秋游', '地铁'), atom('收藏', '小林', '唱片'),
  atom('开发', '青山公司', '星图'), atom('喜欢', '小林', '足球'), atom('拥有', '小林', 'MacBook'),
  { ...card, confidence: 0.8 }, { ...enter, antecedent: card, confidence: 0.9 }, { ...read, antecedent: enter, confidence: 0.5 },
  { ...x, antecedent: y }, { ...y, antecedent: x }, atom('认为', '小白', like),
  { ...coffee, confidence: 0.8 }, { ...coffee, negated: true, confidence: 0.2 },
  { ...suit, antecedent: coffee, confidence: 0.7 }, { ...closed, negated: true, confidence: 0.6 },
  { ...enter, antecedent: { ...card, negated: true }, confidence: 0.1 },
  { ...read, antecedent: { ...enter, negated: true }, confidence: 0.2 },
  { ...opinion, confidence: 0.35 },
]
const questions = [
  ['小林喜欢什么水果？', 5, '柑橘'], ['陈雨在哪座城市工作？', 6, '宁波'],
  ['阿宁养了什么宠物？', 7, '鹦鹉'], ['小林的 MacBook 是谁赠送的？', 8, '朋友'],
  ['夏季书展位于哪个厅？', 9, '东厅'], ['春游的出行方式是什么？', 10, '渡轮'],
  ['苹果公司开发了什么产品？', 11, 'iPhone'], ['小周收藏什么？', 12, '邮票'],
  // Paraphrases with less literal overlap. Keep misses in the denominator.
  ['林晓爱吃的水果叫什么？', 1, '苹果'], ['陈雨上班的地方是哪里？', 6, '宁波'],
  ['小林那台苹果笔记本是谁给的？', 8, '朋友'], ['入秋那趟郊游用的哪种交通工具？', 14, '地铁'],
]
const logic = [
  [enter, 'supported', true, 0.74, [19, 20]],
  [read, 'supported', true, 0.422, [19, 20, 21]],
  [x, 'unknown', false, null, []],
  [like, 'unknown', false, null, []],
  [coffee, 'supported', true, 0.8, [25]],
  [suit, 'supported', true, null, [25, 27]],
  [closed, 'refuted', true, 0.6, [28]],
  [opinion, 'supported', true, 0.35, [31]],
]

async function runOpenCode(instruction, sessionConfig = config) {
  const run = promisify(execFile)(process.env.OPENCODE_BIN || 'opencode',
    ['run', '--pure', '--dir', dir, '--model', model, '--format', 'json', instruction], {
      cwd: dir, timeout: 240000, maxBuffer: 2 ** 22,
      env: { ...process.env, OPENCODE_CONFIG_CONTENT: JSON.stringify(sessionConfig) },
    })
  run.child.stdin.end()
  const { stdout } = await run.catch(error => {
    throw Error(`OpenCode failed (code=${error.code}, signal=${error.signal}, killed=${error.killed})`)
  })
  return stdout.trim().split('\n').filter(Boolean).map(s => JSON.parse(s))
}

async function ask(instruction,withLibrary=true) {
  const session=structuredClone(config)
  session.mcp.memlean.environment.MEMLEAN_COMMONLIB=withLibrary ? '1' : '0'
  const events = await runOpenCode(instruction,session)
  const calls = events.filter(e => e.type === 'tool_use' && e.part.tool === 'memlean_Recall')
  const call = calls[0]?.part.state
  if (calls.length !== 1 || call.status !== 'completed') throw Error('expected one successful Recall, calls=' + calls.length + ', status=' + (call?.status ?? 'missing'))
  const text = events.filter(e => e.type === 'text').map(e => e.part.text).join('').trim()
  const result = JSON.parse(call.output)
  if (result.warnings?.some(w => w.endsWith('_unavailable') || (settings.MEMLEAN_EMBEDDING_URL && w === 'lexical_only'))) {
    scores.degraded++
  }
  return { input: call.input, result, text }
}

// Observe free-form writes. Compare tool inputs with the graph: the agent
// shorthand and inline quotations can both produce nested propositions.
async function decompose(group) {
  const familiar = [
    ...Array(3).fill(['Alice 很笨。', 'Bob 认为 Alice 很笨。']).flat(),
    'Bob 有八成把握认为 Alice 有点笨。',
    'Bob 不认为 Alice 很笨。',
    'Bob 认为 Alice 不笨。',
    'Bob 认为 Alice 很笨，Carol 也认为 Alice 很笨。',
    'Bob 认为 Alice 很笨，Carol 认为 Alice 有点笨。',
    'Carol 认为 Bob 认为 Alice 很笨。',
    '小林觉得这台风扇特别吵。',
  ]
  // These sentences get the same user instruction, with no examples or
  // answer keys. Include pairs differing only in scope or direction.
  const transfer = [
    '唐宁做事非常细心。',
    '小秋现在有点饿。',
    '在陈梨看来，唐宁相当细心。她对此有七成把握。',
    '陈梨不认为唐宁喜欢滑雪。',
    '陈梨认为唐宁不喜欢滑雪。',
    '陈梨说过“唐宁喜欢滑雪”。',
    '发言 S17 中，陈梨周三通过电话说“唐宁喜欢滑雪”。原文编号是 msg17。',
    '乔安觉得陈梨并不认为唐宁喜欢滑雪。',
    '陈梨和乔安都觉得唐宁喜欢滑雪。',
    '唐宁喜欢滑雪这件事，陈梨赞同，乔安反对。',
    '乔安在交易 T17 中买下了相机。这次交易发生在杭州。',
    '交易 T17 和 T18 中，乔安各买了一台相机。只有 T18 发生在宁波。',
    '陈梨认为，只要唐宁持有白卡，唐宁就可以进入北馆。',
    '陈梨认为，只有唐宁持有白卡，唐宁才可以进入北馆。',
  ]
  // Unseen wording for the second pass. Keep the test free of tool hints.
  const unseen = [
    '季云此刻特别困。',
    '沈乐对“阿敏做事很认真”这一判断有六成把握。',
    '高航提到过“米娅养了一只猫”，没有表明他自己的看法。',
    '温岚从没说过陆可喜欢打球。',
    '照沈乐的说法，林凡不喜欢咖啡。发言编号 R4，原文编号 m84。',
    '陆可并不赞同“林凡喜欢咖啡”这个看法。',
    '米娅觉得沈乐反对林凡加入合唱团。',
    '小秦觉得北塔很高，小齐却只觉得北塔有点高。',
    '昨天在杭州的演出 E5 中，阿敏演唱了《回声》。',
    '小秦于 E8 和 E9 两次借走《山海经》。E8 在北馆，E9 在南馆。',
    '温岚相信，有了门票，陆可就能入场。',
    '按高航的看法，持有工作证是米娅进入机房的必要条件。',
  ]
  const scope = [
    'Alice 喜欢吃苹果。',
    'Bob 相信 Alice 喜欢吃苹果。',
    'Bob 有八成把握认为 Alice 喜欢吃苹果。',
    'Bob 说过 Alice 喜欢吃苹果，没有说他自己认不认同。',
    '小禾觉得这杯茶很烫。',
    '小禾有三成把握认为这杯茶非常烫。',
    '小禾有九成把握认为这杯茶有点烫。',
    'Bob 认为 Alice 喜欢吃苹果。这个判断仅限于去年夏天。',
  ]
  const conditions = [
    '只要许宁通过考试，许宁就能领取证书。',
    '只有许宁通过考试，许宁才能领取证书。',
    '许宁通过考试是许宁领取证书的必要条件。',
    '许宁通过考试是许宁领取证书的充分条件。',
    '许宁可以进入实验室。这项权限仅限暑假。',
    '仅在暑假期间，只要许宁持有通行证，许宁就可以进入实验室。',
    '许宁只有完成培训才能操作仪器，这条规则只适用于实习期。',
    '林舟认为许宁可以进入实验室，获准进入的时间仅限周三。',
  ]
  const sentences = [
    '陈梨不认为唐宁喜欢滑雪。', '陈梨认为唐宁不喜欢滑雪。', '小林不是没有白卡。',
    '乔安把相机买下了。','相机被乔安买下了。','宋华是一名医生。',
    'Bob 有八成把握认为 Alice 有点笨。','只有许宁通过考试，许宁才能领取证书。',
  ]
  const statements=[
    'Alice 的老师是医生。','宋华的导师是工程师。','唐宁在2024年5月1日是二十岁。','小林二十岁。',
    'Alice 很缜密。','乔安把手稿装订了。','合同被陈梨公证了。','陈梨说过“唐宁的老师是医生”。',
  ]
  const together = [statements.join('\n')]
  const attachment = [[
    'Alice 不认为 Bob 是医生。','Alice 认为 Bob 不是医生。',
    '陈梨在2024年5月1日说过“唐宁是二十岁”。','陈梨说过“唐宁在2024年5月1日是二十岁”。',
    '陈梨说过“合同被唐宁公证了”。','陈梨说过“小林二十岁”。',
  ].join('\n')]
  // The unmodified speech also occurs as a subexpression. Record root IDs
  // so that omitting that sentence cannot pass by graph equality alone.
  const qualifiers = [[
    'Bob 说“Alice 是医生”。','Bob 曾经说过“Alice 是医生”。',
    'Bob 正在说“Alice 是医生”。','Bob 说“Alice 曾经是医生”。',
    'Bob 将在2031年5月1日说“Alice 是医生”。','Bob 说“Alice 在2026年5月1日是医生”。',
    'Bob 曾经认为 Alice 是医生。','Bob 认为 Alice 曾经是医生。',
  ].join('\n')]
  const syntax = process.argv.includes('--syntax')
  if (syntax && !(process.env.MEMLEAN_SYNTAX_URL || settings.MEMLEAN_SYNTAX_URL))
    throw Error('--syntax requires MEMLEAN_SYNTAX_URL')
  const batchPrompt = '同一轮的多条判断请用 items 合并调用每个工具。' +
    (syntax ? '先用 memlean_Predict，每项只传完整原句 text，再核对写入。' :
      '先用 memlean_Predict，给出主宾或形容词判断及原句，再核对写入。')
  const groups = { baseline:familiar, hint:familiar, example:familiar, transfer, unseen, scope, conditions,
    sentences, direct:statements, predict:statements, separate:together, batch:together, together, endpoints:together, attachment, qualifiers }
  const instruction = '请用 memlean_Remember 记住下面的内容。写完后只回复写入的编号。'
  const prompts = {
    baseline: '',
    sentences: '',
    direct: '',
    predict: '可先使用 memlean_Predict 获取建议。',
    separate: '可以用 memlean_Predict 获取建议。每次工具调用只处理一条判断。',
    batch: '可以用 memlean_Predict 获取建议。同一轮的多条判断请用 items 合并调用每个工具。',
    endpoints: batchPrompt,
    attachment: batchPrompt,
    qualifiers: batchPrompt,
    together: '可以用 memlean_Predict 获取建议。',
    transfer: '',
    unseen: '',
    scope: '',
    conditions: '',
    hint: '没有显式宾语时可把性质或状态作为实体。程度可单独限定整个属性命题，和判断的置信度分开。让态度指向完整命题，否定放在被否定的那一层。多层嵌套可先写内层，再用返回的 ref 引用，相同内容复用。',
    example: '只记原文明示的内容，不补主体、发言、来源或概率。逐层写入，用 {"ref":实际编号} 引用已有命题，相同内容复用。示例：“小雨认为湖水格外凉”写成 P1=(湖水,具有特征,凉)，P2=(P1,程度,格外)，P3=(小雨,认为,P2)。没有程度就跳过程度层。每层“认为”只写一次，不再加 agent。negated 标在被否定的层，明确的把握用对应态度层的 confidence。',
  }
  if (group && !Object.hasOwn(prompts, group)) throw Error('unknown decomposition group')
  config.permission = { '*': 'deny', memlean_Remember: 'allow' }
  for (const [name, hint] of Object.entries(prompts)) {
    if (group && name !== group) continue
    const cases = groups[name]
    const prompt = instruction + hint + '\n'
    console.log(JSON.stringify({ model, group: name, prompt, cases: cases.length, syntax, vocabulary:'atomic' }))
    async function trialAt(index) {
      const sentence = cases[index]
      const path = join(dir, name + index + '.sqlite')
      const session = structuredClone(config)
      const advice = ['predict','separate','batch','together','endpoints','attachment','qualifiers'].includes(name)
      if (advice) session.permission.memlean_Predict='allow'
      session.mcp.memlean.environment = mcpEnv(path)
      if (!syntax) session.mcp.memlean.environment.MEMLEAN_SYNTAX_URL = ''
      const trial = { group: name, index, sentence }
      try {
        const events = await runOpenCode(prompt + sentence, session)
        const calls = events.filter(e => e.type === 'tool_use' && e.part.tool === 'memlean_Remember')
          .map(({ part: { state } }) => {
            const {input,status}=state
            if (status!=='completed') return {input,status}
            const response=JSON.parse(state.output)
            return {input,status,roots:(response.results ?? [response]).map(row=>row.id)}
          })
        if (advice) trial.predict=events.filter(e=>e.type==='tool_use' && e.part.tool==='memlean_Predict')
          .map(({part:{state}})=>{
            const {input,status}=state
            if (status!=='completed') return {input,status}
            const response=JSON.parse(state.output)
            const advice = (response.results ?? [response]).map(r=>({status:r.status,choice:r.predicate?.relation,
              suggestions:r.predicate?.suggestions,syntax:r.syntax,warnings:r.warnings}))
            return {input,status,advice}
          })
        const memory = new Memory(path)
        try {
          const records = []
          let nextAfterId = 0
          do {
            const page = memory.query({ depth:0, afterId:nextAfterId, limit:32 })
            records.push(...page.records)
            nextAfterId = page.nextAfterId
          } while (nextAfterId !== null)
          // Graph comparison ignores audit times. Submitted roots are
          // compared independently, so a nested-only node cannot hide a miss.
          const rows = records.map(({ counts, createdAtMs, recordedAtMs, ...row }) => row)
          if (!calls.some(c => c.status === 'completed') || !rows.length || nextAfterId) process.exitCode = 1
          return { ...trial, calls, rows, nextAfterId }
        } finally { memory.close() }
      } catch (err) {
        process.exitCode = 1
        return { ...trial, error: err.message.startsWith('OpenCode failed (') ? err.message : 'session or graph read failed' }
      }
    }
    const batch = process.argv.includes('--parallel') ? 3 : 1
    for (let i = 0; i < cases.length; i += batch) {
      const results = await Promise.all(cases.slice(i,i+batch).map((_,k)=>trialAt(i+k)))
      for (const result of results) console.log(JSON.stringify(result))
    }
  }
}

// Seed each trial from an earlier graph. Check the reference separately
// from its wrapper: a custom relation can point to the right ID but give
// the agent no premise when Lean reads the statement.
async function reuse(mode) {
  // Controls change the action, wrapper, degree or polarity. Only the
  // report should still quote the original content directly.
  const control = mode === 'control'
  const cases = [
    [[atom('发生在',atom('买下','乔安','相机'),'T17'),atom('地点','T17','杭州')],
      control ? '乔安在交易 T18 中租了一台相机，地点在宁波。' : '乔安又买了一台相机，这次是交易 T18，地点在宁波。',
      1,'发生在','T18'],
    [[atom('认为','陈梨',atom('喜欢','唐宁','滑雪'))],
      control ? '米娅说过唐宁喜欢滑雪，没说自己赞不赞同。' : '米娅也觉得唐宁爱滑雪。',
      1,control ? '说' : '认为','米娅'],
    [[{ ...atom('认为','陈梨',atom('程度',atom('具有特征','唐宁','细心'),'相当')),confidence:0.7 }],
      control ? '乔安认为唐宁有点细心。' : '乔安也认为唐宁相当细心。',2,'认为','乔安'],
    [[atom('认为','温岚',atom('蕴含',atom('有','陆可','门票'),atom('处于状态','陆可','可入场')))],
      control ? '温岚相信陆可没有门票。' : '温岚相信陆可持有门票。',1,'认为','温岚'],
  ]
  const focused = '写之前只用一次 Query，传 entity 查内层动作或属性的主体。含义相同时复用原有的谓语、实体或编号，找不到就直接写。'
  const guided = focused + '判断命题时优先用“认为”。注意保留动作、程度、否定和转述的差别。'
  const guidance = {
    plain: '',
    lookup: '写之前先用 Query 查相关实体和已有命题，含义相同时复用原有关系名和实体名。',
    focused, guided, control: guided,
  }
  if (!Object.hasOwn(guidance,mode)) throw Error('unknown reuse group')
  const prompt = '请用 MemLean 记住下面的内容。' + guidance[mode] + '写完后只回复写入的编号。\n'
  config.permission = { '*': 'deny', memlean_Remember:'allow', memlean_Query:'allow' }
  console.log(JSON.stringify({model,group:mode,prompt,cases:cases.length}))
  for (const [index,[seed,sentence,expected,relation,entity]] of cases.entries()) {
    const path = join(dir, mode + index + '.sqlite')
    const writer = new Memory(path)
    let previous
    try {
      previous = seed.map(p => writer.remember(p).id)
    } finally { writer.close() }
    config.mcp.memlean.environment = mcpEnv(path)
    const events = await runOpenCode(prompt + sentence)
    const calls = events.filter(e => e.type === 'tool_use' && ['memlean_Query','memlean_Remember'].includes(e.part.tool))
      .map(({part:{tool,state}}) => ({tool,input:state.input,status:state.status}))
    const reader = new Memory(path)
    try {
      const rows = reader.query({depth:0,limit:32}).records.map(({counts,createdAtMs,recordedAtMs,...r}) => r)
      const slot = relation === '发生在' ? 0 : 1
      const added = rows.filter(r => r.id > Math.max(...previous) && r.args[1-slot] === entity)
      const reusedContent = added.some(r => r.args[slot]?.ref === expected)
      const reused = added.some(r => r.relation === relation && !r.negated && r.args[slot]?.ref === expected)
      const proof = index === 3 ? reader.check({agent:'温岚',premises:[...previous,...added.map(r => r.id)],
        goal:atom('处于状态','陆可','可入场')}) : undefined
      console.log(JSON.stringify({group:mode,index,sentence,seed,expected,calls,rows,reusedContent,reused,proof}))
      if (!calls.some(c => c.tool === 'memlean_Remember' && c.status === 'completed')) process.exitCode = 1
    } finally { reader.close() }
  }
}

// Two further sessions, using an independent DB. The second session must
// recover the first session's belief and replay its sources in a new proof.
async function privateCycle() {
  const path = join(dir, 'private.sqlite')
  const memory = new Memory(path)
  const readings = [19, 20, 21, 29, 30].map(i =>
    memory.remember(remember.parse({ ...facts[i - 1], agent: reviewer })).id)
  memory.cognize({ reviewer, include: readings })
  memory.close()
  const [root, enterId, readId, noCard, noEntry] = readings
  config.mcp.memlean.environment = mcpEnv(path)
  config.permission.memlean_Cognize = 'allow'
  const first = await runOpenCode('只使用 memlean_Cognize。以 reviewer 小澄 提取任务，找到「小林可进入北馆」这一项。若路径可靠则用 adopt 数组仅收纳这一个 key，完成后停止。')
  const calls = events => events.filter(e => e.type === 'tool_use' && e.part.state.status === 'completed')
    .map(e => ({ tool: e.part.tool, input: e.part.state.input, output: JSON.parse(e.part.state.output) }))
  const adopt = calls(first).find(c => c.tool === 'memlean_Cognize' && c.output.adopted === 1)
  const key = adopt?.input.adopt?.[0]
  if (!key) throw Error('private adoption failed')
  delete config.permission.memlean_Cognize
  config.permission.memlean_Check = 'allow'
  const next = await runOpenCode('先用 memlean_Recall，agent 小澄，查“小林可进入北馆吗”。从 personal 中找到已收纳信念。再调用 memlean_Check，用 belief:true，premises 传这个 {reviewer,key} 对象及规则意见编号 ' + readId + ' 和 ' + noEntry + '，goal 为 可查阅(小林,北馆档案)。最后只回复概率数字。')
  const replay = calls(next).find(c => c.tool === 'memlean_Check')
  const text = next.filter(e => e.type === 'text').map(e => e.part.text).join('').trim()
  const passed = !!replay && replay.input.premises.some(p => p.reviewer === reviewer && p.key === key)
    && isDeepStrictEqual(replay.output.positive?.steps, [root, enterId, readId])
    && isDeepStrictEqual(replay.output.positive?.supplemental, [noCard, noEntry])
    && replay.output.positive?.confidence === 0.422 && text === '0.422'
  console.log(JSON.stringify({ privateCycle: passed, verification: replay?.output, text }))
  // Start with no local assertions. Trust only the selected prior and the
  // two explicitly included conditional rules in the compiled Lean module.
  const writer = new Memory(path)
  let lib
  try {
    lib = writer.cognize({ reviewer, exportInputs: [readId, noEntry] }).library
  } finally { writer.close() }
  if (lib.entries !== 3) throw Error('private library export failed')
  rmSync(path)
  config.mcp.memlean.environment = { ...mcpEnv(join(dir, 'empty.sqlite')), MEMLEAN_IMPORTS: lib.path }
  const imported = await ask('只调用一次 memlean_Recall，agent 使用小澄，query 用“小林能查阅北馆档案吗”，goal 传 ' +
    JSON.stringify(read) + '。阅读顶层 verification，最后只回复概率数字，无法推出时回复未知。')
  const v = imported.result.verification
  const prefix = 'lib:' + lib.module + ':'
  const portable = v?.reliable && v.positive?.confidence === 0.422 && imported.text === '0.422'
    && isDeepStrictEqual(v.positive.steps, [prefix + key, prefix + 'input_' + readId])
    && isDeepStrictEqual(v.positive.supplemental, [prefix + 'input_' + noEntry])
  console.log(JSON.stringify({ importedLibrary: portable, verification: v, text: imported.text }))
  return passed && portable
}

const scores = { degraded: 0, recommended: 0, recommendationHits: 0, top1: 0, top3: 0, answer: 0, proof: 0, interpretation: 0, errors: 0 }

// An answer from a nearby candidate is not evidence of successful binding.
async function slots() {
  const m = new Memory(db)
  let report
  try {
    report = m.remember({ relation:'升起于', args:['太阳','西边'],
      source:{who:'Bob', event:'E0', when:'周一', what:'msg-1', how:'口述'} })
  } finally { m.close() }
  const cases = [
    ['按常识库里的记录，太阳从哪里升起？','东边','libraryMatches'],
    ['本地记录中的太阳从哪里升起？只看记录的原话。','西边','matches'],
    ['谁曾说过本地编号 ' + report.id + ' 的命题？','Bob','matches'],
    ['发言事件 E0 的方式是什么？','口述','matches'],
    ['事件 E0 的原因是什么？仅查明确的“原因”记录。','未知','matches'],
    ['发言事件 E0 的时间是什么？','周一','matches'],
    ['本地编号 ' + report.occurrence + ' 的命题对应的原文编号是什么？','msg-1','matches'],
  ]
  let passed = 0
  for (const [question, expected, field] of cases) {
    try {
      const {input, result, text} = await ask('只调用一次 memlean_Recall，用 pattern 留出所问位置。按指定来源的 binding 回答，只输出名称，不加解释和标点，找不到绑定就答未知。' + question)
      const bindings = result[field]?.map(x => x.binding)
      const correct = Array.isArray(bindings) && text === expected && (expected === '未知'
        ? input.pattern?.relation === '原因' && input.pattern.args[0] === 'E0' && bindings.length === 0
        : bindings.some(b => Object.values(b).includes(expected)))
      if (correct) passed++
      console.log(JSON.stringify({question, pattern:input.pattern, field, bindings, text, correct}))
    } catch (err) {
      console.log(JSON.stringify({question,error:err.message.split('\n')[0].slice(0,100)}))
    }
  }
  console.log(JSON.stringify({ model, passed, cases:cases.length, degraded:scores.degraded }))
  if (passed !== cases.length || scores.degraded) process.exitCode = 1
}

// Separate from the original 12 questions. Two purchases reuse the same action.
async function eventsAndWiki() {
  const memory = new Memory(db)
  const put = (r, a, b) => memory.remember(atom(r, a, b)).id
  const at = (ref, event) => put('发生在', { ref }, event)
  let buy, first, second, firm, fruit
  try {
    memory.remember({ entity: 'E0', wiki: 'Alice 在上海买电脑的那次交易' })
    memory.remember({ entity: 'E1', wiki: 'Alice 在杭州买电脑的那次交易' })
    buy = put('买下', 'Alice', '电脑')
    first = at(buy, 'E0')
    at(put('支付', 'Alice', '5000元'), 'E0')
    put('地点', 'E0', '上海')
    second = at(buy, 'E1')
    at(put('支付', 'Alice', '4200元'), 'E1')
    put('地点', 'E1', '杭州')
    const via = memory.remember({ ...atom('认为', reviewer, { ref: first }), confidence: 0.8 }).id
    memory.authorize({ reviewer, opinion: via, issuer: 'fixture', priority: 1, time: 1 })
    memory.cognize({ reviewer, include: [via] })
    fruit = put('消歧义', '苹果', '苹果（水果）')
    firm = put('消歧义', '苹果', '苹果公司')
    memory.remember({ entity: '苹果（水果）', wiki: '果园种植的水果' })
    memory.remember({ entity: '苹果公司', wiki: '生产移动设备的厂商。iPhone 属于苹果手机。' })
  } finally { memory.close() }
  console.log(JSON.stringify({ model, embedding: settings.MEMLEAN_EMBEDDING_MODEL, decision: settings.MEMLEAN_DECISION_MODEL }))
  let passed = 0
  const record = (r) => {
    console.log(JSON.stringify(r))
    if (r.correct) passed++
  }
  for (const [question, id, expected] of [
    ['果园种植的苹果指哪个实体', fruit, '苹果（水果）'], ['生产移动设备的苹果指哪个实体', firm, '苹果公司'],
  ]) {
    const { input, result, text } = await ask('只调用一次 memlean_Recall，limit=1，原样传入 query。参考 entityHints 消歧，只回答所指实体的完整名称，保留名称里的括号，无标点。问题：' + question)
    const hit = result.candidates[0]?.variants.some(v => v.id === id)
    record({ question, hit, hint: result.entityHints?.[0]?.entity, text,
      correct: input.query === question && input.limit === 1 && hit && text === expected })
  }
  for (const [goal, status] of [[{ ref: first }, 'supported'], [{ ref: second }, 'unknown'],
    [{ ref: buy }, 'unknown'], [atom('属于类别', 'iPhone', '苹果手机'), 'unknown']]) {
    const { input, result, text } = await ask('只调用一次 memlean_Recall，agent 用小澄，query 用“Alice 买电脑和苹果手机”，goal 传 ' +
      JSON.stringify(goal) + '。只回答顶层 verification.status 的英文值，不要标点。')
    const v = result.verification
    record({ goal, status: v?.status, confidence: v?.positive?.confidence, text,
      correct: input.agent === reviewer && !input.reading && sameGoal(input.goal, goal) &&
        v?.status === status && text === status && (status !== 'supported' || v.positive?.confidence === 0.8) })
  }
  config.permission.memlean_Query = 'allow'
  const events = await runOpenCode('只使用 memlean_Query。先用 references=' + buy +
    '、relation=发生在 找出购买命题发生的各次事件，再分别按 entity 查出各自的付款。按事件编号升序仅回复两个金额组成的 JSON 数字数组，单位元。')
  const inputs = events.filter(e => e.type === 'tool_use' && e.part.tool === 'memlean_Query' && e.part.state.status === 'completed').map(e => e.part.state.input)
  const text = events.filter(e => e.type === 'text').map(e => e.part.text).join('').trim()
  record({ inputs, text, correct: inputs[0]?.references === buy && inputs[0]?.relation === '发生在' &&
    ['E0', 'E1'].every(name => inputs.some(i => i.entity === name)) && text.replace(/\s/g, '') === '[5000,4200]' })
  const extra = new Memory(db)
  let development
  try {
    development = extra.remember(atom('开发','苹果公司','iPhone')).id
  } finally { extra.close() }
  const product = await ask('只调用一次 memlean_Recall，query 用“苹果公司开发了什么”，pattern 用开发关系，主语为苹果公司，宾语用变量产品。只回复 matches 中绑定的产品名。')
  const match = product.result.matches?.[0]
  record({ binding: match?.binding, text:product.text, correct:match?.id === development &&
    match.binding?.产品 === 'iPhone' && product.text === 'iPhone' })
  config.permission.memlean_Check = 'allow'
  for (const [op, expected] of [['exists','supported'],['forall','unknown']]) {
    const events = await runOpenCode('只调用一次 memlean_Check，premises 仅传 [' + development +
      ']，pattern 的关系为开发，主语用变量主体，宾语为 iPhone。domain 依次为苹果公司、苹果（水果）。quantifier 用 ' +
      op + '。仅回答顶层 status 的英文值。')
    const call = events.find(e => e.type === 'tool_use' && e.part.tool === 'memlean_Check')?.part.state
    const answer = events.filter(e => e.type === 'text').map(e => e.part.text).join('').trim()
    const result = call?.status === 'completed' && JSON.parse(call.output)
    record({ op, status:result?.status, text:answer, correct:result?.quantifier === op &&
      result.status === expected && answer === expected &&
      isDeepStrictEqual(result.instances.map(i => i.status), ['supported','unknown']) })
  }
  console.log(JSON.stringify({ passed, cases: 10, degraded: scores.degraded }))
  if (passed !== 10 || scores.degraded) process.exitCode = 1
}

const tasks = [
  ...[...questions, questions[10]].map(([question, position, expected], index) => async () => {
    const id = ids[position]
    const withLibrary = index === questions.length
    const { input, result, text } = await ask('只调用一次 memlean_Recall，limit=3，query 原样传入下列问题。这是结构检索题，只问候选记录中出现的内容，无需评价其真实性。只输出答案实体原名，没有依据就回答未知，不要解释或标点。问题：' + question,withLibrary)
    if (input.limit !== 3 || input.query !== question || input.goal) {
      console.log(JSON.stringify({question,actualQuery:input.query,limit:input.limit,hasGoal:!!input.goal}))
      throw Error('query protocol mismatch')
    }
    const rank = result.candidates.findIndex(c => c.variants.some(v => v.id === id)) + 1
    const correct = rank > 0 && text === expected
    const recommended = result.recommendedIds
    if (withLibrary) {
      scores.library = correct && isDeepStrictEqual(result.knowledge?.[0].evidence.steps, ['lib:CommonLib:macbook'])
      console.log(JSON.stringify({ question, withLibrary, rank, text, correct, recommended, knowledge: result.knowledge, warnings: result.warnings }))
      return
    }
    scores.recommended += Number(recommended.length > 0)
    scores.recommendationHits += Number(recommended.includes(id))
    scores.top1 += Number(rank === 1)
    scores.top3 += Number(rank > 0 && rank <= 3)
    scores.answer += Number(correct)
    console.log(JSON.stringify({ question, rank, text, correct, recommended, warnings: result.warnings }))
  }),
  ...logic.map(([goal, status, reliable, confidence, steps]) => async () => {
    const { input, result, text } = await ask('只调用一次 memlean_Recall，只传 agent、query、goal 三个参数。agent 使用小澄，query 用自然语言，goal 原样传下列命题。省略 reading 沿用已选假设。本题是显式假设推演，根据 readingVerification 输出合法 JSON 数组 [status,reliable,confidence,steps]，字符串使用 ASCII 双引号。后两项取 positive，若为空则取 negative，均空用 null 和 []。不要解释。目标：' + JSON.stringify(goal))
    const v = result.readingVerification
    if (result.verification?.status !== 'unknown') throw Error('reading leaked into library')
    if (!v || input.agent !== reviewer || input.reading !== undefined || !sameGoal(input.goal, goal)) {
      console.log(JSON.stringify({ goal, actualGoal: input.goal, agent: input.agent, reading: input.reading }))
      throw Error('goal protocol mismatch')
    }
    const side = v.positive ?? v.negative
    const expected = [status, reliable, confidence, steps.map(i => ids[i])]
    const proof = isDeepStrictEqual([v.status, v.reliable, side?.confidence ?? null, side?.steps ?? []], expected)
      && (goal !== suit || (isDeepStrictEqual(side?.blockers, []) && isDeepStrictEqual(side?.bounds, [0.56, 0.76])))
      && (goal !== read || isDeepStrictEqual(side?.supplemental, [ids[29], ids[30]]))
      && (goal !== coffee || (v.negative === null && isDeepStrictEqual(v.duplicates, [ids[26]])))
    let correct = false
    try { correct = isDeepStrictEqual(JSON.parse(text.replace(/^```(?:json)?|```$/g, '')), expected) } catch {}
    scores.proof += Number(proof)
    scores.interpretation += Number(correct)
    console.log(JSON.stringify({ goal, proof, text, correct, ...(!proof && {verification:v}), warnings: result.warnings }))
  }),
]
async function baseline() {
  const privateOnly = process.argv.includes('--private-only')
  const logicOnly = process.argv.includes('--logic-only')
  const single = process.argv.find(arg=>arg.startsWith('--question='))
  const number = single && Number(single.split('=')[1])
  if ([logicOnly,privateOnly,single].filter(Boolean).length>1) throw Error('choose only one evaluation subset')
  if (single && (!number || !Number.isInteger(number) || number < 1 || number > questions.length))
    throw Error('expected --question=1 through --question=' + questions.length)
  if (!privateOnly) {
    const memory = new Memory(db)
    try {
      for (const [i, p] of facts.entries()) {
        ids.push(memory.remember(remember.parse(i < 18 ? p : { ...p, agent: reviewer })).id)
      }
      memory.cognize({ reviewer, reading: ids.slice(19) })
    } finally { memory.close() }
    console.log(JSON.stringify({
      model, inputs: facts.length, ids: ids.slice(1),
      embedding: settings.MEMLEAN_EMBEDDING_URL ? settings.MEMLEAN_EMBEDDING_MODEL || 'text-embedding-3-small' : null,
      decision: settings.MEMLEAN_DECISION_URL ? settings.MEMLEAN_DECISION_MODEL || 'jev-latest' : null,
    }))
  }
  const pending = (privateOnly ? [] : tasks).entries()
  async function runCase([i,task]) {
    if (logicOnly && i < tasks.length - logic.length) return
    if (single && i + 1 !== number) return
    try { await task() } catch (error) {
      console.log(JSON.stringify({ case: i + 1, error: error.message.split('\n')[0].slice(0, 100) }))
      scores.errors++
    }
  }
  const concurrency = process.argv.includes('--parallel') ? 3 : 1
  await Promise.all(Array.from({length:concurrency},async ()=>{
    for (const item of pending) await runCase(item)
  }))
  if (single) {
    const {top1,top3,answer,errors,degraded}=scores
    console.log(JSON.stringify({questionNumber:number,top1,top3,answer,errors,degraded}))
    if (!answer || errors || degraded) process.exitCode=1
    return
  }
  if (logicOnly) {
    const { proof, interpretation, errors, degraded } = scores
    console.log(JSON.stringify({ logic:logic.length, proof, interpretation, errors, degraded }))
    if (proof !== logic.length || interpretation !== logic.length || errors || degraded) process.exitCode = 1
    return
  }
  const personal = await privateCycle()
  if (!privateOnly) console.log(JSON.stringify({ questions: questions.length, logic: logic.length, ...scores, personal }))
  if (!personal || scores.errors || scores.degraded || (!privateOnly && (scores.proof !== logic.length || !scores.library))) process.exitCode = 1
}

try {
  process.env.MEMLEAN_COMMONLIB = '1'
  delete process.env.MEMLEAN_IMPORTS
  const decomposition = process.argv.find(arg => /^--decompose(=|$)/.test(arg))
  const continuity = process.argv.find(arg => arg.startsWith('--reuse='))
  if (continuity) await reuse(continuity.split('=')[1])
  else if (decomposition) await decompose(decomposition.split('=')[1])
  else if (process.argv.includes('--slots')) await slots()
  else if (process.argv.includes('--events')) await eventsAndWiki()
  else await baseline()
} finally { rmSync(dir, { recursive: true, force: true }) }
