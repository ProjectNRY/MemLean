import Init.Data.Rat

namespace MemLean

structure Entity where
  id : String
  deriving DecidableEq, Hashable

structure Relation where
  id : String
  deriving DecidableEq, Hashable

abbrev Confidence := { score : Rat // 0 ≤ score ∧ score ≤ 1 }

/-- A proposition presented without a score has unit weight *as a premise*.
    Constructing it does not add it to any collection of premises. -/
def Confidence.one : Confidence := ⟨1, by decide⟩

/- Stored memory has exactly two ordered endpoints. Signs and estimates
    belong to the whole statement. Relations cannot occupy either endpoint. -/
mutual
  inductive Proposition where
    | triple (subject : Term) (predicate : Relation) (object : Term)
        (confidence : Confidence := Confidence.one) (negative : Bool := false)
    deriving DecidableEq, Hashable
  inductive Term where
    | entity (e : Entity)
    | proposition (p : Proposition)
    deriving DecidableEq, Hashable
end

namespace Proposition

def flip : Proposition → Proposition
  | .triple s r o c n => .triple s r o c (!n)

def score : Proposition → Confidence
  | .triple _ _ _ c _ => c

def withScore (p : Proposition) (c : Confidence) : Proposition :=
  match p with
  | .triple s r o _ n => .triple s r o c n

theorem default_score (s : Term) (r : Relation) (o : Term) :
    (triple s r o).score = Confidence.one := rfl

theorem flip_score (p : Proposition) : p.flip.score = p.score := by cases p <;> rfl

theorem flip_flip (p : Proposition) : p.flip.flip = p := by
  cases p
  simp [flip]

/-- Depth zero leaves the root quoted. Counts are occurrences, so a shared
    child contributes once per branch, as it does in a partial SQL expansion. -/
structure Counts where
  entities : Nat
  references : Nat
  relations : Nat

def counts : Nat → Term → Counts
  | _, .entity _ => ⟨1, 0, 0⟩
  | 0, .proposition _ => ⟨0, 1, 0⟩
  | d+1, .proposition (.triple s _ o _ _) =>
    let a := counts d s
    let b := counts d o
    ⟨a.entities + b.entities, a.references + b.references, a.relations + b.relations + 1⟩

theorem invariant (d : Nat) (t : Term) :
    (counts d t).entities + (counts d t).references = (counts d t).relations + 1 := by
  induction d generalizing t with
  | zero => cases t <;> rfl
  | succ d ih =>
    match t with
    | .entity _ => rfl
    | .proposition (.triple l _ r _ _) =>
      have hl := ih l
      have hr := ih r
      simp only [counts]
      omega

end Proposition
end MemLean
