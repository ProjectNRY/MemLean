import MemLean.Core.Probability
import MemLean.Core.Logic

namespace MemLean.Probability.Distribution

/- Each column is a possible assignment of the selected atoms. Marginal
   and conditional constraints are homogeneous. Adding sum x ≤ 1 gives a
   feasible origin with slack variables. Maximise the event and its
   complement separately. Their maxima are both zero exactly when no
   nonzero mass can be normalised. -/
def sumOver (is : List Nat) (f : Nat → Rat) := (is.map f).sum

private theorem sumOver_le {is : List Nat} {f g : Nat → Rat}
    (h : ∀ i ∈ is, f i ≤ g i) : sumOver is f ≤ sumOver is g := by
  induction is with
  | nil => simp [sumOver]
  | cons i is ih =>
    have h₁ := h i (by simp)
    have h₂ := ih fun j hj => h j (by simp [hj])
    simp [sumOver] at h₂ ⊢
    grind

private theorem sumOver_mul (is : List Nat) (f : Nat → Rat) (k : Rat) :
    sumOver is f * k = sumOver is (fun i => f i * k) := by
  induction is with
  | nil => simp [sumOver]
  | cons i is ih =>
    simp [sumOver, Rat.add_mul] at ih ⊢
    rw [ih]

private theorem sumOver_add (is : List Nat) (f g : Nat → Rat) :
    sumOver is (fun i => f i + g i) = sumOver is f + sumOver is g := by
  induction is with
  | nil => simp [sumOver, Rat.add_zero]
  | cons i is ih =>
    simp [sumOver] at ih ⊢
    grind

private theorem swap_sumOver (is js : List Nat) (f : Nat → Nat → Rat) :
    sumOver is (fun i => sumOver js (f i)) = sumOver js (fun j => sumOver is (fun i => f i j)) := by
  induction is with
  | nil =>
    have h : sumOver js (fun _ => 0) = 0 := by
      induction js with
      | nil => rfl
      | cons j js ih => simpa [sumOver, Rat.zero_add] using ih
    exact h.symm
  | cons i is ih =>
    change sumOver js (f i) + sumOver is (fun i => sumOver js (f i)) =
      sumOver js (fun j => f i j + sumOver is (fun i => f i j))
    rw [ih, sumOver_add]

/-- A feasible dual bounds the objective of every feasible distribution.
    This argument uses only inequalities on the original matrix. -/
theorem weak_duality (rows columns : List Nat) (a : Nat → Nat → Rat)
    (b c x y : Nat → Rat)
    (hx : ∀ j ∈ columns, 0 ≤ x j) (hy : ∀ i ∈ rows, 0 ≤ y i)
    (primal : ∀ i ∈ rows, sumOver columns (fun j => a i j * x j) ≤ b i)
    (dual : ∀ j ∈ columns, c j ≤ sumOver rows (fun i => a i j * y i)) :
    sumOver columns (fun j => c j * x j) ≤ sumOver rows (fun i => b i * y i) := by
  have h := sumOver_le (is := columns) (fun j hj => Rat.mul_le_mul_of_nonneg_right (dual j hj) (hx j hj))
  have k := sumOver_le (is := rows) (fun i hi => Rat.mul_le_mul_of_nonneg_right (primal i hi) (hy i hi))
  simp only [sumOver_mul] at h k
  rw [swap_sumOver] at k
  refine Rat.le_trans h ?_
  have hswap (i j) : a i j * x j * y i = a i j * y i * x j := by
    rw [Rat.mul_assoc, Rat.mul_comm (x j), Rat.mul_assoc]
  simpa only [hswap] using k

private abbrev Vector := Array Rat
private abbrev Matrix := Array Vector

private def dot (a b : Vector) : Rat := Id.run do
  let mut sum : Rat := 0
  for x in a, y in b do
    if x != 0 && y != 0 then sum := sum + x*y
  return sum

-- Check against the original inequalities, independently of the pivot path.
-- x ≥ 0, Ax ≤ b, y ≥ 0, Aᵀy ≥ c, cᵀx = bᵀy.
private def certify (a : Matrix) (b c x y : Vector) : Option Rat := do
  guard (x.size == c.size && y.size == a.size && b.size == a.size)
  guard (x.all (· ≥ 0) && y.all (· ≥ 0))
  let mut dual : Vector := Array.replicate c.size 0
  for row in a, limit in b, price in y do
    guard (row.size == c.size && dot row x ≤ limit)
    if price != 0 then
      for j in [:c.size] do
        dual := dual.modify j (· + price * row[j]!)
  for u in dual, v in c do guard (u ≥ v)
  let opt := dot c x
  guard (opt == dot b y && 0 ≤ opt && opt ≤ 1)
  return opt

