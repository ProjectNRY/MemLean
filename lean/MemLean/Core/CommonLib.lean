import MemLean.Core.BaseLib

namespace MemLean.Core.CommonLib
open MemLean.Core.BaseLib

def owner : Entity := ⟨"常识"⟩
def apple : Entity := ⟨"苹果"⟩
def company : Entity := ⟨"苹果_(公司)"⟩
def fruit : Entity := ⟨"苹果_(水果)"⟩
def macbook : Entity := ⟨"MacBook"⟩
def notebooks : Entity := ⟨"苹果笔记本"⟩
def equalTo : Relation := ⟨"等于"⟩
def risesAt : Relation := ⟨"升起于"⟩

def age : Declaration where
  name := "年龄"
  aliases := ["年龄是", "属性:年龄"]
  signature := ⟨.entity, .entity, .opaqueRelation⟩
  gloss := "人或事物在某一时点的年龄，以岁数等表示。注意区分年龄和持续时长。"
  suggestions := [⟨⟨"限定"⟩, "核对年龄对应的时间。仅在有依据时限定到该时点，发言时间和适用时间可能不同。"⟩]
  related := [⟨"出生日期"⟩]

def profession : Declaration where
  name := "职业是"
  aliases := ["职业", "属性:职业"]
  signature := ⟨.entity, .entity, .opaqueRelation⟩
  gloss := "主语本人所从事的职业。区分实际职业、愿望和扮演的角色。"
  related := [⟨"类别"⟩]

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
  declarations := [age, profession]
  entries := [
    given "two" (sumBelief 1 1 2),
    given "three" (sumBelief 1 1 3),
    given "east" (sunrise "东边"),
    given "west" (sunrise "西边").flip,
    given "fruit" (sense apple fruit),
    given "company" (sense apple company),
    given "macbook" (membership macbook notebooks)]

end MemLean.Core.CommonLib
