import MemLean.Core

namespace MemLean.Core.BaseLib

inductive Slot where
  | entity | proposition | either
  deriving DecidableEq

inductive Meaning where
  | opaqueRelation | agrees | opposes | reports | occurrence | qualifies
  | membership | disambiguates | association | time | place | origin | manner
  | implies | requires | conjunction | disjunction | equivalent | excludes
  deriving DecidableEq, Repr

structure Definition where
  subject : Slot
  object : Slot
  meaning : Meaning

/-- Each reserved relation is introduced together with its endpoint sorts
    and interpretation. New vocabulary is always allowed. -/
def define (r : Relation) : Definition :=
  match r.id with
  | "认为" | "赞同" => ⟨.entity, .proposition, .agrees⟩
  | "反对" => ⟨.entity, .proposition, .opposes⟩
  | "曾说过" => ⟨.entity, .proposition, .reports⟩
  | "发生在" => ⟨.proposition, .entity, .occurrence⟩
  | "适用于" => ⟨.proposition, .either, .qualifies⟩
  | "属于类别" => ⟨.entity, .entity, .membership⟩
  | "消歧义" => ⟨.entity, .entity, .disambiguates⟩
  | "关联" => ⟨.proposition, .proposition, .association⟩
  | "时间" => ⟨.entity, .entity, .time⟩
  | "地点" => ⟨.entity, .entity, .place⟩
  | "原文来自" => ⟨.proposition, .entity, .origin⟩
  | "方式" => ⟨.entity, .entity, .manner⟩
  | "前提于" => ⟨.proposition, .proposition, .requires⟩
  | "蕴含" | "包含" | "成立需要" => ⟨.proposition, .proposition, .implies⟩
  | "且" => ⟨.proposition, .proposition, .conjunction⟩
  | "或" => ⟨.proposition, .proposition, .disjunction⟩
  | "等价" => ⟨.proposition, .proposition, .equivalent⟩
  | "互斥" => ⟨.proposition, .proposition, .excludes⟩
  | _ => ⟨.either, .either, .opaqueRelation⟩

def Slot.accepts : Slot → Term → Bool
  | .entity, .entity _ | .proposition, .proposition _ | .either, _ => true
  | _, _ => false

def Definition.accepts (d : Definition) (s o : Term) : Bool :=
  d.subject.accepts s && d.object.accepts o

def link (a : Proposition) (name : String) (b : Proposition) : Proposition :=
  .triple (.proposition a) ⟨name⟩ (.proposition b)

def sense (label target : Entity) : Proposition :=
  .triple (.entity label) ⟨"消歧义"⟩ (.entity target)

def membership (item category : Entity) (c : Option Confidence := none) : Proposition :=
  .triple (.entity item) ⟨"属于类别"⟩ (.entity category) c

def appliesTo (p : Proposition) (context : Term) : Proposition :=
  .triple (.proposition p) ⟨"适用于"⟩ context

def report (who : Entity) (p : Proposition) (c : Option Confidence := none) : Proposition :=
  .triple (.entity who) ⟨"曾说过"⟩ (.proposition p) c

namespace Scope

def readOne (agent : Entity) : Proposition → Option (Proposition × Option Confidence)
  | .triple (.entity who) r (.proposition p) c false =>
    if who != agent then none else
    match (define r).meaning with
    | .agrees => some (p, c)
    | .opposes => some (p.flip, c)
    | _ => none
  | _ => none

def opinion (a : Entity) (p : Proposition) (c : Option Confidence) : Proposition :=
  .triple (.entity a) ⟨"认为"⟩ (.proposition p) c

theorem isolated {a b : Entity} (h : b ≠ a) (p : Proposition) (c : Option Confidence) :
    readOne a (opinion b p c) = none := by simp [readOne, opinion, h]

theorem singleLayer (a b : Entity) (p : Proposition) (c d : Option Confidence) :
    readOne a (opinion a (opinion b p c) d) = some (opinion b p c, d) := by
  simp [readOne, opinion, define]

theorem agreement (a b : Entity) (p : Proposition) (c : Option Confidence) :
    readOne a (.triple (.entity b) ⟨"赞同"⟩ (.proposition p) c) =
    readOne a (opinion b p c) := by simp [readOne, opinion, define]

theorem opposition (a : Entity) (p : Proposition) (c : Option Confidence) :
    readOne a (.triple (.entity a) ⟨"反对"⟩ (.proposition p) c) =
    some (p.flip, c) := by simp [readOne, define]

theorem denied (a : Entity) (p : Proposition) (c : Option Confidence) :
    readOne a (opinion a p c).flip = none := rfl

theorem quotation (a b : Entity) (p : Proposition) (c : Option Confidence) :
    readOne a (report b p c) = none := by
  simp [readOne, report, define]

def estimate (p : Proposition) (c : Option Confidence) : Except String Proposition := do
  let .triple _ r _ _ n := p
  if !n && (match (define r).meaning with
    | .implies | .requires => true
    | _ => false) then
    if let some d := c then
      if d.val != 1 then throw "rule adoption requires unit strength or no outer score"
    return p
  return p.withScore c

end Scope

namespace Event

def occurrence (action : Proposition) (event : Entity) : Proposition :=
  .triple (.proposition action) ⟨"发生在"⟩ (.entity event)

def time (event when : Entity) : Proposition :=
  .triple (.entity event) ⟨"时间"⟩ (.entity when)

def place (event whereAt : Entity) : Proposition :=
  .triple (.entity event) ⟨"地点"⟩ (.entity whereAt)

def manner (event how : Entity) : Proposition :=
  .triple (.entity event) ⟨"方式"⟩ (.entity how)

def source (p : Proposition) (what : Entity) : Proposition :=
  .triple (.proposition p) ⟨"原文来自"⟩ (.entity what)

theorem identity (p q : Proposition) (e f : Entity) :
    occurrence p e = occurrence q f ↔ p = q ∧ e = f := by simp [occurrence]

end Event
end MemLean.Core.BaseLib
