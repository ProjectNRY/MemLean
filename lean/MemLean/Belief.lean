import MemLean.Core.BaseLib.Qualification
import MemLean.Core.Distribution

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
  probabilityConflict : Bool := false
  distribution : Option Distribution.Result := none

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
  return ⟨steps, path.inferenceSteps, extra, bounds, blockers.eraseDups, zero, false, none⟩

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

-- Numerical constraints supplement a proof. They cannot produce the proof,
-- authorize a new premise or move an estimate between two qualifications.
private structure Estimate where
  bounds : Bounds
  ids : List Nat

private def established {Γ} (ps : List Proposition) (rows : Rows) (paths : Known Γ)
    (p : Proposition) (avoid : Option Proposition := none) : Option Estimate := do
  let proof ← paths.get? (.atom p)
  guard (proof.linear && proof.inferenceSteps < inferenceLimit)
  if let some x := avoid then guard (!proof.nodes.contains (.atom x))
  let side := (explain ps rows paths proof).1
  guard (side.blockers.isEmpty && !side.zero)
  let ids := side.steps ++ side.supplemental
  guard (ids.all fun i => rows[i]?.any (·.origin.isNone))
  return ⟨side.bounds, ids⟩

private structure Conditional where
  yes : Bounds
  no : Bounds
  ids : List Nat

private def conditional {Γ} (ps : List Proposition) (rows : Rows) (paths : Known Γ)
    (a b : Proposition) : Option Conditional := do
  let (yes, ys, ybad) := distribution rows (.implies (.atom a) (.atom b))
  let (no, ns, nbad) := distribution rows (.implies (.atom a.flip) (.atom b))
  -- Zero cannot justify a positive proof. It still constrains a proof
  -- supplied by a different route, as does the complementary branch.
  guard (!ys.isEmpty && ybad.isEmpty && nbad.isEmpty)
  for i in ys ++ ns do
    let row ← rows[i]?
    let p ← ps[i]?
    guard (row.origin.isNone && !paths.contains (logical p.flip) && (opposed ps p).isNone)
  return ⟨yes, no, ys ++ ns⟩

-- Compute the usable partitions once per parent, not once per pair of
-- parents. Index by the conditioning event, never by the path's position.
private abbrev Partitions := Std.HashMap Proposition (Estimate × Conditional)

private def partitions {Γ} (ps : List Proposition) (rows : Rows) (paths : Known Γ)
    (b : Proposition) (avoid : Option Proposition) : Partitions := Id.run do
  let mut byRoot : Partitions := ∅
  for row in rows do
    let .implies (.atom a) (.atom target) := row.formula | continue
    unless target == b && a != b && !byRoot.contains a && paths.contains (.atom a) do continue
    let some rule := conditional ps rows paths a b | continue
    let some root := established ps rows paths a avoid | continue
    byRoot := byRoot.insert a (root, rule)
  return byRoot

private def pairBounds (b c : Proposition) (x y : Estimate)
    (left right : Partitions) (conj : Bool) :
    Except (List Nat) Estimate := do
  let combine := if conj then joint else either
  let mut range := if b == c then x.bounds else combine x.bounds y.bounds
  let mut ids := x.ids ++ y.ids
  if b.flip == c then return ⟨point (if conj then complement Confidence.one else Confidence.one), ids⟩
  if b != c then
    for (a, root, ab) in left do
      let some (_, ac) := right[a]? | continue
      let split := propagate root.bounds (combine ab.yes ac.yes) (combine ab.no ac.no)
      ids := ids ++ root.ids ++ ab.ids ++ ac.ids
      let some narrowed := range.meet split | throw ids
      range := narrowed
  return ⟨range, ids.eraseDups⟩

private def Side.constrain (side : Side) (ids : List Nat) (bounds : Option Bounds) : Side :=
  let extra := (side.supplemental ++ ids).eraseDups.filter fun i => !side.steps.contains i
  match bounds with
  | some b => { side with bounds := b, supplemental := extra, zero := side.zero || b.hi.val == 0 }
  | none => { side with
      bounds := unknown, supplemental := extra
      blockers := (side.steps ++ extra).eraseDups, probabilityConflict := true }

private structure Route where
  input : Proposition
  marginal : Estimate
  rule : Conditional
  partitions : Partitions

