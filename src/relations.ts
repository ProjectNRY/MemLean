import { definition, vocabulary, type Declaration, type Definition, type Slot } from './index.js'

type Library = { relations: string[]; declarations: Declaration[] }
export type Predicate = Definition & Partial<Pick<Declaration,'suggestions'|'related'>> & {
  source: 'BaseLib' | 'CommonLib' | 'PrivateLib' | 'local'
}

// One view per owner. Private aliases must never enter the global BaseLib cache.
export class Relations {
  private readonly names = new Map<string, Predicate>()
  private readonly spellings = new Map<string, Predicate>()

  constructor(common?: Library, personal?: Library) {
    for (const d of vocabulary()) this.add({ ...d, source:'BaseLib' })
    for (const [lib, source] of [[common,'CommonLib'],[personal,'PrivateLib']] as const) {
      if (!lib) continue
      for (const d of lib.declarations) this.add({ ...d, source })
      for (const name of lib.relations) {
        if (!this.spellings.has(name)) this.add({ ...definition(name), source })
      }
    }
  }

  private add(d: Predicate) {
    for (const word of [d.id, ...d.aliases]) {
      if (this.spellings.has(word)) throw Error('关系名称或别名冲突 ' + word)
      this.spellings.set(word,d)
    }
    this.names.set(d.id,d)
  }

  get(id: string): Predicate {
    return this.spellings.get(id) ?? { ...definition(id), source:'local' }
  }

  all() { return new Map(this.names) }

  validate(id: string, left: Slot, right: Slot) {
    const d = this.get(id)
    if (!accepts(d,left,right)) throw TypeError(id + ' 需要 (' + d.subject + ', ' + d.object + ')')
    return d.id
  }
}

export function accepts(d: Definition, left: Slot, right: Slot) {
  return (d.subject === 'Either' || d.subject === left) && (d.object === 'Either' || d.object === right)
}

export function information(d: Predicate) {
  return {
    relation:d.id, source:d.source, args:[d.subject,d.object], aliases:[...d.aliases],
    ...(d.qualifier && {qualifier:d.qualifier}),
    ...(d.suggestedValues && {suggestedValues:[...d.suggestedValues]}),
    ...(d.objectCategory && { objectCategory:d.objectCategory }),
    ...(d.gloss && { usage:d.gloss }),
    ...(d.suggestions?.length && { suggestions:structuredClone(d.suggestions) }),
    ...(d.related?.length && { related:[...d.related] }),
  }
}
