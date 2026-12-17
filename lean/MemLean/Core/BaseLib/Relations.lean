import MemLean.Core

namespace MemLean.Core.BaseLib

inductive Slot where
  | entity | proposition | either
  deriving DecidableEq

inductive Meaning where
  | opaqueRelation | agrees | opposes | reports | occurrence | qualifies
  | membership | disambiguates | association | time | place | origin | manner
  | trait | state | degree | phase | cause | reference
  | implies | requires | conjunction | disjunction | equivalent | excludes
  deriving DecidableEq, Repr

structure Definition where
  subject : Slot
  object : Slot
  meaning : Meaning

/-- Source descriptions use ordinary entities. The category of an endpoint
    licenses neither an endorsement nor an inference from its Wiki. -/
def Event.category : Entity := ⟨"事件"⟩
def Original.category : Entity := ⟨"原文"⟩

/-- A qualifier describes the proposition in its subject position. Only
    conditions and temporal restrictions admit scoped rule application.
    A manner, place or degree of the antecedent need not describe the result. -/
inductive Qualifier where
  | scope | time | detail
  deriving DecidableEq, Repr

def Definition.qualifier? (d : Definition) : Option Qualifier :=
  match d.meaning with
  | .qualifies => some .scope
  | .time => some .time
  | .place | .manner | .degree | .phase | .cause => some .detail
  | _ => none

def Definition.opensScope (d : Definition) : Bool :=
  match d.qualifier? with
  | some .scope | some .time => true
  | _ => false

def Definition.objectCategory? (d : Definition) : Option Entity :=
  match d.meaning with
  | .occurrence => some Event.category
  | .origin => some Original.category
  | _ => none

/-- A spelling is interchangeable only within an explicitly declared family.
    In particular, having the same Meaning does not make two names identical. -/
structure Vocabulary where
  name : String
  aliases : List String
  signature : Definition
  /-- Retrieval text only. A word in this gloss is never an alias. -/
  gloss : String

/-- One entry carries the signature, interpretation and accepted spellings.
    Names omitted here remain open in Core. -/
def vocabulary : List Vocabulary := [
  ⟨"蕴含", ["推出", "蕴涵", "包含", "成立需要", "充分条件"], ⟨.proposition, .proposition, .implies⟩, "A → B，由前件推得后件，A 是 B 的充分条件"⟩,
  ⟨"前提", ["前提于", "是其前提", "是其必要条件", "必要条件"], ⟨.proposition, .proposition, .requires⟩, "B → A，只有 A 才 B，A 是 B 的必要条件"⟩,
  ⟨"限定", ["适用", "适用于", "限定于"], ⟨.proposition, .either, .qualifies⟩, "命题或规则的适用条件、对象或情境，推导结果保留必要条件。时间另用时间关系"⟩,
  ⟨"认为", ["觉得", "相信"], ⟨.entity, .proposition, .agrees⟩, "某人对命题的判断或看法"⟩,
  ⟨"赞同", ["同意", "赞成", "认可"], ⟨.entity, .proposition, .agrees⟩, "某人支持一个观点"⟩,
  ⟨"反对", ["明确反对", "持反对意见"], ⟨.entity, .proposition, .opposes⟩, "某人赞同命题的否定"⟩,
  ⟨"说", ["言说"], ⟨.entity, .proposition, .reports⟩, "S=(人,说,内容命题)。核对本层的修饰语。说不补时间，明确说过用(S,时间,曾经)，有发言日期时用日期替换曾经。普通引语省略 source，不推定赞同。"⟩,
  ⟨"特征", ["具有特征", "具有特质", "具有特性", "特性"], ⟨.entity, .entity, .trait⟩, "事物的性质、人的性格或特点"⟩,
  ⟨"状态", ["处于状态", "状态为"], ⟨.entity, .entity, .state⟩, "事物的状况或处境，适用时间另行限定"⟩,
  ⟨"程度", ["程度为", "程度是"], ⟨.proposition, .entity, .degree⟩, "性质或状态有多强，如很、格外、有点"⟩,
  ⟨"发生在", ["发生于", "归入事件"], ⟨.proposition, .entity, .occurrence⟩, "把一次动作归到具体事件"⟩,
  ⟨"时间", ["时间为", "发生时间"], ⟨.either, .either, .time⟩, "命题何时适用或事件何时发生。相对时间有明确参照时用 (时间值,参照,锚点) 作宾语"⟩,
  ⟨"参照", ["相对于"], ⟨.entity, .either, .reference⟩, "相对时间所依据的事件、时点或已限定的时间。保留原句的参照，不随查询时间移动"⟩,
  ⟨"进程", ["进度阶段"], ⟨.either, .entity, .phase⟩, "动作处于哪个阶段，如进行中、已完成"⟩,
  ⟨"地点", ["地点为", "发生地点"], ⟨.either, .entity, .place⟩, "命题涉及的场所或事件发生的位置"⟩,
  ⟨"方式", ["方式为", "进行方式"], ⟨.either, .entity, .manner⟩, "动作或事件的途径、媒介或手段"⟩,
  ⟨"原因", ["缘由"], ⟨.either, .either, .cause⟩, "动作、状态或事件的原因。与原文出处、逻辑前提分别记录"⟩,
  ⟨"原文", ["原文来自", "原文编号"], ⟨.proposition, .entity, .origin⟩, "指向原文实体，原始消息或文档正文保存在该实体的 Wiki"⟩,
  ⟨"类别", ["属于类别", "归类为", "是一种"], ⟨.entity, .entity, .membership⟩, "一个实例所属的分类"⟩,
  ⟨"消歧", ["消歧义", "义项"], ⟨.entity, .entity, .disambiguates⟩, "区分同名事物，从名称指向具体义项"⟩,
  ⟨"关联", ["关联于", "相关"], ⟨.proposition, .proposition, .association⟩, "两条命题间有联系，仅辅助检索"⟩,
  ⟨"且", ["并且", "合取"], ⟨.proposition, .proposition, .conjunction⟩, "两项同时成立"⟩,
  ⟨"或", ["或者", "析取"], ⟨.proposition, .proposition, .disjunction⟩, "两项中至少一项成立"⟩,
  ⟨"等价", ["等价于", "当且仅当"], ⟨.proposition, .proposition, .equivalent⟩, "左右互为充分必要条件，双向推导"⟩,
  ⟨"互斥", ["互斥于", "不能同时成立"], ⟨.proposition, .proposition, .excludes⟩, "两项相互排斥，任一项排除另一项"⟩
]

