import MemLean.Core.Logic
import Std.Data.DHashMap
import Std.Data.HashSet

namespace MemLean

/-- Premises are available at round zero. Each round may use only the
    previous snapshot, so independent branches advance in parallel. -/
def inferenceLimit : Nat := 256

/-- Only trusted constructor names and source positions reach the renderer. -/
inductive Recipe where
  | source (i : Nat)
  | unary (name : String) (child : Recipe)
  | binary (name : String) (left right : Recipe)

def Recipe.render : Recipe → String
  | .source i => "#" ++ toString i
  | .unary name child => "(." ++ name ++ " " ++ child.render ++ ")"
  | .binary name a b => "(." ++ name ++ " " ++ a.render ++ " " ++ b.render ++ ")"

def Recipe.depth : Recipe → Nat
  | .source _ => 0
  | .unary _ a => a.depth + 1
  | .binary _ a b => max a.depth b.depth + 1

/-- The selected indices suffice even if all other premises are discarded. -/
structure Evidence (Γ : List Formula) (p : Formula) where
  used : List Nat
  nodes : List Formula
  linear : Bool
  recipe : Recipe
  length : Nat
  inferenceSteps : Nat
  depth_eq : recipe.depth = inferenceSteps
  derive : ∀ Δ : List Formula,
    (∀ i ∈ used, ∀ q, Γ[i]? = some q → q ∈ Δ) → Derivable Δ p

namespace Evidence

variable {Γ : List Formula} {p q r : Formula}

theorem proof (e : Evidence Γ p) : Derivable Γ p :=
  e.derive Γ fun _ _ _ h => List.mem_of_getElem? h

private def premise {i : Nat} (h : Γ[i]? = some p) : Evidence Γ p :=
  ⟨[i], [p], true, .source i, 1, 0, rfl, fun _ keep => .premise (keep i (by simp) p h)⟩

private def map (e : Evidence Γ p) (name : String)
    (rule : ∀ {Δ}, Derivable Δ p → Derivable Δ q) : Evidence Γ q :=
  ⟨e.used, q :: e.nodes, false, .unary name e.recipe, e.length + 1,
    e.inferenceSteps + 1, by simp [Recipe.depth, e.depth_eq], fun Δ keep => rule (e.derive Δ keep)⟩

-- Applying one more input rule only adds one node to the existing proof.
-- Avoid rechecking every pair in the accumulated path on every round.
private def mergeNodes (xs ys : List Formula) : List Formula :=
  match ys with
  | [y] => if xs.contains y then xs else xs ++ [y]
  | _ => (xs ++ ys).eraseDups

private def combine (a : Evidence Γ p) (b : Evidence Γ q) (mp : Bool)
    (rule : ∀ {Δ}, Derivable Δ p → Derivable Δ q → Derivable Δ r) : Evidence Γ r :=
  ⟨(a.used ++ b.used).eraseDups, r :: mergeNodes a.nodes b.nodes, mp && a.linear && b.linear,
    (if mp then .binary "modusPonens" b.recipe a.recipe else .binary "andIntro" a.recipe b.recipe),
    a.length + b.length + 1, max a.inferenceSteps b.inferenceSteps + 1,
    by cases mp <;> simp [Recipe.depth, a.depth_eq, b.depth_eq, Nat.max_comm], fun Δ keep => rule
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

-- At the boundary, inspect open dependencies without constructing any
-- further proofs. A long unrelated chain must not invalidate a short proof.
private def dependencies (f : Formula) : List (Formula × List Formula) :=
  match f with
  | .conj a b => [(a, [f]), (b, [f]), (f, [a, b])]
  | .disj a b => [(f, [a]), (f, [b])]
  | .implies a b => [(b, [a, f])]
  | .atom _ => []

private def unfinished {Γ} (known : Known Γ) (nodes goals : List Formula) : Bool := Id.run do
  let mut needed : Std.HashSet Formula := ∅
  for goal in goals do
    if let some proof := known.get? goal then
      -- Belief.explain checks counterevidence even for intermediate literals.
      for node in proof.nodes do
        if let .atom p := node then
          unless known.contains (.atom p.flip) do needed := needed.insert (.atom p.flip)
    else needed := needed.insert goal
  let edges := nodes.flatMap dependencies
  for _ in [:edges.length + 1] do
    let before := needed.size
    for (output, inputs) in edges do
      unless needed.contains output do continue
      if inputs.all known.contains then return true
      for input in inputs do
        unless known.contains input do needed := needed.insert input
    if needed.size == before then break
  return false

/-- A cycle cannot bootstrap evidence. None means the limit interrupted
    verification of a goal or its counterevidence. An empty, complete map
    instead means that no evidence was found. -/
def search (Γ : List Formula) (goals : List Formula)
    (avoid : List Formula := []) : Option (Known Γ) := Id.run do
  let mut known : Known Γ := ∅
  for entry in Γ.zipIdx.attach do
    let h := List.mem_zipIdx_iff_getElem?.mp entry.property
    unless avoid.contains entry.val.1 do
      known := known.insertIfNew entry.val.1 (Evidence.premise h)
  let nodes := ((Γ ++ goals).foldl connectives []).reverse.eraseDups
  for _ in [:inferenceLimit] do
    let before := known.size
    let prev := known
    known := nodes.foldl (step prev) known
    for node in avoid do known := known.erase node
    if known.size == before then return some known
  if unfinished known nodes goals then return none
  return some known

end MemLean
