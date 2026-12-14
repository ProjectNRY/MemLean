import MemLean.Core

namespace MemLean

/-- A frontier of the partial expansion, with occurrences rather than distinct IDs. -/
inductive Expansion where
  | entity (id : Nat)
  | reference (id : Nat)
  | node (left : Expansion) (predicate : Relation) (right : Expansion)

namespace Expansion
def entities : Expansion → Nat
  | .entity _ => 1
  | .reference _ => 0
  | .node l _ r => l.entities + r.entities

def references : Expansion → Nat
  | .entity _ => 0
  | .reference _ => 1
  | .node l _ r => l.references + r.references

def relations : Expansion → Nat
  | .entity _ | .reference _ => 0
  | .node l _ r => l.relations + r.relations + 1

theorem invariant (t : Expansion) :
    t.entities + t.references = t.relations + 1 := by
  induction t with
  | entity | reference => rfl
  | node l _ r hl hr =>
    simp only [entities, references, relations]
    omega
end Expansion

namespace Support

/-- Interpret a signed atom as a whole. In particular, explicit negative
    evidence is independent of positive evidence. Quoted arguments are opaque. -/
def holds (v : Proposition → Prop) : Proposition → Prop
  | .conj p q => holds v p ∧ holds v q
  | .disj p q => holds v p ∨ holds v q
  | .implies p q => holds v p → holds v q
  | p => v p

/-- Every derivation in Core preserves support under this interpretation. -/
theorem sound {Γ : List Proposition} {p : Proposition} (d : Derivable Γ p)
    (v : Proposition → Prop) (given : ∀ q ∈ Γ, holds v q) : holds v p := by
  induction d with
  | premise h => exact given _ h
  | andIntro _ _ hp hq => exact And.intro hp hq
  | andLeft _ h => exact h.1
  | andRight _ h => exact h.2
  | orLeft _ h => exact Or.inl h
  | orRight _ h => exact Or.inr h
  | modusPonens _ _ rule input => exact rule input

def literal : Proposition → Prop
  | .atom .. | .neg .. => True
  | _ => False

/-- With only signed facts, even contradictory ones, no new literal follows.
    A rule connecting the facts would change the hypothesis on Γ. -/
theorem literal_mem {Γ : List Proposition} {p : Proposition}
    (facts : ∀ q ∈ Γ, literal q) (goal : literal p) (d : Derivable Γ p) : p ∈ Γ := by
  have eval (q : Proposition) (h : literal q) : holds (· ∈ Γ) q ↔ q ∈ Γ := by
    cases q <;> simp [literal] at h <;> rfl
  exact (eval p goal).mp (sound d (· ∈ Γ) fun q h => (eval q (facts q h)).mpr h)

end Support

namespace Event

/-- The event is an ordinary entity. An occurrence quotes an entire action. -/
def occurrence (action : Proposition) (event : Entity) : Proposition :=
  .atom ⟨"发生在"⟩ (.proposition action (.entity event .nil)) none

theorem identity (p q : Proposition) (e f : Entity) :
    occurrence p e = occurrence q f ↔ p = q ∧ e = f := by
  simp [occurrence]

/-- A single occurrence cannot support the same action in another event. -/
theorem separate (p : Proposition) {e f : Entity} (h : e ≠ f) :
    ¬ Derivable [occurrence p e] (occurrence p f) := by
  intro d
  have m := Support.literal_mem (fun q hq => by
    simp only [List.mem_singleton] at hq
    subst q
    exact True.intro) (by exact True.intro) d
  exact h ((identity _ _ _ _).mp (List.mem_singleton.mp m).symm).2

end Event

namespace Scope
def expressesBelief (r : Relation) : Bool := r.id == "认为" || r.id == "赞同"

/-- The subject and polarity are checked before opening a single quotation.
    In particular, opening the returned content is never implicit. -/
def readOne (agent : Entity) : Proposition → Option (Proposition × Option Confidence)
  | .atom r (.entity who (.proposition content .nil)) c =>
    if expressesBelief r && who == agent then some (content, c) else none
  | _ => none

def opinion (a : Entity) (p : Proposition) (c : Option Confidence) : Proposition :=
  .atom ⟨"认为"⟩ (.entity a (.proposition p .nil)) c

theorem isolated {a b : Entity} (h : b ≠ a) (p : Proposition) (c : Option Confidence) :
    readOne a (opinion b p c) = none := by
  simp [readOne, opinion, expressesBelief, h]

theorem singleLayer (a b : Entity) (p : Proposition) (c d : Option Confidence) :
    readOne a (opinion a (opinion b p c) d) = some (opinion b p c, d) := by
  simp [readOne, opinion, expressesBelief]

theorem agreement (a b : Entity) (p : Proposition) (c : Option Confidence) :
    readOne a (.atom ⟨"赞同"⟩ (.entity b (.proposition p .nil)) c) =
    readOne a (opinion b p c) := by rfl

theorem denied (a : Entity) (p : Proposition) : readOne a (.neg p) = none := rfl

/-- A scored view for the existing belief evaluator. The source quotation
    stays intact in the map. A rule carries its own conditional probability. -/
def estimate (p : Proposition) (c : Option Confidence) : Except String Proposition := do
  match p with
  | .atom r args _ => return .atom r args c
  | .neg (.atom r args _) => return .neg (.atom r args c)
  | .implies .. =>
    if let some d := c then
      if d.val != 1 then throw "rule adoption requires unit strength or no outer score"
    return p
  | _ => throw "unsupported attitude content"
end Scope
end MemLean
