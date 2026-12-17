import MemLean.Core.Distribution.Tree
import MemLean.Core.Logic

namespace MemLean.Probability.Distribution

/-- Cap the selected graph before decomposition, not the number of rows in
    any memory library. Dense enumeration is separately limited per bag. -/
def maxAtoms : Nat := 32

-- Only the outer sign belongs to the sampled event. Quoted terms retain
-- their complete identity, including any signs and scores inside them.
def unsigned (p : Proposition) : Proposition :=
  match p with | .triple _ _ _ _ neg => if neg then p.flip else p

def atoms : Formula → List Proposition
  | .atom p => [unsigned p]
  | .conj a b | .disj a b | .implies a b => atoms a ++ atoms b

def event : Formula → Bool
  | .atom _ => true
  | .conj a b | .disj a b => event a && event b
  | .implies .. => false

private def literal (vars : Array Proposition) (p : Proposition) : Event :=
  let atom := unsigned p
  let i := vars.idxOf atom
  let neg := p != atom
  ⟨1 <<< i, fun w => w.testBit i != neg⟩

private def combine (andOp : Bool) (a b : Event) : Event :=
  ⟨a.scope ||| b.scope, if andOp then fun w => a.holds w && b.holds w
    else fun w => a.holds w || b.holds w⟩

private def compileEvent (vars : Array Proposition) : Formula → Event
  | .atom p => literal vars p
  | .conj a b => combine true (compileEvent vars a) (compileEvent vars b)
  | .disj a b => combine false (compileEvent vars a) (compileEvent vars b)
  | .implies .. => ⟨0, fun _ => false⟩ -- excluded by event

-- A wide query should not itself turn a sparse chain into a clique.
-- Repeated subformulas share a gate. Its truth table gives a unique
-- extension for every assignment of the original atoms.
private structure Circuit where
  outputs : List (Formula × Event) := []
  gates : List Event := []

private def compileGates (vars : Array Proposition) (f : Formula) :
    StateT Circuit Option Event := do
  match f with
  | .atom p => return literal vars p
  | .implies .. => failure
  | .conj a b | .disj a b =>
    if let some out := (← get).outputs.lookup f then return out
    let andOp := match f with | .conj .. => true | _ => false
    let inputs := combine andOp (← compileGates vars a) (← compileGates vars b)
    let state ← get
    -- Bound the elimination graph separately from the input atom count.
    guard (state.gates.length < 64)
    let i := vars.size + state.gates.length
    let out : Event := ⟨1 <<< i, fun w => w.testBit i⟩
    let gate : Event := ⟨inputs.scope ||| out.scope, fun w => out.holds w == inputs.holds w⟩
    set (⟨(f, out) :: state.outputs, gate :: state.gates⟩ : Circuit)
    return out

private def constraint (vars : Array Proposition) (id : Nat) (f : Formula) (r : Bounds) :
    Option Constraint := do
  guard ((atoms f).all vars.contains)
  match f with
  | .implies a b =>
    guard (event a && event b)
    return ⟨compileEvent vars a, compileEvent vars b, r, id⟩
  | _ =>
    guard (event f)
    return ⟨⟨0, fun _ => true⟩, compileEvent vars f, r, id⟩

-- Scopes accumulated so far are pairwise disjoint. Merge *all* those
-- hit by this row, including when it joins two previously separate paths.
private def components (scopes : List Nat) : List Nat :=
  scopes.foldl (fun groups s =>
    let (linked, rest) := groups.partition (fun t => t &&& s != 0)
    linked.foldl (· ||| ·) s :: rest) []

private def operands (andOp : Bool) : Formula → List Formula
  | .conj a b => if andOp then operands true a ++ operands true b else [.conj a b]
  | .disj a b => if andOp then [.disj a b] else operands false a ++ operands false b
  | f => [f]

structure Report where
  result : Result
  blockers : List Nat := []

private def report (rows : List Constraint) (result : Result) : Report :=
  match result with
  | .infeasible => ⟨result, rows.map (·.source)⟩
  | _ => { result }

