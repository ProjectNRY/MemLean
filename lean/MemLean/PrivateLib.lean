import MemLean.Belief
import Lean.Data.Json

namespace MemLean.PrivateLib
open Lean Probability

abbrev logical := Belief.logical

/-- The proof depends on the selected hypotheses. It is not an axiom of Lean. -/
structure Entry where
  key : String
  goal : Proposition
  sources : List Proposition
  proof : Derivable (sources.map logical) (logical goal)
  priors : List (Option Bounds) := []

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
    | .atom r args c => Json.mkObj ([
        ("kind", toJson "Apply"), ("relation", ident "Relation" r.id), ("args", .arr (arguments args).toArray)]
        ++ (c.toList.map fun x => ("confidence", decimal x.val)))
    | .neg p => Json.mkObj [("kind", toJson "Not"), ("of", encode p)]
    | .implies a b => Json.mkObj [("kind", toJson "Implies"), ("left", encode a), ("right", encode b)]
    | _ => .null

  private def arguments : Arguments → List Json
    | .nil => []
    | .entity e rest => ident "Entity" e.id :: arguments rest
    | .proposition p rest => encode p :: arguments rest
end

/-- Export only the selected prior or rule. The hypotheses remain available
    to Lean consumers of this module, outside the receiving database. -/
def Entry.exportJson (e : Entry) : Except String Json := do
  let fields := [("key", toJson e.key), ("value", encode e.goal)]
  if e.sources == [e.goal] && e.priors.isEmpty then return Json.mkObj fields
  let r ← Belief.assess e.sources e.goal e.priors
  let some side := r.positive | throw "unproved private belief"
  unless r.reliable do throw "unreliable private belief"
  let b := side.bounds
  let range := [(decimal b.lo.val).compress, (decimal b.hi.val).compress]
  return Json.mkObj (("prior", toJson range) :: fields)

def emit (entries : List Entry) : IO Unit := do
  match entries.mapM Entry.exportJson with
  | .ok rows => IO.println (Json.arr rows.toArray).compress
  | .error msg => throw (IO.userError msg)

end MemLean.PrivateLib
