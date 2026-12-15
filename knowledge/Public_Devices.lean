import MemLean.PrivateLib

open MemLean MemLean.Core.BaseLib MemLean.PrivateLib

/- A small, explicitly imported public vocabulary. Sense links are directional
   lookup hints. Only the classification premise licenses category expansion. -/
namespace Public_Devices

def apple : Entity := ⟨"苹果"⟩
def company : Entity := ⟨"苹果公司"⟩
def fruit : Entity := ⟨"苹果（水果）"⟩
def macbook : Entity := ⟨"MacBook"⟩
def notebooks : Entity := ⟨"苹果笔记本"⟩

def library : List Entry := [
  given "fruit" (sense apple fruit),
  given "company" (sense apple company),
  given "macbook" (membership macbook notebooks (some ⟨1, by decide⟩))]

end Public_Devices
