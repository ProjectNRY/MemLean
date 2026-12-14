import MemLean.Core.BaseLib.Relations

namespace MemLean.Core.BaseLib

/-- A proof view of a triple. Only active logical relations are opened.
    Ordinary relations, quotations and signed denials stay opaque. -/
inductive Formula where
  | atom (p : Proposition)
  | conj (p q : Formula)
  | disj (p q : Formula)
  | implies (p q : Formula)
  deriving DecidableEq, Hashable

-- Expanding either side of nested equivalences twice can turn a small
-- input into an exponentially large proof search.
def proofSize : Proposition → Nat
  | .triple (.proposition a) r (.proposition b) _ false =>
    match (define r).meaning with
    | .equivalent => 3 + 2 * (proofSize a + proofSize b)
    | .excludes => 5 + proofSize a + proofSize b
    | .conjunction | .disjunction | .requires | .implies => 1 + proofSize a + proofSize b
    | _ => 1
  | _ => 1

def interpret (ignoreScores : Bool) (p : Proposition) : Formula :=
  let literal := fun q : Proposition => Formula.atom (if ignoreScores then q.withScore none else q)
  match p with
  | .triple (.proposition a) r (.proposition b) _ false =>
    match (define r).meaning with
    | .implies => .implies (interpret ignoreScores a) (interpret ignoreScores b)
    | .requires => .implies (interpret ignoreScores b) (interpret ignoreScores a)
    | .conjunction => .conj (interpret ignoreScores a) (interpret ignoreScores b)
    | .disjunction => .disj (interpret ignoreScores a) (interpret ignoreScores b)
    | .equivalent =>
      let x := interpret ignoreScores a
      let y := interpret ignoreScores b
      .conj (.implies x y) (.implies y x)
    | .excludes =>
      .conj (.implies (interpret ignoreScores a) (literal b.flip))
        (.implies (interpret ignoreScores b) (literal a.flip))
    | _ => literal p
  | _ => literal p

def logical := interpret true

theorem prerequisite (a b : Proposition) (mode : Bool) :
    interpret mode (link a "前提于" b) = interpret mode (link b "成立需要" a) := by
  simp [link, interpret, define]

theorem inclusion (a b : Proposition) (mode : Bool) :
    interpret mode (link a "包含" b) = interpret mode (link a "蕴含" b) := by
  simp [link, interpret, define]

theorem equivalence (a b : Proposition) :
    logical (link a "等价" b) = .conj (logical (link a "蕴含" b)) (logical (link b "蕴含" a)) := by
  simp [link, logical, interpret, define]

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

theorem Event.separate (p : Proposition) {e f : Entity} (h : e ≠ f) :
    ¬ Derivable [logical (Event.occurrence p e)] (logical (Event.occurrence p f)) := by
  simp only [logical, interpret, Event.occurrence, Proposition.withScore]
  intro d
  have m := Support.literal_mem (fun q hq => by
    simp only [List.mem_singleton] at hq
    subst q
    exact True.intro) (by exact True.intro) d
  simp at m
  exact h m.symm

theorem sense_is_opaque (label target : Entity) :
    logical (sense label target) = .atom (sense label target) := by
  simp [logical, interpret, sense, Proposition.withScore]

theorem qualified (p : Proposition) (t : Term) (c : Option Confidence) :
    logical (.triple (.proposition p) ⟨"适用于"⟩ t c) =
    .atom (.triple (.proposition p) ⟨"适用于"⟩ t) := by
  cases t <;> simp [logical, interpret, define, Proposition.withScore]

end MemLean.Core.BaseLib
