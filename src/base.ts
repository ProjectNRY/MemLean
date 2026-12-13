import { apply, relation, type Argument, type Entity, type Proposition } from './index.js'

export type Parameter = 'Entity' | 'Proposition'
type Arguments<S extends readonly Parameter[]> = {
  [K in keyof S]: S[K] extends 'Entity' ? Entity : S[K] extends 'Proposition' ? Proposition : Argument
}

/** A signature checks the ordered arguments of an application. It adds no inference rules. */
export function defineRelation<const S extends readonly Parameter[]>(id: string, signature: S) {
  const predicate = relation(id)
  const parameters = Object.freeze([...signature])
  if (parameters.some(p => p !== 'Entity' && p !== 'Proposition')) {
    throw new TypeError('Expected Entity or Proposition in the signature')
  }
  return Object.freeze({
    id,
    signature: parameters,
    apply(args: Arguments<S>, confidence?: number) {
      const actual = args.map(arg => arg.kind === 'Entity' ? 'Entity' : 'Proposition')
      if (args.length !== parameters.length || parameters.some((expected, i) => expected !== actual[i])) {
        throw new TypeError(`${id} 需要参数 (${parameters.join(', ')})`)
      }
      return apply(predicate, args, confidence)
    },
  })
}
