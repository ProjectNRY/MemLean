import MemLean
import Lean.Data.Json

open Lean

namespace MemLean.Bridge
open Core.BaseLib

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
    fields j ["kind", "relation", "args", "confidence", "negated"]
    unless (← kind j) == "Apply" do throw "expected binary triple"
    let r : Relation := ⟨← identifier (← j.getObjVal? "relation") "Relation"⟩
    let #[a,b] ← (← j.getObjVal? "args").getArr? | throw "expected exactly two endpoints"
    let endpoint := fun t => do
      if (← kind t) == "Entity" then
        return Term.entity ⟨← identifier t "Entity"⟩
      return Term.proposition (← parseProposition depth t)
    let l ← endpoint a
    let o ← endpoint b
    let c ← match j.getObjVal? "confidence" with
      | .ok x => score x
      | .error _ => pure Confidence.one
    let n ← (← j.getObjVal? "negated").getBool?
    let p ← checkedTriple l r o c n
    if proofSize p > 2048 then throw "logical expansion exceeds budget"
    return p

private def parseTerm (t : Json) : Except String Term := do
  if (← kind t) == "Entity" then return .entity ⟨← identifier t "Entity"⟩
  return .proposition (← parseProposition 64 t)

private def pattern (j : Json) : Except String Pattern := do
  fields j ["relation", "args", "negated"]
  let #[a,b] ← (← j.getObjVal? "args").getArr? | throw "expected exactly two endpoints"
  if a != .null && b != .null then throw "missing query variable"
  let slot := fun t => if t == Json.null then pure none else some <$> parseTerm t
  let r := standard ⟨← (← j.getObjVal? "relation").getStr?⟩
  return ⟨← slot a, r, ← slot b, ← (← j.getObjVal? "negated").getBool?⟩

private def indices {Γ p} (ev : Option (Evidence Γ p)) : Json :=
  toJson (ev.map fun e => e.used.eraseDups.mergeSort)

-- All factors are finite decimals. The denominator divides 10^log2(den)
-- since its only possible prime factors are 2 and 5.
private def decimal (r : Rat) : Json :=
  let e := r.den.log2
  .num ⟨r.num * ((10 ^ e : Nat) / r.den), e⟩

private def distributionJson : Probability.Distribution.Result → Json
  | .budget => Json.mkObj [("status", toJson "budget")]
  | .infeasible => Json.mkObj [("status", toJson "infeasible")]
  | .optimal lo hi => Json.mkObj [("status", toJson "optimal"),
    ("exact", toJson [s!"{lo.num}/{lo.den}", s!"{hi.num}/{hi.den}"])]

private def sideJson : Option Belief.Side → Json
  | none => .null
  | some side => Json.mkObj (side.distribution.toList.map (fun d => ("distribution", distributionJson d)) ++ [
      ("steps", toJson side.steps), ("inferenceSteps", toJson side.inferenceSteps),
      ("supplemental", toJson side.supplemental),
      ("confidence", toJson (side.bounds.value?.map decimal)),
      ("bounds", toJson [decimal side.bounds.lo.val, decimal side.bounds.hi.val]),
      ("blockers", toJson side.blockers), ("zero", toJson side.zero)])

private def statusName : Bool × Bool → String
  | (true, true) => "conflict"
  | (true, false) => "supported"
  | (false, true) => "refuted"
  | (false, false) => "unknown"

private def status {α β} (positive : Option α) (negative : Option β) : String :=
  statusName (positive.isSome, negative.isSome)

private def duplicateFields (ids : List Nat) : List (String × Json) :=
  if ids.isEmpty then [] else [("duplicates", toJson ids)]

private instance : ToJson Belief.Comparison where
  toJson
    | .compatible => "compatible"
    | .duplicate => "duplicate"
    | .opposite => "opposite"
    | .probabilityConflict => "probability_conflict"
    | .conflict => "conflict"

private def cutoffFields : List (String × Json) :=
  [("status", toJson "incomplete"), ("reason", toJson "inference_limit"),
   ("maxInferenceSteps", toJson inferenceLimit), ("reliable", toJson false)]

private def incompleteFields : List (String × Json) :=
  cutoffFields ++ [("positive", .null), ("negative", .null)]

private def assessmentFields (v : Belief.Result) : List (String × Json) :=
  if v.incomplete then incompleteFields else
  let conflict := v.positive.any (·.probabilityConflict) || v.negative.any (·.probabilityConflict)
  (if conflict then [("probabilityConflict", toJson true)] else []) ++
  [("status", toJson (status v.positive v.negative)), ("reliable", toJson v.reliable),
   ("positive", sideJson v.positive), ("negative", sideJson v.negative)] ++ duplicateFields v.duplicates

private def parseStatus (j : Json) : Except String (Option (Bool × Bool)) := do
  match ← j.getStr? with
  | "conflict" => return some (true, true)
  | "supported" => return some (true, false)
  | "refuted" => return some (false, true)
  | "unknown" => return some (false, false)
  | "incomplete" => return none
  | _ => throw "unknown batch status"

