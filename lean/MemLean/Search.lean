import MemLean.Core.BaseLib.Logic
import Std.Data.DHashMap

namespace MemLean
open Core.BaseLib

/-- Only trusted constructor names and source positions reach the renderer. -/
inductive Recipe where
  | source (i : Nat)
  | unary (name : String) (child : Recipe)
  | binary (name : String) (left right : Recipe)

def Recipe.render : Recipe → String
  | .source i => "#" ++ toString i
  | .unary name child => "(." ++ name ++ " " ++ child.render ++ ")"
  | .binary name a b => "(." ++ name ++ " " ++ a.render ++ " " ++ b.render ++ ")"

/-- The selected indices suffice even if all other premises are discarded. -/
structure Evidence (Γ : List Formula) (p : Formula) where
  used : List Nat
  nodes : List Formula
  linear : Bool
  recipe : Recipe
  length : Nat
  derive : ∀ Δ : List Formula,
    (∀ i ∈ used, ∀ q, Γ[i]? = some q → q ∈ Δ) → Derivable Δ p

namespace Evidence

variable {Γ : List Formula} {p q r : Formula}

theorem proof (e : Evidence Γ p) : Derivable Γ p :=
  e.derive Γ fun _ _ _ h => List.mem_of_getElem? h

private def premise {i : Nat} (h : Γ[i]? = some p) : Evidence Γ p :=
  ⟨[i], [p], true, .source i, 1, fun _ keep => .premise (keep i (by simp) p h)⟩

private def map (e : Evidence Γ p) (name : String)
    (rule : ∀ {Δ}, Derivable Δ p → Derivable Δ q) : Evidence Γ q :=
  ⟨e.used, q :: e.nodes, false, .unary name e.recipe, e.length + 1, fun Δ keep => rule (e.derive Δ keep)⟩

private def combine (a : Evidence Γ p) (b : Evidence Γ q) (mp : Bool)
    (rule : ∀ {Δ}, Derivable Δ p → Derivable Δ q → Derivable Δ r) : Evidence Γ r :=
  ⟨(a.used ++ b.used).eraseDups, r :: (a.nodes ++ b.nodes).eraseDups, mp && a.linear && b.linear,
    (if mp then .binary "modusPonens" b.recipe a.recipe else .binary "andIntro" a.recipe b.recipe),
    a.length + b.length + 1, fun Δ keep => rule
    (a.derive Δ fun i h => keep i (List.mem_eraseDups.mpr (List.mem_append_left _ h)))
    (b.derive Δ fun i h => keep i (List.mem_eraseDups.mpr (List.mem_append_right _ h)))⟩

end Evidence

abbrev Known (Γ : List Formula) :=
  Std.DHashMap Formula (Evidence Γ)

private def step {Γ : List Formula} (known next : Known Γ) (node : Formula) :
    Known Γ := Id.run do
  match node with
  | .conj p q =>
    if let some both := known.get? (.conj p q) then
      let next := next.insertIfNew p (both.map "andLeft" Derivable.andLeft)
      return next.insertIfNew q (both.map "andRight" Derivable.andRight)
    if let some left := known.get? p then
      if let some right := known.get? q then
        return next.insertIfNew (.conj p q) (left.combine right false Derivable.andIntro)
  | .disj p q =>
    if known.contains node then return next
    if let some left := known.get? p then
      return next.insertIfNew (.disj p q) (left.map "orLeft" Derivable.orLeft)
    if let some right := known.get? q then
      return next.insertIfNew (.disj p q) (right.map "orRight" Derivable.orRight)
  | .implies p q =>
    if known.contains q then return next
    if let some rule := known.get? (.implies p q) then
      if let some input := known.get? p then
        return next.insertIfNew q (input.combine rule true (fun x y => .modusPonens y x))
  | .atom .. => pure ()
  return next

-- Only these connectives can introduce or eliminate a formula. In particular
-- a quoted implication in an atom cannot fire, even with a matching input.
private def connectives (acc : List Formula) (p : Formula) : List Formula :=
  match p with
  | .conj a b | .disj a b | .implies a b =>
    connectives (connectives (p :: acc) a) b
  | .atom .. => acc

/-- Evidence is built from earlier entries only. A cycle has no initial
    premise with which to create an entry. Quoted triples have no children
    in the proof search. -/
def search (Γ : List Formula) (goals : List Formula) : Known Γ := Id.run do
  let mut known : Known Γ := ∅
  for entry in Γ.zipIdx.attach do
    let h := List.mem_zipIdx_iff_getElem?.mp entry.property
    known := known.insertIfNew entry.val.1 (Evidence.premise h)
  let nodes := ((Γ ++ goals).foldl connectives []).reverse.eraseDups
  for _ in [:2 * nodes.length + 1] do
    let before := known.size
    let prev := known
    known := nodes.foldl (step prev) known
    if known.size == before then break
  return known

end MemLean
