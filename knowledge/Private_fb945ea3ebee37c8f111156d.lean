import MemLean.PrivateLib

open MemLean MemLean.PrivateLib
namespace Private_fb945ea3ebee37c8f111156d
set_option maxRecDepth 4096
set_option maxHeartbeats 2000000

def p0 : Proposition := Relation.apply ⟨"可进入"⟩ [.inl ⟨"小林"⟩, .inl ⟨"北馆"⟩] none
def p1 : Proposition := Relation.apply ⟨"可查阅"⟩ [.inl ⟨"小林"⟩, .inl ⟨"北馆档案"⟩] (some ⟨mkRat 5 10, by decide⟩)
def p2 : Proposition := .implies p0 p1
def p3 : Proposition := .neg p0
def p4 : Proposition := Relation.apply ⟨"可查阅"⟩ [.inl ⟨"小林"⟩, .inl ⟨"北馆档案"⟩] (some ⟨mkRat 2 10, by decide⟩)
def p5 : Proposition := .implies p3 p4
def p6 : Proposition := Relation.apply ⟨"持有"⟩ [.inl ⟨"小林"⟩, .inl ⟨"白卡"⟩] (some ⟨mkRat 8 10, by decide⟩)
def p7 : Proposition := Relation.apply ⟨"持有"⟩ [.inl ⟨"小林"⟩, .inl ⟨"白卡"⟩] none
def p8 : Proposition := Relation.apply ⟨"可进入"⟩ [.inl ⟨"小林"⟩, .inl ⟨"北馆"⟩] (some ⟨mkRat 9 10, by decide⟩)
def p9 : Proposition := .implies p7 p8
def p10 : Proposition := .neg p7
def p11 : Proposition := Relation.apply ⟨"可进入"⟩ [.inl ⟨"小林"⟩, .inl ⟨"北馆"⟩] (some ⟨mkRat 1 10, by decide⟩)
def p12 : Proposition := .implies p10 p11
def sources_453b2074c0968935505254dd390d833a : List Proposition := [p6, p9, p12]
theorem belief_453b2074c0968935505254dd390d833a : Derivable (sources_453b2074c0968935505254dd390d833a.map logical) (logical p0) :=
  (.modusPonens (useSource sources_453b2074c0968935505254dd390d833a p9 1 rfl) (useSource sources_453b2074c0968935505254dd390d833a p6 0 rfl))

def library : List Entry := [
  given "input_9" p2,
  given "input_15" p5,
  ⟨"453b2074c0968935505254dd390d833a", p0, sources_453b2074c0968935505254dd390d833a, belief_453b2074c0968935505254dd390d833a, []⟩
]
end Private_fb945ea3ebee37c8f111156d
