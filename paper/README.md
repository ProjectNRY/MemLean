# MemLean: Formalization of memory, structuring of propositions

[中文 PDF](MemLean_zh.pdf) · [English PDF](MemLean_en.pdf)

[Structure.lean](../lean/MemLean/Structure.lean) proves the counting identity by structural induction. The same file proves that a positive attitude opens one layer for its subject and that a different subject receives no direct reading. These theorems cover the abstract types. The SQLite traversal and the MCP boundary are exercised separately by [storage.test.mjs](../tests/storage.test.mjs).

Section 2.2 uses an event entity to distinguish two occurrences of the same purchase. The [worked example](../skills/memlean/SKILL.md#事件与实体-wiki) shows how to find references to an action and retrieve payments for the selected event. Section 3.1 describes the optional Wiki entry on any entity. The text can help an agent resolve a name. It supplies no logical premise.

The Lean declarations `Support.sound` and `Support.literal_mem` give the support interpretation and the key implication in Theorem 6. The converse follows from `Derivable.premise`. The declarations `Event.identity` and `Event.separate` specialize the argument to event occurrences. The [seven focused cases](../goal/0.0.2.events.jsonl) report retrieval and interpretation with synthetic inputs.

Use the following commands at the repository root with the pinned Lean toolchain and Node.js 24.

```sh
npm ci
npm run build
npm test
```

Table 1 can be reproduced by writing the four inputs in [Example.json](Example.json) in order to an empty database. Use Query with id 4 and depths 0, 1, and 2. The unexpanded reference to the root itself is the mathematical starting point, before any call to Query. The Chinese predicates in the fixture denote likes, believes, and relates.

[Example.sql](Example.sql) independently computes the three expanded rows of Table 1 in SQLite. Run it against the four-record example. The source archive includes a populated database for this command.

```sh
sqlite3 -readonly -header -column Example.sqlite < Example.sql
```
