import Init.Data.Rat

namespace MemLean

structure Entity where
  id : String
  deriving DecidableEq, Hashable

structure Relation where
  id : String
  deriving DecidableEq, Hashable

abbrev Confidence := { score : Rat // 0 ≤ score ∧ score ≤ 1 }

-- An argument list may mix entities and propositions in any order.
-- Mutual induction gives structural equality even for nested quotations.
mutual
  inductive Proposition where
    | atom (relation : Relation) (args : Arguments) (confidence : Option Confidence)
    | neg (p : Proposition)
    | conj (p q : Proposition)
    | disj (p q : Proposition)
    | implies (p q : Proposition)
    deriving DecidableEq, Hashable

  inductive Arguments where
    | nil
    | entity (e : Entity) (rest : Arguments)
    | proposition (p : Proposition) (rest : Arguments)
    deriving DecidableEq, Hashable
end

abbrev Argument := Entity ⊕ Proposition

def Relation.apply (r : Relation) (args : List Argument := [])
    (confidence : Option Confidence := none) : Proposition :=
  .atom r (args.foldr (fun arg rest => match arg with
    | .inl e => .entity e rest
    | .inr p => .proposition p rest) .nil) confidence

def Proposition.equivalent (p q : Proposition) : Proposition :=
  .conj (.implies p q) (.implies q p)

/-- The entire proof calculus. Negation is explicit syntax. Relation arguments
    are quoted, so no rule can project a premise from a person's attitude. -/
inductive Derivable (Γ : List Proposition) : Proposition → Prop where
  | premise {p} : p ∈ Γ → Derivable Γ p
  | andIntro {p q} : Derivable Γ p → Derivable Γ q → Derivable Γ (.conj p q)
  | andLeft {p q} : Derivable Γ (.conj p q) → Derivable Γ p
  | andRight {p q} : Derivable Γ (.conj p q) → Derivable Γ q
  | orLeft {p q} : Derivable Γ p → Derivable Γ (.disj p q)
  | orRight {p q} : Derivable Γ q → Derivable Γ (.disj p q)
  | modusPonens {p q} : Derivable Γ (.implies p q) → Derivable Γ p → Derivable Γ q

end MemLean
