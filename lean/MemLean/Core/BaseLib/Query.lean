import MemLean.Belief

namespace MemLean.Core.BaseLib

/-- A hole belongs only to a query. Repeated holes denote the same term. -/
structure Pattern where
  left : Option Term
  relation : Relation
  right : Option Term
  negative : Bool

def Pattern.fill (q : Pattern) (x : Term) : Proposition :=
  .triple (q.left.getD x) q.relation (q.right.getD x) none q.negative

def Pattern.bind (q : Pattern) (p : Proposition) : Option Term :=
  let .triple s _ o _ _ := p
  let x := if q.left.isNone then s else o
  if q.fill x = p.withScore none then some x else none

theorem Pattern.sound (q : Pattern) (p : Proposition) (x : Term)
    (h : q.bind p = some x) : q.fill x = p.withScore none := by
  cases p
  simp [bind] at h
  obtain ⟨eq, rfl⟩ := h
  exact eq

inductive Quantifier where
  | all | some

/-- Quantify over exactly the offered domain. Absence of a proof never
    supplies a negative witness. A conflicting member may support both. -/
def quantify (op : Quantifier) (xs : List Belief.Result) : Bool × Bool :=
  match op with
  | .all => (xs.all (·.positive.isSome), xs.any (·.negative.isSome))
  | .some => (xs.any (·.positive.isSome), xs.all (·.negative.isSome))

/-- Combine both evidence directions, including conflicts spanning batches. -/
def Quantifier.combine (op : Quantifier) (a b : Bool × Bool) : Bool × Bool :=
  match op with
  | .all => (a.1 && b.1, a.2 || b.2)
  | .some => (a.1 || b.1, a.2 && b.2)

theorem quantify_append (op : Quantifier) (xs ys : List Belief.Result) :
    quantify op (xs ++ ys) = op.combine (quantify op xs) (quantify op ys) := by
  cases op <;> simp [quantify, Quantifier.combine]

theorem witness (xs : List Belief.Result) :
    (quantify .some xs).1 = true ↔ ∃ r ∈ xs, r.positive.isSome = true := by
  simp [quantify]

theorem universal (xs : List Belief.Result) :
    (quantify .all xs).1 = true ↔ ∀ r ∈ xs, r.positive.isSome = true := by
  simp [quantify]

end MemLean.Core.BaseLib
