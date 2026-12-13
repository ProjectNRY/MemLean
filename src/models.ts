import { z } from 'zod'

const embeddingUrl = process.env.MEMLEAN_EMBEDDING_URL
const decisionUrl = process.env.MEMLEAN_DECISION_URL

async function post(base: string | undefined, path: string, body: object) {
  if (!base) throw new Error(`缺少 ${path} 的模型地址，请检查 .env`)
  const key = process.env.MEMLEAN_MODEL_KEY
  const response = await fetch(new URL(path, base), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: {
      'Content-Type': 'application/json',
      ...(key ? { Authorization: 'Bearer ' + key } : {}),
    },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`${path} HTTP ${response.status}`)
  }
  return response.json()
}

const embeddings = z.object({
  data: z.array(z.object({
    index: z.int().nonnegative(),
    embedding: z.array(z.number()).length(4096),
  })),
})

export async function embed(input: string[]): Promise<Float32Array[]> {
  const result = await post(embeddingUrl, '/v1/embeddings', {
    model: 'Qwen3-Embedding-8B', input, encoding_format: 'float',
  })
  const rows = embeddings.parse(result).data.sort((a, b) => a.index - b.index)
  if (rows.length !== input.length || rows.some((row, i) => row.index !== i)) {
    throw new Error('向量与输入不对应')
  }
  return rows.map(({ embedding }) => {
    const norm = Math.hypot(...embedding)
    if (!norm || !Number.isFinite(norm)) throw new Error('无效的向量')
    return Float32Array.from(embedding, value => value / norm)
  })
}

const completion = z.object({
  completion_probabilities: z.tuple([z.object({
    top_probs: z.array(z.object({ token: z.string(), prob: z.number().min(0).max(1) })),
  })]),
})

// Chinese Decision 2B, hmm-zh-v1. Only the relative probabilities of candidate
// letters matter. An identical bias keeps all of them in llama-server's top N.
export async function choose(query: string, candidates: string[]): Promise<number | null> {
  const choices = [...candidates, '没有任何候选能回答这个问题']
  const letters = 'ABCDEFGHI'.slice(0, choices.length).split('')
  const options = choices.map((text, i) => `${letters[i]}: ${i + 1} — ${text}`)
  const prompt = [
    '<|im_start|>user',
    '待判断的上下文：', query.replaceAll('<|', '＜|'), '',
    '问题：', '检索记忆。请找出最相关的一条记录。若多条符合，优先选与原问题用词相同、关系最直接的一条。完全无关时才选最后一项。', '',
    '候选项：', ...options.map(text => text.replaceAll('<|', '＜|')),
    '只返回候选项对应的字母。<|im_end|>',
    '<|im_start|>assistant', '<think>', '', '</think>', '', '',
  ].join('\n')
  const result = await post(decisionUrl, '/completion', {
    prompt, cache_prompt: false, n_predict: 1, n_probs: letters.length,
    samplers: ['temperature'], temperature: 1.074872374534607, post_sampling_probs: true,
    logit_bias: letters.map(letter => [letter, 50]),
  })
  const scores = completion.parse(result).completion_probabilities[0].top_probs
  if (!letters.every(letter => scores.some(row => row.token === letter))) {
    throw new Error('缺少候选字母的概率')
  }
  // Withhold a recommendation when the other choices together are as likely.
  const optionsOnly = scores.filter(row => letters.includes(row.token))
  const total = optionsOnly.reduce((sum, row) => sum + row.prob, 0)
  const best = optionsOnly.find(row => row.prob > total / 2)
  if (!best) return null
  const index = letters.indexOf(best.token)
  return index === candidates.length ? null : index
}
