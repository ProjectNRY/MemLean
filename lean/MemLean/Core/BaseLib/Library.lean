import MemLean.Belief
import Lean.Data.Json

namespace MemLean.Core.BaseLib
open Lean Probability

/-- Advice about a relation is part of its declaration. The referenced
    operation acts on a draft, never on a relation as a term. -/
structure Suggestion where
  relation : Relation
  prompt : String

structure Declaration extends Vocabulary where
  suggestions : List Suggestion := []
  related : List Relation := []

/-- The proof depends on the selected hypotheses. It is not an axiom of Lean. -/
structure Entry where
  key : String
  goal : Proposition
  sources : List Proposition
  proof : Derivable (Qualification.hypotheses sources goal) (logical goal)
  priors : List (Option Bounds) := []

/-- A public or personal prior program. Only the listed goals become
    premises. Entities used solely in proofs are omitted from the index. -/
structure Library where
  owner : Entity
  entries : List Entry := []
  declaredEntities : List Entity := []
  declaredRelations : List Relation := []
  declarations : List Declaration := []

namespace Library

def propositions (lib : Library) : List Proposition := lib.entries.map (·.goal)

theorem declarations_preserve_premises (lib : Library) (ds : List Declaration) :
    ({ lib with declarations := ds } : Library).propositions = lib.propositions := rfl

private def collect {α : Type} (entity : Entity → List α) (relation : Relation → List α) :
    Term → List α
  | .entity e => entity e
  | .proposition (.triple s r o _ _) =>
    collect entity relation s ++ relation r ++ collect entity relation o

def entities (lib : Library) : List Entity :=
  let referenced := lib.propositions.flatMap fun p =>
    collect (fun e => [e]) (fun _ => []) (.proposition p)
  (lib.owner :: (lib.declaredEntities ++ referenced)).eraseDups

/-- One vocabulary for every program. Non-reserved predicates retain the
    ordinary open signature, and only canonical spellings enter this list. -/
def relations (lib : Library) : List Relation :=
  let extra := lib.propositions.flatMap fun p =>
    collect (fun _ => []) (fun r => [standard r]) (.proposition p)
  (vocabulary.map (fun row => Relation.mk row.name) ++ lib.declaredRelations.map standard ++
    lib.declarations.map (fun d => Relation.mk d.name) ++ extra).eraseDups

-- A handwritten proof must use the declared predicate itself. Rewriting a
-- private alias in a compiled goal could change the identity of a premise.
private def checkTerm (ds : List Declaration) : Term → Except String Unit
  | .entity _ => pure ()
  | .proposition (.triple s r o _ _) => do
    if let some d := ds.find? (fun d => d.name == r.id || d.aliases.contains r.id) then
      unless r.id == d.name do throw s!"use canonical relation {d.name} in the library"
      unless d.signature.accepts s o do throw s!"invalid endpoints for {d.name}"
    checkTerm ds s
    checkTerm ds o

-- New predicates can narrow the endpoint sorts, but a declaration cannot
-- grant a logical rule or change the interpretation of an existing operator.
def validateDeclarations (lib : Library) : Except String Unit := do
  let mut used := vocabulary.flatMap fun d => d.name :: d.aliases
  for d in lib.declarations do
    unless d.signature.meaning == .opaqueRelation do
      throw s!"new relation {d.name} cannot declare a built-in logical meaning"
    for id in d.name :: d.aliases do
      if id.trimAscii.isEmpty || id.trimAscii.toString != id || id.length > 128 || used.contains id then
        throw s!"invalid or duplicate relation spelling: {id}"
      used := id :: used
    for hint in d.suggestions do
      if hint.relation.id.trimAscii.isEmpty || hint.prompt.trimAscii.isEmpty then
        throw s!"empty suggestion for {d.name}"
    for other in d.related do
      if other.id.trimAscii.isEmpty then throw s!"empty reference for {d.name}"
  unless lib.declarations.isEmpty do
    for e in lib.entries do
      for p in e.goal :: e.sources do checkTerm lib.declarations (.proposition p)

