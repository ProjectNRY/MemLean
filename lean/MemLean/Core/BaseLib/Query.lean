import MemLean.Belief

namespace MemLean.Core.BaseLib

/-- A hole belongs only to a query. Repeated holes denote the same term. -/
structure Pattern where
  left : Option Term
  relation : Relation
  right : Option Term
  negative : Bool

def Pattern.fill (q : Pattern) (x : Term) : Proposition :=
  .triple (q.left.getD x) q.relation (q.right.getD x) Confidence.one q.negative

def Pattern.bind (q : Pattern) (p : Proposition) : Option Term :=
  let .triple s _ o _ _ := p
  let x := if q.left.isNone then s else o
  if q.fill x = p.withScore Confidence.one then some x else none

theorem Pattern.sound (q : Pattern) (p : Proposition) (x : Term)
    (h : q.bind p = some x) : q.fill x = p.withScore Confidence.one := by
  cases p
  simp [bind] at h
  obtain ⟨eq, rfl⟩ := h
  exact eq

/-- If a query has a hole, substituting an entity or a whole proposition
    and matching it again recovers that term, even when both ends share it. -/
theorem Pattern.bind_fill (q : Pattern) (x : Term) (c : Confidence)
    (hole : q.left = none ∨ q.right = none) :
    q.bind ((q.fill x).withScore c) = some x := by
  rcases q with ⟨_ | l, r, _ | o, n⟩ <;>
    simp [bind, fill, Proposition.withScore] at *

/-- A predicate hole binds a Relation. Both endpoints remain fixed Terms. -/
structure RelationPattern where
  left : Term
  right : Term
  negative : Bool

def RelationPattern.fill (q : RelationPattern) (r : Relation) : Proposition :=
  .triple q.left r q.right Confidence.one q.negative

def RelationPattern.bind (q : RelationPattern) (p : Proposition) : Option Relation :=
  let .triple _ r _ _ _ := p
  if q.fill r = p.withScore Confidence.one then some r else none

theorem RelationPattern.sound (q : RelationPattern) (p : Proposition) (r : Relation)
    (h : q.bind p = some r) : q.fill r = p.withScore Confidence.one := by
  cases p
  simp [bind] at h
  obtain ⟨eq, rfl⟩ := h
  exact eq

theorem RelationPattern.bind_fill (q : RelationPattern) (r : Relation) (c : Confidence) :
    q.bind ((q.fill r).withScore c) = some r := by
  simp [bind, fill, Proposition.withScore]

inductive Quantifier where
  | all | some

/-- A completed search with no witnesses can be unknown. An interrupted
    instance leaves the aggregate unfinished in either direction. -/
def quantify (op : Quantifier) (xs : List Belief.Result) : Option (Bool × Bool) :=
  if xs.any (·.incomplete) then none else some <| match op with
  | .all => (xs.all (·.positive.isSome), xs.any (·.negative.isSome))
  | .some => (xs.any (·.positive.isSome), xs.all (·.negative.isSome))

/-- Combine both evidence directions, including conflicts spanning batches. -/
def Quantifier.combine (op : Quantifier) (a b : Option (Bool × Bool)) : Option (Bool × Bool) := do
  let a ← a
  let b ← b
  return match op with
  | .all => (a.1 && b.1, a.2 || b.2)
  | .some => (a.1 || b.1, a.2 && b.2)

theorem quantify_append (op : Quantifier) (xs ys : List Belief.Result) :
    quantify op (xs ++ ys) = op.combine (quantify op xs) (quantify op ys) := by
  cases op <;> cases hx : xs.any (·.incomplete) <;> cases hy : ys.any (·.incomplete) <;>
    simp [quantify, Quantifier.combine, hx, hy]

theorem witness (xs : List Belief.Result) (h : xs.any (·.incomplete) = false) :
    (quantify .some xs).map Prod.fst = some true ↔ ∃ r ∈ xs, r.positive.isSome = true := by
  simp [quantify, h]

theorem universal (xs : List Belief.Result) (h : xs.any (·.incomplete) = false) :
    (quantify .all xs).map Prod.fst = some true ↔ ∀ r ∈ xs, r.positive.isSome = true := by
  simp [quantify, h]

end MemLean.Core.BaseLib
