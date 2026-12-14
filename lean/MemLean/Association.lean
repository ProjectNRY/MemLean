import MemLean.Search
import MemLean.Structure

namespace MemLean.Lib

/-- An ordinary ordered relation between two quoted propositions. -/
def association (p q : Proposition) (score : Option Confidence := none) : Proposition :=
  Relation.apply ⟨"关联"⟩ [.inr p, .inr q] score

private structure View where
  reviewer : Option Entity
  left : Proposition
  right : Proposition
  opposed : Bool

private def direct? : Proposition → Option View
  | .atom ⟨"关联"⟩ (.proposition p (.proposition q .nil)) _ =>
    some ⟨none, p, q, false⟩
  | _ => none

private def scoped? : Proposition → Option View
  | .atom r (.entity e (.proposition p .nil)) _ => do
    guard (Scope.expressesBelief r)
    match p with
    | .neg q => return { ← direct? q with reviewer := some e, opposed := true }
    | _ => return { ← direct? p with reviewer := some e }
  | p => direct? p

private def view? : Proposition → Option View
  | .neg p => do return { ← scoped? p with opposed := true }
  | p => scoped? p

/-- Conservative retrieval policy. A denial of an attitude and an attitude
    towards a negation both block promotion, without identifying the two.
    Scores stay part of the proof goal, but do not override a dissent. -/
def retrievalEvidence? {Γ : List Proposition} {goal : Proposition}
    (result : Answer Γ goal) : Option (Evidence Γ goal) := do
  let v ← view? goal
  guard (!v.opposed && result.negative.isNone)
  for p in Γ do
    if let some other := view? p then
      guard (!(other.opposed && other.reviewer == v.reviewer &&
          other.left == v.left && other.right == v.right))
  result.positive

end MemLean.Lib
