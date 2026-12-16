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

end MemLean.Probability
