import MemLean.Probability
import MemLean.Search

namespace MemLean.Belief
open Probability Core.BaseLib

private abbrev Rows := Array (Formula × Option Bounds)

-- Keep incompatible reports visible. Conflicting estimates cannot be fused
-- without a model for their origins. No score at all means [0,1].
private def distribution (rows : Rows) (p : Formula) : Bounds × List Nat × List Nat := Id.run do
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

def conflicts (p q : Proposition) : Bool :=
  let exclusive := fun (x y : Proposition) =>
    match x, logical y with
    | .triple (.proposition a) r (.proposition b) _ false, .implies u v =>
      (define r).meaning == .excludes &&
        ((logical a == u && logical b == v) || (logical a == v && logical b == u))
    | _, _ => false
  exclusive p q || exclusive q p

/-- Exact replay also reports incompatible declarations, even when neither
    endpoint of an implication has been asserted. -/
def opposed (premises : List Proposition) (goal : Proposition) : Option Nat :=
  (premises.zipIdx.find? fun (p, _) => conflicts p goal).map Prod.snd

private def explain {Γ p} (premises : List Proposition) (rows : Rows) (paths : Known Γ)
    (path : Evidence Γ p) : Side := Id.run do
  let mut blockers := []
  let mut evidence := []
  let mut bounds := unknown
  let mut zero := false
  let steps := path.used.eraseDups
  for i in steps do
    let some (claim, _) := rows[i]? | continue
    let (yes, ids, issues) := distribution rows claim
    evidence := evidence ++ ids
    blockers := blockers ++ issues
    zero := zero || yes.hi.val == 0
    if let some original := premises[i]? then
      if let some clash := opposed premises original then blockers := clash :: blockers
    match claim with
    | .implies (.atom a) b =>
      let (no, extra, issues) := distribution rows (.implies (.atom a.flip) b)
      evidence := evidence ++ extra
      blockers := blockers ++ issues
      bounds := propagate bounds yes no
    | .atom _ => bounds := yes
    | _ => bounds := unknown
  for node in path.nodes do
    if let .atom literal := node then
      if let some other := paths.get? (.atom literal.flip) then
        blockers := blockers ++ other.used
  let extra := evidence.eraseDups.filter fun i => !steps.contains i
  -- Boolean support alone supplies no independence assumption.
  if !path.linear then bounds := unknown
  if steps.length == 1 && path.linear then
    if let some i := steps.head? then
      if let some (_, some b) := rows[i]? then bounds := b
  return ⟨steps, extra, bounds, blockers.eraseDups, zero⟩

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
    let prior := (estimates[i]?).join
    if prior.isSome && p.score.isSome then throw "ambiguous prior"
    pure (logical p, prior.orElse fun _ => p.score.map point)
  let target := logical goal
  let opposite := logical goal.flip
  let paths := search (rows.map Prod.fst) [target, opposite]
  let positive := (paths.get? target).map (explain premises rows.toArray paths)
  let negative := (paths.get? opposite).map (explain premises rows.toArray paths)
  if negative.isNone && positive.isSome then
    if let some i := opposed premises goal then
      return ⟨positive, some ⟨[i], [], unknown, [i], false⟩⟩
  return ⟨positive, negative⟩

end MemLean.Belief