private def eliminate (row pivot : Vector) (enter : Nat) : Vector := Id.run do
  let m := row[enter]!
  if m == 0 then return row
  let mut r := row
  for j in [:pivot.size] do
    let k := pivot[j]!
    if k != 0 then r := r.modify j (· - m*k)
  return r

-- Primal simplex with Bland's tie breaking. Failure to obtain a checked
-- optimum within the work budget leaves the earlier bounds intact.
private def maximize (a : Matrix) (b c : Vector) : Option Rat := do
  let n := c.size
  let m := a.size
  let mut rows := #[]
  let mut basis := #[]
  for i in [:m] do
    basis := basis.push (n+i)
    let slack := (Array.replicate m (0:Rat)).set! i 1
    rows := rows.push ((a[i]! ++ slack).push b[i]!)
  let mut cost := c.map (fun x => -x) ++ Array.replicate (m+1) (0:Rat)
  for _ in [:min 2048 (4000000 / ((m+1)*(n+m+1)))] do
    let some enter := (cost.extract 0 (n+m)).findIdx? (· < 0) | do
      let mut x := Array.replicate n (0:Rat)
      for i in [:m] do
        let j := basis[i]!
        if j < n then x := x.set! j rows[i]![n+m]!
      return ← certify a b c x (cost.extract n (n+m))
    let mut leave := m
    let mut ratio : Rat := 0
    for i in [:m] do
      let k := rows[i]![enter]!
      if k ≤ 0 then continue
      let q := rows[i]![n+m]! / k
      if leave == m || q < ratio || (q == ratio && basis[i]! < basis[leave]!) then
        leave := i
        ratio := q
    guard (leave < m)
    let div := rows[leave]![enter]!
    let pivot := rows[leave]!.map (· / div)
    for i in [:m] do
      if i != leave then rows := rows.modify i (eliminate · pivot enter)
    rows := rows.set! leave pivot
    basis := basis.set! leave enter
    cost := eliminate cost pivot enter
  none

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

private def holds (vars : Array Proposition) (world : Nat) : Formula → Bool
  | .atom p =>
    let i := vars.idxOf (unsigned p)
    world.testBit i != (p != unsigned p)
  | .conj a b => holds vars world a && holds vars world b
  | .disj a b => holds vars world a || holds vars world b
  | .implies .. => false -- excluded by event

inductive Result where
  | optimal (lo hi : Rat)
  | infeasible
  | budget

def maxAtoms : Nat := 10

def fits (n rows : Nat) : Bool :=
  let m := 2*rows+1
  n ≤ maxAtoms && (m+1) * (2^n + m+1) ≤ 32768

def optimize (vars : Array Proposition) (rows : List (Formula × Bounds)) (target : Formula) :
    Result := Id.run do
  if !fits vars.size rows.length || !event target ||
      !(atoms target).all vars.contains then return .budget
  let worlds := Array.range (2^vars.size)
  let mut a : Matrix := #[Array.replicate worlds.size 1]
  let mut b : Vector := #[1]
  for (formula, range) in rows do
    if !(atoms formula).all vars.contains then return .budget
    let (givenEvent, outcome) := match formula with
      | .implies x y => (some x,y)
      | f => (none,f)
    if !event outcome || givenEvent.any (fun g => !event g) then return .budget
    let mut lower : Vector := #[]
    let mut upper : Vector := #[]
    for w in worlds do
      let active := givenEvent.all (holds vars w)
      let mass : Rat := if active && holds vars w outcome then 1 else 0
      lower := lower.push (if active then range.lo.val - mass else 0)
      upper := upper.push (if active then mass - range.hi.val else 0)
    a := (a.push lower).push upper
    b := (b.push 0).push 0
  let c : Vector := worlds.map fun w => if holds vars w target then 1 else 0
  let some hi := maximize a b c | return .budget
  let some other := maximize a b (c.map (1 - ·)) | return .budget
  if hi == 0 && other == 0 then return .infeasible
  if 1 - other > hi then return .budget
  return .optimal (1-other) hi

end MemLean.Probability.Distribution
