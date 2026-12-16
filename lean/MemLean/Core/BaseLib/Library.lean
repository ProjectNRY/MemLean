import MemLean.Belief
import Lean.Data.Json

namespace MemLean.Core.BaseLib
open Lean Probability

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

namespace Library

def propositions (lib : Library) : List Proposition := lib.entries.map (·.goal)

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
  (vocabulary.map (fun row => Relation.mk row.name) ++ lib.declaredRelations.map standard ++ extra).eraseDups

end Library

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
  let rows ← lib.entries.mapM Entry.exportJson
  let index := if catalog then [
    ("entities", toJson (lib.entities.map (·.id))),
    ("relations", toJson (lib.relations.map (·.id)))] else []
  return Json.mkObj ([
    ("owner", toJson lib.owner.id), ("entries", .arr rows.toArray)] ++ index)

def Library.emit (lib : Library) (catalog : Bool := false) : IO Unit := do
  match lib.exportJson catalog with
  | .ok result => IO.println result.compress
  | .error msg => throw (IO.userError msg)

end MemLean.Core.BaseLib
