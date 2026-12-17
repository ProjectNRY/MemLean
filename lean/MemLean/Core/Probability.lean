import MemLean.Core.Types

namespace MemLean.Probability

/-- Bounds on a derivation, e.g. when the complementary rule is absent. -/
structure Bounds where
  lo : Confidence
  hi : Confidence

def unknown : Bounds := ⟨⟨0, by decide⟩, ⟨1, by decide⟩⟩

def point (p : Confidence) : Bounds := ⟨p, p⟩

/-- Two reports of opposite polarity express the same estimate precisely
    when their probabilities are complementary. Compare the decimal rationals. -/
def complementary (p q : Confidence) : Bool := decide (p.val + q.val = 1)

theorem complementary_iff (p q : Confidence) :
    complementary p q = true ↔ q.val = 1 - p.val := by
  rw [complementary, decide_eq_true_eq, Rat.add_comm]
  constructor
  · intro h
    exact Rat.add_right_cancel p.val (h.trans Rat.sub_add_cancel.symm)
  · intro h
    rw [h, Rat.sub_add_cancel]

theorem complementary_symm (p q : Confidence) :
    complementary p q = complementary q p := by
  simp only [complementary, Rat.add_comm p.val q.val]

def Bounds.value? (b : Bounds) : Option Rat :=
  if b.lo == b.hi then some b.lo.val else none

/-- Law of total probability. p=P(A), yes=P(B|A), no=P(B|¬A).
    The result carries a proof that the new probability remains in [0,1]. -/
def total (p yes no : Confidence) : Confidence :=
  let x := p.val
  have h : 0 ≤ 1 - x := by
    apply (Rat.add_le_add_right (c := x)).mp
    rw [Rat.zero_add, Rat.sub_add_cancel]
    exact p.property.2
  ⟨x * yes.val + (1 - x) * no.val, by
    constructor
    · exact Rat.add_nonneg (Rat.mul_nonneg p.property.1 yes.property.1) (Rat.mul_nonneg h no.property.1)
    · have a := Rat.mul_le_mul_of_nonneg_left yes.property.2 p.property.1
      have b := Rat.mul_le_mul_of_nonneg_left no.property.2 h
      rw [Rat.mul_one] at a b
      have bound : x * yes.val + (1 - x) * no.val ≤ x + (1 - x) :=
        Rat.le_trans (Rat.add_le_add_right.mpr a) (Rat.add_le_add_left.mpr b)
      rwa [Rat.add_comm x, Rat.sub_add_cancel] at bound⟩

/-- A unit-weight premise selects the positive branch of total probability,
    independently of any evidence available for the other branch. -/
theorem total_one (yes no : Confidence) : total Confidence.one yes no = yes := by
  apply Subtype.ext
  simp [total, Confidence.one, Rat.sub_self, Rat.add_zero]

-- For fixed conditional probabilities the result is affine in p; for fixed p
-- it is nondecreasing in both conditionals. Evaluate the two endpoints.
def propagate (p yes no : Bounds) : Bounds :=
  ⟨min (total p.lo yes.lo no.lo) (total p.hi yes.lo no.lo),
   max (total p.lo yes.hi no.hi) (total p.hi yes.hi no.hi)⟩

def complement (p : Confidence) : Confidence :=
  ⟨1 - p.val, by have := p.property; grind⟩

def Bounds.flip (p : Bounds) : Bounds := ⟨complement p.hi, complement p.lo⟩

private def lower (p q : Confidence) : Confidence :=
  ⟨max 0 (p.val + q.val - 1), by have := p.property; have := q.property; grind⟩

/-- Fréchet bounds. A pair of marginals never licenses multiplication. -/
def joint (p q : Bounds) : Bounds :=
  ⟨lower p.lo q.lo, if p.hi.val ≤ q.hi.val then p.hi else q.hi⟩

def either (p q : Bounds) : Bounds := (joint p.flip q.flip).flip

/-- A valid four-cell table has its joint mass in the computed interval. -/
theorem joint_sound (p q : Bounds) (both left right neither : Rat)
    (h₁ : 0 ≤ both) (h₂ : 0 ≤ left) (h₃ : 0 ≤ right) (h₄ : 0 ≤ neither)
    (mass : both + left + right + neither = 1)
    (hp : p.lo.val ≤ both + left ∧ both + left ≤ p.hi.val)
    (hq : q.lo.val ≤ both + right ∧ both + right ≤ q.hi.val) :
    (joint p q).lo.val ≤ both ∧ both ≤ (joint p q).hi.val := by
  simp only [joint, lower]
  split <;> grind

/-- With no cross constraint, every mass in the Fréchet interval has a
    witnessing four-cell table. Pick each marginal as small as possible
    while still covering the proposed intersection. -/
