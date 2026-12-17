import { z } from 'zod'
import { post } from './models.js'

// Providers point into the original sentence. Never accept a rewritten name,
// relation, polarity or confidence from the parser.
const index = z.int().nonnegative()
const span = z.tuple([index,index])
type Span = z.infer<typeof span>
const clause = z.object({
  subject: span.optional(), predicate: span.optional(), object: span.optional(),
  predicatePhrase: span.optional(),
  time: span.optional(), timeValue: span.optional(), modifiers: z.array(span).optional(), extra: z.array(span).optional(),
  subjectClause: z.unknown().optional(), objectClause: z.unknown().optional(), passive: z.boolean().optional(),
  coordinated: z.boolean().optional(), adjective: z.boolean().optional(),
})
const batch = z.object({ data:z.array(z.object({index, clauses:z.unknown(), partial:z.boolean().optional()})) })
type Links = {subjectClause?:number | number[]; objectClause?:number | number[]}
const endpoints = ['subject','object'] as const
const inside = ([a,b]:Span,[c,d]:Span) => a <= c && c < d && d <= b

// The provider may skip a particle between its spans. Preserve uncovered
// text locally without guessing what it modifies or which relation to use.
function gaps(chars: string[], range: Span, spans: Span[]) {
  const result: string[] = []
  let start = range[0]
  for (const [a,b] of [...spans.toSorted((x,y)=>x[0]-y[0]), [range[1],range[1]]]) {
    if (start < a) {
      const text = chars.slice(start,a).join('').replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu,'')
      if (text) result.push(text)
    }
    start = Math.max(start,b)
  }
  return result.length ? result : undefined
}

function decode(text: string, raw: unknown, partial = false) {
  const chars = Array.from(text)
  const slice = ([start,end]:Span) => {
    if (end > chars.length || start >= end) throw Error('invalid span')
    const value = chars.slice(start,end).join('').trim()
    if (!value) throw Error('empty span')
    return value
  }
  // Validate each node independently. Leave indices in the provider's coordinate
  // system until every valid clause has a position in the compacted array.
  const positions = new Map<number,number>()
  const parts = z.array(z.unknown()).max(chars.length).parse(raw).flatMap((item,i)=>{
    try {
      const node = clause.parse(item)
      const {subject,predicate,predicatePhrase,object,time,timeValue,modifiers,extra,
        subjectClause,objectClause,...flags} = node
      if (!predicate && !(subject && object)) throw Error('incomplete clause')
      if (predicatePhrase && (!predicate || !inside(predicatePhrase,predicate))) throw Error('invalid phrase')
      if (timeValue && (!time || !inside(time,timeValue))) throw Error('invalid time')
      const value = {
        ...flags, subject:subject && slice(subject), time:time && slice(time), timeValue:timeValue && slice(timeValue),
        predicatePhrase:predicatePhrase && slice(predicatePhrase), modifiers:modifiers?.map(slice),
        predicate:predicate && slice(predicate), object:object && slice(object), extra:extra?.map(slice),
      }
      const spans = [subject,predicate,predicatePhrase,object,time,...(modifiers ?? []), ...(extra ?? [])]
        .filter((s):s is Span=>s !== undefined)
      const extent:Span = spans.reduce(([a,b],[c,d])=>[Math.min(a,c),Math.max(b,d)])
      positions.set(i,positions.size)
      return [{node,value,extent,spans}]
    } catch {
      partial = true
      return []
    }
  })
  if (!parts.length && partial) throw Error('no usable clause')
  const attached = new Set<number>()
  const contexts = new Map<number,string>()
  const ranges = new Map<number,Span>()
  const syntax = parts.map(({node,value,extent,spans},i)=>{
    const links: Links = {}
    for (const side of endpoints) {
      const key = side === 'subject' ? 'subjectClause' : 'objectClause'
      const link = node[key]
      if (link === undefined) continue
      const range = node[side]
      const refs = (Array.isArray(link) ? link : [link]).map(n=>positions.get(n) ?? -1)
      // Both sides must point forward. Keep the original text of a damaged
      // endpoint, never attach just the first member of a broken quotation.
      if (!range || !refs.length || new Set(refs).size !== refs.length ||
          refs.some(j=>j<=i || attached.has(j) || !inside(range,parts[j].extent))) {
        partial = true
        continue
      }
      for (const j of refs) {
        attached.add(j)
        // A sibling's words shouldn't influence a relation choice in this clause.
        const context = refs.length === 1 ? range : parts[j].extent
        ranges.set(j,context)
        contexts.set(j,slice(context))
      }
      links[key] = refs.length === 1 ? refs[0] : refs
    }
    const context: Span = parts.length === 1 && !partial ? [0,chars.length] : ranges.get(i) ?? extent
    return {...value,...links,unassigned:gaps(chars,context,spans)}
  })
  return {syntax,contexts,warning:partial ? 'syntax_partial' : undefined}
}

