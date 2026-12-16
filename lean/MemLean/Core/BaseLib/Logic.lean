import MemLean.Core.BaseLib.Relations

namespace MemLean.Core.BaseLib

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
  let literal := fun q : Proposition => Formula.atom (if ignoreScores then q.withScore Confidence.one else q)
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
    interpret mode (link a "前提" b) = interpret mode (link b "蕴含" a) := by
  rfl

theorem prerequisite_aliases (a b : Proposition) (mode : Bool) :
    interpret mode (link a "前提于" b) = interpret mode (link b "成立需要" a) := by rfl

theorem inclusion (a b : Proposition) (mode : Bool) :
    interpret mode (link a "包含" b) = interpret mode (link a "蕴含" b) := by
  rfl

theorem equivalence (a b : Proposition) :
    logical (link a "等价" b) = .conj (logical (link a "蕴含" b)) (logical (link b "蕴含" a)) := by
  rfl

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

/-- A degree is part of the quoted content. Weakening it needs a rule for
    that property and scale, e.g. “almost” cannot in general be dropped. -/
theorem Attribute.degree_opaque (p : Proposition) (level : Entity) :
    logical (Attribute.degree p level) = .atom (Attribute.degree p level) := rfl

theorem Attribute.separate (p : Proposition) {d e : Entity} (h : d ≠ e) :
    ¬ Derivable [logical (Attribute.degree p d)] (logical (Attribute.degree p e)) := by
  rw [Attribute.degree_opaque, Attribute.degree_opaque]
  intro proof
  have member := Support.literal_mem (fun q hq => by
    simp only [List.mem_singleton] at hq
    subst q
    exact True.intro) (by exact True.intro) proof
  simp [Attribute.degree_identity] at member
  exact h member.symm

theorem sense_is_opaque (label target : Entity) :
    logical (sense label target) = .atom (sense label target) := by
  simp [logical, interpret, sense, Proposition.withScore]

theorem qualified (p : Proposition) (t : Term) (c : Confidence) :
    logical (.triple (.proposition p) ⟨"限定"⟩ t c) =
    .atom (appliesTo p t) := by
  cases t <;> rfl

/-- Changing the context requires independent evidence, even at probability one. -/
theorem separate_contexts (p : Proposition) {t u : Term} (h : t ≠ u)
    (c : Confidence) :
    ¬ Derivable [logical ((appliesTo p t).withScore c)] (logical (appliesTo p u)) := by
  change ¬ Derivable [logical (.triple (.proposition p) ⟨"限定"⟩ t c)]
    (logical (.triple (.proposition p) ⟨"限定"⟩ u))
  rw [qualified, qualified]
  intro proof
  have member := Support.literal_mem (fun q hq => by
    simp only [List.mem_singleton] at hq
    subst q
    exact True.intro) (by exact True.intro) proof
  simp [appliesTo] at member
  exact h member.symm

end MemLean.Core.BaseLib