theorem joint_attainable (p q : Bounds) (t : Rat)
    (hp : p.lo.val ≤ p.hi.val) (hq : q.lo.val ≤ q.hi.val)
    (h : (joint p q).lo.val ≤ t ∧ t ≤ (joint p q).hi.val) :
    ∃ left right neither : Rat,
      0 ≤ t ∧ 0 ≤ left ∧ 0 ≤ right ∧ 0 ≤ neither ∧
      t + left + right + neither = 1 ∧
      (p.lo.val ≤ t + left ∧ t + left ≤ p.hi.val) ∧
      (q.lo.val ≤ t + right ∧ t + right ≤ q.hi.val) := by
  let x := max p.lo.val t
  let y := max q.lo.val t
  refine ⟨x - t, y - t, 1 + t - x - y, ?_⟩
  have := p.hi.property
  have := q.hi.property
  simp only [joint, lower] at h
  unfold x y
  split at h <;> grind

/-- The complementary table realizes every claimed union mass. -/
theorem either_attainable (p q : Bounds) (t : Rat)
    (hp : p.lo.val ≤ p.hi.val) (hq : q.lo.val ≤ q.hi.val)
    (h : (either p q).lo.val ≤ t ∧ t ≤ (either p q).hi.val) :
    ∃ both left right : Rat,
      0 ≤ both ∧ 0 ≤ left ∧ 0 ≤ right ∧ 0 ≤ 1 - t ∧
      both + left + right = t ∧
      (p.lo.val ≤ both + left ∧ both + left ≤ p.hi.val) ∧
      (q.lo.val ≤ both + right ∧ both + right ≤ q.hi.val) := by
  simp only [either, Bounds.flip, complement] at h
  obtain ⟨right, left, both, ht⟩ := joint_attainable p.flip q.flip (1 - t)
    (by simp only [Bounds.flip, complement]; grind)
    (by simp only [Bounds.flip, complement]; grind)
    (by simp only [Bounds.flip, complement]; grind)
  refine ⟨both, left, right, ?_⟩
  simp only [Bounds.flip, complement] at ht
  grind

/-- Intersect constraints on the same marginal. None witnesses disjoint bounds. -/
def Bounds.meet (p q : Bounds) : Option Bounds :=
  let lo := max p.lo q.lo
  let hi := min p.hi q.hi
  if lo.val ≤ hi.val then some ⟨lo, hi⟩ else none

/-- Two paths into D bound the overlap of their inputs B and C. Each
    part of B ∩ C is in B ∩ D or in C ∩ ¬D, and vice versa. -/
def incompatibleOverlap (bc b c dGivenB dGivenC : Bounds) : Bool :=
  let x := b.hi.val * dGivenB.hi.val + c.hi.val * (1 - dGivenC.lo.val)
  let y := c.hi.val * dGivenC.hi.val + b.hi.val * (1 - dGivenB.lo.val)
  decide (bc.lo.val > x ∨ bc.lo.val > y)

private theorem product_bound (x y u v : Rat) (hx : 0 ≤ x) (hv : 0 ≤ v)
    (left : x ≤ u) (right : y ≤ v) : x*y ≤ u*v :=
  Rat.le_trans (Rat.mul_le_mul_of_nonneg_left right hx)
    (Rat.mul_le_mul_of_nonneg_right left hv)

/-- No pair of nonnegative masses for B ∩ C ∩ D and B ∩ C ∩ ¬D
    can satisfy all four containment constraints after this check fails. -/
theorem incompatibleOverlap_sound (bc b c db dc : Bounds)
    (h : incompatibleOverlap bc b c db dc = true)
    (p q u v : Confidence) (hp : p.val ≤ b.hi.val) (hq : q.val ≤ c.hi.val)
    (hu : db.lo.val ≤ u.val ∧ u.val ≤ db.hi.val)
    (hv : dc.lo.val ≤ v.val ∧ v.val ≤ dc.hi.val)
    (yes no : Rat) (mass : bc.lo.val ≤ yes + no)
    (byes : yes ≤ p.val*u.val) (cyes : yes ≤ q.val*v.val)
    (bno : no ≤ p.val*(1-u.val)) (cno : no ≤ q.val*(1-v.val)) : False := by
  have yb := Rat.le_trans byes (product_bound _ _ _ _ p.property.1 db.hi.property.1 hp hu.2)
  have yc := Rat.le_trans cyes (product_bound _ _ _ _ q.property.1 dc.hi.property.1 hq hv.2)
  have nb := Rat.le_trans bno (product_bound _ _ _ (1-db.lo.val) p.property.1
    (by have := db.lo.property; grind) hp (by grind))
  have nc := Rat.le_trans cno (product_bound _ _ _ (1-dc.lo.val) q.property.1
    (by have := dc.lo.property; grind) hq (by grind))
  simp only [incompatibleOverlap, decide_eq_true_eq] at h
  grind

end MemLean.Probability
