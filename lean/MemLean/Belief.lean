import MemLean.Core.BaseLib.Qualification

namespace MemLean.Belief
open Probability Core.BaseLib

private structure Row where
  formula : Formula
  bounds : Bounds
  origin : Option Nat := none
  otherInput : Option Formula := none

private abbrev Rows := Array Row

inductive Comparison where
  | compatible | duplicate | opposite | probabilityConflict | conflict
  deriving DecidableEq

def Comparison.incompatible : Comparison → Bool
  | .compatible | .duplicate => false
  | _ => true

/-- The caller has matched the two ordered endpoints. A score on an implication
    is a conditional probability, not an estimate of the truth of the rule. -/
def oppositeScores (r : Relation) (p q : Confidence) : Comparison :=
  match (define r).meaning with
  | .implies | .requires | .equivalent | .excludes | .conjunction | .disjunction => .opposite
  | _ => if complementary p q then .duplicate else .probabilityConflict

def compareOpposite (p q : Proposition) : Option Comparison := do
  guard (p.flip.withScore Confidence.one == q.withScore Confidence.one)
  let .triple _ r _ _ _ := p
  return oppositeScores r p.score q.score

-- Keep incompatible reports visible. Conflicting estimates cannot be fused
-- without a model for their origins. Only a missing branch has no input estimate.
private def distribution (rows : Rows) (p : Formula) : Bounds × List Nat × List Nat := Id.run do
  let mut values := []
  let mut ids := []
  for (row, i) in rows.zipIdx do
    if row.formula != p then continue
    let x := row.bounds
    unless values.any (fun b : Bounds => b.lo == x.lo && b.hi == x.hi) do
      values := x :: values
      ids := i :: ids
  match values with
  | [] => return (unknown, [], [])
  | [x] => return (x, ids, [])
  | _ => return (unknown, ids, ids)

structure Side where
  steps : List Nat
  inferenceSteps : Nat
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

private def summarize {Γ p} (premises : List Proposition) (rows : Rows)
    (path : Evidence Γ p) : Side := Id.run do
  let mut blockers := []
  let mut evidence := []
  let mut bounds := unknown
  let mut zero := false
  let steps := path.used.eraseDups
  for i in steps do
    let some row := rows[i]? | continue
    let claim := row.formula
    let (yes, ids, issues) := distribution rows claim
    evidence := evidence ++ ids
    blockers := blockers ++ issues
    zero := zero || yes.hi.val == 0
    if let some original := premises[i]? then
      if let some clash := opposed premises original then blockers := clash :: blockers
    match claim with
    | .implies (.atom a) b =>
      let (no, extra, issues) := distribution rows (.implies (row.otherInput.getD (.atom a.flip)) b)
      evidence := evidence ++ extra
      blockers := blockers ++ issues
      bounds := propagate bounds yes no
    | .atom _ => bounds := yes
    | _ => bounds := unknown
  let extra := evidence.eraseDups.filter fun i => !steps.contains i
  -- Boolean support alone supplies no independence assumption.
  if !path.linear then bounds := unknown
  if steps.length == 1 && path.linear && blockers.isEmpty then
    if let some i := steps.head? then
      if let some row := rows[i]? then bounds := row.bounds
  return ⟨steps, path.inferenceSteps, extra, bounds, blockers.eraseDups, zero⟩

-- A coincident interval or competing estimates
-- cannot establish that two paths encode the same probability.
private def sameEstimate (a b : Side) : Bool :=
  a.blockers.isEmpty && b.blockers.isEmpty &&
  a.bounds.value?.isSome && b.bounds.value?.isSome &&
  complementary a.bounds.lo b.bounds.lo

private def explain {Γ p} (premises : List Proposition) (rows : Rows) (paths : Known Γ)
    (path : Evidence Γ p) : Side × List Formula := Id.run do
  let side := summarize premises rows path
  let mut blockers := side.blockers
  let mut contested := []
  let counter := fun (node opposite : Formula) => Id.run do
    let some other := paths.get? opposite | return []
    if let .atom _ := node then
      if let some own := paths.get? node then
        if sameEstimate (summarize premises rows own) (summarize premises rows other) then
          return []
    return other.used
  for node in path.nodes do
    if let .atom literal := node then
      let ids := counter node (.atom literal.flip)
      if !ids.isEmpty then
        blockers := blockers ++ ids
        contested := node :: contested
  -- A local rule or fact can be challenged at its original scope. A denial
  -- of the rule is distinct from a denial of either endpoint.
  for i in side.steps ++ side.supplemental do
    let some row := rows[i]? | continue
    if (row.bounds.hi.val == 0 && side.steps.contains i) || side.blockers.contains i then
      contested := row.formula :: contested
    let some input := premises[row.origin.getD i]? | continue
    let original := logical input
    if let .atom _ := row.formula then
      if row.origin.isNone && !side.supplemental.contains i then continue
    let ids := counter original (logical input.flip)
    if !ids.isEmpty then
      blockers := blockers ++ ids
      contested := row.formula :: contested
  return ({ side with blockers := blockers.eraseDups }, contested)

