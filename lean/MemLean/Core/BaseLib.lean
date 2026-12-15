import MemLean.Core.BaseLib.Query
import MemLean.Core.BaseLib.Association
import MemLean.Belief


namespace MemLean.Core.BaseLib

/-- One directed membership can expand a category query. It is neither an
    equality nor a rule for substituting one product for another. Knowledge
    comes from the supplied premises, never from a built-in list of products. -/
def membership? (goal : Proposition) (result : Belief.Result) : Option (Entity × Entity) := do
  guard (result.reliable && result.positive.isSome)
  let .triple (.entity item) r (.entity category) _ false := goal | none
  guard ((define r).meaning == .membership)
  guard (item != category)
  return (item, category)

/-- A proposed opinion cannot narrow an interval without an independent
    premise. Reject estimates outside the established bounds. -/
def estimateConflict (p : Proposition) (result : Belief.Result) : Bool :=
  match p.score, result.positive with
  | some c, some path =>
    decide (c.val < path.bounds.lo.val ∨ path.bounds.hi.val < c.val)
  | _, _ => false

/-- Direct incompatibilities between two signed estimates or two conditional
    probabilities for the same rule. Reachable counterproofs need Belief.assess. -/
def compareInputs (p q : Proposition) : Belief.Comparison := Id.run do
  if p == q then return .duplicate
  if let some result := Belief.compareOpposite p q then return result
  let a := logical p
  let b := logical q
  if logical p.flip == b || logical q.flip == a || Belief.conflicts p q then return .conflict
  if a == b then
    if let some x := p.score then
      if let some y := q.score then
        if x != y then return .conflict
  return .compatible

def incompatible (p q : Proposition) : Bool :=
  (compareInputs p q).incompatible

structure Authority where
  issuer : String
  priority : Nat
  time : Nat

def precedes (a b : Authority) : Bool :=
  a.priority > b.priority ||
    (a.priority == b.priority && a.issuer == b.issuer && a.time > b.time)

theorem peers (a b : Authority) (level : a.priority = b.priority) (distinct : a.issuer ≠ b.issuer) :
    precedes a b = false := by
  simp [precedes, level, distinct]

/-- The host supplies authenticated issuers. Equal authority across different
    people has no temporal tie breaker. -/
def winner (rows : List Authority) : Option Nat :=
  let indexed := rows.zipIdx
  (indexed.find? fun (a, i) => indexed.all fun (b, j) => i == j || precedes a b).map Prod.snd

end MemLean.Core.BaseLib
