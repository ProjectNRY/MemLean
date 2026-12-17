import MemLean.Core.BaseLib.Query
import MemLean.Core.BaseLib.Association
import MemLean.Core.BaseLib.Library

namespace MemLean.Core.BaseLib

/-- The foundational vocabulary is available without selecting common beliefs. -/
def library : Library where
  owner := ⟨"BaseLib"⟩
  declaredEntities := [Event.category, Original.category] ++ Temporal.values
  declaredRelations := vocabulary.map fun row => ⟨row.name⟩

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
  match result.positive with
  | some path => decide (p.score.val < path.bounds.lo.val ∨ path.bounds.hi.val < p.score.val)
  | none => false

/-- Direct incompatibilities between two signed estimates or two conditional
    probabilities for the same rule. Reachable counterproofs need Belief.assess. -/
def compareInputs (p q : Proposition) : Belief.Comparison := Id.run do
  if p == q then return .duplicate
  if let some result := Belief.compareOpposite p q then return result
  let a := logical p
  let b := logical q
  if logical p.flip == b || logical q.flip == a || Belief.conflicts p q then return .conflict
  if a == b && p.score != q.score then return .conflict
  return .compatible

/-- An imported proof may constrain an estimate to an interval. The unit
    score on its target must never substitute for the evidence of that proof. -/
def comparePrior (p q : Proposition) (b : Probability.Bounds) : Belief.Comparison := Id.run do
  if b.value?.isSome then return compareInputs p (q.withScore b.lo)
  let inside := fun x : Rat => decide (b.lo.val ≤ x ∧ x ≤ b.hi.val)
  if logical p == logical q then
    return if inside p.score.val then .compatible else .conflict
  if let some kind := Belief.compareOpposite p q then
    if kind == .opposite then return kind
    return if inside (1 - p.score.val) then .compatible else .probabilityConflict
  return compareInputs p q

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
