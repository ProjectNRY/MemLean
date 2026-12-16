import MemLean.Core.BaseLib

open MemLean MemLean.Core.BaseLib
namespace Private_fb945ea3ebee37c8f111156d
set_option maxRecDepth 4096
set_option maxHeartbeats 2000000

def e0 : Entity := ⟨"小林"⟩
def e1 : Entity := ⟨"北馆"⟩
def r2 : Relation := ⟨"可进入"⟩
def p0 : Proposition := .triple (.entity e0) r2 (.entity e1) Confidence.one false
def e3 : Entity := ⟨"北馆档案"⟩
def r4 : Relation := ⟨"可查阅"⟩
def p1 : Proposition := .triple (.entity e0) r4 (.entity e3) Confidence.one false
def r5 : Relation := ⟨"蕴含"⟩
def p2 : Proposition := .triple (.proposition p0) r5 (.proposition p1) ⟨mkRat 5 10, by decide⟩ false
def p3 : Proposition := .triple (.entity e0) r2 (.entity e1) Confidence.one true
def p4 : Proposition := .triple (.proposition p3) r5 (.proposition p1) ⟨mkRat 2 10, by decide⟩ false
def e6 : Entity := ⟨"白卡"⟩
def r7 : Relation := ⟨"持有"⟩
def p5 : Proposition := .triple (.entity e0) r7 (.entity e6) ⟨mkRat 8 10, by decide⟩ false
def p6 : Proposition := .triple (.entity e0) r7 (.entity e6) Confidence.one false
def p7 : Proposition := .triple (.proposition p6) r5 (.proposition p0) ⟨mkRat 9 10, by decide⟩ false
def p8 : Proposition := .triple (.entity e0) r7 (.entity e6) Confidence.one true
def p9 : Proposition := .triple (.proposition p8) r5 (.proposition p0) ⟨mkRat 1 10, by decide⟩ false
def sources_cb7fb271ba55fc22ec710ce171668f61 : List Proposition := [p5, p7, p9]
theorem belief_cb7fb271ba55fc22ec710ce171668f61 : Derivable (sources_cb7fb271ba55fc22ec710ce171668f61.map logical) (logical p0) :=
  (.modusPonens (useSource sources_cb7fb271ba55fc22ec710ce171668f61 p7 1 rfl) (useSource sources_cb7fb271ba55fc22ec710ce171668f61 p5 0 rfl))

def library : Library where
  owner := ⟨"小澄"⟩
  entries := [
    given "input_9" p2,
    given "input_15" p4,
    ⟨"cb7fb271ba55fc22ec710ce171668f61", p0, sources_cb7fb271ba55fc22ec710ce171668f61, belief_cb7fb271ba55fc22ec710ce171668f61, []⟩]
end Private_fb945ea3ebee37c8f111156d
