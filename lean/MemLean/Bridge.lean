import MemLean
import Lean.Data.Json

open Lean

namespace MemLean.Bridge

private def fields (j : Json) (allowed : List String) : Except String Unit := do
  for key in (← j.getObj?).keys do
    unless allowed.contains key do throw s!"unexpected field: {key}"

private def kind (j : Json) : Except String String := do
  (← j.getObjVal? "kind").getStr?

private def identifier (j : Json) (expected : String) : Except String String := do
  fields j ["kind", "id"]
  unless (← kind j) == expected do throw s!"expected {expected}"
  let id ← (← j.getObjVal? "id").getStr?
  if id.trimAscii.isEmpty then throw s!"empty {expected} id"
  return id

private def score (j : Json) : Except String Confidence := do
  let n ← j.getNum?
  if n.exponent > 1024 then throw "confidence exponent too large"
  let value := mkRat n.mantissa (10 ^ n.exponent)
  if h : 0 ≤ value ∧ value ≤ 1 then return ⟨value, h⟩
  throw "confidence must be between 0 and 1"

private def parseProposition : Nat → Json → Except String Proposition
  | 0, _ => .error "proposition nesting exceeds 64"
  | depth + 1, j => do
    let tag ← kind j
    match tag with
    | "Apply" =>
      fields j ["kind", "relation", "args", "confidence"]
      let r : Relation := ⟨← identifier (← j.getObjVal? "relation") "Relation"⟩
      let args : List Argument ← (← (← j.getObjVal? "args").getArr?).toList.mapM fun arg => do
        if (← kind arg) == "Entity" then
          return .inl ⟨← identifier arg "Entity"⟩
        return .inr (← parseProposition depth arg)
      let confidence ← ((j.getObjVal? "confidence").toOption).mapM score
      if r.id == "关联" then
        match args with
        | [.inr p, .inr q] => return Lib.association p q confidence
        | _ => throw "关联 requires (Proposition, Proposition)"
      return r.apply args confidence
    | "Not" =>
      fields j ["kind", "of"]
      return .neg (← parseProposition depth (← j.getObjVal? "of"))
    | "And" | "Or" | "Implies" =>
      fields j ["kind", "left", "right"]
      let p ← parseProposition depth (← j.getObjVal? "left")
      let q ← parseProposition depth (← j.getObjVal? "right")
      return if tag == "And" then .conj p q else if tag == "Or" then .disj p q else .implies p q
    | _ => throw s!"unknown proposition kind: {tag}"

private def indices {Γ p} (ev : Option (Evidence Γ p)) : Json :=
  toJson (ev.map fun e => e.used.toList.mergeSort)

private def run (input : String) : Except String Json := do
  let j ← Json.parse input
  fields j ["premises", "goal"]
  let premises ← (← (← j.getObjVal? "premises").getArr?).toList.mapM (parseProposition 64)
  let goal ← parseProposition 64 (← j.getObjVal? "goal")
  let result := check premises goal
  let status := match result.positive, result.negative with
    | some _, some _ => "conflict"
    | some _, none => "supported"
    | none, some _ => "refuted"
    | none, none => "unknown"
  let fields := [("status", status), ("positive", indices result.positive),
    ("negative", indices result.negative)]
  if let some ev := Lib.retrievalEvidence? result then
    return Json.mkObj (("association", indices (some ev)) :: fields)
  return Json.mkObj fields

@[export memlean_check_json]
def checkJson (input : String) : String :=
  match run input with
  | .ok result => result.compress
  | .error message => (Json.mkObj [("error", message)]).compress

end MemLean.Bridge
