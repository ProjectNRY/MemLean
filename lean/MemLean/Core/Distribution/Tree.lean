import MemLean.Core.Distribution.Linear

namespace MemLean.Probability.Distribution

/- Masks use the original atom indices throughout, even in a small bag.
   Enumerating a bag visits its own bits only. Auxiliary Boolean gates
   are local to a query and never become premises. -/
def bits (s : Nat) : List Nat :=
  ((List.range (s.log2 + 1)).filter s.testBit).map fun i => 1 <<< i

def covers (s t : Nat) : Bool := s &&& t == t

structure Event where
  scope : Nat
  holds : Nat → Bool

structure Constraint where
  givenEvent : Event
  outcome : Event
  bounds : Bounds
  source : Nat

def Constraint.scope (r : Constraint) := r.givenEvent.scope ||| r.outcome.scope

def maxBagAtoms : Nat := 10

def directFits (scope rows : Nat) : Bool :=
  let n := (bits scope).length
  n ≤ maxBagAtoms && cells (2^n) (2*rows + 1) ≤ 32768

-- Minimum degree elimination including fill edges. Removing a vertex
-- replaces all incident scopes by a clique on its remaining neighbors.
-- Keep just maximal bags. No later bag can contain an eliminated bit.
private def eliminateScopes (scopes : List Nat) : Option (List Nat) := do
  let mut active := scopes
  let mut pending := bits (scopes.foldl (· ||| ·) 0)
  let mut maximal := []
  for _ in [:pending.length] do
    let mut best := 0
    let mut bag := 0
    let mut width := maxBagAtoms + 1
    for v in pending do
      let neighbors := active.foldl (fun s t => if t &&& v != 0 then s ||| t else s) v
      let count := (bits neighbors).length
      if count < width then
        best := v
        bag := neighbors
        width := count
    guard (best != 0)
    unless maximal.any (fun s => covers s bag) do maximal := bag :: maximal
    pending := pending.erase best
    active := active.filter (fun s => s &&& best == 0)
    if bag != best then active := (bag ^^^ best) :: active
  return maximal

private def assignments (scope : Nat) : Array Nat := Id.run do
  let mut ws := #[0]
  for bit in bits scope do ws := ws ++ ws.map (· ||| bit)
  return ws

private structure Bag where
  scope : Nat
  worlds : Array Nat
  offset : Nat
  parent : Option Nat
  deriving Inhabited

private structure Layout where
  bags : Array Bag
  columns : Nat
  inequalities : Nat

-- Attach a bag with maximal overlap, then check running intersection
-- independently of the ordering heuristic.
-- Every bit previously seen in a child must also occur in its parent.
-- This property lets local distributions be glued one separator at a time.
private def layout (scopes : List Nat) (gates : List Event) (rows : Nat) : Option Layout := do
  let mut bags : Array Bag := #[]
  let mut seen := 0
  let mut columns := 0
  let mut inequalities := 1 + 2*rows
  let mut pending := scopes
  for _ in [:scopes.length] do
    let first ← pending.head?
    let mut scope := first
    let mut overlap := 0
    for candidate in pending do
      let shared := (bits (seen &&& candidate)).length
      if shared > overlap then
        scope := candidate
        overlap := shared
    pending := pending.erase scope
    guard ((bits scope).length ≤ maxBagAtoms)
    let separator := scope &&& seen
    let parent := bags.findIdx? (fun b => covers b.scope separator)
    if !bags.isEmpty then
      guard parent.isSome
      inequalities := inequalities + 2 * 2^(bits separator).length
    let localGates := gates.filter fun g => covers scope g.scope
    let ws := (assignments scope).filter fun w => localGates.all fun g => g.holds w
    bags := bags.push ⟨scope, ws, columns, parent⟩
    columns := columns + ws.size
    seen := seen ||| scope
  guard (!bags.isEmpty && gates.all fun g => bags.any fun b => covers b.scope g.scope)
  return ⟨bags, columns, inequalities⟩

private def Bag.write (bag : Bag) (v : Vector) (f : Nat → Rat) : Vector := Id.run do
  let mut row := v
  for w in bag.worlds, j in [:bag.worlds.size] do row := row.set! (bag.offset+j) (f w)
  return row

/-- A single bag gives the original complete LP. On a tree, use distinct
    masses for each bag, equating the *joint* projection on every separator.
    This also propagates the root mass cap without assuming independence. -/
def solveBlock (rows : List Constraint) (goal : Event) (gates : List Event)
    (direct : Bool) : StateM Budget Result := do
  let scopes := goal.scope :: (gates.map (·.scope) ++ rows.map (·.scope))
  let some bags := (if direct then some [scopes.foldl (· ||| ·) 0] else eliminateScopes scopes)
    | return .budget
  let some plan := layout bags gates rows.length | return .budget
  if !(← reserve plan.columns plan.inequalities) then return .budget
  let zeros := Array.replicate plan.columns (0:Rat)
  let find := fun s => plan.bags.find? fun b => covers b.scope s
  let some target := find goal.scope | return .budget
  let mut a := #[(plan.bags[0]!).write zeros (fun _ => 1)]
  for bag in plan.bags do
    let some i := bag.parent | continue
    let parent := plan.bags[i]!
    let common := parent.scope &&& bag.scope
    for pattern in assignments common do
      let term := fun w => if w &&& common == pattern then (1:Rat) else 0
      let delta := bag.write (parent.write zeros term) (fun w => -term w)
      a := (a.push delta).push (delta.map (fun x => -x))
  for row in rows do
    let some bag := find row.scope | return .budget
    let lower := bag.write zeros fun w =>
      if row.givenEvent.holds w then row.bounds.lo.val - (if row.outcome.holds w then 1 else 0) else 0
    let upper := bag.write zeros fun w =>
      if row.givenEvent.holds w then (if row.outcome.holds w then 1 else 0) - row.bounds.hi.val else 0
    a := (a.push lower).push upper
  let b := (Array.replicate a.size (0:Rat)).set! 0 1
  let yes := target.write zeros fun w => if goal.holds w then 1 else 0
  let no := target.write zeros fun w => if goal.holds w then 0 else 1
  return ← extrema a b yes no

end MemLean.Probability.Distribution
