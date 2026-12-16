import MemLean.Core.BaseLib.Logic

namespace MemLean.Core.BaseLib.Qualification

/-- Only a positive outer qualifier opens a scope. A quotation, negation
    or explicit bridge between two named scopes keeps its own structure. -/
def split? : Proposition → Option (Proposition × Term)
  | .triple (.proposition p) r t _ false =>
    if (define r).meaning == .qualifies then some (p, t) else none
  | _ => none

private def peel : Proposition → Proposition × List Term
  | p@(.triple (.proposition a) r t _ false) =>
    if (define r).meaning == .qualifies then
      let (body, ts) := peel a
      (body, t :: ts)
    else (p, [])
  | p => (p, [])

private def under (p : Proposition) (scope : List Term) :=
  scope.foldr (fun t x => appliesTo x t) p

private def factors : Term → List Term
  | t@(.proposition (.triple (.proposition a) r (.proposition b) _ false)) =>
    if (define r).meaning == .conjunction then
      factors (.proposition a) ++ factors (.proposition b)
    else [t]
  | t => [t]

private def disjoint (ps : List Proposition) (terms : List Term) : Bool := Id.run do
  for t in terms do
    if let .proposition p := t then
      if terms.contains (.proposition p.flip) then return true
  for p in ps do
    if let .triple a r b _ false := p then
      if (define r).meaning == .excludes && terms.contains a && terms.contains b then
        return true
  return false

private def covers (terms : List Term) : Term → Bool
  | t@(.proposition (.triple (.proposition a) r (.proposition b) _ false)) =>
    match (define r).meaning with
    | .conjunction => covers terms (.proposition a) && covers terms (.proposition b)
    | .disjunction => covers terms (.proposition a) || covers terms (.proposition b)
    | _ => terms.contains t
  | t => terms.contains t

/-- Each instance cites its original premise. The rule joining two scopes
    has no source of its own and requires proofs for both alternatives. -/
structure Instance where
  statement : Proposition
  source : Option Nat
  /-- Within D the other branch of P(B | A,D) is P(B | ¬A,D).
      Negating the entire scoped antecedent would also change its domain. -/
  otherInput : Option Proposition := none
  ambiguousScore : Bool := false

private def localRules (ps : List Proposition) (scope : List Term) : List Instance := Id.run do
  let terms := scope.flatMap factors
  if disjoint ps terms then return []
  let lift := fun p => under p scope
  let mut out := #[]
  for (original, i) in ps.zipIdx do
    let (p, guards) := peel original
    unless guards.all (covers terms) do continue
    let add := fun q => { statement := q, source := some i : Instance }
    if !guards.isEmpty && guards != scope then
      out := out.push (add ((lift p).withScore original.score))
    let .triple (.proposition a) r (.proposition b) c false := p | continue
    let kind := (define r).meaning
    unless kind == .implies || kind == .requires do continue
    let (x, y) := if kind == .requires then (b, a) else (a, b)
    -- Rules with explicit endpoints are already interpreted as written.
    if (split? x).isSome || (split? y).isSome then continue
    let score := if c == Confidence.one || original.score.val == 0 then original.score else c
    -- If both the rule and the wrapper carry separate estimates there is
    -- no stated model combining them. Keep structural support only.
    let ambiguous := !guards.isEmpty && score.val != 0 &&
      c != Confidence.one && original.score != Confidence.one
    let rule := fun input =>
      { add ((link input "蕴含" (lift y)).withScore score) with ambiguousScore := ambiguous }
    out := out.push { rule (lift x) with otherInput := some (lift x.flip) }
    if !guards.isEmpty then out := out.push (rule x)
  return out.toList

private def branches (ps : List Proposition) (p : Proposition) : Term → List Instance
  | t@(.proposition (.triple (.proposition a) r (.proposition b) _ false)) =>
    if (define r).meaning == .disjunction then
      let left := Term.proposition a
      let right := Term.proposition b
      let both := link (appliesTo p left) "且" (appliesTo p right)
      branches ps p left ++ branches ps p right ++
        [{ statement := link both "蕴含" (appliesTo p t), source := none }]
    else localRules ps [t]
  | t => localRules ps [t]

/-- Instantiate only the requested scope. No specialization concludes an
    unqualified fact. Entity guards can be stacked with repeated qualifiers. -/
def instances (ps : List Proposition) (goal : Proposition) : List Instance :=
  let positive := match goal with
    | .triple s r o c _ => Proposition.triple s r o c
  match peel positive with
  | (_, []) => []
  | (p, [t]) => branches ps p t
  | (_, ts) => localRules ps ts

def expand (ps : List Proposition) (goal : Proposition) :=
  ps ++ (instances ps goal).map (·.statement)

def hypotheses (ps : List Proposition) (goal : Proposition) :=
  (expand ps goal).map logical

/-- Scope propagation never supplies an extra premise for an unqualified
    target, even when some of the selected premises carry qualifications. -/
theorem unqualified (ps : List Proposition) (s t : Term) (r : Relation)
    (c : Confidence) (n : Bool) (h : (define r).meaning ≠ .qualifies) :
    hypotheses ps (.triple s r t c n) = ps.map logical := by
  cases s <;> simp [hypotheses, expand, instances, peel, h]

def originalIds (n : Nat) (extra : Array Instance) (ids : List Nat) : List Nat :=
  (ids.filterMap fun i => if i < n then some i else (extra[i-n]?).bind (·.source)).eraseDups

theorem useInstance (ps : List Proposition) (goal : Proposition) (i : Nat)
    (h : i < (hypotheses ps goal).length) :
    Derivable (hypotheses ps goal) ((hypotheses ps goal)[i]) :=
  .premise (List.getElem_mem h)

end MemLean.Core.BaseLib.Qualification
