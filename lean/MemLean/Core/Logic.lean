import MemLean.Core.Types

namespace MemLean

/-- Logical structure for proof search. The interpretation of a concrete
    relation as a connective belongs to the library declaring it. -/
inductive Formula where
  | atom (p : Proposition)
  | conj (p q : Formula)
  | disj (p q : Formula)
  | implies (p q : Formula)
  deriving DecidableEq, Hashable

inductive Derivable (Γ : List Formula) : Formula → Prop where
  | premise {p} : p ∈ Γ → Derivable Γ p
  | andIntro {p q} : Derivable Γ p → Derivable Γ q → Derivable Γ (.conj p q)
  | andLeft {p q} : Derivable Γ (.conj p q) → Derivable Γ p
  | andRight {p q} : Derivable Γ (.conj p q) → Derivable Γ q
  | orLeft {p q} : Derivable Γ p → Derivable Γ (.disj p q)
  | orRight {p q} : Derivable Γ q → Derivable Γ (.disj p q)
  | modusPonens {p q} : Derivable Γ (.implies p q) → Derivable Γ p → Derivable Γ q

namespace Support

/-- Interpret a signed atom as a whole. In particular, explicit negative
    evidence is independent of positive evidence. Quoted arguments are opaque. -/
def holds (v : Formula → Prop) : Formula → Prop
  | .conj p q => holds v p ∧ holds v q
  | .disj p q => holds v p ∨ holds v q
  | .implies p q => holds v p → holds v q
  | p => v p

/-- Every derivation in Core preserves support under this interpretation. -/
theorem sound {Γ : List Formula} {p : Formula} (d : Derivable Γ p)
    (v : Formula → Prop) (given : ∀ q ∈ Γ, holds v q) : holds v p := by
  induction d with
  | premise h => exact given _ h
  | andIntro _ _ hp hq => exact And.intro hp hq
  | andLeft _ h => exact h.1
  | andRight _ h => exact h.2
  | orLeft _ h => exact Or.inl h
  | orRight _ h => exact Or.inr h
  | modusPonens _ _ rule input => exact rule input

def literal : Formula → Prop
  | .atom .. => True
  | _ => False

/-- With only signed facts, even contradictory ones, no new literal follows.
    A rule connecting the facts would change the hypothesis on Γ. -/
theorem literal_mem {Γ : List Formula} {p : Formula}
    (facts : ∀ q ∈ Γ, literal q) (goal : literal p) (d : Derivable Γ p) : p ∈ Γ := by
  have eval (q : Formula) (h : literal q) : holds (· ∈ Γ) q ↔ q ∈ Γ := by
    cases q <;> simp [literal] at h <;> rfl
  exact (eval p goal).mp (sound d (· ∈ Γ) fun q h => (eval q (facts q h)).mpr h)

/-- Any collection of ground implications, including self-loops and
    arbitrary cycles, is insufficient to bootstrap a literal. -/
theorem noBootstrap {Γ : List Formula}
    (rules : ∀ q ∈ Γ, ∃ a b, q = .implies (.atom a) (.atom b)) (p : Proposition) :
    ¬ Derivable Γ (.atom p) := by
  intro d
  have h := sound d (fun _ => False) (fun q hq => by
    obtain ⟨a, b, rfl⟩ := rules q hq
    simp [holds])
  exact h

end Support

end MemLean
