# MemLean: Formalization of memory, structuring of propositions

CyanFalse · ProjectNRY

[English paper](MemLean_en.pdf) · [中文论文](MemLean_zh.pdf)

Both the English and Chinese editions describe the MemLean 0.0.4 development version. The section and table numbers below apply to both editions.

Section 8 describes the original ten-atom optimizer. The subsequent [constraint decomposition](../DESIGN.md#约束分量与树分解) considers up to 32 selected atoms. Each [tree bag](../lean/MemLean/Core/Distribution/Tree.lean) still contains at most ten Boolean variables.

## Reading guide

| Sections | Subject | Implementation and evidence |
| --- | --- | --- |
| 2–3 | Shared references, occurrences, attributed attitudes and source text | [Types](../lean/MemLean/Core/Types.lean), [Relations](../lean/MemLean/Core/BaseLib/Relations.lean), [source handling](../src/provenance.ts) |
| 4 | Predicate suggestions, structural queries and prior libraries | [Query](../lean/MemLean/Core/BaseLib/Query.lean), [Library](../lean/MemLean/Core/BaseLib/Library.lean), [CommonLib](../lean/MemLean/Core/CommonLib.lean) |
| 5–6 | Relative support, bounded search and scope propagation | [Logic](../lean/MemLean/Core/Logic.lean), [Search](../lean/MemLean/Core/Search.lean), [Qualification](../lean/MemLean/Core/BaseLib/Qualification.lean) |
| 7–8 | Conditional probability, shared premises and linear optimization | [Probability](../lean/MemLean/Core/Probability.lean), [Distribution](../lean/MemLean/Core/Distribution.lean), [assessment](../lean/MemLean/Belief.lean) |
| 9 | Withdrawal, independent paths and replay of earlier endorsements | [Private libraries](../src/private.ts), [revision cases](../tests/lifecycle.test.mjs) |
| 10–12 | Evaluation, limitations and conclusions | [Experiment records](../goal/0.0.4.md), [scoring rules](../goal/0.0.4.tests.md) |

Appendix A lists the Lean declarations behind the main results. The depth bound in `Proposition.invariant` applies uniformly. Theorem 1 also gives a paper proof for arbitrary partial expansion of a single root.

## Reproducing the examples

At the repository root, use Node.js 24 and the [pinned Lean toolchain](../lean-toolchain).

```sh
npm ci
npm run build
npm test
```

For Table 1, write the four inputs from [Example.json](Example.json) in order to an empty database. Query record 4 at depths 0, 1 and 2. The initial unexpanded reference precedes the first lookup. The Chinese predicates denote likes, believes and relates. The two attitudes belong to Nyirusu and Olivia. Phoebe has no direct reading. The fixture shows selected result fields.

[Example.sql](Example.sql) computes the three expanded rows independently. Run it from this directory with the path of the populated database.

```sh
sqlite3 -readonly -header -column Example.sqlite < Example.sql
```

[Probability cases](../tests/probability.test.mjs) cover Table 2 and the joint bounds. [Inference cases](../tests/inference.test.mjs) include the fifteen lamp queries in Table 3. The [independent comparison](../tests/compare-distribution.mjs) checks the original [120 cases](../tests/fixtures/distribution.json) against archived HiGHS results. To recompute the bounds as well, make the optional package `highs@1.16.0` available to Node and pass `--highs`. The [graph scorer](../tests/score-predict.mjs) reads the archived writing trials for Tables 4 and 5. Run both from the repository root.

```sh
node tests/compare-distribution.mjs
node tests/score-predict.mjs goal/0.0.4.direct.jsonl goal/0.0.4.pre-first.jsonl goal/0.0.4.pre.jsonl goal/0.0.4.predict/*.jsonl
```
