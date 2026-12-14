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
const db = join(dir, 'eval.sqlite')
const library = fileURLToPath(new URL('../knowledge/example.json', import.meta.url))
// Pass the file path to the MCP child. Never copy credentials into OpenCode's
// config, command-line arguments or evaluation output.
const envFile = fileURLToPath(new URL('../.env', import.meta.url))
const configFile = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {}
const model = process.env.MEMLEAN_EVAL_MODEL || configFile.MEMLEAN_EVAL_MODEL || 'bmb/deepseek-v4.1-flash'
const useEnv = !process.argv.includes('--lexical') && existsSync(envFile)
const settings = useEnv ? configFile : {}
const envArgs = useEnv ? ['--env-file=' + envFile] : []
const mcpEnv = path => ({
  MEMLEAN_DB: path, MEMLEAN_BASELIB: '', MEMLEAN_IMPORTS: '',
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
// The tool accepts an omitted polarity and an explicit false identically,
// including inside a quotation. Preserve every other field and every true.
const canonicalGoal = goal => JSON.parse(JSON.stringify(goal, (key, v) =>
  key === 'negated' && v === false ? undefined : v))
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
  { ...card, confidence: 0.8 }, { ...enter, when: card, confidence: 0.9 }, { ...read, when: enter, confidence: 0.5 },
  { ...x, when: y }, { ...y, when: x }, atom('认为', '小白', like),
  { ...coffee, confidence: 0.8 }, { ...coffee, negated: true, confidence: 0.2 },
  { ...suit, when: coffee, confidence: 0.7 }, { ...closed, negated: true, confidence: 0.6 },
  { ...enter, when: { ...card, negated: true }, confidence: 0.1 },
  { ...read, when: { ...enter, negated: true }, confidence: 0.2 },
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
  [coffee, 'conflict', false, 0.8, [25]],
  [suit, 'supported', false, null, [25, 27]],
  [closed, 'refuted', true, 0.6, [28]],
  [opinion, 'supported', true, 0.35, [31]],
]

async function runOpenCode(instruction) {
  const run = promisify(execFile)(process.env.OPENCODE_BIN || 'opencode',
    ['run', '--pure', '--model', model, '--format', 'json', instruction], {
      cwd: dir, timeout: 100000, maxBuffer: 2 ** 22,
      env: { ...process.env, OPENCODE_CONFIG_CONTENT: JSON.stringify(config) },
    })
  run.child.stdin.end()
  const { stdout } = await run.catch(error => {
    throw Error(`OpenCode failed (code=${error.code}, signal=${error.signal}, killed=${error.killed})`)
  })
  return stdout.trim().split('\n').filter(Boolean).map(s => JSON.parse(s))
}

async function ask(instruction) {
  const events = await runOpenCode(instruction)
  const calls = events.filter(e => e.type === 'tool_use' && e.part.tool === 'memlean_Recall')
  const call = calls[0]?.part.state
  if (calls.length !== 1 || call.status !== 'completed') throw Error('expected exactly one successful Recall')
  const text = events.filter(e => e.type === 'text').map(e => e.part.text).join('').trim()
  const result = JSON.parse(call.output)
  if (result.warnings?.some(w => w.endsWith('_unavailable') || (settings.MEMLEAN_EMBEDDING_URL && w === 'lexical_only'))) {
    scores.degraded++
  }
  return { input: call.input, result, text }
}

// Two further sessions, using an independent DB. The second session must
// recover the first session's belief and replay its sources in a new proof.
async function privateCycle() {
  const path = join(dir, 'private.sqlite')
  const memory = new Memory(path)
  const readings = [19, 20, 21, 29, 30].map(i =>
    memory.remember(remember.parse({ ...facts[i - 1], agent: reviewer })).id)
  for (const opinion of readings) memory.authorize({ reviewer, opinion, issuer: 'fixture', priority: 1, time: opinion })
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
    memory.remember({ entity: '苹果公司', wiki: '生产移动设备的厂商。MacBook 属于苹果笔记本。' })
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
    [{ ref: buy }, 'unknown'], [atom('属于类别', 'MacBook', '苹果笔记本'), 'unknown']]) {
    const { input, result, text } = await ask('只调用一次 memlean_Recall，agent 用小澄，query 用“Alice 买电脑和苹果笔记本”，goal 传 ' +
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
    config.mcp.memlean.environment.MEMLEAN_BASELIB = withLibrary ? library : ''
    const { input, result, text } = await ask('只调用一次 memlean_Recall，limit=3，query 原样传入下列问题。这是结构检索题，只问候选记录中出现的内容，无需评价其真实性。只输出答案实体原名，没有依据就回答未知，不要解释或标点。问题：' + question)
    if (input.limit !== 3 || input.query !== question || input.goal) throw Error('query protocol mismatch')
    const rank = result.candidates.findIndex(c => c.variants.some(v => v.id === id)) + 1
    const correct = rank > 0 && text === expected
    const recommended = result.recommendedIds
    if (withLibrary) {
      scores.library = correct && isDeepStrictEqual(result.knowledge?.[0].evidence.steps, ['lib:devices-v1:macbook'])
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
    config.mcp.memlean.environment.MEMLEAN_BASELIB = ''
    const { input, result, text } = await ask('只调用一次 memlean_Recall，agent 使用小澄，query 用自然语言，goal 传下列命题。本题是显式假设推演，根据 readingVerification 输出 JSON 数组 [status,reliable,confidence,steps]。后两项取 positive，若为空则取 negative，均空用 null 和 []。不要解释。目标：' + JSON.stringify(goal))
    const v = result.readingVerification
    if (result.verification?.status !== 'unknown') throw Error('reading leaked into library')
    if (!v || !sameGoal(input.goal, goal)) throw Error('goal protocol mismatch')
    const side = v.positive ?? v.negative
    const expected = [status, reliable, confidence, steps.map(i => ids[i])]
    const proof = isDeepStrictEqual([v.status, v.reliable, side?.confidence ?? null, side?.steps ?? []], expected)
      && (goal !== suit || (isDeepStrictEqual(side?.blockers, [ids[26]]) && isDeepStrictEqual(side?.bounds, [0.56, 0.76])))
      && (goal !== read || isDeepStrictEqual(side?.supplemental, [ids[29], ids[30]]))
      && (goal !== coffee || isDeepStrictEqual(v.negative?.steps, [ids[26]]))
    let correct = false
    try { correct = isDeepStrictEqual(JSON.parse(text.replace(/^```(?:json)?|```$/g, '')), expected) } catch {}
    scores.proof += Number(proof)
    scores.interpretation += Number(correct)
    console.log(JSON.stringify({ goal, proof, text, correct, warnings: result.warnings }))
  }),
]
async function baseline() {
  const privateOnly = process.argv.includes('--private-only')
  const logicOnly = process.argv.includes('--logic-only')
  if (logicOnly && privateOnly) throw Error('choose only one evaluation subset')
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
  for (const [i, task] of (privateOnly ? [] : tasks).entries()) {
    if (logicOnly && i < tasks.length - logic.length) continue
    try { await task() } catch (error) {
      console.log(JSON.stringify({ case: i + 1, error: error.message.split('\n')[0].slice(0, 100) }))
      scores.errors++
    }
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
  delete process.env.MEMLEAN_BASELIB
  delete process.env.MEMLEAN_IMPORTS
  if (process.argv.includes('--events')) await eventsAndWiki()
  else await baseline()
} finally { rmSync(dir, { recursive: true, force: true }) }