private def parseQuantifier (j : Json) : Except String Quantifier := do
  match ← j.getStr? with
  | "forall" => return .all
  | "exists" => return .some
  | _ => throw "unknown quantifier"

private def prior (j : Json) : Except String (Option Probability.Bounds) := do
  if j == .null then return none
  let #[lo, hi] ← j.getArr? | throw "expected a probability interval"
  let lo ← score (← Json.parse (← lo.getStr?))
  let hi ← score (← Json.parse (← hi.getStr?))
  if lo.val > hi.val then throw "inverted probability interval"
  return some ⟨lo, hi⟩

private def definitionJson (r : Relation) : Json :=
  let name := standard r
  let d := define name
  let entry := vocabulary? name
  let category := d.objectCategory?.toList.map fun e => ("objectCategory", toJson e.id)
  let qualifier := d.qualifier?.toList.map fun kind =>
    ("qualifier", toJson ((reprStr kind).splitOn ".").getLast!)
  let values := if d.meaning == .time then
    [("suggestedValues", toJson (Temporal.values.map (·.id)))] else []
  Json.mkObj (category ++ qualifier ++ values ++ [("id", toJson name.id), ("aliases", toJson ((entry.map (·.aliases)).getD [])),
    ("gloss", toJson ((entry.map (·.gloss)).getD "")),
    ("subject", toJson (d.subject.label)), ("object", toJson (d.object.label)),
    ("meaning", toJson ((reprStr d.meaning).splitOn ".").getLast!)])

