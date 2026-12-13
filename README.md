# MemLean 0.0.1

[DESIGN.md](DESIGN.md) 定义实体、关系、命题和逻辑操作。TypeScript 负责构造命题，Lean 从调用方明确接受的前提中推导目标。每次调用独立。

## 构建

使用 Node.js 24 及以上版本和 [lean-toolchain](lean-toolchain) 指定的 Lean。在此目录运行以下命令。

```sh
npm ci
npm run build
```

Windows 上构建脚本依次在 `.temp/.toolchain`、`.toolchain` 和 PATH 查找 Lake。构建生成 `dist/index.js`、类型声明与当前平台的动态库。修改记忆内容或定义新关系时无需重新编译 Lean。单独开发 Lean 库可以使用 `lake build MemLean` 和 `import MemLean`。

## TypeScript

```ts
import { entity, relation, apply, check, implies, not } from '@nyirusu/memlean'

const p = apply(relation('喜欢'), [entity('CyanFalse'), entity('苹果')])
const a = apply(relation('相信'), [entity('AgentA'), p], 0.95)
const b = apply(relation('质疑'), [entity('AgentB'), a])

check([a, b], p)                 // unknown
check([a, b], a)                 // supported，依据为 [0]
check([a, implies(a, p)], p)     // supported，依据为 [0, 1]
check([p, not(p)], p)            // conflict，正方 [0]，反方 [1]
```

前两次调用都接受了 AgentA 的判断和 AgentB 对它的质疑。仅凭这两条前提能导出 `a`，无法导出 `p`。第三次调用额外假定了 `a → p`，因此可以推出 `p`。示例中的关系均由调用方定义。

- `entity(id)` 和 `relation(id)` 使用独立的标识。标识按原文匹配，前缀没有特殊含义。
- `apply(relation, args, confidence?)` 的参数按顺序排列，可混合实体与命题。省略参数列表表示零元关系。置信度范围为 0 到 1，按 JSON 中的十进制数转为 Lean 有理数。改分会得到另一个命题，分数不触发推理。
- `not`、`and`、`or`、`implies` 可嵌套。`equivalent(p, q)` 展开为两个方向蕴含的合取。

`check(premises, goal)` 返回 `{ status, positive, negative }`。后两项分别是导出 `goal` 和 `not(goal)` 所用的前提下标，从 0 开始，未找到证明的一侧为 `null`。结果对应一组充分依据，不保证最短。

| status | 导出目标 | 导出目标的显式否定 |
| --- | --- | --- |
| supported | 是 | 否 |
| refuted | 否 | 是 |
| conflict | 是 | 是 |
| unknown | 否 | 否 |

## Lean 与 TypeScript 的边界

[Core.lean](lean/MemLean/Core.lean) 用 `Derivable` 列出全部推导规则。[Search.lean](lean/MemLean/Search.lean) 在输入和目标的逻辑子式中搜索。每个成功结果都带有 Lean 证明，保证保留所列前提就能导出相应命题。`unknown` 仅表示本次未导出。变量、量词及其绑定和实例化留给后续的 `Core.BaseLib`。

[TypeScript 入口](src/index.ts) 通过 [Koffi](https://koffi.dev/load) 同步调用 [C 接口](native/memlean.c)。C 负责初始化和释放 Lean 对象，[Lean 桥接模块](lean/MemLean/Bridge.lean) 解析 UTF-8 JSON 并调用内核。更换 Lean 工具链或目标平台后需要重新构建动态库。

0.0.1 的 TypeScript 接口仅支持 Node.js 主线程。单个命题最多嵌套 64 层，单次请求展开后最多包含 8192 个 JSON 对象和数组。重复引用按展开次数计算。超过限制会抛出异常。