end Library

def Slot.label : Slot → String
  | .entity => "Entity"
  | .proposition => "Proposition"
  | .either => "Either"

def Declaration.toJson (d : Declaration) : Json :=
  let hints := d.suggestions.map fun h =>
    Json.mkObj [("relation", Lean.toJson h.relation.id), ("prompt", Lean.toJson h.prompt)]
  Json.mkObj [("id", Lean.toJson d.name), ("aliases", Lean.toJson d.aliases),
    ("subject", Lean.toJson d.signature.subject.label), ("object", Lean.toJson d.signature.object.label),
    ("meaning", Lean.toJson "opaqueRelation"), ("gloss", Lean.toJson d.gloss),
    ("suggestions", .arr hints.toArray), ("related", Lean.toJson (d.related.map (·.id)))]

def given (key : String) (p : Proposition) : Entry :=
  { key, goal := p, sources := [p], proof := .premise (.head _) }

theorem useSource (Γ : List Proposition) (p : Proposition) (i : Nat)
    (h : Γ[i]? = some p) : Derivable (Γ.map logical) (logical p) :=
  .premise (List.mem_map_of_mem (List.mem_of_getElem? h))

-- Decimal strings retain the exact endpoints when a prior crosses the JS
-- bridge. All factors are finite base-ten fractions.
private def decimal (r : Rat) : Json :=
  let e := r.den.log2
  .num ⟨r.num * ((10 ^ e : Nat) / r.den), e⟩

private def ident (tag id : String) := Json.mkObj [("kind", toJson tag), ("id", toJson id)]

mutual
  def encode : Proposition → Json
    | .triple a r b c n => Json.mkObj [
        ("kind", toJson "Apply"), ("relation", ident "Relation" r.id),
        ("args", .arr #[term a, term b]), ("negated", toJson n), ("confidence", decimal c.val)]

  def term : Term → Json
    | .entity e => ident "Entity" e.id
    | .proposition p => encode p
end

/-- Export only the selected prior or rule. The hypotheses remain available
    to Lean consumers of this module, outside the receiving database. -/
def Entry.exportJson (e : Entry) : Except String Json := do
  -- Handwritten libraries may use surface spellings. Recheck all evidence
  -- with the same identities that the receiving graph will use.
  let goal ← standardize e.goal
  let fields := fun value => [("key", toJson e.key), ("value", encode value)]
  if e.sources == [e.goal] && e.priors.isEmpty then return Json.mkObj (fields goal)
  let sources ← e.sources.mapM standardize
  let r ← Belief.assess sources goal e.priors
  if r.incomplete then throw s!"belief exceeds {inferenceLimit} inference steps"
  let some side := r.positive | throw "unproved belief"
  unless r.reliable do throw "unreliable belief"
  let b := side.bounds
  let range := [(decimal b.lo.val).compress, (decimal b.hi.val).compress]
  let target := if b.value?.isSome then goal.withScore b.lo else goal
  return Json.mkObj (("prior", toJson range) :: fields target)

def Library.exportJson (lib : Library) (catalog : Bool := false) : Except String Json := do
  lib.validateDeclarations
  let rows ← lib.entries.mapM Entry.exportJson
  let index := if catalog then [
    ("entities", toJson (lib.entities.map (·.id))),
    ("relations", toJson (lib.relations.map (·.id))),
    ("declarations", .arr (lib.declarations.map Declaration.toJson).toArray)] else []
  return Json.mkObj ([
    ("owner", toJson lib.owner.id), ("entries", .arr rows.toArray)] ++ index)

def Library.emit (lib : Library) (catalog : Bool := false) : IO Unit := do
  match lib.exportJson catalog with
  | .ok result => IO.println result.compress
  | .error msg => throw (IO.userError msg)

end MemLean.Core.BaseLib