private def run (input : String) : Except String Json := do
  let j ← Json.parse input
  if let .ok attr := j.getObjVal? "adjective" then
    fields j ["adjective", "subject", "degree"]
    let item : Entity := ⟨← (← j.getObjVal? "subject").getStr?⟩
    let property : Entity := ⟨← attr.getStr?⟩
    let degree ← match j.getObjVal? "degree" with
      | .ok d => pure (some (Entity.mk (← d.getStr?)))
      | .error _ => pure none
    return Core.BaseLib.encode (Attribute.adjective item property degree)
  if let .ok flag := j.getObjVal? "base" then
    fields j ["base"]
    unless ← flag.getBool? do throw "expected base library request"
    return ← Core.BaseLib.library.exportJson true
  if let .ok flag := j.getObjVal? "common" then
    fields j ["common"]
    unless ← flag.getBool? do throw "expected common library request"
    return ← Core.CommonLib.library.exportJson true
  if let .ok flag := j.getObjVal? "vocabulary" then
    fields j ["vocabulary"]
    unless ← flag.getBool? do throw "expected vocabulary request"
    return toJson (vocabulary.map fun entry => definitionJson ⟨entry.name⟩)
  if let .ok id := j.getObjVal? "definition" then
    fields j ["definition"]
    return definitionJson ⟨← id.getStr?⟩
  if let .ok q := j.getObjVal? "match" then
    fields j ["match", "record"]
    let p ← parseProposition 64 (← j.getObjVal? "record")
    if (← q.getObjVal? "relation") == .null then
      fields q ["relation", "args", "negated"]
      let #[a,b] ← (← q.getObjVal? "args").getArr? | throw "expected two fixed endpoints"
      let query : RelationPattern := ⟨← parseTerm a, ← parseTerm b, ← (← q.getObjVal? "negated").getBool?⟩
      return toJson ((query.bind p).map (·.id))
    let query ← pattern q
    return toJson ((query.bind p).map Core.BaseLib.term)
  if let .ok xs := j.getObjVal? "authorities" then
    fields j ["authorities"]
    let rows ← (← xs.getArr?).toList.mapM fun x => do
      return Core.BaseLib.Authority.mk (← (← x.getObjVal? "issuer").getStr?)
        (← (← x.getObjVal? "priority").getNat?) (← (← x.getObjVal? "time").getNat?)
    return toJson (Core.BaseLib.winner rows)
  if let .ok r := j.getObjVal? "oppositeScores" then
    fields j ["oppositeScores", "score", "others"]
    let relation : Relation := ⟨← r.getStr?⟩
    let p ← score (← j.getObjVal? "score")
    let others ← (← (← j.getObjVal? "others").getArr?).mapM score
    return toJson (others.map (Belief.oppositeScores relation p))
  if let .ok p := j.getObjVal? "compare" then
    fields j ["compare", "others", "details", "priors"]
    let a ← parseProposition 64 p
    let others ← (← (← j.getObjVal? "others").getArr?).mapM (parseProposition 64)
    let results ← if let .ok xs := j.getObjVal? "priors" then do
        let estimates ← (← xs.getArr?).mapM prior
        if estimates.size != others.size then throw "invalid prior count"
        pure (others.zipWith (fun q b => match b with
          | some range => comparePrior a q range
          | none => compareInputs a q) estimates)
      else pure (others.map (compareInputs a))
    if (j.getObjVal? "details").isOk then return toJson results
    return toJson (results.map Belief.Comparison.incompatible)
  if let .ok a := j.getObjVal? "agent" then
    fields j ["agent", "opinion"]
    let agent : Entity := ⟨← a.getStr?⟩
    let p ← parseProposition 64 (← j.getObjVal? "opinion")
    let some content ← Scope.project agent p | return .null
    return Core.BaseLib.encode content
  if let .ok batches := j.getObjVal? "batchStatuses" then
    fields j ["quantifier", "batchStatuses"]
    let op ← parseQuantifier (← j.getObjVal? "quantifier")
    let first :: rest ← (← batches.getArr?).toList.mapM parseStatus | throw "missing batches"
    return toJson (((rest.foldl op.combine first).map statusName).getD "incomplete")
  fields j ["premises", "goal", "belief", "priors", "checkEstimate", "quantifier", "domain", "pattern", "recipe"]
  let premises ← (← (← j.getObjVal? "premises").getArr?).toList.mapM (parseProposition 64)
  if let .ok op := j.getObjVal? "quantifier" then
    let q ← pattern (← j.getObjVal? "pattern")
    let op ← parseQuantifier op
    let domain ← (← (← j.getObjVal? "domain").getArr?).toList.mapM parseTerm
    if domain.isEmpty then throw "expected a nonempty domain"
    let priors ← (← (← j.getObjVal? "priors").getArr?).toList.mapM prior
    let results ← domain.mapM fun t => do
      let .triple l r o _ _ := q.fill t
      unless (define r).accepts l o do throw ("invalid domain for " ++ r.id)
      if proofSize (q.fill t) > 2048 then throw "logical expansion exceeds budget"
      Belief.assess premises (q.fill t) priors
    let rows := results.map fun v => Json.mkObj (assessmentFields v)
    let summary := match quantify op results with
      | some pair => [("status", toJson (statusName pair))]
      | none => cutoffFields
    return Json.mkObj (("instances", toJson rows) :: summary)
  let goal ← parseProposition 64 (← j.getObjVal? "goal")
  if (j.getObjVal? "recipe").isOk then
    let some result := search (Qualification.hypotheses premises goal) [logical goal]
      | throw s!"derivation exceeds {inferenceLimit} inference steps"
    let some proof := result.get? (logical goal) | throw "missing derivation"
    if proof.length > 4096 then throw "proof exceeds export budget"
    return toJson proof.recipe.render
  if let some flag := (j.getObjVal? "belief").toOption then
    if ← flag.getBool? then
      let bounds ← match j.getObjVal? "priors" with
        | .ok a => do (← a.getArr?).toList.mapM prior
        | .error _ => pure []
      let result ← Belief.assess premises goal bounds
      -- Looking up a formula does not propose its default score as new evidence.
      let check := (j.getObjVal? "checkEstimate").toOption == some (toJson true)
      let fields := (if check && Core.BaseLib.estimateConflict goal result then
        [("estimateConflict", toJson true)] else []) ++ assessmentFields result
      if let some (item, category) := Core.BaseLib.membership? goal result then
        let membership := Json.mkObj [("item", item.id), ("category", category.id)]
        return Json.mkObj (("membership", membership) :: fields)
      return Json.mkObj fields
  let target := interpret false goal
  let contrary := interpret false goal.flip
  let extra := Qualification.instances premises goal
  let ctx := premises ++ extra.map (·.statement)
  let ids := Qualification.originalIds premises.length extra.toArray
  let some paths := search (ctx.map (interpret false)) [target, contrary]
    | return Json.mkObj incompleteFields
  let positions := fun {p : Formula} (path : Option (Evidence (ctx.map (interpret false)) p)) =>
    toJson (path.map fun e => (ids e.used).mergeSort)
  let pos := paths.get? target
  let neg := paths.get? contrary
  let clash := Belief.opposed premises goal
  -- Exact mode still requires an exact positive proof. Its opposite may
  -- carry a different score, so do not search only for the same number.
  let mut duplicates := []
  let mut negative := if neg.isSome then positions neg else toJson (clash.map fun i => [i])
  let mut negativeSteps := (neg.map (·.inferenceSteps)).getD 0
  if pos.isSome then
    let mut conflicting := []
    for (p, i) in premises.zipIdx do
      match Belief.compareOpposite goal p with
      | some .duplicate => duplicates := i :: duplicates
      | some .probabilityConflict | some .opposite => conflicting := i :: conflicting
      | _ => pure ()
    if !conflicting.isEmpty then
      negative := toJson conflicting.reverse
      negativeSteps := 0
    else if let some path := neg then
      if (ids path.used).all (duplicates.contains ·) then negative := .null
  let depths := Json.mkObj [
    ("positive", toJson (pos.map (·.inferenceSteps))),
    ("negative", if negative == .null then .null else toJson negativeSteps)]
  let fields := [("status", toJson (status pos (if negative == .null then none else some ()))),
    ("positive", positions pos), ("negative", negative), ("inferenceSteps", depths)] ++ duplicateFields duplicates.reverse
  if pos.isSome && negative == .null && promotable premises goal then
    return Json.mkObj (("association", positions pos) :: fields)
  return Json.mkObj fields

@[export memlean_check_json]
def checkJson (input : String) : String :=
  match run input with
  | .ok result => result.compress
  | .error message => (Json.mkObj [("error", message)]).compress

end MemLean.Bridge