theorem unique_spellings :
    (vocabulary.flatMap fun entry => entry.name :: entry.aliases).Nodup := by decide

def vocabulary? (r : Relation) : Option Vocabulary :=
  vocabulary.find? fun entry => entry.name == r.id || entry.aliases.contains r.id

def standard (r : Relation) : Relation :=
  match vocabulary? r with
  | some entry => ⟨entry.name⟩
  | none => r

theorem standard_idempotent (r : Relation) : standard (standard r) = standard r := by
  have fixed : vocabulary.all (fun e => standard ⟨e.name⟩ == ⟨e.name⟩) = true := by decide
  unfold standard at *
  cases h : vocabulary? r with
  | none => simp [h]
  | some entry =>
    exact eq_of_beq (List.all_eq_true.mp fixed entry (List.mem_of_find?_eq_some h))

/-- Each reserved relation is introduced together with its endpoint sorts
    and interpretation. New vocabulary is always allowed. -/
def define (r : Relation) : Definition :=
  match vocabulary? r with
  | some entry => entry.signature
  | none => ⟨.either, .either, .opaqueRelation⟩

def Slot.accepts : Slot → Term → Bool
  | .entity, .entity _ | .proposition, .proposition _ | .either, _ => true
  | _, _ => false

def Definition.accepts (d : Definition) (s o : Term) : Bool :=
  d.subject.accepts s && d.object.accepts o

/-- Parse each node exactly once, after checking its children. Only the
    predicate is normalized. Entity names, signs and estimates are literal. -/
def checkedTriple (s : Term) (r : Relation) (o : Term) (c : Confidence)
    (n : Bool) : Except String Proposition := do
  let name := standard r
  unless (define name).accepts s o do throw ("invalid endpoints for " ++ name.id)
  return .triple s name o c n

mutual
  def standardize : Proposition → Except String Proposition
    | .triple s r o c n => do checkedTriple (← standardTerm s) r (← standardTerm o) c n

  def standardTerm : Term → Except String Term
    | .entity e => pure (.entity e)
    | .proposition p => .proposition <$> standardize p
end

def link (a : Proposition) (name : String) (b : Proposition) : Proposition :=
  .triple (.proposition a) ⟨name⟩ (.proposition b)

def sense (label target : Entity) : Proposition :=
  .triple (.entity label) ⟨"消歧"⟩ (.entity target)

def membership (item category : Entity) (c : Confidence := Confidence.one) : Proposition :=
  .triple (.entity item) ⟨"类别"⟩ (.entity category) c

namespace Attribute

def trait (item property : Entity) : Proposition :=
  .triple (.entity item) ⟨"特征"⟩ (.entity property)

def state (item value : Entity) : Proposition :=
  .triple (.entity item) ⟨"状态"⟩ (.entity value)

def degree (p : Proposition) (level : Entity) : Proposition :=
  .triple (.proposition p) ⟨"程度"⟩ (.entity level)

/-- The caller identified a trait and, optionally, its degree. Neither
    vocabulary membership nor a probability estimate is required. -/
def adjective (item property : Entity) (level : Option Entity) : Proposition :=
  match level with
  | none => trait item property
  | some d => degree (trait item property) d

theorem adjective_preserves_trait (item property d : Entity) :
    adjective item property (some d) = degree (adjective item property none) d := rfl

theorem degree_identity (p q : Proposition) (d e : Entity) :
    degree p d = degree q e ↔ p = q ∧ d = e := by simp [degree]

end Attribute

def appliesTo (p : Proposition) (context : Term) : Proposition :=
  .triple (.proposition p) ⟨"限定"⟩ context

namespace Temporal