private def solve (vars : Array Proposition) (rows : List Constraint) (scope : Nat)
    (goal : Formula) : StateM Budget Report := do
  let target := compileEvent vars goal
  -- One literal needs only an intersection in the requested polarity.
  if (bits scope).length == 1 && target.holds 0 != target.holds scope &&
      rows.all (fun r => r.givenEvent.scope == 0 && r.outcome.holds 0 != r.outcome.holds scope) then
    let mut bounds := unknown
    for r in rows do
      let score := if r.outcome.holds 0 == target.holds 0 then r.bounds else r.bounds.flip
      let some next := bounds.meet score | return report rows .infeasible
      bounds := next
    return report rows (.optimal bounds.lo.val bounds.hi.val)
  if directFits scope rows.length then
    return report rows (← solveBlock rows target [] true)
  if (bits target.scope).length ≤ 2 || rows.any (fun r => covers r.scope target.scope) then
    return report rows (← solveBlock rows target [] false)
  let some (root, circuit) := (compileGates vars goal).run {} | return report rows .budget
  return report rows (← solveBlock rows root circuit.gates false)

private def asBounds (lo hi : Rat) : Option Bounds :=
  if h : 0 ≤ lo ∧ lo ≤ hi ∧ hi ≤ 1 then
    some ⟨⟨lo, by grind⟩, ⟨hi, by grind⟩⟩
  else none

-- Split only across complete operands of the same connective. For example,
-- (A ∨ B) ∧ (A ∨ C) must keep both occurrences of A in one block. An
-- independent operand can itself be split again at its own connective.
private def decompose (vars : Array Proposition) (fuel : Nat) (rows : List Constraint)
    (goal : Formula) : StateM Budget Report := do
  let fuel + 1 := fuel | return { result := .budget }
  let andOp := match goal with | .disj .. => false | _ => true
  let terms := (operands andOp goal).eraseDups.map fun f => (f, (compileEvent vars f).scope)
  let groups := components (rows.map (·.scope) ++ terms.map Prod.snd)
  if let [scope] := groups then return ← solve vars rows scope goal
  let mut range := none
  let mut missing := false
  -- Check smaller blocks first so a cheap contradiction is not hidden
  -- by an expensive block. Never combine partial optima as an exact answer.
  for group in groups.mergeSort (fun s t => (bits s).length ≤ (bits t).length) do
    let part := rows.filter fun r => covers group r.scope
    let fs := (terms.filter fun t => covers group t.2).map Prod.fst
    let sub ← match fs with
      | [] => do -- Evidence outside the question still has to be feasible.
        let some p := vars[group.log2]? | return { result := .budget }
        solve vars part group (.atom p)
      | f :: rest =>
        decompose vars fuel part (rest.foldl (if andOp then Formula.conj else Formula.disj) f)
    match sub.result with
    | .budget => missing := true
    | .infeasible => return sub
    | .optimal lo hi =>
      if fs.isEmpty then continue
      let some b := asBounds lo hi | return { result := .budget }
      range := some (match range with
        | none => b
        | some a => if andOp then joint a b else either a b)
  let some b := range | return { result := .budget }
  if missing then return { result := .budget }
  return { result := .optimal b.lo.val b.hi.val }

/-- Given a structural proof, optimize only over the selected constraints.
    Preserve original premise positions for a conflicting component. -/
def optimizeSelected (vars : Array Proposition) (rows : List (Nat × Formula × Bounds))
    (target : Formula) : StateM Budget Report := do
  if vars.size > maxAtoms || !event target || !(atoms target).all vars.contains then
    return { result := .budget }
  let some prepared := rows.mapM (fun (i, f, b) => constraint vars i f b)
    | return { result := .budget }
  return ← decompose vars vars.size prepared target

def optimize (vars : Array Proposition) (rows : List (Formula × Bounds)) (target : Formula) :
    Result :=
  let inputs := rows.zipIdx.map fun (row, i) => (i, row)
  ((optimizeSelected vars inputs target).run' {}).result

end MemLean.Probability.Distribution