export type SyntaxHint = Partial<ReturnType<typeof decode>>

// A list preserves shared scope, without deciding between conjunction,
// disjunction or a sequence of statements.
export function nestClauses(clauses: (Links & {subject?:string; object?:string})[]) {
  const nested = new Set<number>()
  const nodes: object[] = []
  const child = (i:number) => { nested.add(i); return nodes[i] }
  const expand = (ref:number | number[]) => Array.isArray(ref) ? ref.map(child) : child(ref)
  for (let i=clauses.length-1; i>=0; i--) {
    const {subjectClause,objectClause,...node} = clauses[i]
    nodes[i] = {...node,
      ...(subjectClause !== undefined && {subject:expand(subjectClause)}),
      ...(objectClause !== undefined && {object:expand(objectClause)})}
  }
  return nodes.filter((_,i)=>!nested.has(i))
}

// A faulty row cannot move another sentence's offsets onto this one.
// No default credentials are shared with this service.
export async function syntaxHints(sentences: string[]) {
  const input = [...new Set(sentences)]
  const hints = new Map<string,SyntaxHint>()
  const url = process.env.MEMLEAN_SYNTAX_URL
  if (!input.length || !url) return hints
  for (const text of input) hints.set(text,{warning:'syntax_unavailable'})
  try {
    const response = await post(url, '/v1/syntax', {
      input, model:process.env.MEMLEAN_SYNTAX_MODEL?.trim() || undefined,
    }, process.env.MEMLEAN_SYNTAX_KEY ?? '', 5000)
    const {data} = batch.parse(response)
    const seen = new Set<number>()
    for (const row of data) {
      const text = input[row.index]
      if (text === undefined) continue
      try {
        if (seen.has(row.index)) throw Error('duplicate index')
        seen.add(row.index)
        const hint = decode(text,row.clauses,row.partial)
        hints.set(text,hint.syntax.length ? hint : {warning:'syntax_empty'})
      } catch { hints.set(text,{warning:'syntax_invalid'}) }
    }
  } catch { /* Keep ordinary relation prediction available offline. */ }
  return hints
}

type Request = {
  text: string
  expectsClause?: (predicate: string, side: 'subject' | 'object') => boolean
}

// A provider may return the entire quoted text as a flat endpoint. For a
// declared proposition slot, ask once about that exact substring. All
// requests share a single additional batch. A failed pass leaves the text
// intact and never promotes a detached child to a root.
export async function clauseHints(requests: Request[]) {
  const primary = await syntaxHints(requests.map(r=>r.text).filter(Boolean))
  const pending: {index:number; parent:number; key:keyof Links; text:string}[]=[]
  const results = requests.map(({text,expectsClause},index)=>{
    const hint=primary.get(text)
    if (!hint?.syntax || hint.warning || !expectsClause) return hint
    const syntax=hint.syntax.map((node,parent)=>{
      if (!node.predicate || node.coordinated) return node
      for (const side of endpoints) {
        const key=side==='subject' ? 'subjectClause' : 'objectClause'
        const phrase=node[side]
        if (phrase && phrase!==text && node[key]===undefined && expectsClause(node.predicate,side))
          pending.push({index,parent,key,text:phrase})
      }
      return {...node}
    })
    return {...hint,syntax,contexts:new Map(hint.contexts)}
  })
  if (!pending.length) return results
  const missing=[...new Set(pending.map(r=>r.text))].filter(t=>!primary.has(t))
  const secondary=await syntaxHints(missing.slice(0,8))
  for (const {index,parent,key,text} of pending) {
    const candidate=primary.get(text) ?? secondary.get(text)
    const child=candidate?.syntax
    if (!candidate || !child?.length || candidate.warning || !child[0].subject ||
        (!child[0].object && !child[0].adjective) || nestClauses(child).length!==1) continue
    const target=results[index]!
    const base=target.syntax!.length
    target.syntax![parent][key]=base
    const shift=(id?:number|number[])=>id===undefined ? undefined :
      Array.isArray(id) ? id.map(n=>base+n) : base+id
    for (const [i,c] of child.entries()) {
      target.syntax!.push({...c,subjectClause:shift(c.subjectClause),objectClause:shift(c.objectClause)})
      target.contexts!.set(base+i,candidate.contexts?.get(i) ?? text)
    }
  }
  return results
}
