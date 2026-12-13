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

## 用小模型试写和召回

构建后，将 [MCP 配置](mcp.example.json) 中的 `memlean` 合并到客户端的 `mcpServers`，再把 [skills/memlean](skills/memlean/SKILL.md) 整个文件夹交给 Agent 的 Skill 加载器。配置使用当前 Windows 工作区的绝对路径。换机器时调整两个路径，在包目录按 [.env.example](.env.example) 配置本地 `.env`。客户端通过 stdio 启动 Node，远端只运行两个模型。

可在同一个库的两个会话中依次试用：

1. “记住，苹果公司开发了 iPhone。苹果公司发布了 iPad。”
2. “查一下之前的记忆，苹果公司开发了什么？发布了什么？”

`npm run test:mcp` 用临时 SQLite 库启动两次 MCP，实际调用 Lean 和两个模型。常规使用默认保存到 `data/memory.sqlite`，可通过 `MEMLEAN_DB` 指定独立库。

### MCP 能力边界

| 工具 | 谁做判断 | 作用 |
|---|---|---|
| Remember | 调用者提取命题 | 追加结构化命题，检查签名、重复与冲突 |
| Query | 无模型 | 按编号、实体、关系精确查阅 |
| Recall | Embedding 排序，Decision 建议 | 返回候选、可选的两条命题路径和推荐编号 |
| Cognize | 外部 Agent 或人 | 提名歧义和冲突，只记录哪些任务已处理 |
| Check | Lean | 从指定前提检验目标，返回正反证据对应的记忆编号 |

MemLean 同时提供检索和推导。检索只提供候选。关系由普通命题表达，只有调用者选定的前提参与 Check。MCP 服务不会回调宿主的对话模型。

### Remember

传入 `{"relation":"喜欢","args":["小林","苹果"],"confidence":0.8}`。显式否定可加 `"negated":true`。参数支持实体名、内嵌一层的命题、对已有记忆的引用 `{"ref":7}`。内嵌命题也可引用编号。引用按原命题内容展开，保留置信度和否定。单次应用支持 0 到 16 个参数，展开的模型输入限 1200 字节。

首次写入时按参数顺序登记签名，之后同名关系沿用该签名。可直接使用 TypeScript 试验：

```ts
import { entity } from '@nyirusu/memlean'
import { defineRelation } from '@nyirusu/memlean/base'

const likes = defineRelation('喜欢', ['Entity', 'Entity'])
const p = likes.apply([entity('小林'), entity('苹果')], 0.8)
```

完全重复的写入返回原编号和 `duplicate`。只有最外层置信度不同则保留两条，提示 `different_confidence`。Lean 检查同一原子命题的正反记录，二者并存时提示 `conflict`。正反记录的置信度也不同则提示 `opposite_with_different_confidence`。写入全程在本地完成。

### Query

例如 `{"entity":"小林","relation":"喜欢","limit":5}`、`{"id":7}`。只匹配外层关系和直接实体参数，多个条件取交集。每个原始编号单独返回，保留否定、置信度、嵌套命题。空参数按编号正序列出，默认 12 条，最多 32 条。下一页保留条件，将 `nextAfterId` 作为 `afterId` 传入。返回 null 表示没有下一页。

### Recall

传入 `{"query":"小林喜欢什么？","limit":5}`。Qwen3-Embedding-8B 接收问题和待索引的命题，向量缓存到本地。按余弦相似度返回最多 8 组候选，默认 5 组。相同关系和有序参数的记录在 `variants` 中逐条保留编号、否定标记和置信度。内层命题的置信度参与分组。

Chinese Decision 2B 从候选和“没有匹配”中单选。只有某组占候选字母总概率的一半以上，`recommendedIds` 才列出该组的全部记录编号。这个建议只表示相关性。核对答案时保留转述层级和正反记录。决策服务不可用时返回向量候选和 `decision_unavailable`。

默认 `hops: 2`。每组从此前 32 组共享外层实体的记录里按余弦相似度选最多 2 组，再补充最多 2 组有 Lean 依据的显式关联。显式关联可以跨过 32 组窗口。两条记录保留否定和引用后拼成路径，独立计算并缓存向量。每次查询扫描全库单条及有限配对，大库仍有扫描成本。

