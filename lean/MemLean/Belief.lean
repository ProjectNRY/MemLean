import MemLean.Probability
import Std.Data.DHashMap

namespace MemLean.Belief
open Probability

/-- Proofs and runtime search share the same projection. Preserve quotes. -/
private def literal : Proposition → Proposition
  | .atom r a _ => .atom r a none
  | .neg (.atom r a _) => .neg (.atom r a none)
  | p => p

def logical : Proposition → Proposition
  | .implies a b => .implies (literal a) (literal b)
  | p => literal p

private def score : Proposition → Except String (Option Confidence)
  | .atom _ _ c | .neg (.atom _ _ c) => pure c
  | _ => throw "expected a signed atom"

private def opposite : Proposition → Proposition
  | .neg p => p
  | p => .neg p

-- The score on a rule describes P(consequent | antecedent). References in
-- either endpoint do not assert the endpoint independently.
private def prepare (p : Proposition) : Except String (Proposition × Option Confidence) := do
  let c ← match p with
    | .implies a b => do
      let _ ← score a
      score b
    | _ => score p
  return (logical p, c)

/-- A replay certificate over normalized premises. Only the listed indices
    are needed for structural support. Every path has distinct signed nodes. -/
private structure Path (Γ : List Proposition) (p : Proposition) where
  steps : List Nat
  nodes : List Proposition
  simple : nodes.Nodup
  derive : ∀ Δ : List Proposition,
    (∀ i ∈ steps, ∀ q, Γ[i]? = some q → q ∈ Δ) → Derivable Δ p

private def source {Γ : List Proposition} {p} {i : Nat} (h : Γ[i]? = some p) : Path Γ p :=
  ⟨[i], [p], by simp, fun _ keep => .premise (keep i (by simp) p h)⟩

private def extend {Γ : List Proposition} {a b} {i : Nat} (path : Path Γ a)
    (h : Γ[i]? = some (.implies a b)) (fresh : b ∉ path.nodes) : Path Γ b :=
  ⟨path.steps ++ [i], b :: path.nodes, List.nodup_cons.mpr ⟨fresh, path.simple⟩,
    fun Δ keep => .modusPonens (.premise (keep i (by simp) _ h))
      (path.derive Δ fun j hj => keep j (List.mem_append_left _ hj))⟩

private abbrev Paths (Γ : List Proposition) := Std.DHashMap Proposition (Path Γ)

-- Prefer short, reproducible proofs. Never select a claim by maximizing its
-- probability, or count repeating a rule as fresh evidence.
private def search (Γ : List Proposition) : Paths Γ := Id.run do
  let mut paths : Paths Γ := ∅
  let rows := Γ.zipIdx.attach
  for row in rows do
    if let .implies .. := row.val.1 then continue
    paths := paths.insertIfNew row.val.1 (source (List.mem_zipIdx_iff_getElem?.mp row.property))
  for _ in [:Γ.length] do
    let mut changed := false
    for row in rows do
      match hnode : row.val.1 with
      | .implies a b =>
        let some input := paths.get? a | continue
        if fresh : b ∉ input.nodes then
          have h := List.mem_zipIdx_iff_getElem?.mp row.property
          let path := extend input (b := b) (i := row.val.2) (by rw [hnode] at h; exact h) fresh
          if let some old := paths.get? b then
            if old.steps.length < path.steps.length ||
                (old.steps.length == path.steps.length && old.steps ≤ path.steps) then continue
          paths := paths.insert b path
          changed := true
      | _ => continue
    unless changed do break
  return paths

private abbrev Rows := Array (Proposition × Option Bounds)

-- Keep incompatible reports visible. Conflicting estimates cannot be fused
-- without a model for their origins. No score at all means [0,1].
private def distribution (rows : Rows) (p : Proposition) : Bounds × List Nat × List Nat := Id.run do
  let mut values := []
  let mut ids := []
  for ((q, c), i) in rows.zipIdx do
    if q != p then continue
    if let some x := c then
      unless values.any (fun b : Bounds => b.lo == x.lo && b.hi == x.hi) do
        values := x :: values
        ids := i :: ids
  match values with
  | [] => return (unknown, [], [])
  | [x] => return (x, ids, [])
  | _ => return (unknown, ids, ids)

structure Side where
  steps : List Nat
  supplemental : List Nat
  bounds : Bounds
  blockers : List Nat
  zero : Bool

private def explain {Γ p} (rows : Rows) (paths : Paths Γ) (path : Path Γ p) : Side := Id.run do
  let mut blockers := []
  let mut evidence := []
  let mut bounds := unknown
  let mut zero := false
  for i in path.steps do
    let some (claim, _) := rows[i]? | continue
    let (yes, ids, conflicts) := distribution rows claim
    evidence := evidence ++ ids
    blockers := blockers ++ conflicts
    zero := zero || yes.hi.val == 0
    match claim with
    | .implies a b =>
      let (no, extra, issues) := distribution rows (.implies (opposite a) b)
      evidence := evidence ++ extra
      blockers := blockers ++ issues
      bounds := propagate bounds yes no
    | _ => bounds := yes
  for node in path.nodes do
    if let some other := paths.get? (opposite node) then
      blockers := blockers ++ other.steps
  let extra := evidence.eraseDups.filter fun i => !path.steps.contains i
  return ⟨path.steps, extra, bounds, blockers.eraseDups, zero⟩

structure Result where
  positive : Option Side
  negative : Option Side

def Result.reliable (r : Result) : Bool :=
  match r.positive, r.negative with
  | some s, none | none, some s => s.blockers.isEmpty && !s.zero
  | _, _ => false

/-- Imported estimates stay intervals. The proof search still sees a single
    premise and cannot turn its internal evidence into new independent facts. -/
def assess (premises : List Proposition) (goal : Proposition)
    (priors : List (Option Bounds) := []) : Except String Result := do
  if premises.length > 128 then throw "belief check exceeds 128 premises"
  if !priors.isEmpty && priors.length != premises.length then throw "invalid prior count"
  let estimates := priors.toArray
  let rows ← premises.zipIdx.mapM fun (p, i) => do
    let (q, c) ← prepare p
    let prior := (estimates[i]?).join
    if prior.isSome && c.isSome then throw "ambiguous prior"
    pure (q, prior.orElse fun _ => c.map point)
  let _ ← score goal
  let target := literal goal
  let paths := search (rows.map Prod.fst)
  return ⟨(paths.get? target).map (explain rows.toArray paths),
          (paths.get? (opposite target)).map (explain rows.toArray paths)⟩

end MemLean.Belief
