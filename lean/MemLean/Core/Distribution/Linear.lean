import MemLean.Core.Probability

namespace MemLean.Probability.Distribution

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

/-- On a fixed separator assignment of mass m, glue row r to each
    compatible column j by f j * (r / m). Summing preserves the marginal,
    including the zero-mass case. The other projection is symmetric. -/
private theorem glue_marginal (is : List Nat) (f : Nat → Rat) (r m : Rat)
    (hm : sumOver is f = m) (hr : 0 ≤ r ∧ r ≤ m) :
    sumOver is (fun j => f j * (r / m)) = r := by
  rw [← sumOver_mul, hm, Rat.mul_comm]
  by_cases h : m = 0
  · rw [h, Rat.mul_zero]
    grind
  · exact Rat.div_mul_cancel h

/-- For one fixed assignment of the common bits, agreeing on its mass
    suffices to extend both tables. This witnesses existence of a coupling
    even when its mass is zero. No such coupling is imposed on a query. -/
theorem glue_tables (xs ys : List Nat) (p q : Nat → Rat) (m : Rat)
    (hp : sumOver xs p = m) (hq : sumOver ys q = m)
    (px : ∀ i ∈ xs, 0 ≤ p i ∧ p i ≤ m) (qy : ∀ j ∈ ys, 0 ≤ q j ∧ q j ≤ m) :
    ∃ z : Nat → Nat → Rat,
      (∀ i ∈ xs, ∀ j ∈ ys, 0 ≤ z i j) ∧
      (∀ i ∈ xs, sumOver ys (z i) = p i) ∧
      (∀ j ∈ ys, sumOver xs (fun i => z i j) = q j) := by
  refine ⟨fun i j => q j * (p i / m), ?_, ?_, ?_⟩
  · intro i hi j hj
    have pi := px i hi
    by_cases hm : m = 0
    · have hz : p i = 0 := by grind
      simp [hz, Rat.div_def]
    · have pos := Rat.inv_pos.mpr (show 0 < m by grind)
      exact Rat.mul_nonneg (qy j hj).1 (Rat.mul_nonneg pi.1 (by grind : 0 ≤ m⁻¹))
  · exact fun i hi => glue_marginal ys q _ _ hq (px i hi)
  · intro j hj
    have swap (i : Nat) : q j * (p i / m) = p i * (q j / m) := by
      rw [Rat.div_def, Rat.div_def, ← Rat.mul_assoc, Rat.mul_comm (q j), Rat.mul_assoc]
    simp only [swap]
    exact glue_marginal xs p _ _ hp (qy j hj)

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

abbrev Vector := Array Rat
abbrev Matrix := Array Vector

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

inductive Result where
  | optimal (lo hi : Rat)
  | infeasible
  | budget

/-- One allowance shared by all blocks and both objectives of an assessment.
    Charge the compact dictionary before allocating the coefficient matrix. -/
structure Budget where
  cells : Nat := 262144
  work : Nat := 32000000

def cells (columns rows : Nat) : Nat := (columns+1) * (rows+1)

def reserve (columns rows : Nat) : StateM Budget Bool := do
  let need := cells columns rows
  if need > (← get).cells then return false
  modify fun b => { b with cells := b.cells - need }
  return true

private def spend (amount : Nat) : StateM Budget Bool := do
  if amount > (← get).work then return false
  modify fun b => { b with work := b.work - amount }
  return true

-- A dictionary stores only nonbasic columns. On exchange the entering
-- column becomes the old basic variable, with coefficient -m / pivot.
private def eliminate (row pivot : Vector) (enter : Nat) : Vector := Id.run do
  let m := row[enter]!
  let mut r := row.set! enter 0
  for j in [:pivot.size] do
    let k := pivot[j]!
    if k != 0 then r := r.modify j (· - m*k)
  return r

-- Bland's rule compares original variable ids, including slack variables.
-- Recover primal and dual vectors in the original coordinates for certify.
private def maximize (a : Matrix) (b c : Vector) : StateM Budget (Option Rat) := do
  let n := c.size
  let m := a.size
  let mut rows := a.zipWith (fun row rhs => row.push rhs) b
  let mut basis := (Array.range m).map (n + ·)
  let mut free := Array.range n
  let mut cost := (c.map (fun x => -x)).push 0
  for step in [:2049] do
    if !(← spend (n + m + 1)) then return none
    let mut enter := n
    for j in [:n] do
      if cost[j]! < 0 && (enter == n || free[j]! < free[enter]!) then enter := j
    if enter == n then
      if !(← spend (2 * cells n m)) then return none
      let mut x := Array.replicate n (0:Rat)
      let mut y := Array.replicate m (0:Rat)
      for i in [:m] do
        if basis[i]! < n then x := x.set! basis[i]! rows[i]![n]!
      for j in [:n] do
        if free[j]! ≥ n then y := y.set! (free[j]! - n) cost[j]!
      return certify a b c x y
    if step == 2048 then return none
    let mut leave := m
    let mut ratio : Rat := 0
    let mut active := #[]
    for i in [:m] do
      let k := rows[i]![enter]!
      if k != 0 then active := active.push i
      if k ≤ 0 then continue
      let q := rows[i]![n]! / k
      if leave == m || q < ratio || (q == ratio && basis[i]! < basis[leave]!) then
        leave := i
        ratio := q
    if leave == m || !(← spend ((active.size+1)*(n+1))) then return none
    let div := rows[leave]![enter]!
    let pivot := (rows[leave]!.set! enter 1).map (· / div)
    for i in active do
      if i != leave then rows := rows.modify i (eliminate · pivot enter)
    rows := rows.set! leave pivot
    cost := eliminate cost pivot enter
    let old := basis[leave]!
    basis := basis.set! leave free[enter]!
    free := free.set! enter old
  return none

/-- The constraints are homogeneous except for the mass cap. The origin
    is feasible. A nonzero solution can be normalized, so the only case
    without a distribution is when both certified maxima are zero. The
    two objectives must partition the mass of the same bag. -/
def extrema (a : Matrix) (b yes no : Vector) : StateM Budget Result := do
  let some hi ← maximize a b yes | return .budget
  let some other ← maximize a b no | return .budget
  if hi == 0 && other == 0 then return .infeasible
  if 1 - other > hi then return .budget
  return .optimal (1-other) hi

end MemLean.Probability.Distribution