structure Result where
  positive : Option Side
  negative : Option Side
  duplicates : List Nat := []
  incomplete : Bool := false

def Result.reliable (r : Result) : Bool :=
  !r.incomplete && match r.positive, r.negative with
  | some s, none | none, some s => s.blockers.isEmpty && !s.zero
  | _, _ => false

-- Search again without contested or zero-weight dependencies. Keep the original
-- counterevidence when judging each replacement. In particular, a competing
-- proof of the goal itself can never be hidden by this retry.
private def choosePath {Γ p} (premises : List Proposition) (rows : Rows)
    (paths : Known Γ) (first : Evidence Γ p) : Option Side := Id.run do
  let (original, disputed) := explain premises rows paths first
  if disputed.isEmpty then return some original
  if let .atom a := p then
    if paths.contains (.atom a.flip) then return some original
  let mut contested := disputed
  let mut avoid := []
  for _ in [:inferenceLimit] do
    let before := avoid.length
    for node in contested do
      unless node == p || avoid.contains node do avoid := node :: avoid
    if before == avoid.length then return some original
    let some retry := search Γ [p] avoid | return none
    let some proof := retry.get? p | return some original
    let (side, next) := explain premises rows paths proof
    if side.blockers.isEmpty && !side.zero then return some side
    contested := next
  return none

/-- Imported estimates stay intervals. The proof search still sees a single
    premise and cannot turn its internal evidence into new independent facts. -/
private def assessExpanded (premises : List Proposition) (goal : Proposition)
    (rows : List Row) : Except String Result := do
  let target := logical goal
  let opposite := logical goal.flip
  let some paths := search (rows.map (·.formula)) [target, opposite]
    | return { positive := none, negative := none, incomplete := true }
  let result := fun {p} (proof : Evidence _ p) => choosePath premises rows.toArray paths proof
  let positive := (paths.get? target).bind result
  let negative := (paths.get? opposite).bind result
  if (paths.contains target && positive.isNone) || (paths.contains opposite && negative.isNone) then
    return { positive := none, negative := none, incomplete := true }
  -- Keep the proof in the requested direction. Its complementary report
  -- remains addressable but supplies no additional probability or blocker.
  if let .atom _ := target then
    if let .atom _ := opposite then
      if let some a := positive then
        if let some b := negative then
          if sameEstimate a b then return { positive, negative := none, duplicates := b.steps }
  if negative.isNone && positive.isSome then
    if let some i := opposed premises goal then
      return { positive, negative := some ⟨[i], 0, [], unknown, [i], false⟩ }
  return { positive, negative }

private def Side.restore (f : List Nat → List Nat) (s : Side) : Side :=
  { s with steps := f s.steps, blockers := f s.blockers, supplemental := f s.supplemental }

/-- Scope instances are local to this question. Recover original source
    positions before a certificate or an explanation leaves Lean. -/
def assess (premises : List Proposition) (goal : Proposition)
    (priors : List (Option Bounds) := []) : Except String Result := do
  let n := premises.length
  if !priors.isEmpty && priors.length != n then throw "invalid prior count"
  let ranges := priors.toArray
  let rows := premises.zipIdx.map fun (p, i) =>
    { formula := logical p, bounds := (ranges[i]?).join.getD (point p.score) : Row }
  let extra := Qualification.instances premises goal
  if extra.isEmpty then return ← assessExpanded premises goal rows
  let localRows := extra.map fun e =>
    let inherited := e.source.bind fun i => (ranges[i]?).join
    let bounds := if e.ambiguousScore then unknown else inherited.getD (point e.statement.score)
    { formula := logical e.statement, bounds, origin := e.source,
      otherInput := e.otherInput.map logical : Row }
  let result ← assessExpanded (premises ++ extra.map (·.statement)) goal (rows ++ localRows)
  let restore := Qualification.originalIds n extra.toArray
  return { result with
    positive := result.positive.map (Side.restore restore)
    negative := result.negative.map (Side.restore restore), duplicates := restore result.duplicates }

end MemLean.Belief