-- A second incoming implication constrains the same marginal, even when the
-- original witness is already reliable. Exclude returns through the goal.
private def refineAtom {Γ} (ps : List Proposition) (rows : Rows) (paths : Known Γ)
    (d : Proposition) (parents : List Proposition) (side : Side) : Side := Id.run do
  if parents.length < 2 then return side
  let mut routes : List Route := []
  let mut range := side.bounds
  let mut sources := []
  for x in parents do
    let some marginal := established ps rows paths x (some d) | continue
    let some rule := conditional ps rows paths x d | continue
    let implied := propagate marginal.bounds rule.yes rule.no
    sources := (marginal.ids ++ rule.ids) ++ sources
    let some narrowed := range.meet implied | return side.constrain sources none
    range := narrowed
    let parts := partitions ps rows paths x (some d)
    for other in routes do
      match pairBounds x other.input marginal other.marginal parts other.partitions true with
      | .error ids => return side.constrain (ids ++ sources) none
      | .ok pair =>
        if incompatibleOverlap pair.bounds marginal.bounds other.marginal.bounds rule.yes other.rule.yes then
          return side.constrain (pair.ids ++ sources) none
    routes := ⟨x, marginal, rule, parts⟩ :: routes
  return side.constrain sources (some range)

private def refinePair {Γ} (ps : List Proposition) (rows : Rows) (paths : Known Γ)
    (goal : Formula) (side : Side) (avoid : Option Proposition := none) : Side := Id.run do
  match goal with
  | .conj (.atom b) (.atom c) | .disj (.atom b) (.atom c) =>
    if (Qualification.split? b).isSome || (Qualification.split? c).isSome then return side
    let some x := established ps rows paths b avoid | return side
    let some y := established ps rows paths c avoid | return side
    let left := partitions ps rows paths b avoid
    let right := partitions ps rows paths c avoid
    match pairBounds b c x y left right (goal == .conj (.atom b) (.atom c)) with
    | .error ids => return side.constrain ids none
    | .ok result => return side.constrain result.ids (side.bounds.meet result.bounds)
  | _ => return side

private def refine {Γ} (ps : List Proposition) (rows : Rows) (paths : Known Γ)
    (goal : Formula) (side : Side) : Side := Id.run do
  if !side.blockers.isEmpty || side.zero || side.inferenceSteps == 0 then return side
  if side.steps.any (fun i => rows[i]?.any (·.origin.isSome)) then return side
  let mut incoming : Std.HashMap Proposition (List Proposition) := ∅
  for row in rows do
    let .implies (.atom x) (.atom target) := row.formula | continue
    unless x != target && paths.contains (.atom x) do continue
    let xs := incoming.getD target []
    unless xs.contains x do incoming := incoming.insert target (x :: xs)
  -- Follow the existing proof order. A disputed intermediate invalidates
  -- the whole path, even if the next conditional maps every input to a point.
  let mut updated : Std.HashMap Proposition Bounds := ∅
  let mut current := side
  for i in side.steps do
    let some row := rows[i]? | continue
    let .implies input (.atom d) := row.formula | continue
    if (Qualification.split? d).isSome then continue
    let parents := incoming.getD d []
    let mut step := { current with bounds := unknown }
    match input with
    | .atom x =>
      if let some b := updated[x]? then
        let some rule := conditional ps rows paths x d | continue
        step := step.constrain rule.ids (some (propagate b rule.yes rule.no))
      else if parents.length < 2 then continue
    | .conj .. | .disj .. =>
      step := refinePair ps rows paths input step (some d)
      if step.probabilityConflict then return step
      step := { step with bounds := propagate step.bounds row.bounds unknown }
    | _ => continue
    step := refineAtom ps rows paths d parents step
    if step.probabilityConflict then return step
    updated := updated.insert d step.bounds
    current := { current with supplemental := step.supplemental }
  if let .atom d := goal then
    if let some b := updated[d]? then return current.constrain [] (current.bounds.meet b)
  return refinePair ps rows paths goal current

-- LP extrema may have repeating decimal expansions. Interchange uses
-- decimal priors, so round outwards and retain the exact fractions too.
private def enclose (x : Rat) (upper : Bool) : Option Confidence := do
  let d := x.den
  let q := if (10^d.log2 : Nat) % d == 0 then x else
    let scale : Rat := 1000000000000000
    let n := if upper then (x * scale).ceil else (x * scale).floor
    (n : Rat) / scale
  if h : 0 ≤ q ∧ q ≤ 1 then return ⟨q,h⟩
  none

