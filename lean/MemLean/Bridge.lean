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

-- All factors are finite decimals. The denominator divides 10^log2(den)
-- since its only possible prime factors are 2 and 5.
private def decimal (r : Rat) : Json :=
  let e := r.den.log2
  .num ⟨r.num * ((10 ^ e : Nat) / r.den), e⟩

private def sideJson : Option Belief.Side → Json
  | none => .null
  | some side => Json.mkObj [
      ("steps", toJson side.steps), ("supplemental", toJson side.supplemental),
      ("confidence", toJson (side.bounds.value?.map decimal)),
      ("bounds", toJson [decimal side.bounds.lo.val, decimal side.bounds.hi.val]),
      ("blockers", toJson side.blockers), ("zero", toJson side.zero)]

private def status {α β} (positive : Option α) (negative : Option β) : String :=
  match positive, negative with
  | some _, some _ => "conflict"
  | some _, none => "supported"
  | none, some _ => "refuted"
  | none, none => "unknown"

private def prior (j : Json) : Except String (Option Probability.Bounds) := do
  if j == .null then return none
  let #[lo, hi] ← j.getArr? | throw "expected a probability interval"
  let lo ← score (← Json.parse (← lo.getStr?))
  let hi ← score (← Json.parse (← hi.getStr?))
  if lo.val > hi.val then throw "inverted probability interval"
  return some ⟨lo, hi⟩

private def run (input : String) : Except String Json := do
  let j ← Json.parse input
  if let .ok xs := j.getObjVal? "authorities" then
    fields j ["authorities"]
    let rows ← (← xs.getArr?).toList.mapM fun x => do
      return BaseLib.Authority.mk (← (← x.getObjVal? "issuer").getStr?)
        (← (← x.getObjVal? "priority").getNat?) (← (← x.getObjVal? "time").getNat?)
    return toJson (BaseLib.winner rows)
  if let .ok p := j.getObjVal? "compare" then
    fields j ["compare", "others"]
    let a ← parseProposition 64 p
    let others ← (← (← j.getObjVal? "others").getArr?).toList.mapM (parseProposition 64)
    return toJson (others.map (BaseLib.incompatible a))
  if let .ok a := j.getObjVal? "agent" then
    fields j ["agent", "opinion"]
    let agent : Entity := ⟨← a.getStr?⟩
    let p ← parseProposition 64 (← j.getObjVal? "opinion")
    let some (content, c) := Scope.readOne agent p | return .null
    return PrivateLib.encode (← Scope.estimate content c)
  fields j ["premises", "goal", "belief", "priors"]
  let premises ← (← (← j.getObjVal? "premises").getArr?).toList.mapM (parseProposition 64)
  let goal ← parseProposition 64 (← j.getObjVal? "goal")
  if let some flag := (j.getObjVal? "belief").toOption then
    if ← flag.getBool? then
      let bounds ← match j.getObjVal? "priors" with
        | .ok a => do (← a.getArr?).toList.mapM prior
        | .error _ => pure []
      let result ← Belief.assess premises goal bounds
      let fields := (if BaseLib.estimateConflict goal result then
        [("estimateConflict", toJson true)] else []) ++ [
        ("status", toJson (status result.positive result.negative)), ("reliable", toJson result.reliable),
        ("positive", sideJson result.positive), ("negative", sideJson result.negative)]
      if let some (item, category) := BaseLib.membership? goal result then
        let membership := Json.mkObj [("item", item.id), ("category", category.id)]
        return Json.mkObj (("membership", membership) :: fields)
      return Json.mkObj fields
  let result := check premises goal
  let fields := [("status", toJson (status result.positive result.negative)), ("positive", indices result.positive),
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