def past : Entity := ⟨"曾经"⟩
def present : Entity := ⟨"现在"⟩
def future : Entity := ⟨"未来"⟩
def values : List Entity := [past, present, future]

def relative (value : Entity) (anchor : Term) : Term :=
  .proposition (.triple (.entity value) ⟨"参照"⟩ anchor)

def during (p : Proposition) (t : Term) : Proposition :=
  .triple (.proposition p) ⟨"时间"⟩ t

theorem reference_identity (p : Proposition) (v : Entity) (a b : Term) :
    during p (relative v a) = during p (relative v b) ↔ a = b := by
  simp [during, relative]

end Temporal

def report (who : Entity) (p : Proposition) (c : Confidence := Confidence.one) : Proposition :=
  .triple (.entity who) ⟨"说"⟩ (.proposition p) c

namespace Scope

def readOne (agent : Entity) : Proposition → Option (Proposition × Confidence)
  | .triple (.entity who) r (.proposition p) c false =>
    if who != agent then none else
    match (define r).meaning with
    | .agrees => some (p, c)
    | .opposes => some (p.flip, c)
    | _ => none
  | _ => none

def opinion (a : Entity) (p : Proposition) (c : Confidence) : Proposition :=
  .triple (.entity a) ⟨"认为"⟩ (.proposition p) c

theorem isolated {a b : Entity} (h : b ≠ a) (p : Proposition) (c : Confidence) :
    readOne a (opinion b p c) = none := by simp [readOne, opinion, h]

theorem singleLayer (a b : Entity) (p : Proposition) (c d : Confidence) :
    readOne a (opinion a (opinion b p c) d) = some (opinion b p c, d) := by
  simp [readOne, opinion]
  rfl

theorem agreement (a b : Entity) (p : Proposition) (c : Confidence) :
    readOne a (.triple (.entity b) ⟨"赞同"⟩ (.proposition p) c) =
    readOne a (opinion b p c) := by rfl

theorem opposition (a : Entity) (p : Proposition) (c : Confidence) :
    readOne a (.triple (.entity a) ⟨"反对"⟩ (.proposition p) c) =
    some (p.flip, c) := by
  simp [readOne]
  rfl

theorem denied (a : Entity) (p : Proposition) (c : Confidence) :
    readOne a (opinion a p c).flip = none := rfl

theorem quotation (a b : Entity) (p : Proposition) (c : Confidence) :
    readOne a (report b p c) = none := by
  simp [readOne, report]
  intro _
  rfl

theorem timed_opinion (a b : Entity) (p : Proposition) (c : Confidence) (t : Term) :
    readOne a (Temporal.during (opinion b p c) t) = none := rfl

def conditional (r : Relation) : Bool :=
  match (define r).meaning with
    | .implies | .requires => true
    | _ => false

def estimate (p : Proposition) (c : Confidence) : Except String Proposition := do
  let .triple _ r _ _ n := p
  if !n && conditional r then
    if c.val != 1 then throw "rule adoption requires unit strength"
    return p
  return p.withScore c

def project (agent : Entity) (p : Proposition) : Except String (Option Proposition) := do
  let some (content, c) := readOne agent p | return none
  return some (← estimate content c)

/-- A view of an internalized premise, without a second stored opinion.
    Rule probabilities belong to the conditional inside the quotation. -/
def declaration (who : Entity) : Proposition → Proposition
  | .triple s r o c true =>
    .triple (.entity who) ⟨"反对"⟩ (.proposition (.triple s r o)) c
  | .triple s r o c false =>
    if conditional r then
      .triple (.entity who) ⟨"赞同"⟩ (.proposition (.triple s r o c))
    else .triple (.entity who) ⟨"赞同"⟩ (.proposition (.triple s r o)) c

theorem read_declaration (who : Entity) (p : Proposition) :
    project who (declaration who p) = .ok (some p) := by
  have agree (q : Proposition) (c : Confidence) :
      readOne who (.triple (.entity who) ⟨"赞同"⟩ (.proposition q) c) = some (q, c) := by
    simp [readOne]
    rfl
  match p with
  | .triple s r o c true =>
    rw [declaration, project, opposition]
    rfl
  | .triple s r o c false =>
    rw [declaration]
    split <;> rename_i h <;> rw [project, agree] <;>
      simp [estimate, h, Proposition.withScore, Confidence.one] <;> rfl

/-- Reading a confidence on a graded description preserves the modifier.
    The word describing the property never supplies a numeric estimate. -/
theorem graded (a : Entity) (p : Proposition) (d : Entity) (c : Confidence) :
    readOne a (opinion a (Attribute.degree p d) c) = some (Attribute.degree p d, c) ∧
    estimate (Attribute.degree p d) c = .ok ((Attribute.degree p d).withScore c) := by
  constructor
  · simp [readOne, opinion]
    rfl
  · rfl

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
  .triple (.proposition p) ⟨"原文"⟩ (.entity what)

theorem identity (p q : Proposition) (e f : Entity) :
    occurrence p e = occurrence q f ↔ p = q ∧ e = f := by simp [occurrence]

end Event
end MemLean.Core.BaseLib
