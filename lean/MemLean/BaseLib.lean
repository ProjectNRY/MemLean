import MemLean.Belief
import MemLean.Structure

namespace MemLean.BaseLib

/-- One directed membership can expand a category query. It is neither an
    equality nor a rule for substituting one product for another. Knowledge
    comes from the supplied premises, never from a built-in list of products. -/
def membership? (goal : Proposition) (result : Belief.Result) : Option (Entity × Entity) := do
  guard (result.reliable && result.positive.isSome)
  let .atom ⟨"属于类别"⟩ (.entity item (.entity category .nil)) _ := goal | none
  guard (item != category)
  return (item, category)

/-- Reporting a statement supplies no attitude, even when the reader is the speaker. -/
theorem quotation (reader speaker : Entity) (p : Proposition) (c : Option Confidence) :
    Scope.readOne reader (.atom ⟨"曾说过"⟩ (.entity speaker (.proposition p .nil)) c) = none := by
  simp [Scope.readOne, Scope.expressesBelief]

-- Removing a score here never removes a qualifier inside an argument.
private def amount : Proposition → Option Confidence
  | .atom _ _ c | .neg (.atom _ _ c) => c
  | .implies _ b => amount b
  | _ => none

/-- A proposed opinion cannot narrow an interval without an independent
    premise. Reject estimates outside the established bounds. -/
def estimateConflict (p : Proposition) (result : Belief.Result) : Bool :=
  match amount p, result.positive with
  | some c, some path =>
    decide (c.val < path.bounds.lo.val ∨ path.bounds.hi.val < c.val)
  | _, _ => false

/-- Direct incompatibilities between two signed estimates or two conditional
    probabilities for the same rule. Reachable counterproofs need Belief.assess. -/
def incompatible (p q : Proposition) : Bool :=
  let a := Belief.logical p
  let b := Belief.logical q
  if a == .neg b || b == .neg a then true
  else if a != b then false
  else match amount p, amount q with
    | some x, some y => x != y
    | _, _ => false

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

end MemLean.BaseLib