private def admissible (f : Formula) : Bool :=
  match f with
  | .implies a b => Distribution.event a && Distribution.event b
  | _ => Distribution.event f

-- Select a local distribution only after structural proof search. Variables
-- are anchored by the witness and the previously checked supporting paths.
-- Do not import new variables by traversing the whole connected component.
private def optimizeSide {Γ} (ps : List Proposition) (rows : Rows) (paths : Known Γ)
    (goal : Formula) (side : Side) : StateM Distribution.Budget Side := do
  if side.zero || side.inferenceSteps == 0 || !side.blockers.isEmpty ||
      !Distribution.event goal then return side
  let mut ids := side.steps ++ side.supplemental
  let mut joint := match goal with | .atom _ => false | _ => true
  let target := (Distribution.atoms goal).eraseDups
  if joint then
    if target.length > Distribution.maxAtoms then return {side with distribution := some .budget}
    -- Disjunction introduction may use just one branch. Look for separate
    -- support for the other marginals without assuming the queried terms.
    let covered := ids.flatMap fun i =>
      (rows[i]?.map (fun row => Distribution.atoms row.formula)).getD []
    for p in target do
      if covered.contains p then continue
      let some proof := established ps rows paths p <|> established ps rows paths p.flip
        | return side
      ids := ids ++ proof.ids
  let mut parents : Std.HashMap Proposition Proposition := ∅
  let mut vars : Array Proposition := #[]
  for i in ids.eraseDups do
    let some row := rows[i]? | return side
    if row.origin.isSome || !admissible row.formula then return side
    match row.formula with
    | .implies (.atom a) (.atom b) =>
      let key := Distribution.unsigned a
      if let some old := parents[b]? then
        if old != key then joint := true
      parents := parents.insert b key
    | .implies .. | .conj .. | .disj .. => joint := true
    | _ => pure ()
    for p in Distribution.atoms row.formula do
      if (Qualification.split? p).isSome then return side
      if vars.size ≤ Distribution.maxAtoms && !vars.contains p then
        vars := vars.push p
  unless joint do return side
  if vars.size > Distribution.maxAtoms then return {side with distribution := some .budget}
  unless target.all vars.contains do return side
  let mut constraints := []
  -- Include the other constraints on these same atoms, even those not
  -- required for the shortest proof. In particular include zero branches.
  for i in [:rows.size] do
    let some row := rows[i]? | continue
    if row.origin.isSome || !admissible row.formula then continue
    if !(Distribution.atoms row.formula).all vars.contains then continue
    constraints := (i,row.formula,row.bounds) :: constraints
  let selected := constraints.reverse
  let report ← Distribution.optimizeSelected vars selected goal
  let tagged := {side with distribution := some report.result}
  match report.result with
  | .budget => return tagged
  | .infeasible =>
    -- Keep the structural witness, but do not flag unrelated branches
    -- for repair when just one component rules out a joint distribution.
    return {tagged.constrain report.blockers none with blockers := report.blockers}
  | .optimal lo hi =>
    let some l := enclose lo false | return {side with distribution := some .budget}
    let some h := enclose hi true | return {side with distribution := some .budget}
    return tagged.constrain (selected.map Prod.fst) (side.bounds.meet ⟨l,h⟩)

/-- Imported estimates stay intervals. The proof search still sees a single
    premise and cannot turn its internal evidence into new independent facts. -/
private def assessExpanded (premises : List Proposition) (goal : Proposition)
    (rows : List Row) : Except String Result := do
  let target := logical goal
  let opposite := logical goal.flip
  let some paths := search (rows.map (·.formula)) [target, opposite]
    | return { positive := none, negative := none, incomplete := true }
  let indexed := rows.toArray
  let result := fun p => show StateM Distribution.Budget (Option Side) from do
    let some proof := paths.get? p | return none
    let some side := choosePath premises indexed paths proof | return none
    return some (← optimizeSide premises indexed paths p (refine premises indexed paths p side))
  let (positive, budget) := (result target).run {}
  let negative := (result opposite).run' budget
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
      return { positive, negative := some ⟨[i], 0, [], unknown, [i], false, false, none⟩ }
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
