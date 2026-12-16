import MemLean.Core.BaseLib.Relations


namespace MemLean.Core.BaseLib

private structure View where
  reviewer : Option Entity
  left : Proposition
  right : Proposition
  opposed : Bool

private def direct? : Proposition → Option View
  | .triple (.proposition p) r (.proposition q) _ n => do
    guard ((define r).meaning == .association)
    return ⟨none, p, q, n⟩
  | _ => none

private def view? : Proposition → Option View
  | .triple (.entity e) r (.proposition p) _ n => do
    let meaning := (define r).meaning
    guard (meaning == .agrees || meaning == .opposes)
    let v ← direct? p
    return { v with reviewer := some e, opposed := n || (v.opposed != (meaning == .opposes)) }
  | p => direct? p

def promotable (premises : List Proposition) (goal : Proposition) : Bool := Id.run do
  let some v := view? goal | return false
  if v.opposed then return false
  for p in premises do
    if let some other := view? p then
      if other.opposed && other.reviewer == v.reviewer &&
          other.left == v.left && other.right == v.right then return false
  return true

end MemLean.Core.BaseLib
