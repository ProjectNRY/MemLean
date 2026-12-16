import MemLean.Core.BaseLib

namespace MemLean.Core.CommonLib
open MemLean.Core.BaseLib

def owner : Entity := ⟨"常识"⟩
def apple : Entity := ⟨"苹果"⟩
def company : Entity := ⟨"苹果公司"⟩
def fruit : Entity := ⟨"苹果（水果）"⟩
def macbook : Entity := ⟨"MacBook"⟩
def notebooks : Entity := ⟨"苹果笔记本"⟩
def equalTo : Relation := ⟨"等于"⟩
def risesAt : Relation := ⟨"升起于"⟩

def sumClaim (a b c : Nat) : Proposition :=
  .triple (.entity ⟨toString a ++ "+" ++ toString b⟩) equalTo (.entity ⟨toString c⟩)

-- Only this constructor interprets the operands as natural numbers.
def sumBelief (a b c : Nat) : Proposition :=
  let p := sumClaim a b c
  if a + b = c then p else p.flip

theorem sum_supported (a b c : Nat) (h : a + b = c) :
    sumBelief a b c = sumClaim a b c := by simp [sumBelief, h]

theorem sum_refuted (a b c : Nat) (h : a + b ≠ c) :
    sumBelief a b c = (sumClaim a b c).flip := by simp [sumBelief, h]

def sunrise (direction : String) : Proposition :=
  .triple (.entity ⟨"太阳"⟩) risesAt (.entity ⟨direction⟩)

/-- As with an individual program, the entries are the signed contents of
    the owner's beliefs. Recall uses these as its default shared premises. -/
def library : Library where
  owner := owner
  declaredEntities := [apple, company, fruit, macbook, notebooks]
  declaredRelations := [equalTo, risesAt]
  entries := [
    given "two" (sumBelief 1 1 2),
    given "three" (sumBelief 1 1 3),
    given "east" (sunrise "东边"),
    given "west" (sunrise "西边").flip,
    given "fruit" (sense apple fruit),
    given "company" (sense apple company),
    given "macbook" (membership macbook notebooks)]

end MemLean.Core.CommonLib
