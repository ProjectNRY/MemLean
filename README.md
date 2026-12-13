# MemLean

MemLean 为 AI Agent 提供结构化记忆。Agent 通过 Skill 和基于 NACP 的 MCP 服务记录、检索命题，用 Lean 检查指定前提能否推出结论。

## 快速开始

1. 安装 Node.js 24 或更高版本。从 [Releases](https://github.com/ProjectNRY/MemLean/releases) 下载对应平台的压缩包，解压后在包内运行 `npm ci --omit=dev`。
2. 将 [.env.example](.env.example) 复制为 `.env`。自然语言召回需要配置 Qwen3-Embedding-8B 服务，Chinese Decision 2B 可选。
3. 将 [MCP 配置](mcp.example.json) 中的 `/path/to/MemLean` 换成解压目录的绝对路径，合并到客户端配置。把 [skills/memlean](skills/memlean/SKILL.md) 目录放入 Agent 的技能目录，重连 MCP。

对 Agent 说「记住，小林喜欢苹果」，然后在新会话中问「小林喜欢什么？」

从源码构建时，安装 [指定版本的 Lean](lean-toolchain)，依次运行 `npm ci` 和 `npm run build`，再从第 2 步开始。