保留单条前三名。得分最高的路径超过第四名时，优先放入该路径的两组，去重并按原排名补齐。若没有第四名，可直接提示最佳路径。两组无法同时放入时保留原排名。`path.ids` 给出两组的首条编号，`shared` 给出共享实体。路径向量不可用时退回单条并提示 `path_vectors_unavailable`。用 `hops: 1` 或 limit 不超过 3 时只查单条。候选和路径可能与问题无关。

### Cognize 与 Check

先传 `{"reviewer":"DeepSeek"}`。工具在本地提名，调用者自行决定。每组比较此前 32 组，最多提名 2 对，线索为名称包含、不同关系共用参数、关系名与实体名重合。正反记录和不同置信度额外按组报告。名称启发式会漏掉跨语言同义词。每批默认 5 项，最多 8 项。tasks 指向 records 中的组，remaining 为本批以外的待审数。

发现有依据的关联时，调用 Remember 保存普通命题。例如审查者认为第 5 条和第 6 条适合关联检索

```json
{"relation":"认为","args":["DeepSeek",{"relation":"关联","args":[{"ref":5},{"ref":6}]}]}
```

处理后调用 Cognize 并传 `{"reviewer":"DeepSeek","completed":["<任务 key>"]}`。证据不足时可以仅标记处理进度。进度表只存 reviewer 和 key，不能建立关联。命题组的正反版本或置信度变化会生成新 key。新的判断可以随时通过 Remember 写入，无需换名。reviewer 只是名称，不提供鉴权。

假设 Remember 返回 14，以下两次 Check 分别验证声明和被引用的内容

```json
{"premises":[14],"goal":{"ref":14}}
{"premises":[14],"goal":{"relation":"关联","args":[{"ref":5},{"ref":6}]}}
```

第一条得到 supported 和正面依据 [14]，第二条得到 unknown。Check 可接收最多 128 个编号，goal 为引用或 Remember 格式的命题。positive、negative 均使用原始编号。若仅某一方有证明则返回 supported 或 refuted，双方都有则返回 conflict。检查结果只对本次选定的前提成立。

[Lean 关联库](lean/MemLean/Association.lean) 将「关联」定义为普通的有序二元关系，两端都必须是命题。它不表示相等或蕴含。Recall 使用直接声明，并在指定 reviewer 时额外考虑该主体的「认为」命题。Lean 检查对应范围内的同一对命题，有反向意见时不启用该范围的显式路径。否认某人持有判断和某人持有否定判断仍是不同命题。交换两个端点也会改变命题。

用 Query 按编号读取关联声明。它们在 Recall 中用于配对，自己不占候选名额。两端必须各自已写入。path.proof.ids 是端点的准确编号，path.proof.evidence 是提供依据的声明编号。只有 shared 而无 proof 的路径仅代表共享实体，冲突不会抹去共享实体。路径和向量可从命题重建。

打开带有旧 reviews 表的文件时，服务会先在同目录创建 `*.before-associations-*.sqlite` 备份，再将单条对单条的 link 迁成上述「认为」命题。历史理由和原动作保留在备份中。skip 和 defer 只迁移处理进度。旧关联存在多条候选版本等歧义时整批回滚，避免猜测原意。

### 当前模型服务

两份 Q8_0 权重由 `/D/ExtraStorage/AI/bin/Mirror.sh` 加速，`Conf.sh` 在 `.conf/MemLean/models/gguf` 下生成链接。两项 systemd 服务按需启动。远端重启后可在该机执行：

```sh
sudo systemctl start memlean-embedding memlean-decision
sudo systemctl status memlean-embedding memlean-decision
```

Qwen 使用 `33101/v1/embeddings`，Chinese Decision 使用 `33102/completion`，共用远端 `/etc/memlean/model.key` 对应的 `MEMLEAN_MODEL_KEY`。决策读取候选字母在首个生成位置的概率，模板和温度见 [Chinese Decision 模型卡](https://www.modelscope.cn/models/quincyqiang/chinese-decision-2b-gguf) 和 [提示构造代码](https://github.com/yanqiangmiffy/chinese-decision/blob/main/decision/processing.py)。
