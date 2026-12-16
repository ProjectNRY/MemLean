import { apply, definition, relation, validate, type Entity, type Proposition } from './index.js'

export type Parameter = 'Entity' | 'Proposition'
type Endpoint<S extends Parameter> = S extends 'Entity' ? Entity : Proposition

/** Optional local refinement for an application-defined binary relation.
 * Built-in sorts and inference rules are fixed by Core.BaseLib. */
export function defineRelation<L extends Parameter, R extends Parameter>(id: string, signature: readonly [L, R]) {
  const predicate = relation(id)
  const [left, right] = signature
  if (signature.length !== 2 || ![left, right].every(k => k === 'Entity' || k === 'Proposition'))
    throw TypeError('需要主语和宾语的类型')
  validate(id, left, right)
  return Object.freeze({
    id: predicate.id, signature: Object.freeze([left, right] as const), meaning: definition(id).meaning,
    apply(args: readonly [Endpoint<L>, Endpoint<R>], confidence?: number) {
      if (args.length !== 2 || args.some((a,i) => (a.kind === 'Entity' ? 'Entity' : 'Proposition') !== (i ? right : left)))
        throw TypeError(id + ' 需要 (' + left + ', ' + right + ')')
      return apply(predicate, args, confidence)
    },
  })
}
