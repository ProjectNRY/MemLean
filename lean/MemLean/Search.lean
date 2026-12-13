import MemLean.Core
import Std.Data.DHashMap
import Std.Data.HashSet

namespace MemLean

/-- The selected indices suffice even if all other premises are discarded. -/
structure Evidence (Γ : List Proposition) (p : Proposition) where
  used : Std.HashSet Nat
  derive : ∀ Δ : List Proposition,
    (∀ i ∈ used, ∀ q, Γ[i]? = some q → q ∈ Δ) → Derivable Δ p

namespace Evidence

variable {Γ : List Proposition} {p q r : Proposition}

theorem proof (e : Evidence Γ p) : Derivable Γ p :=
  e.derive Γ fun _ _ _ h => List.mem_of_getElem? h

private def premise {i : Nat} (h : Γ[i]? = some p) : Evidence Γ p :=
  ⟨{i}, fun _ keep => .premise (keep i (by simp) p h)⟩

private def map (e : Evidence Γ p)
    (rule : ∀ {Δ}, Derivable Δ p → Derivable Δ q) : Evidence Γ q :=
  ⟨e.used, fun Δ keep => rule (e.derive Δ keep)⟩

private def combine (a : Evidence Γ p) (b : Evidence Γ q)
    (rule : ∀ {Δ}, Derivable Δ p → Derivable Δ q → Derivable Δ r) : Evidence Γ r :=
  ⟨a.used ∪ b.used, fun Δ keep => rule
    (a.derive Δ fun i h => keep i (Std.HashSet.mem_union_of_left h))
    (b.derive Δ fun i h => keep i (Std.HashSet.mem_union_of_right h))⟩

end Evidence

private abbrev Known (Γ : List Proposition) :=
  Std.DHashMap Proposition (Evidence Γ)

private def step {Γ : List Proposition} (known : Known Γ) (node : Proposition) :
    Known Γ := Id.run do
  match node with
  | .conj p q =>
    if let some both := known.get? (.conj p q) then
      let next := known.insertIfNew p (both.map Derivable.andLeft)
      return next.insertIfNew q (both.map Derivable.andRight)
    if let some left := known.get? p then
      if let some right := known.get? q then
        return known.insert (.conj p q) (left.combine right Derivable.andIntro)
  | .disj p q =>
    if known.contains node then return known
    if let some left := known.get? p then
      return known.insert (.disj p q) (left.map Derivable.orLeft)
    if let some right := known.get? q then
      return known.insert (.disj p q) (right.map Derivable.orRight)
  | .implies p q =>
    if known.contains q then return known
    if let some rule := known.get? (.implies p q) then
      if let some input := known.get? p then
        return known.insert q (rule.combine input Derivable.modusPonens)
  | .atom .. | .neg .. => pure ()
  return known

-- Only these connectives can introduce or eliminate a formula. In particular
-- a quoted implication in an atom cannot fire, even with a matching input.
private def connectives (acc : List Proposition) (p : Proposition) : List Proposition :=
  match p with
  | .conj a b | .disj a b | .implies a b =>
    connectives (connectives (p :: acc) a) b
  | .neg .. | .atom .. => acc

structure Answer (Γ : List Proposition) (goal : Proposition) where
  positive : Option (Evidence Γ goal)
  negative : Option (Evidence Γ (.neg goal))

/-- Search the finite subformula closure. Each binary node can contribute
    at most two new entries, and no step replaces an existing proof. -/
def check (Γ : List Proposition) (goal : Proposition) : Answer Γ goal := Id.run do
  let mut known : Known Γ := ∅
  for entry in Γ.zipIdx.attach do
    let h := List.mem_zipIdx_iff_getElem?.mp entry.property
    known := known.insertIfNew entry.val.1 (.premise h)
  let nodes := (goal :: Γ).foldl connectives []
  for _ in [:2 * nodes.length + 1] do
    let before := known.size
    known := nodes.foldl step known
    if known.size == before then break
  return ⟨known.get? goal, known.get? (.neg goal)⟩

end MemLean
